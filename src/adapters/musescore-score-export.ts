import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { entryContent, forcePageLayout, readZipEntries, rewriteZipText } from "./mscz-page-layout.js";
import { buildDrumLegend, drumLegendStyle } from "./mscx-drum-legend.js";
import { restoreDrumArticulations } from "./mscx-drum-articulations.js";
import { mergeDrumVoices } from "./mscx-drum-merge.js";
import { drumStemsDown } from "./mscx-drum-stems.js";
import { hasLostDrums, isUnwrittenDrumPart, writeAsDrums } from "./mscx-drum-staves.js";
import { hideStaff, mapPartStaves, partStaves, showStaff, withStaffType } from "./mscx-part-staves.js";
import type {
  ScoreExportReport,
  ScoreManifest,
  ScoreManifestPart,
  ScoreTiming,
  ScoreTimingEvent,
  ScoreTimingMeasure,
  ScoreTimingMeter,
  ScoreTimingSection
} from "../shared/protocol.js";

// Exports a MuseScore score for the companion page's score view: SVG pages,
// plus a timing map that says where every measure and every note onset sits on
// those pages and when it sounds. MuseScore does the hard parts itself -- its
// `mpos` (measure positions) and `spos` (segment positions) exports already list
// the measures in playback order, with repeats, D.S./Coda jumps and tempo
// changes resolved into milliseconds -- so this only reshapes them into a JSON
// file the browser can use without parsing XML. See docs/Adapters.md.

/**
 * Bump when the export output changes shape, so cached exports are redone. The
 * helper reports it, and a room served by helpers of different versions keeps
 * the newest one's exports. Never reuse a number: changes made side by side on
 * branches need one each, and one more when they are merged.
 */
export const SCORE_EXPORTER_VERSION = 14;
/** `mpos`/`spos` coordinates are 12 times MuseScore's SVG units (verified on 4.7.5). */
export const POSITION_UNITS_PER_SVG_UNIT = 12;
const MUSESCORE_RUN_TIMEOUT_MS = 180_000;
/**
 * A conversion takes MuseScore ~5 s, but ~20 s for some scores (measured with
 * 4.7.6), so a run may take longer the more instruments it has to do.
 */
const MUSESCORE_CONVERSION_TIMEOUT_MS = 30_000;

export interface PositionElement {
  id: number;
  x: number;
  y: number;
  sx: number;
  sy: number;
  page: number;
}

export interface PositionEvent {
  elid: number;
  position: number;
}

export interface PositionsFile {
  elements: Map<number, PositionElement>;
  events: PositionEvent[];
}

/** Parses a MuseScore `mpos` or `spos` file (both share one format). */
export function parsePositionsXml(xml: string): PositionsFile {
  const elements = new Map<number, PositionElement>();
  for (const match of xml.matchAll(/<element\b([^>]*)>/g)) {
    const attributes = parseAttributes(match[1] ?? "");
    const id = attributes.get("id");
    const x = attributes.get("x");
    const y = attributes.get("y");
    const sx = attributes.get("sx");
    const sy = attributes.get("sy");
    if ([id, x, y, sx, sy].some((value) => value === undefined)) {
      continue;
    }
    elements.set(id!, { id: id!, x: x!, y: y!, sx: sx!, sy: sy!, page: attributes.get("page") ?? 0 });
  }

  const events: PositionEvent[] = [];
  for (const match of xml.matchAll(/<event\b([^>]*)>/g)) {
    const attributes = parseAttributes(match[1] ?? "");
    const elid = attributes.get("elid");
    const position = attributes.get("position");
    if (elid !== undefined && position !== undefined && elements.has(elid)) {
      events.push({ elid, position });
    }
  }
  // MuseScore writes them in playback order already; a stable sort by time
  // keeps that order for events that share a timestamp.
  events.sort((left, right) => left.position - right.position);
  return { elements, events };
}

function parseAttributes(source: string): Map<string, number> {
  const attributes = new Map<string, number>();
  for (const match of source.matchAll(/([a-z]+)="([^"]*)"/gi)) {
    const value = Number(match[2]);
    if (Number.isFinite(value)) {
      attributes.set(match[1]!, value);
    }
  }
  return attributes;
}

/** Reads the page size from an exported SVG page's `viewBox`. */
export function parseSvgPageSize(svg: string): { width: number; height: number } | undefined {
  const viewBox = /<svg\b[^>]*\bviewBox="([^"]+)"/.exec(svg)?.[1];
  const parts = viewBox?.trim().split(/[\s,]+/).map(Number);
  if (!parts || parts.length !== 4 || parts.some((value) => !Number.isFinite(value))) {
    return undefined;
  }
  const [, , width, height] = parts as [number, number, number, number];
  return width > 0 && height > 0 ? { width: round1(width), height: round1(height) } : undefined;
}

/**
 * Builds the score view's timing map from MuseScore's position exports.
 *
 * Every measure-pass (`events`) carries the times and x positions of the note
 * onsets inside it (`b`, from `spos`), so the cursor can glide from note to
 * note and stand on each one exactly when it sounds -- the measure rectangle
 * alone could only say which bar is playing. A pass ends where the next one
 * starts. When the next pass is simply the following measure on the same line,
 * the last anchor is that measure's first note, so the cursor flows over the
 * bar line without a jump; otherwise it runs out to the bar line.
 */
