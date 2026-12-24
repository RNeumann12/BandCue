// Drum parts written in two voices (hands stems up, feet stems down), put into
// one voice the way Songsterr draws drums. Each voice has to fill its bar on its
// own, so a kick on beat 1 brings an eighth rest and a quarter rest along while
// the hi-hat plays on above it: small rests that tell the drummer nothing. In
// one voice a rest is left only where nobody plays.
//
// Only the exported copy is changed, never the band's file. A bar this does not
// fully understand (a tremolo between two notes, a tuplet against notes that do
// not fall on it, ...) is left as it was written.

/** Ticks of a whole note: divides evenly by 128ths and by 3, 5, 7 and 9 (tuplets). */
const WHOLE = 40320;
const QUARTER = WHOLE / 4;

const VALUES: { type: string; ticks: number }[] =
  ["whole", "half", "quarter", "eighth", "16th", "32nd", "64th", "128th"].map((type, power) => ({ type, ticks: WHOLE / 2 ** power }));

/** Belongs to the bar, not to a voice's rhythm; the first voice's copy is the one that counts. */
const BAR_TAGS = new Set(["TimeSig", "KeySig", "Clef", "BarLine"]);
/** Written anew, or kept only from the first voice's chord, when chords are merged. */
const OWN_CHORD_TAGS = new Set(["durationType", "dots", "duration", "Hook", "Stem"]);
const FIRST_CHORD_TAGS = new Set(["eid", "StemDirection", "BeamMode"]);
const GRACE = /<(?:acciaccatura|appoggiatura|grace4|grace16|grace32|grace8after|grace16after|grace32after)\s*\/>/;

export interface MergedDrums {
  xml: string;
  /** Staves that had bars in more than one voice, and now have one. */
  mergedStaves: number[];
}

/**
 * Puts every bar of the given drum staves (global staff numbers, as `<Staff id>`
 * counts them) into one voice.
 *
 * With `fillShortRests`, bars that already are in one voice lose their needless
 * rests too: a drum hit has no length, so "16th note, 16th rest" within a beat
 * reads better as an eighth note.
 */
export function mergeDrumVoices(xml: string, staffNumbers: number[], options: { fillShortRests?: boolean } = {}): MergedDrums {
  const lastPart = xml.lastIndexOf("</Part>");
  if (!staffNumbers.length || lastPart < 0) {
    return { xml, mergedStaves: [] };
  }
  const musicStart = lastPart + "</Part>".length;
  const mergedStaves: number[] = [];
  const music = xml.slice(musicStart).replace(/<Staff id="(\d+)">[\s\S]*?(?=<Staff id="|<\/Score>)/g, (staff, id: string) => {
    const number = Number(id);
    if (!staffNumbers.includes(number)) {
      return staff;
    }
    const result = mergeStaff(staff, options.fillShortRests ?? false);
    if (result.merged) {
      mergedStaves.push(number);
    }
    return result.staff;
  });
  return { xml: xml.slice(0, musicStart) + music, mergedStaves };
}

interface Meter {
  n: number;
  d: number;
}

function mergeStaff(staff: string, fillShortRests: boolean): { staff: string; merged: boolean } {
  let meter: Meter = { n: 4, d: 4 };
  let merged = false;
  const rewritten = staff.replace(/<Measure\b[^>]*>[\s\S]*?<\/Measure>/g, (measure) => {
    const sig = /<TimeSig>[\s\S]*?<sigN>(\d+)<\/sigN>[\s\S]*?<sigD>(\d+)<\/sigD>/.exec(measure);
    if (sig) {
      meter = { n: Number(sig[1]), d: Number(sig[2]) };
    }
    const voices = [...measure.matchAll(/<voice>([\s\S]*?)<\/voice>/g)].map((match) => childElements(match[1]!));
    if (!voices.length || (voices.length === 1 && !fillShortRests)) {
      return measure;
    }
    const elements = mergeVoices(voices, meter);
    if (!elements || (voices.length === 1 && countRests(elements) >= countRests(voices[0]!))) {
      return measure;
    }
    merged ||= voices.length > 1;
    let first = true;
    return measure.replace(/\s*<voice>[\s\S]*?<\/voice>/g, () => {
      if (!first) {
        return "";
      }
      first = false;
      return `\n        <voice>\n          ${elements.join("\n          ")}\n          </voice>`;
    });
  });
  return { staff: rewritten, merged };
}