export function buildScoreTiming(
  mpos: PositionsFile,
  spos: PositionsFile | undefined,
  pages: ScoreTiming["pages"],
  marks: ScoreMarks = { sections: [], meters: [] }
): ScoreTiming {
  const scale = POSITION_UNITS_PER_SVG_UNIT;
  const maxId = Math.max(-1, ...mpos.elements.keys());
  const measures: (ScoreTimingMeasure | null)[] = Array.from({ length: maxId + 1 }, (_, id) => {
    const element = mpos.elements.get(id);
    return element
      ? {
          page: element.page,
          x: round1(element.x / scale),
          y: round1(element.y / scale),
          w: round1(element.sx / scale),
          h: round1(element.sy / scale)
        }
      : null;
  });

  const segments = (spos?.events ?? [])
    .map((event) => ({ time: event.position, element: spos!.elements.get(event.elid)! }))
    .sort((left, right) => left.time - right.time);

  const passes = mpos.events;
  const events: ScoreTimingEvent[] = [];
  let segmentIndex = 0;
  for (let index = 0; index < passes.length; index += 1) {
    const pass = passes[index]!;
    const measure = measures[pass.elid];
    if (!measure) {
      continue;
    }
    const start = Math.round(pass.position);
    const previousLength = events.length ? events[events.length - 1]!.e - events[events.length - 1]!.t : 2000;
    const nextStart = passes[index + 1]?.position;
    let end = Math.round(nextStart ?? start + previousLength);

    const anchors: [number, number][] = [];
    while (segmentIndex < segments.length && segments[segmentIndex]!.time < start) {
      segmentIndex += 1;
    }
    for (let scan = segmentIndex; scan < segments.length && segments[scan]!.time < end; scan += 1) {
      const { time, element } = segments[scan]!;
      const x = (element.x + element.sx / 2) / scale;
      // Only the onsets drawn inside this measure's box on this page.
      if (element.page !== measure.page || x < measure.x - 1 || x > measure.x + measure.w + 1) {
        continue;
      }
      const roundedTime = Math.round(time);
      if (anchors.length && anchors[anchors.length - 1]![0] === roundedTime) {
        continue;
      }
      anchors.push([roundedTime, round1(x)]);
    }
    if (nextStart === undefined && anchors.length) {
      end = Math.max(end, anchors[anchors.length - 1]![0] + 1);
    }
    if (!anchors.length || anchors[0]![0] > start) {
      anchors.unshift([start, anchors[0]?.[1] ?? round1(measure.x + Math.min(measure.w * 0.15, 150))]);
    }

    const next = passes[index + 1];
    const nextMeasure = next ? measures[next.elid] : null;
    const flowsOn = Boolean(next && nextMeasure && next.elid === pass.elid + 1 &&
      nextMeasure.page === measure.page && Math.abs(nextMeasure.y - measure.y) < 1);
    const nextFirstX = flowsOn ? firstAnchorX(segments, next!.position, nextMeasure!) : undefined;
    anchors.push([end, nextFirstX ?? round1(measure.x + measure.w)]);

    events.push({ m: pass.elid, t: start, e: end, b: anchors });
  }

  return {
    version: 1,
    pages,
    measures,
    events,
    durationMs: events.length ? events[events.length - 1]!.e : 0,
    ...(marks.sections.length ? { sections: marks.sections.filter((section) => section.m < measures.length) } : {}),
    ...(marks.meters.length ? { meters: marks.meters.filter((meter) => meter.m < measures.length) } : {})
  };
}

export interface ScoreMarks {
  sections: ScoreTimingSection[];
  meters: ScoreTimingMeter[];
}

/**
 * Rehearsal marks ("A", "Chorus") and time signatures, by measure index, from
 * the top staff of the music -- MuseScore keeps system items like rehearsal
 * marks there. Measure N of that staff is the mpos's measure N (frames such as
 * `<VBox>` are not measures and are skipped).
 */
export function readScoreMarks(xml: string): ScoreMarks {
  const music = xml.slice(Math.max(0, xml.lastIndexOf("</Part>")));
  const start = music.indexOf("<Staff id=\"1\">");
  if (start < 0) {
    return { sections: [], meters: [] };
  }
  const next = music.indexOf("<Staff id=", start + 10);
  const staff = music.slice(start, next < 0 ? undefined : next);
  const sections: ScoreTimingSection[] = [];
  const meters: ScoreTimingMeter[] = [];
  const measures = staff.split(/<Measure\b/).slice(1);
  measures.forEach((measure, index) => {
    const body = measure.slice(0, Math.max(0, measure.indexOf("</Measure>")));
    const mark = /<RehearsalMark>[\s\S]*?<text>([\s\S]*?)<\/text>/.exec(body)?.[1];
    if (mark !== undefined) {
      const label = decodeXml(mark.replace(/<[^>]*>/g, "")).replace(/\s+/g, " ").trim().slice(0, 40);
      if (label) {
        sections.push({ m: index, label });
      }
    }
    const time = /<TimeSig>[\s\S]*?<sigN>(\d+)<\/sigN>[\s\S]*?<sigD>(\d+)<\/sigD>/.exec(body);
    if (time) {
      const n = Number(time[1]);
      const d = Number(time[2]);
      const last = meters[meters.length - 1];
      if (n > 0 && n <= 64 && d > 0 && d <= 64 && (last?.n !== n || last?.d !== d)) {
        meters.push({ m: index, n, d });
      }
    }
  });
  return { sections, meters };
}

function firstAnchorX(
  segments: { time: number; element: PositionElement }[],
  time: number,
  measure: ScoreTimingMeasure
): number | undefined {
  const scale = POSITION_UNITS_PER_SVG_UNIT;
  for (const segment of segments) {
    if (segment.time < time) {
      continue;
    }
    if (segment.time > time) {
      return undefined;
    }
    const x = (segment.element.x + segment.element.sx / 2) / scale;
    if (segment.element.page === measure.page && x >= measure.x - 1 && x <= measure.x + measure.w + 1) {
      return round1(x);
    }
  }
  return undefined;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/**
 * How a converted Guitar Pro import is prepared on top of a normal export (see
 * prepareImport); part of an import's export id, so a change redoes only imports.
 * Rooms only rank exports by SCORE_EXPORTER_VERSION: bump that too when an
 * older helper's import exports should lose to the new ones.
 */
export const IMPORT_PREPARATION_VERSION = 3;

/** Content-addressed: the id changes whenever the score or the exporter does. */
export function scoreIdFor(content: Buffer, imported = false): string {
  return createHash("sha256")
    .update(`bandcue-score-export-v${SCORE_EXPORTER_VERSION}\n`)
    .update(imported ? `bandcue-import-v${IMPORT_PREPARATION_VERSION}\n` : "")
    .update(content)
    .digest("hex")
    .slice(0, 32);
}

export type StaffKind = "pitched" | "tablature" | "percussion";

/** An instrument of the score, as its .mscx describes it. */
export interface ScoreInstrument {
  /** The `<Part id>`. */
  id: string;
  name: string;
  /** Global staff numbers (the `<Staff id>` of the music), with their kind and note count. */
  staves: { number: number; kind: StaffKind; notes: number }[];
  /** Guitar, bass and friends: offered as notes and as tab. */
  fretted: boolean;
  strings: number;
  /** Hidden in the full score; its own voice shows it anyway. */
  hidden: boolean;
  /** Named like drums, but on a normal or tab staff with notes that are no drums: left as it is. */
  drumsByName: boolean;
  /** Drums the score does not write as such (see mscx-drum-staves.ts): its own voice does. */
  unwrittenDrums: boolean;
}

/**
 * Reads the instruments of a score. MuseScore numbers staves by their order
 * across the `<Part>`s; the music of staff N follows as `<Staff id="N">`.
 */
export function readScoreInstruments(xml: string): ScoreInstrument[] {
  const music = xml.slice(xml.lastIndexOf("</Part>"));
  const musicOfStaff = (number: number) => {
    const start = music.indexOf(`<Staff id="${number}">`);
    if (start < 0) {
      return "";
    }
    const next = music.indexOf("<Staff id=", start + 10);
    return music.slice(start, next < 0 ? undefined : next);
  };

  let staffNumber = 0;
  return [...xml.matchAll(/<Part id="([^"]+)">([\s\S]*?)<\/Part>/g)].map((match) => {
    const body = match[2] ?? "";
    const staves = partStaves(body).map((staff) => {
      staffNumber += 1;
      const group = /<StaffType group="([a-z]+)"/.exec(staff)?.[1];
      const kind: StaffKind = group === "tablature" || group === "percussion" ? group : "pitched";
      return { number: staffNumber, kind, notes: (musicOfStaff(staffNumber).match(/<Note>/g) ?? []).length };
    });
    const instrumentId = /<instrumentId>([^<]*)<\/instrumentId>/.exec(body)?.[1] ?? "";
    const instrumentTag = /<Instrument id="([^"]*)"/.exec(body)?.[1] ?? "";
    const strings = (/<StringData>([\s\S]*?)<\/StringData>/.exec(body)?.[1]?.match(/<string>/g) ?? []).length;
    const name = decodeXml(/<trackName>([^<]+)<\/trackName>/.exec(body)?.[1] ??
      /<longName>([^<]+)<\/longName>/.exec(body)?.[1] ?? `Instrument ${match[1]}`).trim().slice(0, 80);
    const percussion = staves.some((staff) => staff.kind === "percussion");
    const ownMusic = staves.map((staff) => musicOfStaff(staff.number)).join("");
    const unwrittenDrums = percussion ? hasLostDrums(ownMusic) : isUnwrittenDrumPart(body, name, ownMusic);
    const drumsByName = !percussion && !unwrittenDrums && /drum|schlag|percussion/i.test(name);
    // Imports do not always say what an instrument is: a "Guitar" can arrive as
    // a piano on a tab staff. A fretted instrument is one that says so, or one
    // named like it that has strings or a tab staff.
    const looksFretted = /^pluck\./.test(instrumentId) ||
      /guitar|gitarre|bass|ukulele|banjo|mandolin/i.test(`${instrumentTag} ${name}`);
    return {
      id: match[1]!,
      name,
      staves,
      fretted: !percussion && !unwrittenDrums && !drumsByName && looksFretted &&
        (strings > 0 || staves.some((staff) => staff.kind === "tablature")),
      strings: strings || (/bass/i.test(`${instrumentId} ${name}`) ? 4 : 6),
      hidden: /^\s*<show>0<\/show>/m.test(body),
      drumsByName,
      unwrittenDrums
    };
  });
}

export interface VoicePlan {
  /** File stem: `score`, `part-<n>`, or `part-<n>-notes` / `part-<n>-tab`. */
  stem: string;
  name: string;
  /** Voices of one instrument share this; the full score's is `score`. */
  instrument: string;
  notation?: "notes" | "tab";
  /** Turns the full score's .mscx into this voice's. */
  transform: (xml: string) => string;
  /** A drum kit's voice: which part and staff its drum key explains. */
  drums?: { partId: string; staffNumbers: number[]; staffIndex: number };
}

/**
 * What to export: the full score, then every visible instrument on its own --
 * guitars and basses twice, as notes and as tab; everything else as notes
 * (Guitar Pro imports often keep even vocals on a tab staff).
 *
 * Each voice is the full score with every other instrument hidden, not a
 * MuseScore "part": parts that MuseScore generates from the command line
 * (`--score-parts`) came out with doubled measures and different tempos for
 * some scores, so their timing no longer matched what MuseScore plays.
 */
export function planVoices(instruments: ScoreInstrument[]): VoicePlan[] {
  const plans: VoicePlan[] = [{ stem: "score", name: "Full score", instrument: "score", transform: (xml) => xml }];
  // An instrument without a single note (an empty drum staff, say) is no voice.
  const playing = instruments.filter((instrument) => instrument.staves.some((staff) => staff.notes > 0));
  if (playing.length < 2 && !playing.some((instrument) => instrument.fretted || instrument.unwrittenDrums)) {
    // A drums-only score (the drummer's own tab) is its full score: the key goes there.
    const drums = playing[0] && drumKitOf(playing[0]);
    return drums ? [{ ...plans[0]!, drums }] : plans;
  }
  for (const instrument of playing) {
    const stem = `part-${instrument.id}`;
    const isDrums = instrument.drumsByName || instrument.unwrittenDrums || instrument.staves.every((staff) => staff.kind === "percussion");
    const notations: ("notes" | "tab" | undefined)[] = instrument.fretted ? ["notes", "tab"] : [isDrums ? undefined : "notes"];
    const drums = drumKitOf(instrument);
    for (const notation of notations) {
      plans.push({
        stem: instrument.fretted ? `${stem}-${notation}` : stem,
        name: instrument.name,
        instrument: stem,
        notation: instrument.fretted ? notation : undefined,
        transform: (xml) => soloInstrument(instrument.unwrittenDrums ? asDrums(xml, instrument) : xml, instrument, notation),
        drums
      });
    }
  }
  return plans;
}

/** Written as drums first: only then are its staves drum staves, whose voices can be put into one. */
function asDrums(xml: string, instrument: ScoreInstrument): string {
  const staves = instrument.staves.filter((staff) => staff.notes > 0).map((staff) => staff.number);
  return drumsInOneVoice(writeAsDrums(xml, instrument.id, staves), staves);
}