function countRests(elements: string[]): number {
  return elements.filter((element) => tagName(element) === "Rest").length;
}

/** A chord with the time it takes, and the grace notes before it. */
interface Hit {
  start: number;
  end: number;
  chord: string;
  graces: string[];
}

interface Silence {
  start: number;
  end: number;
  hidden: boolean;
}

/** A tuplet is kept as it is written; other voices' notes can only join its own. */
interface TupletSpan {
  start: number;
  end: number;
  open: string;
  close: string;
  /** Its chords and rests, as written. */
  items: { start: number; end: number; xml: string }[];
}

interface Voice {
  hits: Hit[];
  silences: Silence[];
  tuplets: TupletSpan[];
  /** Everything that takes no time (dynamics, texts, signatures), where it stands. */
  marks: { at: number; xml: string }[];
  end: number;
}

/** One bar's voices as one, or undefined when the bar has something this cannot merge. */
export function mergeVoices(voiceElements: string[][], meter: Meter): string[] | undefined {
  const voices: Voice[] = [];
  for (const elements of voiceElements) {
    const voice = readVoice(elements);
    if (!voice) {
      return undefined;
    }
    voices.push(voice);
  }
  const barEnd = Math.max(...voices.map((voice) => voice.end));
  const hits = voices.flatMap((voice) => voice.hits);
  const silences = voices.flatMap((voice) => voice.silences);
  const tuplets = distinctTuplets(voices.flatMap((voice) => voice.tuplets));
  if (!tuplets) {
    return undefined;
  }

  const out = new BarWriter(collectMarks(voices));
  const writeSilence = (start: number, end: number): boolean => {
    const over = (other: { start: number; end: number }) => other.start < end && other.end > start;
    const hidden = !hits.some(over) && !silences.some((silence) => over(silence) && !silence.hidden);
    const rests = restsBetween(start, end, meter, barEnd);
    rests?.forEach((rest) => out.write(rest.ticks, hidden ? rest.xml.replace("<Rest>", "<Rest><visible>0</visible>") : rest.xml));
    return rests !== undefined;
  };

  const spanAt = (tick: number) => tuplets.find((span) => tick >= span.start && tick < span.end);
  const free = groupByStart(hits.filter((hit) => !spanAt(hit.start)));
  const inside = groupByStart(hits.filter((hit) => spanAt(hit.start)));
  if (tuplets.some((span) => [...inside.keys()].some((tick) => spanAt(tick) === span && !span.items.some((item) => item.start === tick)))) {
    return undefined;
  }
  const boundaries = [...new Set([...free.keys(), ...tuplets.map((span) => span.start), barEnd])].sort((a, b) => a - b);

  if (boundaries[0]! > 0 && !writeSilence(0, boundaries[0]!)) {
    return undefined;
  }
  for (let index = 0; index + 1 < boundaries.length; index += 1) {
    const start = boundaries[index]!;
    const next = boundaries[index + 1]!;
    let end: number;
    const span = tuplets.find((tuplet) => tuplet.start === start);
    if (span) {
      out.write(0, span.open);
      for (const item of span.items) {
        const group = inside.get(item.start);
        if (group) {
          writeHit(out, group, item.end - item.start, writtenValue(item.xml));
        } else {
          out.write(item.end - item.start, item.xml);
        }
      }
      out.write(0, span.close);
      end = span.end;
    } else {
      const group = free.get(start)!;
      // A longer note of another voice still sounds here: no rest, as in the original.
      const written = Math.min(next, Math.max(...hits.filter((hit) => hit.start <= start).map((hit) => hit.end)));
      const value = noteValue(start, written, next, meter);
      if (!value) {
        return undefined;
      }
      writeHit(out, group, value.ticks, value);
      end = start + value.ticks;
    }
    if (end > next || (end < next && !writeSilence(end, next))) {
      return undefined;
    }
  }
  return out.finish(barEnd);
}