/** The staff a drum key is made from: the instrument's first percussion staff with notes. */
function drumKitOf(instrument: ScoreInstrument): VoicePlan["drums"] {
  const kit = instrument.staves.findIndex((staff) =>
    (staff.kind === "percussion" || instrument.unwrittenDrums) && staff.notes > 0);
  return kit >= 0 && !instrument.fretted
    ? { partId: instrument.id, staffNumbers: [instrument.staves[kit]!.number], staffIndex: kit }
    : undefined;
}

/** The score with only `instrument` shown, its staves set to `notation`. */
export function soloInstrument(xml: string, instrument: ScoreInstrument, notation: "notes" | "tab" | undefined): string {
  const target: StaffKind = notation === "tab" ? "tablature" : "pitched";
  const keep = notation ? stavesFor(instrument, target) : undefined;
  const converted = instrument.staves.filter((_, index) => keep?.get(index) === "convert").map((staff) => staff.number);
  const soloed = xml.replace(/<Part id="([^"]+)">([\s\S]*?)<\/Part>/g, (part, id: string) => {
    if (id !== instrument.id) {
      return /<show>0<\/show>/.test(part) ? part : part.replace(/<Part id="[^"]+">/, (open) => `${open}\n      <show>0</show>`);
    }
    // Hidden in the full score, but this voice is the instrument itself.
    const shown = part.replace(/\n?[ \t]*<show>0<\/show>/, "");
    return mapPartStaves(shown, (staff, index) => {
      if (!keep) {
        // A second, empty drum staff the score hides is better left hidden.
        return instrument.staves[index]?.notes ? showStaff(staff) : staff;
      }
      const action = keep.get(index);
      if (action === "show") {
        return showStaff(staff);
      }
      if (action === "convert") {
        return convertStaff(showStaff(staff), target, instrument.strings);
      }
      return hideStaff(staff);
    });
  });
  if (!converted.length) {
    return soloed;
  }
  // Clefs live in the music, not in the staff definition: a converted staff
  // gets the clef of its new kind -- TAB, or the octave clef guitars and
  // basses are written in.
  const clef = target === "tablature" ? "TAB" : /bass/i.test(instrument.name) ? "F8_vb" : "G8_vb";
  const musicStart = soloed.lastIndexOf("</Part>");
  const music = soloed.slice(musicStart).replace(/<Staff id="(\d+)">[\s\S]*?(?=<Staff id="|<\/Score>)/g, (staff, number: string) =>
    converted.includes(Number(number))
      ? staff.replace(/<(concertClefType|transposingClefType)>([^<]*)<\/\1>/g, (tag, name: string, type: string) =>
        target === "tablature" || /^TAB/.test(type) ? `<${name}>${clef}</${name}>` : tag)
      : staff);
  return soloed.slice(0, musicStart) + music;
}

/**
 * Per staff of the instrument (by position): show it, convert it, or hide it.
 * A staff of the wanted kind that has notes is shown as it is; otherwise the
 * staff with the notes is converted (MuseScore works out frets from pitches and
 * pitches from frets). Everything else -- the other kind, empty staves -- hides.
 */
function stavesFor(instrument: ScoreInstrument, wanted: StaffKind): Map<number, "show" | "convert" | "hide"> {
  const actions = new Map<number, "show" | "convert" | "hide">();
  const ready = instrument.staves.filter((staff) => staff.kind === wanted && staff.notes > 0);
  if (ready.length) {
    instrument.staves.forEach((staff, index) => actions.set(index, ready.includes(staff) ? "show" : "hide"));
    return actions;
  }
  const withNotes = instrument.staves.filter((staff) => staff.kind !== "percussion" && staff.notes > 0);
  const source = withNotes.length ? withNotes : instrument.staves.filter((staff) => staff.kind !== "percussion").slice(0, 1);
  instrument.staves.forEach((staff, index) => actions.set(index, source.includes(staff)
    ? staff.kind === wanted ? "show" : "convert"
    : "hide"));
  return actions;
}

function convertStaff(staff: string, kind: StaffKind, strings: number): string {
  const staffType = kind === "tablature"
    ? `<StaffType group="tablature">\n          <name>tab${strings}StrCommon</name>\n          <lines>${strings}</lines>\n          </StaffType>`
    : "<StaffType group=\"pitched\">\n          <name>stdNormal</name>\n          </StaffType>";
  return withStaffType(staff, staffType);
}

/** Multimeasure rests would fold measures together that the cursor counts one by one. */
export function withoutMultimeasureRests(text: string): string {
  return text.replace(/<createMultiMeasureRests>1<\/createMultiMeasureRests>/g, "<createMultiMeasureRests>0</createMultiMeasureRests>");
}

function decodeXml(value: string): string {
  return value
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", "\"")
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}

/**
 * The `-j` conversion job: SVG pages, measure and segment positions for every
 * voice. MuseScore numbers the SVG pages itself (`score-1.svg`, `score-2.svg`, …).
 */
export function buildExportJob(stems: string[]): ExportJobEntry[] {
  return stems.map((stem) => ({ in: `${stem}.mscz`, out: [`${stem}.svg`, `${stem}.mpos`, `${stem}.spos`] }));
}

/** One conversion of a MuseScore `-j` job. */
export interface ExportJobEntry {
  in: string;
  out: string[];
}

/**
 * The conversions whose files are not all there, and there to their last line:
 * MuseScore writes the outputs one after the other, so a run that was killed
 * can leave a file cut off. What there is of an unfinished conversion is
 * removed, so that the next run starts it afresh.
 */
async function unfinishedConversions(work: string, entries: ExportJobEntry[]): Promise<ExportJobEntry[]> {
  const files = await readdir(work);
  const unfinished: ExportJobEntry[] = [];
  for (const entry of entries) {
    const written: string[] = [];
    let finished = true;
    for (const output of entry.out) {
      const outputs = output.endsWith(".svg")
        ? files.filter((file) => file === output || svgPageNumber(file, output.slice(0, -".svg".length)) !== undefined)
        : files.filter((file) => file === output);
      written.push(...outputs);
      finished &&= outputs.length > 0;
    }
    for (const file of written) {
      finished &&= /<\/(?:svg|score)>\s*$/.test(await readFile(join(work, file), "utf8"));
    }
    if (!finished) {
      unfinished.push(entry);
      await Promise.all(written.map((file) => rm(join(work, file), { force: true })));
    }
  }
  return unfinished;
}