function readVoice(elements: string[]): Voice | undefined {
  const voice: Voice = { hits: [], silences: [], tuplets: [], marks: [], end: 0 };
  let position = 0;
  let graces: string[] = [];
  let tuplet: { span: TupletSpan; scale: number } | undefined;
  for (const element of elements) {
    const tag = tagName(element);
    if (tag === "Chord" && GRACE.test(element)) {
      graces.push(element);
    } else if (tag === "Chord" || tag === "Rest") {
      const ticks = ticksOf(element) * (tuplet?.scale ?? 1);
      if (!ticks || !Number.isInteger(ticks) || /<TremoloTwoChord>|<Tremolo>[\s\S]*?<subtype>c/.test(element)) {
        return undefined;
      }
      if (position < voice.end) {
        // Notes over notes in one voice: a damaged bar, shown as MuseScore shows it.
        return undefined;
      }
      const span = { start: position, end: position + ticks };
      if (tag === "Chord") {
        voice.hits.push({ ...span, chord: element, graces });
        graces = [];
      } else {
        voice.silences.push({ ...span, hidden: /<visible>0<\/visible>/.test(element) });
      }
      tuplet?.span.items.push({ ...span, xml: element });
      position += ticks;
    } else if (tag === "Tuplet") {
      const normal = Number(/<normalNotes>(\d+)<\/normalNotes>/.exec(element)?.[1]);
      const actual = Number(/<actualNotes>(\d+)<\/actualNotes>/.exec(element)?.[1]);
      if (tuplet || !normal || !actual) {
        return undefined;
      }
      tuplet = { span: { start: position, end: position, open: element, close: "", items: [] }, scale: normal / actual };
    } else if (tag === "endTuplet") {
      if (!tuplet) {
        return undefined;
      }
      voice.tuplets.push({ ...tuplet.span, end: position, close: element });
      tuplet = undefined;
    } else if (tag === "location") {
      const [, numerator, denominator] = /<fractions>(-?\d+)\/(\d+)<\/fractions>/.exec(element) ?? [];
      const ticks = (WHOLE * Number(numerator)) / Number(denominator);
      if (tuplet || !Number.isInteger(ticks) || /<measures>/.test(element) || position + ticks < 0) {
        return undefined;
      }
      position += ticks;
    } else if (/<durationType>/.test(element)) {
      // Something else that takes time, like a repeated-bar sign.
      return undefined;
    } else if (tag !== "Beam") {
      voice.marks.push({ at: position, xml: element });
    }
    voice.end = Math.max(voice.end, position);
  }
  return tuplet || graces.length ? undefined : voice;
}

/** Tuplets two voices play together count once; undefined when two only overlap. */
function distinctTuplets(tuplets: TupletSpan[]): TupletSpan[] | undefined {
  const distinct: TupletSpan[] = [];
  for (const span of [...tuplets].sort((a, b) => a.start - b.start)) {
    const last = distinct.at(-1);
    if (last && span.start < last.end) {
      if (span.start !== last.start || span.end !== last.end) {
        return undefined;
      }
      continue;
    }
    distinct.push(span);
  }
  return distinct;
}

function collectMarks(voices: Voice[]): { at: number; xml: string }[] {
  const marks = [...(voices[0]?.marks ?? [])];
  for (const voice of voices.slice(1)) {
    for (const mark of voice.marks) {
      const tag = tagName(mark.xml);
      if (!BAR_TAGS.has(tag) && !marks.some((other) => other.at === mark.at && tagName(other.xml) === tag)) {
        marks.push(mark);
      }
    }
  }
  return marks.sort((a, b) => a.at - b.at);
}

function groupByStart(hits: Hit[]): Map<number, Hit[]> {
  const groups = new Map<number, Hit[]>();
  for (const hit of hits) {
    groups.set(hit.start, [...(groups.get(hit.start) ?? []), hit]);
  }
  return groups;
}

interface NoteValue {
  type: string;
  dots: number;
}

/**
 * The note value of a hit written from `start` to `written`, when the next one
 * comes at `next`. A hit that stops inside a beat is written up to the next hit
 * or the end of that beat, so no short rest has to follow it.
 */