/** The page number in `<stem>-<n>.svg`; undefined for any other file. */
function svgPageNumber(file: string, stem: string): number | undefined {
  const page = file.startsWith(`${stem}-`) ? /^(\d+)\.svg$/.exec(file.slice(stem.length + 1))?.[1] : undefined;
  return Number(page) > 0 ? Number(page) : undefined;
}

function incompleteExport(missing: VoicePlan[], run: MuseScoreRunResult): Error {
  const names = missing.map((voice) => (voice.notation ? `${voice.name} (${voice.notation})` : voice.name));
  return new Error(`MuseScore did not export every instrument (${describeRun(run)}). Missing: ${names.join(", ")}`);
}

function describeRun(run: MuseScoreRunResult): string {
  const reason = lastLine(run.stderr);
  return `${run.code === null ? "stopped before it was done" : `exit ${run.code}`}${reason ? `: ${reason}` : ""}`;
}

export interface MuseScoreRunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

export type MuseScoreRunner = (
  executable: string,
  args: string[],
  options: { cwd: string; timeoutMs: number }
) => Promise<MuseScoreRunResult>;

export const runMuseScore: MuseScoreRunner = (executable, args, options) => new Promise((resolvePromise) => {
  const child = spawn(executable, args, { cwd: options.cwd, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  const timer = setTimeout(() => child.kill(), options.timeoutMs);
  child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
  child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
  child.on("error", (error) => {
    clearTimeout(timer);
    resolvePromise({ code: -1, stdout: "", stderr: error.message });
  });
  child.on("close", (code) => {
    clearTimeout(timer);
    resolvePromise({
      code,
      stdout: Buffer.concat(stdout).toString("utf8"),
      stderr: Buffer.concat(stderr).toString("utf8")
    });
  });
});

/** Finds MuseScore's command-line capable executable on Windows. */
export async function findMuseScoreExecutable(env: NodeJS.ProcessEnv = process.env): Promise<string | undefined> {
  const configured = env.BANDCUE_MUSESCORE_EXE?.trim();
  if (configured) {
    return existsSync(configured) ? configured : undefined;
  }
  const roots = [env.ProgramFiles, env["ProgramFiles(x86)"], env.LOCALAPPDATA && join(env.LOCALAPPDATA, "Programs")]
    .filter((root): root is string => Boolean(root));
  for (const root of roots) {
    for (const folder of ["MuseScore 4", "MuseScore Studio 4", "MuseScore Studio"]) {
      for (const exe of ["MuseScore4.exe", "MuseScoreStudio.exe"]) {
        const candidate = join(root, folder, "bin", exe);
        if (existsSync(candidate)) {
          return candidate;
        }
      }
    }
  }
  // The registry's App Paths entry covers installs in unusual places.
  for (const exe of ["MuseScore4.exe", "MuseScoreStudio.exe"]) {
    for (const hive of ["HKCU", "HKLM"]) {
      const query = await runMuseScore("reg.exe", [
        "query", `${hive}\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${exe}`, "/ve"
      ], { cwd: tmpdir(), timeoutMs: 5_000 });
      const path = /REG_SZ\s+(.+\.exe)/i.exec(query.stdout)?.[1]?.trim().replace(/^"|"$/g, "");
      if (path && existsSync(path)) {
        return path;
      }
    }
  }
  return undefined;
}

export interface ScoreExportSource {
  absolutePath: string;
  relativePath: string;
  title: string;
  /**
   * Export even if MuseScore calls the score corrupted (`-f`), as its GUI
   * would after "open anyway". For converted Guitar Pro imports: MuseScore's
   * importer can leave a measure it then refuses to load ("Incomplete
   * measure"), although it plays it fine.
   */
  force?: boolean;
}

export interface ExportedScore {
  scoreId: string;
  /** Directory holding manifest.json and every file it lists. */
  dir: string;
  manifest: ScoreManifest;
  /** Every file to upload, manifest.json last. */
  files: string[];
}

export interface ScoreExportOptions {
  cacheDir: string;
  executable: string;
  run?: MuseScoreRunner;
  now?: () => number;
}

/** Lists the files of an export, manifest last: its arrival marks the upload complete. */
export function exportFiles(manifest: ScoreManifest): string[] {
  return [
    ...manifest.parts.flatMap((part) => [...part.pages, part.timing, ...(part.legend ? [part.legend.file] : [])]),
    "manifest.json"
  ];
}

/** Reads a previous export of this exact score from the cache, if there is one. */
export async function readCachedExport(cacheDir: string, scoreId: string): Promise<ExportedScore | undefined> {
  const dir = join(cacheDir, scoreId);
  try {
    const manifest = JSON.parse(await readFile(join(dir, "manifest.json"), "utf8")) as ScoreManifest;
    if (manifest.scoreId !== scoreId || !Array.isArray(manifest.parts)) {
      return undefined;
    }
    return { scoreId, dir, manifest, files: exportFiles(manifest) };
  } catch {
    return undefined;
  }
}

let cachedMuseScoreVersion: string | undefined;

export async function exportScore(source: ScoreExportSource, options: ScoreExportOptions): Promise<ExportedScore> {
  const run = options.run ?? runMuseScore;
  const content = await readFile(source.absolutePath);
  const scoreId = scoreIdFor(content, source.force);
  const cached = await readCachedExport(options.cacheDir, scoreId);
  if (cached) {
    return cached;
  }

  const work = await mkdtemp(join(tmpdir(), "bandcue-export-"));
  try {
    const layout = forcePageLayout(content) ?? content;
    const paged = source.force ? prepareImport(layout) : prepareOwnScore(layout);
    const scoreEntry = readZipEntries(paged).find((entry) => isScoreFile(entry.name));
    if (!scoreEntry) {
      throw new Error("No score inside the .mscz.");
    }
    const scoreXml = entryContent(scoreEntry).toString("utf8");
    const voices = planVoices(readScoreInstruments(scoreXml));
    const marks = readScoreMarks(scoreXml);
    for (const voice of voices) {
      const copy = rewriteZipText(paged, (name) => isScoreFile(name) || name === "score_style.mss",
        (text) => withoutMultimeasureRests(voice.stem === "score" ? text : voice.transform(text)));
      await writeFile(join(work, `${voice.stem}.mscz`), copy ?? paged);
    }
    // A drum key per kit, engraved as a score of its own.
    const legends = new Map<string, string>();
    for (const voice of voices) {
      const legendXml = voice.drums &&
        buildDrumLegend(voice.transform(scoreXml), voice.drums.partId, voice.drums.staffNumbers, voice.drums.staffIndex);
      const copy = legendXml && rewriteZipText(paged, (name) => isScoreFile(name) || name === "score_style.mss",
        (text) => (/<Score>/.test(text) ? legendXml : drumLegendStyle(text)));
      if (copy) {
        legends.set(voice.stem, legendStem(voice.stem));
        await writeFile(join(work, `${legendStem(voice.stem)}.mscz`), copy);
      }
    }

    const job = [
      ...buildExportJob(voices.map((voice) => voice.stem)),
      ...[...legends.values()].map((stem) => ({ in: `${stem}.mscz`, out: [`${stem}.svg`] }))
    ];
    let jobRun: MuseScoreRunResult = { code: null, stdout: "", stderr: "" };
    /** Runs the given conversions and returns those MuseScore left undone. */
    const convert = async (entries: ExportJobEntry[], force: boolean): Promise<ExportJobEntry[]> => {
      await writeFile(join(work, "job.json"), JSON.stringify(entries));
      jobRun = await run(options.executable, [...(force ? ["-f"] : []), "-j", "job.json"], {
        cwd: work,
        timeoutMs: Math.max(MUSESCORE_RUN_TIMEOUT_MS, entries.length * MUSESCORE_CONVERSION_TIMEOUT_MS)
      });
      return unfinishedConversions(work, entries);
    };
    const missesScore = (entries: ExportJobEntry[]) => entries.some((entry) => entry.in === "score.mscz");

    // A run that crashed or ran out of time leaves the rest of its job undone;
    // one more run does only that rest, so a song with many instruments on a
    // slow computer still gets there. It runs with -f: MuseScore refuses a
    // score it calls corrupted ("Incomplete measure", often left over from a
    // Guitar Pro import), though its GUI opens the same file after a warning.
    // -f exports it the way the GUI shows it.
    let missing = await convert(job, Boolean(source.force));
    const refused = missesScore(missing);
    if (missing.length) {
      missing = await convert(missing, true);
    }
    if (refused && missing.length && !missesScore(missing)) {
      // Refused at first, so that was the first run to get anything done.
      missing = await convert(missing, true);
    }
    if (missesScore(missing)) {
      throw new Error(`MuseScore did not export the score (${describeRun(jobRun)})`);
    }
    // Never publish or cache an export without one of its instruments: nobody
    // would see that it is incomplete, and it would stay that way. A drum key
    // is only an aid; without it the part is still worth reading.
    const missingVoices = voices.filter((voice) => missing.some((entry) => entry.in === `${voice.stem}.mscz`));
    if (missingVoices.length) {
      throw incompleteExport(missingVoices, jobRun);
    }

    if (cachedMuseScoreVersion === undefined) {
      const versionRun = await run(options.executable, ["--version"], { cwd: work, timeoutMs: 30_000 });
      cachedMuseScoreVersion = lastLine(versionRun.stdout) || "";
    }

    const staging = join(options.cacheDir, `${scoreId}.partial`);
    await rm(staging, { recursive: true, force: true });
    await mkdir(staging, { recursive: true });
    const workFiles = await readdir(work);
    const manifestParts: ScoreManifestPart[] = [];
    for (const voice of voices) {
      const part = await collectVoice(work, workFiles, staging, voice.stem, voice.name, marks);
      if (!part) {
        await rm(staging, { recursive: true, force: true });
        throw incompleteExport([voice], jobRun);
      }
      const legendSource = legends.get(voice.stem);
      const legend = legendSource ? await collectLegend(work, workFiles, staging, legendSource) : undefined;
      manifestParts.push({ ...part, instrument: voice.instrument, notation: voice.notation, ...(legend ? { legend } : {}) });
    }

    const manifest: ScoreManifest = {
      version: 1,
      scoreId,
      title: source.title,
      relativePath: source.relativePath,
      museScoreVersion: cachedMuseScoreVersion || undefined,
      exportedAt: (options.now ?? Date.now)(),
      parts: manifestParts
    };
    await writeFile(join(staging, "manifest.json"), JSON.stringify(manifest));
    const dir = join(options.cacheDir, scoreId);
    await rm(dir, { recursive: true, force: true });
    await rename(staging, dir);
    return { scoreId, dir, manifest, files: exportFiles(manifest) };
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * A converted Guitar Pro import, made to read like Songsterr: its drum kits get
 * back the drums MuseScore's import flattened (rimshots, half-open hi-hats,
 * chokes -- see restoreDrumArticulations), one voice in the few bars that have
 * two, and every stem down (see drumStemsDown).
 */
function prepareImport(mscz: Buffer): Buffer {
  return rewriteZipText(mscz, isScoreFile, (xml) => {
    const staves = drumStaves(xml);
    return drumStemsDown(mergeDrumVoices(restoreDrumArticulations(xml, staves), staves).xml, staves);
  }) ?? mscz;
}

/**
 * The band's own MuseScore file, exported as it is written except for its drums:
 * they are read in one voice without the small rests a second voice (or a short
 * hit) brings along, see mergeDrumVoices. A part that had two voices gets every
 * stem down, like an import's: its stems would point up and down at random.
 * Drums on a piano or tab staff follow in their own part's voice, see asDrums.
 */
function prepareOwnScore(mscz: Buffer): Buffer {
  return rewriteZipText(mscz, isScoreFile, (xml) => drumsInOneVoice(xml, drumStaves(xml))) ?? mscz;
}

export function drumsInOneVoice(xml: string, staffNumbers: number[]): string {
  const merged = mergeDrumVoices(xml, staffNumbers, { fillShortRests: true });
  return drumStemsDown(merged.xml, merged.mergedStaves);
}

function drumStaves(xml: string): number[] {
  return readScoreInstruments(xml)
    .flatMap((instrument) => instrument.staves)
    .filter((staff) => staff.kind === "percussion")
    .map((staff) => staff.number);
}

async function collectVoice(
  work: string,
  workFiles: string[],
  target: string,
  stem: string,
  name: string,
  marks: ScoreMarks
): Promise<ScoreManifestPart | undefined> {
  const pageFiles = workFiles
    .flatMap((file) => {
      const page = svgPageNumber(file, stem);
      return page === undefined ? [] : [{ file, page }];
    })
    .sort((left, right) => left.page - right.page);
  if (!pageFiles.length || !workFiles.includes(`${stem}.mpos`)) {
    return undefined;
  }

  const pages: string[] = [];
  const sizes: ScoreTiming["pages"] = [];
  for (const { file, page } of pageFiles) {
    const svg = await readFile(join(work, file), "utf8");
    const size = parseSvgPageSize(svg.slice(0, 2000));
    if (!size) {
      return undefined;
    }
    const published = `${stem}-${page}.svg`;
    await writeFile(join(target, published), svg);
    pages.push(published);
    sizes.push({ ...size, ...svgContentBounds(svg, size) });
  }

  const mpos = parsePositionsXml(await readFile(join(work, `${stem}.mpos`), "utf8"));
  const spos = workFiles.includes(`${stem}.spos`)
    ? parsePositionsXml(await readFile(join(work, `${stem}.spos`), "utf8"))
    : undefined;
  const timing = buildScoreTiming(mpos, spos, sizes, marks);
  const timingFile = `${stem}.timing.json`;
  await writeFile(join(target, timingFile), JSON.stringify(timing));

  return {
    id: stem,
    name,
    pages,
    timing: timingFile,
    measureCount: timing.measures.length,
    durationMs: timing.durationMs
  };
}

function legendStem(stem: string): string {
  return `key-${stem}`;
}

/** The drum key, cropped to its staff and names; undefined when MuseScore made none. */
async function collectLegend(
  work: string,
  workFiles: string[],
  target: string,
  source: string
): Promise<NonNullable<ScoreManifestPart["legend"]> | undefined> {
  const file = workFiles.find((name) => name === `${source}-1.svg` || name === `${source}.svg`);
  if (!file) {
    return undefined;
  }
  const cropped = cropDrumLegendSvg(await readFile(join(work, file), "utf8"));
  if (!cropped) {
    return undefined;
  }
  const published = `${source.slice("key-".length)}-key.svg`;
  await writeFile(join(target, published), cropped.svg);
  return { file: published, width: cropped.width, height: cropped.height };
}

/**
 * Every element MuseScore drew on a page (path or polyline, but not the white
 * page behind them, class ""), with its points in page coordinates. Most
 * elements carry absolute coordinates, but some glyphs (flags, custom note
 * heads) are drawn around the origin and placed with a `transform="matrix(…)"`,
 * which is applied here.
 */
function* drawnSvgElements(svg: string): Generator<{ kind: string; xs: number[]; ys: number[] }> {
  for (const match of svg.matchAll(/<(?:path|polyline)\s+class="([^"]+)"([^>]*?)\s(?:d|points)="([^"]+)"/g)) {
    const numbers = (match[3]!.match(/-?\d+(?:\.\d+)?(?:e-?\d+)?/gi) ?? []).map(Number);
    const matrix = /\btransform="matrix\(([^)]*)\)"/.exec(match[2]!)?.[1]?.split(/[\s,]+/).map(Number);
    const [a, b, c, d, e, f] = matrix?.length === 6 && matrix.every(Number.isFinite) ? matrix : [1, 0, 0, 1, 0, 0];
    const xs: number[] = [];
    const ys: number[] = [];
    for (let index = 0; index + 1 < numbers.length; index += 2) {
      const [x, y] = [numbers[index]!, numbers[index + 1]!];
      xs.push(a! * x + c! * y + e!);
      ys.push(b! * x + d! * y + f!);
    }
    if (xs.length) {
      yield { kind: match[1]!, xs, ys };
    }
  }
}

/** Blank paper kept above and below a page's music in scroll mode, SVG units (~3 mm). */
const CONTENT_BAND_PAD = 150;

/**
 * The band of a page scroll mode shows: from the topmost to the bottommost
 * point of everything MuseScore drew, plus a little paper, but never the white
 * page behind it or the running header and footer (page number, title,
 * copyright: plain "Text" lying in the page's outer margin). Scroll mode stacks
 * these bands, so the pages run on into each other without their margins.
 */
export function svgContentBounds(
  svg: string,
  page: { width: number; height: number }
): { top: number; bottom: number } | undefined {
  const edge = page.height * 0.08;
  let top = Infinity;
  let bottom = -Infinity;
  let header = 0;
  let footer = page.height;
  for (const element of drawnSvgElements(svg)) {
    const low = Math.min(...element.ys);
    const high = Math.max(...element.ys);
    if (element.kind === "Text" && high < edge) {
      header = Math.max(header, high);
    } else if (element.kind === "Text" && low > page.height - edge) {
      footer = Math.min(footer, low);
    } else {
      top = Math.min(top, low);
      bottom = Math.max(bottom, high);
    }
  }
  if (!Number.isFinite(top) || bottom <= top) {
    return undefined;
  }
  // The paper around the music stops short of the header and footer.
  const above = Math.max(0, Math.min(CONTENT_BAND_PAD, top - header - 1));
  const below = Math.max(0, Math.min(CONTENT_BAND_PAD, footer - bottom - 1));
  return {
    top: round1(Math.max(0, top - above)),
    bottom: round1(Math.min(page.height, bottom + below))
  };
}

/**
 * Cuts a page down to the drum key on it: the box around everything MuseScore
 * drew (see drawnSvgElements), plus a margin.
 */
export function cropDrumLegendSvg(svg: string): { svg: string; width: number; height: number } | undefined {
  const page = parseSvgPageSize(svg.slice(0, 2000));
  const widthMm = Number(/<svg\b[^>]*\bwidth="([\d.]+)mm"/.exec(svg)?.[1]);
  const xs: number[] = [];
  const ys: number[] = [];
  for (const element of drawnSvgElements(svg)) {
    xs.push(...element.xs);
    ys.push(...element.ys);
  }
  if (!page || !xs.length) {
    return undefined;
  }
  const margin = 60;
  const x = Math.max(0, Math.min(...xs) - margin);
  const y = Math.max(0, Math.min(...ys) - margin);
  const width = round1(Math.min(page.width, Math.max(...xs) + margin) - x);
  const height = round1(Math.min(page.height, Math.max(...ys) + margin) - y);
  const unitsToMm = Number.isFinite(widthMm) && widthMm > 0 ? widthMm / page.width : 210 / page.width;
  const cropped = svg.replace(/<svg\b[^>]*>/, (open) => open
    .replace(/\bwidth="[^"]*"/, `width="${round1(width * unitsToMm)}mm"`)
    .replace(/\bheight="[^"]*"/, `height="${round1(height * unitsToMm)}mm"`)
    .replace(/\bviewBox="[^"]*"/, `viewBox="${round1(x)} ${round1(y)} ${width} ${height}"`));
  return { svg: cropped, width, height };
}

function isScoreFile(name: string): boolean {
  return /\.mscx$/i.test(name) && !name.includes("/");
}

function lastLine(text: string): string {
  return text.trim().split(/\r?\n/).pop()?.trim().slice(0, 200) ?? "";
}

export interface ScoreExportJob {
  songId: string;
  source: ScoreExportSource;
  /** Set when the score is a converted Songsterr import. */
  importKey?: string;
  importId?: string;
}

interface TrackedScore {
  source: ScoreExportSource;
  fileStamp: string;
  state: ScoreExportReport["status"];
  scoreId?: string;
  detail?: string;
  exported?: ExportedScore;
  verifiedAt?: number;
  failedAt?: number;
}

export interface ScoreExportQueueOptions {
  exportScore: (source: ScoreExportSource) => Promise<ExportedScore>;
  /** Uploads (or confirms) the export on the coordinator. */
  publish: (exported: ExportedScore) => Promise<void>;
  /** Exports wait while this says so, e.g. during playback. */
  isPaused?: () => boolean;
  onChange?: () => void;
  now?: () => number;
  log?: (message: string) => void;
  /** How long a published export is trusted before it is checked again. */
  reverifyMs?: number;
  /** How long a failed export waits before it is retried. */
  retryMs?: number;
}

/**
 * Keeps the coordinator supplied with the exports of tonight's songs. Jobs run
 * one at a time, the current song first; a score whose file changed is exported
 * again, and a published export is re-confirmed now and then in case the
 * coordinator restarted with an empty store.
 */
export class ScoreExportQueue {
  private readonly tracked = new Map<string, TrackedScore>();
  private songs: ScoreExportJob[] = [];
  private priorityPath?: string;
  private running = false;

  constructor(private readonly options: ScoreExportQueueOptions) {}

  /** Replaces the wanted songs; `priorityPath` is the current song's score. */
  sync(songs: ScoreExportJob[], priorityPath?: string): void {
    this.songs = songs;
    this.priorityPath = priorityPath;
    void this.pump();
  }

  /** Forgets every publish confirmation, e.g. after connecting to a coordinator. */
  invalidatePublished(): void {
    for (const item of this.tracked.values()) {
      if (item.state === "ready") {
        item.verifiedAt = undefined;
      }
    }
    void this.pump();
  }

  reports(): ScoreExportReport[] {
    return this.songs.map(({ songId, source, importKey, importId }) => {
      const item = this.tracked.get(source.absolutePath);
      return {
        songId,
        relativePath: source.relativePath,
        status: item?.state ?? "queued",
        scoreId: item?.state === "ready" ? item.scoreId : undefined,
        detail: item?.detail,
        ...(importKey ? { importKey, importId } : {}),
        exporterVersion: SCORE_EXPORTER_VERSION
      };
    });
  }

  private async pump(): Promise<void> {
    if (this.running) {
      return;
    }
    this.running = true;
    try {
      for (;;) {
        if (this.options.isPaused?.()) {
          return;
        }
        const next = await this.nextJob();
        if (!next) {
          return;
        }
        await this.process(next.item, next.fileStamp);
      }
    } catch (error) {
      // An export must never take the helper (and with it playback) down.
      this.options.log?.(`Score view export queue stopped: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.running = false;
    }
  }

  /** Lets a paused queue continue (call when the pause condition ends). */
  resume(): void {
    void this.pump();
  }

  private async nextJob(): Promise<{ item: TrackedScore; fileStamp: string } | undefined> {
    const now = (this.options.now ?? Date.now)();
    const reverifyMs = this.options.reverifyMs ?? 60_000;
    const retryMs = this.options.retryMs ?? 120_000;
    const ordered = [...this.songs].sort((left, right) =>
      Number(right.source.relativePath === this.priorityPath) - Number(left.source.relativePath === this.priorityPath));
    for (const { source } of ordered) {
      const fileStamp = await stampFor(source.absolutePath);
      let item = this.tracked.get(source.absolutePath);
      if (!item || item.fileStamp !== fileStamp) {
        item = { source, fileStamp, state: "queued" };
        this.tracked.set(source.absolutePath, item);
        this.options.onChange?.();
      }
      item.source = source;
      if (item.state === "queued" ||
          (item.state === "ready" && (item.verifiedAt === undefined || now - item.verifiedAt > reverifyMs)) ||
          (item.state === "failed" && now - (item.failedAt ?? 0) > retryMs)) {
        return { item, fileStamp };
      }
    }
    return undefined;
  }

  private async process(item: TrackedScore, fileStamp: string): Promise<void> {
    const log = this.options.log ?? (() => undefined);
    const wasReady = item.state === "ready" && item.exported;
    try {
      if (!wasReady) {
        item.state = "exporting";
        item.detail = undefined;
        this.options.onChange?.();
        const started = Date.now();
        item.exported = await this.options.exportScore(item.source);
        item.scoreId = item.exported.scoreId;
        log(`Exported score view for ${item.source.relativePath} in ${Date.now() - started} ms (${item.exported.manifest.parts.length} voice${item.exported.manifest.parts.length === 1 ? "" : "s"}).`);
      }
      await this.options.publish(item.exported!);
      if (item.fileStamp !== fileStamp) {
        return;
      }
      item.state = "ready";
      item.detail = undefined;
      item.verifiedAt = (this.options.now ?? Date.now)();
    } catch (error) {
      item.state = "failed";
      item.failedAt = (this.options.now ?? Date.now)();
      item.detail = trimDetail(error instanceof Error ? error.message : String(error));
      log(`Score view export failed for ${item.source.relativePath}: ${item.detail}`);
    }
    this.options.onChange?.();
  }
}

async function stampFor(path: string): Promise<string> {
  try {
    const stats = await stat(path);
    return `${stats.size}:${Math.round(stats.mtimeMs)}`;
  } catch {
    return "missing";
  }
}

function trimDetail(value: string): string {
  return value.replace(/\s+/g, " ").trim().slice(0, 300);
}