function noteValue(start: number, written: number, next: number, meter: Meter): (NoteValue & { ticks: number }) | undefined {
  const beat = isCompound(meter) ? (3 * WHOLE) / 8 : Math.min(QUARTER, WHOLE / meter.d);
  const upTo = (grid: number) => Math.min(next, Math.ceil(written / grid) * grid);
  const exact = (ticks: number, maxDots: number) => {
    for (let dots = 0; dots <= maxDots; dots += 1) {
      const value = VALUES.find(({ ticks: plain }) => plain * (2 - 1 / 2 ** dots) === ticks);
      if (value) {
        return { type: value.type, dots, ticks };
      }
    }
    return undefined;
  };
  return exact(upTo(beat) - start, 1) ?? (isCompound(meter) ? undefined : exact(upTo(beat / 2) - start, 1)) ??
    exact(written - start, 2) ??
    // No single value is that long: the longest that fits, and a rest after it.
    VALUES.map(({ type, ticks }) => ({ type, dots: 0, ticks })).find(({ ticks }) => ticks <= written - start);
}

function writeHit(out: BarWriter, group: Hit[], ticks: number, value: NoteValue): void {
  out.write(ticks, mergeChords(group.map((hit) => hit.chord), value), group.flatMap((hit) => hit.graces));
}

/** Several chords struck at once, as one chord with the given value. */
function mergeChords(chords: string[], value: NoteValue): string {
  const notes: { xml: string; pitch: number; chord: number }[] = [];
  const parentheses: { xml: string; notes: typeof notes }[] = [];
  const others: string[] = [];
  for (const [index, chord] of chords.entries()) {
    const children = childElements(inner(chord));
    const own = children.filter((child) => tagName(child) === "Note")
      .map((xml) => ({ xml, pitch: Number(/<pitch>(\d+)<\/pitch>/.exec(xml)?.[1]), chord: index }));
    // The same drum in both voices is one note. Pitch 0 is no drum but a lost one, see mscx-drum-staves.ts.
    const kept = own.map((note) => notes.find((other) => other.pitch === note.pitch && note.pitch > 0 && other.chord !== index) ?? (notes.push(note), note));
    for (const child of children) {
      const tag = tagName(child);
      if (tag === "Note" || OWN_CHORD_TAGS.has(tag) || (index > 0 && FIRST_CHORD_TAGS.has(tag))) {
        continue;
      }
      if (tag === "NoteParenGroup") {
        parentheses.push({ xml: child, notes: [...child.matchAll(/<NoteIdx>(\d+)<\/NoteIdx>/g)].flatMap((match) => kept[Number(match[1])] ?? []) });
        continue;
      }
      // Marks of every voice's chord, each kind once (a staccato, a roll, an accent).
      const kind = tag + (/<subtype>[^<]*<\/subtype>/.exec(child)?.[0] ?? "");
      if (index === 0 || !others.some((other) => tagName(other) + (/<subtype>[^<]*<\/subtype>/.exec(other)?.[0] ?? "") === kind)) {
        others.push(child);
      }
    }
  }
  // MuseScore keeps a chord's notes in order of pitch and counts them that way.
  notes.sort((a, b) => a.pitch - b.pitch);
  const groups = parentheses.filter((group) => group.notes.length).map((group) =>
    group.xml.replace(/<Notes>[\s\S]*?<\/Notes>/, `<Notes>${group.notes.map((note) => `<NoteIdx>${notes.indexOf(note)}</NoteIdx>`).join("")}</Notes>`));
  return `<Chord>${value.dots ? `<dots>${value.dots}</dots>` : ""}<durationType>${value.type}</durationType>` +
    `${[...others, ...notes.map((note) => note.xml), ...groups].join("")}</Chord>`;
}

/** Writes a bar's elements in order and puts the marks back where they stood. */
class BarWriter {
  private readonly elements: string[] = [];
  private position = 0;
  private nextMark = 0;

  constructor(private readonly marks: { at: number; xml: string }[]) {}

  write(ticks: number, xml: string, before: string[] = []): void {
    this.writeMarks(this.position);
    this.elements.push(...before, xml);
    this.position += ticks;
    // Marks that stood within this note's time, reached by stepping back to them.
    for (let mark = this.marks[this.nextMark]; mark && mark.at < this.position; mark = this.marks[this.nextMark]) {
      const back = this.position - mark.at;
      this.elements.push(step(-back), mark.xml, step(back));
      this.nextMark += 1;
    }
  }

  /** The bar, or undefined when its length does not add up. */
  finish(barEnd: number): string[] | undefined {
    this.writeMarks(this.position);
    return this.position === barEnd && this.nextMark === this.marks.length ? this.elements : undefined;
  }

  private writeMarks(at: number): void {
    for (let mark = this.marks[this.nextMark]; mark && mark.at <= at; mark = this.marks[this.nextMark]) {
      this.elements.push(mark.xml);
      this.nextMark += 1;
    }
  }
}

function step(ticks: number): string {
  return `<location><fractions>${reduced(ticks, WHOLE)}</fractions></location>`;
}

/**
 * The rests a chart would show from `start` to `end`: on their own grid, never
 * across a beat when shorter than one, by dotted beats in compound time.
 */
function restsBetween(start: number, end: number, meter: Meter, barEnd: number): { ticks: number; xml: string }[] | undefined {
  if (start === 0 && end === barEnd) {
    const unit = WHOLE / meter.d;
    const duration = barEnd % unit === 0 ? `${barEnd / unit}/${meter.d}` : reduced(barEnd, WHOLE);
    return [{ ticks: barEnd, xml: `<Rest><durationType>measure</durationType><duration>${duration}</duration></Rest>` }];
  }
  const compound = isCompound(meter);
  const beat = compound ? (3 * WHOLE) / 8 : WHOLE / meter.d;
  const candidates = VALUES.flatMap(({ type, ticks }) =>
    compound && ticks >= WHOLE / 4 ? [{ type, dots: 1, ticks: ticks * 1.5 }, { type, dots: 0, ticks }] : [{ type, dots: 0, ticks }]);
  const rests: { ticks: number; xml: string }[] = [];
  for (let position = start; position < end;) {
    const value = candidates.find(({ ticks, dots }) => position + ticks <= end && (ticks < beat
      ? dots === 0 && position % ticks === 0 && Math.floor(position / beat) === Math.floor((position + ticks - 1) / beat)
      : position % beat === 0 && ticks % beat === 0 && (compound || position % ticks === 0)));
    if (!value) {
      return undefined;
    }
    rests.push({
      ticks: value.ticks,
      xml: `<Rest>${value.dots ? `<dots>${value.dots}</dots>` : ""}<durationType>${value.type}</durationType></Rest>`
    });
    position += value.ticks;
  }
  return rests;
}

function isCompound(meter: Meter): boolean {
  return meter.d === 8 && meter.n % 3 === 0 && meter.n > 3;
}

function writtenValue(element: string): NoteValue {
  return {
    type: /<durationType>([^<]+)<\/durationType>/.exec(element)?.[1] ?? "",
    dots: Number(/<dots>(\d+)<\/dots>/.exec(element)?.[1] ?? 0)
  };
}

/** Length of a chord or rest, tuplets not applied; 0 when unknown. */
function ticksOf(element: string): number {
  const { type, dots } = writtenValue(element);
  if (type === "measure") {
    const [, numerator, denominator] = /<duration>(\d+)\/(\d+)<\/duration>/.exec(element) ?? [];
    return numerator && denominator ? (WHOLE * Number(numerator)) / Number(denominator) : 0;
  }
  const plain = VALUES.find((value) => value.type === type)?.ticks ?? 0;
  return plain * (2 - 1 / 2 ** dots);
}

function reduced(numerator: number, denominator: number): string {
  const divisor = gcd(Math.abs(numerator), denominator);
  return `${numerator / divisor}/${denominator / divisor}`;
}

function gcd(left: number, right: number): number {
  return right ? gcd(right, left % right) : left;
}

function tagName(element: string): string {
  return /^<([A-Za-z][\w-]*)/.exec(element)?.[1] ?? "";
}

function inner(element: string): string {
  const open = element.indexOf(">");
  const close = element.lastIndexOf("</");
  return open >= 0 && close > open ? element.slice(open + 1, close) : "";
}

/** The top-level elements of an XML fragment, as written. */
function childElements(fragment: string): string[] {
  const elements: string[] = [];
  let depth = 0;
  let start = 0;
  for (const match of fragment.matchAll(/<(\/?)[A-Za-z][\w-]*\b[^>]*?(\/?)>/g)) {
    const end = match.index + match[0].length;
    if (match[1]) {
      depth -= 1;
      if (depth === 0) {
        elements.push(fragment.slice(start, end));
      }
    } else if (match[2]) {
      if (depth === 0) {
        elements.push(match[0]);
      }
    } else {
      if (depth === 0) {
        start = match.index;
      }
      depth += 1;
    }
  }
  return elements;
}
