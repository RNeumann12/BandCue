import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  POSITION_UNITS_PER_SVG_UNIT,
  ScoreExportQueue,
  buildExportJob,
  buildScoreTiming,
  cropDrumLegendSvg,
  svgContentBounds,
  drumsInOneVoice,
  exportFiles,
  exportScore,
  parsePositionsXml,
  planVoices,
  readScoreInstruments,
  readScoreMarks,
  withoutMultimeasureRests,
  parseSvgPageSize,
  readCachedExport,
  scoreIdFor,
  type ExportJobEntry,
  type ExportedScore,
  type MuseScoreRunner,
  type ScoreExportSource
} from "./musescore-score-export.js";
import { buildDrumLegend } from "./mscx-drum-legend.js";
import { rewriteZipText } from "./mscz-page-layout.js";
import type { ScoreManifest, ScoreTiming } from "../shared/protocol.js";

// examples/score-view/timing-example.mscz: a pickup, a repeat of measures 2-3
// (indices), D.S. al Coda from measure 7 back to the segno at 4, To Coda at 5,
// and a tempo change from 120 to 60 BPM at measure 6. score.mpos/score.spos are
// MuseScore 4.7.5's own exports of it.
const EXAMPLES = join(import.meta.dirname, "../../examples/score-view");
const mpos = parsePositionsXml(readFileSync(join(EXAMPLES, "score.mpos"), "utf8"));
const spos = parsePositionsXml(readFileSync(join(EXAMPLES, "score.spos"), "utf8"));
const A4 = { width: 9924, height: 14028 };

describe("MuseScore position exports", () => {
  it("parses measure positions in playback order, repeats and jumps resolved", () => {
    expect(mpos.elements.size).toBe(10);
    expect(mpos.events.map((event) => event.elid)).toEqual([0, 1, 2, 3, 2, 3, 4, 5, 6, 7, 4, 5, 8, 9]);
    // Pickup: one beat at 120 BPM. Measure 6 onwards: 60 BPM, four seconds a bar.
    expect(mpos.events.slice(0, 3).map((event) => event.position)).toEqual([0, 500, 2500]);
    expect(mpos.events[9]!.position - mpos.events[8]!.position).toBe(4000);
  });

  it("uses coordinates twelve times the SVG's", () => {
    // The first measure starts where score-1.svg draws the staff lines:
    // points="1315.34,2114.17 9215.34,2114.17".
    const first = mpos.elements.get(0)!;
    expect(first.x / POSITION_UNITS_PER_SVG_UNIT).toBeCloseTo(1315.34, 1);
    expect(first.y / POSITION_UNITS_PER_SVG_UNIT).toBeCloseTo(2114.17, 1);
  });

  it("reads page sizes from the SVG viewBox", () => {
    const svg = readFileSync(join(EXAMPLES, "export/score-1.svg"), "utf8");
    expect(parseSvgPageSize(svg)).toEqual(A4);
    expect(parseSvgPageSize("<svg width=\"1\">")).toBeUndefined();
  });
});

describe("buildScoreTiming", () => {
  const timing = buildScoreTiming(mpos, spos, [A4]);

  it("lists every pass with its start and end, ending where the next begins", () => {
    expect(timing.events.map((event) => event.m)).toEqual([0, 1, 2, 3, 2, 3, 4, 5, 6, 7, 4, 5, 8, 9]);
    for (let index = 1; index < timing.events.length; index += 1) {
      expect(timing.events[index]!.t).toBe(timing.events[index - 1]!.e);
    }
    expect(timing.durationMs).toBe(timing.events.at(-1)!.e);
    expect(timing.measures).toHaveLength(10);
  });

  it("puts a cursor anchor on every note onset, at the note's time", () => {
    // Measure 1 at 120 BPM: four quarter notes, 500 ms apart.
    const measure1 = timing.events[1]!;
    expect(measure1.b.map(([time]) => time)).toEqual([500, 1000, 1500, 2000, 2500]);
    for (const event of timing.events) {
      const times = event.b.map(([time]) => time);
      expect(times[0]).toBe(event.t);
      expect(times.at(-1)).toBe(event.e);
      expect([...times].sort((left, right) => left - right)).toEqual(times);
      const box = timing.measures[event.m]!;
      for (const [, x] of event.b.slice(0, -1)) {
        expect(x).toBeGreaterThanOrEqual(box.x);
        expect(x).toBeLessThanOrEqual(box.x + box.w);
      }
    }
  });

  it("flows into the next measure on the same line, and runs to the bar line before a jump", () => {
    const firstPassOf3 = timing.events[3]!;
    const secondPassOf3 = timing.events[5]!;
    const box3 = timing.measures[3]!;
    // Before the repeat jumps back to 2, the cursor ends on 3's bar line ...
    expect(firstPassOf3.b.at(-1)![1]).toBeCloseTo(box3.x + box3.w, 1);
    // ... and the second time through it flows on to 4's first note.
    expect(secondPassOf3.b.at(-1)![1]).toBe(timing.events[6]!.b[0]![1]);
  });

  it("estimates the last measure from the one before it", () => {
    const last = timing.events.at(-1)!;
    expect(last.e - last.t).toBe(4000);
  });
});

// A Guitar Pro import in miniature: vocals kept on a tab staff, a guitar on
// tab only, a bass with a staff of notes and an empty tab staff, a drum kit
// that the score hides, and an empty second kit.
const IMPORTED = `<museScore><Score>
    <Part id="1">
      <Staff>
        <StaffType group="tablature"><name>tab6StrFull</name></StaffType>
        </Staff>
      <trackName>Lead Vocals</trackName>
      <Instrument id="voice"><instrumentId>voice.vocals</instrumentId><StringData><string>40</string></StringData></Instrument>
      </Part>
    <Part id="2">
      <Staff>
        <StaffType group="tablature"><name>tab6StrFull</name></StaffType>
        <defaultClef>TAB</defaultClef>
        </Staff>
      <trackName>Rhythm Guitar &amp; Lead</trackName>
      <Instrument id="electric-guitar"><instrumentId>pluck.guitar.electric</instrumentId>
        <StringData><frets>24</frets><string>40</string><string>45</string><string>50</string><string>55</string><string>59</string><string>64</string></StringData></Instrument>
      </Part>
    <Part id="3">
      <Staff>
        <StaffType group="pitched"><name>stdNormal</name></StaffType>
        </Staff>
      <Staff>
        <StaffType group="tablature"><name>tab4StrCommon</name></StaffType>
        </Staff>
      <trackName>Bass</trackName>
      <Instrument id="bass"><instrumentId>pluck.bass</instrumentId>
        <StringData><string>28</string><string>33</string><string>38</string><string>43</string></StringData></Instrument>
      </Part>
    <Part id="4">
      <show>0</show>
      <Staff>
        <StaffType group="percussion"><name>perc5Line</name></StaffType>
        </Staff>
      <trackName>Drums</trackName>
      <Instrument id="drumset"><instrumentId>drum.group.set</instrumentId></Instrument>
      </Part>
    <Part id="5">
      <Staff>
        <StaffType group="percussion"><name>perc5Line</name></StaffType>
        </Staff>
      <trackName>Spare kit</trackName>
      <Instrument id="drumset"><instrumentId>drum.group.set</instrumentId></Instrument>
      </Part>
    <Staff id="1"><Measure><Note><pitch>60</pitch></Note><Clef><concertClefType>TAB</concertClefType></Clef></Measure></Staff>
    <Staff id="2"><Measure><Clef><concertClefType>TAB</concertClefType><transposingClefType>TAB</transposingClefType></Clef><Note><pitch>52</pitch></Note></Measure></Staff>
    <Staff id="3"><Measure><Note><pitch>40</pitch></Note></Measure></Staff>
    <Staff id="4"><Measure><Rest/></Measure></Staff>
    <Staff id="5"><Measure><Note><pitch>36</pitch></Note></Measure></Staff>
    <Staff id="6"><Measure><Rest/></Measure></Staff>
    </Score></museScore>`;

const partOf = (xml: string, id: string) => new RegExp(`<Part id="${id}">[\\s\\S]*?</Part>`).exec(xml)![0];
const musicOf = (xml: string, number: number) => new RegExp(`<Staff id="${number}">[\\s\\S]*?</Staff>`).exec(xml)![0];
const stavesOf = (part: string) => [...part.matchAll(/<Staff\b[^>]*>[\s\S]*?<\/Staff>/g)].map((match) => match[0]);

// A score as MuseScore 4.4 and 4.5 save it, which number the staves inside the
// parts too. The guitar has notes and a tab the score hides, the drums and the
// bass are hidden with all their staves, and the kit has a spare, empty staff.
const SAVED_BY_4_50 = `<museScore version="4.50"><programVersion>4.5.1</programVersion><Score>
    <Part id="1">
      <Staff id="1">
        <StaffType group="pitched"><name>stdNormal</name></StaffType>
        </Staff>
      <Staff id="2">
        <StaffType group="tablature"><name>tab6StrFull</name></StaffType>
        <isStaffVisible>0</isStaffVisible>
        </Staff>
      <trackName>Guitar</trackName>
      <Instrument id="electric-guitar"><instrumentId>pluck.guitar.electric</instrumentId>
        <StringData><string>40</string><string>45</string><string>50</string><string>55</string><string>59</string><string>64</string></StringData></Instrument>
      </Part>
    <Part id="2">
      <Staff id="3">
        <StaffType group="percussion"><name>perc5Line</name></StaffType>
        <isStaffVisible>0</isStaffVisible>
        </Staff>
      <Staff id="4">
        <StaffType group="percussion"><name>perc5Line</name></StaffType>
        <isStaffVisible>0</isStaffVisible>
        </Staff>
      <show>0</show>
      <trackName>Drums</trackName>
      <Instrument id="drumset"><instrumentId>drum.group.set</instrumentId>
        <Drum pitch="36"><line>7</line><name>Bass Drum 1</name></Drum></Instrument>
      </Part>
    <Part id="3">
      <Staff id="5">
        <isStaffVisible>0</isStaffVisible>
        </Staff>
      <show>0</show>
      <trackName>Bass</trackName>
      <Instrument id="bass"><instrumentId>pluck.bass</instrumentId>
        <StringData><string>28</string><string>33</string><string>38</string><string>43</string></StringData></Instrument>
      </Part>
    <Staff id="1"><Measure><Note><pitch>52</pitch></Note></Measure></Staff>
    <Staff id="2"><Measure><Note><pitch>52</pitch></Note></Measure></Staff>
    <Staff id="3"><Measure><Note><pitch>36</pitch></Note></Measure></Staff>
    <Staff id="4"><Measure><Rest/></Measure></Staff>
    <Staff id="5"><Measure><Clef><concertClefType>F8_vb</concertClefType></Clef><Note><pitch>40</pitch></Note></Measure></Staff>
    </Score></museScore>`;

describe("voices", () => {
  const instruments = readScoreInstruments(IMPORTED);
  const voices = planVoices(instruments);
  const voice = (stem: string) => voices.find((candidate) => candidate.stem === stem)!;
  const shownParts = (xml: string) => [...xml.matchAll(/<Part id="(\d)">([\s\S]*?)<\/Part>/g)]
    .filter((match) => !match[2]!.includes("<show>0</show>")).map((match) => match[1]);

  it("reads every instrument with its staves, numbered across the score", () => {
    expect(instruments.map((instrument) => [instrument.id, instrument.name, instrument.fretted, instrument.hidden])).toEqual([
      ["1", "Lead Vocals", false, false],
      ["2", "Rhythm Guitar & Lead", true, false],
      ["3", "Bass", true, false],
      ["4", "Drums", false, true],
      ["5", "Spare kit", false, false]
    ]);
    expect(instruments[2]!.staves).toEqual([
      { number: 3, kind: "pitched", notes: 1 },
      { number: 4, kind: "tablature", notes: 0 }
    ]);
  });

  it("plans the full score, guitar and bass as notes and tab, the rest once, and skips empty instruments", () => {
    expect(voices.map((plan) => [plan.stem, plan.instrument, plan.notation])).toEqual([
      ["score", "score", undefined],
      ["part-1", "part-1", undefined],
      ["part-2-notes", "part-2", "notes"],
      ["part-2-tab", "part-2", "tab"],
      ["part-3-notes", "part-3", "notes"],
      ["part-3-tab", "part-3", "tab"],
      ["part-4", "part-4", undefined]
    ]);
    expect(voice("score").transform(IMPORTED)).toBe(IMPORTED);
  });

  it("gives the drum parts a key, and a drums-only score's full score too", () => {
    expect(voices.filter((plan) => plan.drums).map((plan) => [plan.stem, plan.drums])).toEqual([
      ["part-4", { partId: "4", staffNumbers: [5], staffIndex: 0 }]
    ]);
    const drumsOnly = instruments.filter((instrument) => instrument.id === "4");
    expect(planVoices(drumsOnly)).toEqual([
      expect.objectContaining({ stem: "score", drums: { partId: "4", staffNumbers: [5], staffIndex: 0 } })
    ]);
    const vocalsOnly = instruments.filter((instrument) => instrument.id === "1");
    expect(planVoices(vocalsOnly).map((plan) => [plan.stem, plan.drums])).toEqual([["score", undefined]]);
  });

  it("shows only its own instrument, even one the score hides", () => {
    expect(shownParts(voice("part-4").transform(IMPORTED))).toEqual(["4"]);
    expect(shownParts(voice("part-2-tab").transform(IMPORTED))).toEqual(["2"]);
  });

  it("turns a tab staff into notes, clefs included", () => {
    const xml = voice("part-2-notes").transform(IMPORTED);
    expect(partOf(xml, "2")).toContain('<StaffType group="pitched">');
    expect(partOf(xml, "2")).not.toContain("<defaultClef>");
    expect(musicOf(xml, 2)).toContain("<concertClefType>G8_vb</concertClefType>");
    expect(musicOf(xml, 2)).not.toContain("TAB");
    // Other staves keep their clefs.
    expect(musicOf(xml, 1)).toContain("<concertClefType>TAB</concertClefType>");
    // The guitar's tab voice is the staff as it is.
    expect(partOf(voice("part-2-tab").transform(IMPORTED), "2")).toContain("<name>tab6StrFull</name>");
  });

  it("shows the staff with the notes and hides an empty one of the other kind", () => {
    const [pitched, tab] = stavesOf(partOf(voice("part-3-notes").transform(IMPORTED), "3"));
    expect(pitched).not.toContain("isStaffVisible");
    expect(tab).toContain("<isStaffVisible>0</isStaffVisible>");
    // As tab, the empty tab staff is no help: the staff with the notes turns
    // into a four-string tab, and the empty one stays hidden.
    const [converted, empty] = stavesOf(partOf(voice("part-3-tab").transform(IMPORTED), "3"));
    expect(converted).toContain("<name>tab4StrCommon</name>");
    expect(converted).toContain("<lines>4</lines>");
    expect(empty).toContain("<isStaffVisible>0</isStaffVisible>");
  });

  it("reads vocals as notes, even when the import stored them as tab", () => {
    expect(partOf(voice("part-1").transform(IMPORTED), "1")).toContain('<StaffType group="pitched">');
  });

  it("shows the staves the score hides along with their instrument", () => {
    const hidden = IMPORTED.replace(/(<show>0<\/show>\s*<Staff>)/, "$1\n        <isStaffVisible>0</isStaffVisible>")
      .replace("<defaultClef>TAB</defaultClef>", "<defaultClef>TAB</defaultClef>\n        <isStaffVisible>0</isStaffVisible>");
    expect(hidden.match(/<isStaffVisible>0/g)).toHaveLength(2);
    // Drums as they are, the guitar's tab as it is and converted to notes.
    for (const [stem, part] of [["part-4", "4"], ["part-2-tab", "2"], ["part-2-notes", "2"]] as const) {
      expect(partOf(voice(stem).transform(hidden), part)).not.toContain("isStaffVisible");
    }
    // Nothing changes in the full score, nor in the instruments that stay hidden.
    expect(voice("score").transform(hidden)).toBe(hidden);
    expect(partOf(voice("part-4").transform(hidden), "2")).toContain("<isStaffVisible>0</isStaffVisible>");
  });

  it("turns multimeasure rests off", () => {
    expect(withoutMultimeasureRests("<createMultiMeasureRests>1</createMultiMeasureRests>"))
      .toBe("<createMultiMeasureRests>0</createMultiMeasureRests>");
  });

  it("gives a drum kit's voice its key: the part and the staff with the notes", () => {
    expect(voice("part-4").drums).toEqual({ partId: "4", staffNumbers: [instruments[3]!.staves.find((staff) => staff.notes > 0)!.number], staffIndex: 0 });
    expect(voice("part-2-notes").drums).toBeUndefined();
    expect(voice("score").drums).toBeUndefined();
  });

  it("puts the band's own two-voice drums into one voice, stems down, and nothing else", () => {
    const hit = (pitch: number) => `<Chord><durationType>half</durationType><Note><pitch>${pitch}</pitch></Note></Chord>`;
    const pause = "<Rest><durationType>half</durationType></Rest>";
    const written = `<museScore><Score>
      <Part id="1"><Staff><StaffType group="percussion"/></Staff><Instrument id="drumset"></Instrument></Part>
      <Part id="2"><Staff><StaffType group="pitched"/></Staff><Instrument id="piano"></Instrument></Part>
      <Staff id="1"><Measure><voice>${hit(42)}${hit(42)}</voice><voice>${pause}${hit(36)}</voice></Measure></Staff>
      <Staff id="2"><Measure><voice>${hit(64)}${pause}</voice><voice>${pause}${hit(60)}</voice></Measure></Staff>
      </Score></museScore>`;
    const exported = drumsInOneVoice(written, [1]);
    const drums = exported.slice(exported.indexOf('<Staff id="1">'), exported.indexOf('<Staff id="2">'));
    expect(drums.match(/<voice>/g)).toHaveLength(1);
    expect(drums).not.toContain("<Rest>");
    expect(drums.match(/<StemDirection>down</g)).toHaveLength(2);
    const piano = (xml: string) => xml.slice(xml.indexOf('<Staff id="2">'));
    expect(piano(exported)).toBe(piano(written));
  });

  it("builds one conversion job entry per voice", () => {
    expect(buildExportJob(["score", "part-2-tab"])).toEqual([
      { in: "score.mscz", out: ["score.svg", "score.mpos", "score.spos"] },
      { in: "part-2-tab.mscz", out: ["part-2-tab.svg", "part-2-tab.mpos", "part-2-tab.spos"] }
    ]);
  });
});

describe("drums a score keeps as tab", () => {
  // The drummer's part of IMPORTED as older imports leave it: named after the
  // player, a piano on a tab staff, its strings all tuned alike.
  const xml = IMPORTED.replace(partOf(IMPORTED, "4"), `<Part id="4">
      <show>0</show>
      <Staff>
        <StaffType group="tablature"><name>tab6StrFull</name></StaffType>
        <isStaffVisible>0</isStaffVisible>
        </Staff>
      <trackName>Bass Player's Brother</trackName>
      <Instrument id="piano"><instrumentId>keyboard.piano</instrumentId>
        <StringData>${"<string>12</string>".repeat(6)}</StringData></Instrument>
      </Part>`);
  const instruments = readScoreInstruments(xml);
  const voices = planVoices(instruments);

  it("offers them once, as drums with a key", () => {
    expect(instruments.map((instrument) => instrument.unwrittenDrums)).toEqual([false, false, false, true, false]);
    expect(voices.filter((plan) => plan.instrument === "part-4")).toEqual([
      expect.objectContaining({ stem: "part-4", notation: undefined, drums: { partId: "4", staffNumbers: [5], staffIndex: 0 } })
    ]);
  });

  it("writes them on a percussion staff in their own voice only", () => {
    const own = voices.find((plan) => plan.stem === "part-4")!.transform(xml);
    expect(partOf(own, "4")).toContain('<StaffType group="percussion">');
    expect(partOf(own, "4")).not.toMatch(/<show>0|isStaffVisible/);
    expect(partOf(own, "1")).toContain("<show>0</show>");
    expect(buildDrumLegend(own, "4", [5])).toContain("<Lyrics><text>Kick</text></Lyrics>");
    expect(voices[0]!.transform(xml)).toBe(xml);
    expect(voices.find((plan) => plan.stem === "part-2-tab")!.transform(xml)).toContain("<name>tab6StrFull</name>");
  });

  it("puts their two voices into one once they are drums, stems down, and leaves the full score's", () => {
    const chord = (type: string, pitch: number) => `<Chord><durationType>${type}</durationType><Note><pitch>${pitch}</pitch></Note></Chord>`;
    const eighthRest = "<Rest><durationType>eighth</durationType></Rest>";
    const hands = `<voice>${chord("quarter", 42).repeat(4)}</voice>`;
    const feet = `<voice>${`${chord("eighth", 36)}${eighthRest}`.repeat(4)}</voice>`;
    const twoVoices = xml.replace(/<Staff id="5">[\s\S]*?<\/Staff>/, `<Staff id="5"><Measure>${hands}${feet}</Measure></Staff>`);
    const plans = planVoices(readScoreInstruments(twoVoices));
    const own = plans.find((plan) => plan.stem === "part-4")!.transform(twoVoices);
    const drums = /<Staff id="5"><Measure>[\s\S]*?<\/Measure>/.exec(own)![0];
    expect(drums.match(/<voice>/g)).toHaveLength(1);
    expect(drums).not.toContain("<Rest>");
    expect(drums.match(/<StemDirection>[a-z]+/g)).toEqual(Array(4).fill("<StemDirection>down"));
    expect(plans[0]!.transform(twoVoices)).toBe(twoVoices);
  });

  it("gives a score of nothing but such drums a voice beside the full score", () => {
    const drumsOnly = planVoices(instruments.filter((instrument) => instrument.id === "4"));
    expect(drumsOnly.map((plan) => [plan.stem, plan.drums?.partId])).toEqual([["score", undefined], ["part-4", "4"]]);
  });
});

describe("a score saved by MuseScore 4.4 or 4.5", () => {
  const instruments = readScoreInstruments(SAVED_BY_4_50);
  const voices = planVoices(instruments);
  const stavesIn = (stem: string, part: string) =>
    stavesOf(partOf(voices.find((candidate) => candidate.stem === stem)!.transform(SAVED_BY_4_50), part));
  const HIDDEN = "<isStaffVisible>0</isStaffVisible>";

  it("has all its instruments and staves", () => {
    expect(instruments.map((instrument) => instrument.staves)).toEqual([
      [{ number: 1, kind: "pitched", notes: 1 }, { number: 2, kind: "tablature", notes: 1 }],
      [{ number: 3, kind: "percussion", notes: 1 }, { number: 4, kind: "percussion", notes: 0 }],
      [{ number: 5, kind: "pitched", notes: 1 }]
    ]);
    expect(voices.map((plan) => plan.stem)).toEqual(["score", "part-1-notes", "part-1-tab", "part-2", "part-3-notes", "part-3-tab"]);
    expect(voices.find((plan) => plan.drums)!.drums).toEqual({ partId: "2", staffNumbers: [3], staffIndex: 0 });
  });

  it("shows the guitar's staff of the wanted kind and hides the other", () => {
    const [notes, tabAway] = stavesIn("part-1-notes", "1");
    expect(notes).not.toContain("isStaffVisible");
    expect(tabAway!.split(HIDDEN)).toHaveLength(2);
    const [notesAway, tab] = stavesIn("part-1-tab", "1");
    expect(notesAway).toMatch(/^<Staff id="1">\s*<isStaffVisible>0<\/isStaffVisible>/);
    expect(tab).not.toContain("isStaffVisible");
  });

  it("shows the hidden drums, but not the kit's empty staff", () => {
    const [kit, spare] = stavesIn("part-2", "2");
    expect(kit).not.toContain("isStaffVisible");
    expect(spare).toContain(HIDDEN);
  });

  it("turns a staff that does not say what it is into tab", () => {
    const [bass] = stavesIn("part-3-tab", "3");
    expect(bass).toMatch(/^<Staff id="5">\s*<StaffType group="tablature">\s*<name>tab4StrCommon<\/name>/);
    expect(bass).not.toContain("isStaffVisible");
  });
});

// Every export here writes some fifty files, which a busy disk makes slow.
describe("exportScore", { timeout: 30_000 }, () => {
  const PAGE = `<svg width="210mm" height="297mm" viewBox="0 0 9924 14028">
<polyline class="StaffLines" points="1315,2114 9215,2114" />
</svg>
`;
  // The same song as MuseScore 4.6 and later save it.
  const SONG = SAVED_BY_4_50.replace(/<Part [\s\S]*<\/Part>/, (parts) => parts.replace(/<Staff id="\d">/g, "<Staff>"));
  const VOICES = ["score", "part-1-notes", "part-1-tab", "part-2", "part-3-notes", "part-3-tab"];
  const JOB = [...VOICES, "key-part-2"];
  const folders: string[] = [];
  afterAll(() => folders.forEach((folder) => rmSync(folder, { recursive: true, force: true })));
  const outputs: Record<string, string> = {
    svg: PAGE,
    mpos: readFileSync(join(EXAMPLES, "score.mpos"), "utf8"),
    spos: readFileSync(join(EXAMPLES, "score.spos"), "utf8")
  };

  /**
   * A MuseScore that dies in its n-th run after `finishes[n]` conversions, in
   * the middle of the last file of the next one; 0 is a score it refuses to
   * open at all. Runs that are not listed finish their job.
   */
  function setup(...finishes: number[]) {
    const dir = mkdtempSync(join(tmpdir(), "bandcue-export-test-"));
    folders.push(dir);
    const absolutePath = join(dir, "Song.mscz");
    const write = (song: string) => writeFileSync(absolutePath, rewriteZipText(readFileSync(join(EXAMPLES, "timing-example.mscz")),
      (name) => name.endsWith(".mscx"), () => song)!);
    write(SONG);
    const cacheDir = join(dir, "cache");
    const runs: { forced: boolean; stems: string[] }[] = [];
    const timeouts: number[] = [];
    const run: MuseScoreRunner = async (_executable, args, { cwd, timeoutMs }) => {
      if (args.includes("--version")) {
        return { code: 0, stdout: "MuseScore4 4.7.5", stderr: "" };
      }
      const job = JSON.parse(readFileSync(join(cwd, "job.json"), "utf8")) as ExportJobEntry[];
      const limit = finishes[runs.length] ?? job.length;
      timeouts.push(timeoutMs);
      runs.push({ forced: args.includes("-f"), stems: job.map((entry) => entry.in.replace(".mscz", "")) });
      job.slice(0, limit && limit + 1).forEach((entry, index) => entry.out.forEach((file, position) => {
        const [, stem, kind] = /^(.*)\.(\w+)$/.exec(file)!;
        const content = outputs[kind!]!;
        const cutOff = index === limit && position === entry.out.length - 1;
        writeFileSync(join(cwd, kind === "svg" ? `${stem}-1.svg` : file), cutOff ? content.slice(0, content.length / 2) : content);
      }));
      return { code: limit < job.length ? null : 0, stdout: "", stderr: "" };
    };
    const source = { absolutePath, relativePath: "Song.mscz", title: "Song" };
    return { cacheDir, runs, timeouts, write, exportIt: () => exportScore(source, { cacheDir, executable: "MuseScore4.exe", run }) };
  }

  it("exports every instrument in one run and caches the result", async () => {
    const { runs, exportIt } = setup();
    const exported = await exportIt();
    expect(exported.manifest.parts.map((part) => part.id)).toEqual(VOICES);
    expect(exported.manifest.parts.find((part) => part.id === "part-2")!.legend?.file).toBe("part-2-key.svg");
    expect(exported.files.every((file) => existsSync(join(exported.dir, file)))).toBe(true);
    expect(await exportIt()).toEqual(exported);
    expect(runs).toEqual([{ forced: false, stems: JOB }]);
  });

  it("makes the key of drums on a tab staff from the drums it writes for them", async () => {
    const { runs, write, exportIt } = setup();
    write(SONG.replaceAll('<StaffType group="percussion"><name>perc5Line</name>', '<StaffType group="tablature"><name>tab6StrFull</name>')
      .replace(/<Drum pitch[\s\S]*?<\/Drum>/, ""));
    const { manifest } = await exportIt();
    expect(manifest.parts.map((part) => part.id)).toEqual(VOICES);
    expect(manifest.parts.find((part) => part.id === "part-2")!.legend?.file).toBe("part-2-key.svg");
    expect(runs[0]!.stems).toContain("key-part-2");
  });

  it("does the rest in a second run when MuseScore dies half-way", async () => {
    const { runs, timeouts, exportIt } = setup(2);
    const { manifest } = await exportIt();
    expect(manifest.parts.map((part) => part.id)).toEqual(VOICES);
    // The third conversion had all its files, but the last one was cut off.
    expect(runs.map((entry) => entry.stems)).toEqual([JOB, JOB.slice(2)]);
    // More conversions get more time, but never less than three minutes.
    expect(timeouts).toEqual([JOB.length * 30_000, 180_000]);
  });

  it("fails without caching anything when an instrument is still missing", async () => {
    const { cacheDir, runs, exportIt } = setup(2, 2);
    await expect(exportIt()).rejects.toThrow(/every instrument.*Missing: Bass \(notes\), Bass \(tab\)$/);
    expect(runs).toHaveLength(2);
    expect(existsSync(cacheDir) ? readdirSync(cacheDir) : []).toEqual([]);
    // The next try starts over, and this time MuseScore holds out.
    expect((await exportIt()).manifest.parts.map((part) => part.id)).toEqual(VOICES);
    expect(runs[2]!.stems).toEqual(JOB);
  });

  it("forces a score MuseScore calls corrupted, and still retries what is missing after that", async () => {
    const forced = setup(0);
    expect((await forced.exportIt()).manifest.parts).toHaveLength(VOICES.length);
    expect(forced.runs.map((entry) => entry.forced)).toEqual([false, true]);
    const retried = setup(0, 3);
    expect((await retried.exportIt()).manifest.parts).toHaveLength(VOICES.length);
    expect(retried.runs.map((entry) => entry.stems)).toEqual([JOB, JOB, JOB.slice(3)]);
  });

  it("gives up after two runs when MuseScore exports nothing", async () => {
    const { runs, exportIt } = setup(0, 0, 0);
    await expect(exportIt()).rejects.toThrow("MuseScore did not export the score (stopped before it was done)");
    expect(runs).toHaveLength(2);
  });

  it("does without a drum key that MuseScore cannot make", async () => {
    const { exportIt } = setup(VOICES.length, 0);
    const { manifest } = await exportIt();
    expect(manifest.parts.map((part) => part.id)).toEqual(VOICES);
    expect(manifest.parts.some((part) => part.legend)).toBe(false);
  });
});

describe("export files and ids", () => {
  it("derives the score id from the contents and the exporter version", () => {
    const id = scoreIdFor(Buffer.from("score"));
    expect(id).toMatch(/^[a-f0-9]{32}$/);
    expect(scoreIdFor(Buffer.from("score"))).toBe(id);
    expect(scoreIdFor(Buffer.from("score!"))).not.toBe(id);
    // A Guitar Pro import is prepared differently (drum stems), so it has its own id.
    expect(scoreIdFor(Buffer.from("score"), true)).not.toBe(id);
  });

  it("finds a cached export and lists its files manifest last", async () => {
    const manifest = JSON.parse(readFileSync(join(EXAMPLES, "export/manifest.json"), "utf8")) as ScoreManifest;
    const cached = await readCachedExport(join(EXAMPLES, ".."), "score-view/export");
    expect(cached).toBeUndefined();
    expect(exportFiles(manifest).at(-1)).toBe("manifest.json");
    expect(exportFiles(manifest)).toContain("part-1-tab-1.svg");
    expect(exportFiles(manifest)).toContain("part-2-key.svg");
  });

  it("crops the drum key page to what is drawn on it", () => {
    const page = `<svg width="210mm" height="297mm" viewBox="0 0 9924 14028">
<path class="" fill="#ffffff" d="M0,0 L9924,0 L9924,14028 L0,14028 L0,0 "/>
<polyline class="StaffLines" points="1122,1000 3000,1000" />
<polyline class="StaffLines" points="1122,1330 3000,1330" />
<path class="Lyrics" d="M1200,1700 L1300,1760 C1310,1770 1320,1780 1330,1790"/>
</svg>`;
    const cropped = cropDrumLegendSvg(page)!;
    expect(cropped).toMatchObject({ width: 3000 + 60 - 1062, height: 1790 + 60 - 940 });
    expect(cropped.svg).toContain(`viewBox="1062 940 ${cropped.width} ${cropped.height}"`);
    expect(cropped.svg).toMatch(/width="[\d.]+mm" height="[\d.]+mm"/);
    expect(cropDrumLegendSvg('<svg viewBox="0 0 10 10"></svg>')).toBeUndefined();
  });

  it("measures the band of a page with music on it, without header and footer", () => {
    const page = `<svg width="210mm" height="297mm" viewBox="0 0 9924 14028">
<path class="" fill="#ffffff" d="M0,0 L9924,0 L9924,14028 L0,14028 L0,0 "/>
<path class="Text" d="M790,800 L810,869"/>
<polyline class="StaffLines" points="708,1287 9215,1287" />
<path class="RehearsalMark" d="M708,900 L900,1100"/>
<path class="Note" d="M2000,5200 C2010,5260 2020,5300 2030,5310"/>
<path class="Text" d="M4900,13600 L5000,13700"/>
</svg>`;
    // 150 units of paper below; above only up to the header's page number.
    expect(svgContentBounds(page, { width: 9924, height: 14028 })).toEqual({ top: 870, bottom: 5460 });
    expect(svgContentBounds('<svg viewBox="0 0 10 10"></svg>', { width: 10, height: 10 })).toBeUndefined();
  });

  it("places glyphs MuseScore draws around the origin by their transform", () => {
    // A flag ("Hook") as MuseScore 4.7.6 writes it: local coordinates, scaled and moved.
    const page = `<svg width="210mm" height="297mm" viewBox="0 0 9924 14028">
<polyline class="StaffLines" points="708,2700 9215,2700" />
<path class="Hook" transform="matrix(0.7,0,0,0.7,8677.64,2726.23)" d="M0,-0.33 C0,1.98 1.98,3.97 4.3,3.97 L11.58,-270.42"/>
<path class="Note" d="M2000,3100 L2030,3110"/>
</svg>`;
    // The flag reaches 0.7 × 270.42 above 2726.23, not up to y = -270.
    expect(svgContentBounds(page, { width: 9924, height: 14028 })).toEqual({ top: 2386.9, bottom: 3260 });
    expect(cropDrumLegendSvg(page)!.svg).toContain('viewBox="648 2476.9');
  });

  it("keeps the committed example export in step with the parser", () => {
    const committed = JSON.parse(readFileSync(join(EXAMPLES, "export/score.timing.json"), "utf8")) as ScoreTiming;
    expect(committed.events.map((event) => event.m)).toEqual(buildScoreTiming(mpos, spos, [A4]).events.map((event) => event.m));
  });
});

describe("ScoreExportQueue", () => {
  function setup(options: { paused?: () => boolean; fail?: boolean } = {}) {
    const dir = mkdtempSync(join(tmpdir(), "bandcue-queue-"));
    const sources: Record<string, ScoreExportSource> = {};
    for (const name of ["A", "B"]) {
      const absolutePath = join(dir, `${name}.mscz`);
      writeFileSync(absolutePath, name);
      sources[name] = { absolutePath, relativePath: `${name}.mscz`, title: name };
    }
    const exported: string[] = [];
    const published: string[] = [];
    let time = 1_000;
    const queue = new ScoreExportQueue({
      exportScore: async (source) => {
        if (options.fail) {
          throw new Error("MuseScore crashed");
        }
        exported.push(source.relativePath);
        const scoreId = scoreIdFor(readFileSync(source.absolutePath));
        return { scoreId, dir, files: ["manifest.json"], manifest: { parts: [] } as unknown as ScoreManifest } satisfies ExportedScore;
      },
      publish: async (result) => {
        published.push(result.scoreId);
      },
      isPaused: options.paused,
      now: () => time
    });
    return { queue, sources, exported, published, advance: (ms: number) => { time += ms; } };
  }

  it("exports the current song first, then the rest of the setlist", async () => {
    const { queue, sources, exported } = setup();
    queue.sync([{ songId: "a", source: sources.A! }, { songId: "b", source: sources.B! }], "B.mscz");
    await vi.waitFor(() => expect(exported).toEqual(["B.mscz", "A.mscz"]));
    await vi.waitFor(() => expect(queue.reports().every((report) => report.status === "ready")).toBe(true));
    expect(queue.reports().map((report) => report.songId)).toEqual(["a", "b"]);
    expect(queue.reports()[0]!.scoreId).toMatch(/^[a-f0-9]{32}$/);
  });

  it("waits while paused", async () => {
    let paused = true;
    const { queue, sources, exported } = setup({ paused: () => paused });
    queue.sync([{ songId: "a", source: sources.A! }]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(exported).toEqual([]);
    expect(queue.reports()[0]!.status).toBe("queued");
    paused = false;
    queue.resume();
    await vi.waitFor(() => expect(exported).toEqual(["A.mscz"]));
  });

  it("exports a score again once its file changes", async () => {
    const { queue, sources, exported } = setup();
    queue.sync([{ songId: "a", source: sources.A! }]);
    await vi.waitFor(() => expect(queue.reports()[0]!.status).toBe("ready"));
    const firstId = queue.reports()[0]!.scoreId;
    writeFileSync(sources.A!.absolutePath, "A, second take");
    queue.sync([{ songId: "a", source: sources.A! }]);
    await vi.waitFor(() => expect(exported).toEqual(["A.mscz", "A.mscz"]));
    await vi.waitFor(() => expect(queue.reports()[0]!.scoreId).not.toBe(firstId));
  });

  it("re-confirms a published export with the coordinator after a reconnect", async () => {
    const { queue, sources, exported, published } = setup();
    queue.sync([{ songId: "a", source: sources.A! }]);
    await vi.waitFor(() => expect(published).toHaveLength(1));
    queue.invalidatePublished();
    await vi.waitFor(() => expect(published).toHaveLength(2));
    expect(exported).toHaveLength(1);
  });

  it("reports a failed export and retries it later", async () => {
    const { queue, sources } = setup({ fail: true });
    queue.sync([{ songId: "a", source: sources.A! }]);
    await vi.waitFor(() => expect(queue.reports()[0]).toMatchObject({ status: "failed", detail: "MuseScore crashed" }));
    expect(queue.reports()[0]!.scoreId).toBeUndefined();
  });
});

describe("rehearsal marks and time signatures", () => {
  const xml = [
    "<Part id=\"1\"><Staff id=\"1\"></Staff></Part>",
    "<Staff id=\"1\">",
    "<VBox><Text><text>Title</text></Text></VBox>",
    "<Measure len=\"1/4\"><voice><TimeSig><sigN>4</sigN><sigD>4</sigD></TimeSig><Chord/></voice></Measure>",
    "<Measure><voice><RehearsalMark><eid>x</eid><text><b>Verse</b> 1 &amp; 2</text></RehearsalMark><Chord/></voice></Measure>",
    "<Measure><voice><Chord/></voice></Measure>",
    "<Measure><voice><TimeSig><sigN>3</sigN><sigD>4</sigD></TimeSig><RehearsalMark><text>B</text></RehearsalMark></voice></Measure>",
    "<Measure><voice><TimeSig><sigN>3</sigN><sigD>4</sigD></TimeSig></voice></Measure>",
    "</Staff>",
    "<Staff id=\"2\"><Measure><voice><RehearsalMark><text>Not top staff</text></RehearsalMark></voice></Measure></Staff>"
  ].join("\n");

  it("reads them from the top staff, by measure index, frames skipped", () => {
    expect(readScoreMarks(xml)).toEqual({
      sections: [{ m: 1, label: "Verse 1 & 2" }, { m: 3, label: "B" }],
      meters: [{ m: 0, n: 4, d: 4 }, { m: 3, n: 3, d: 4 }]
    });
    expect(readScoreMarks("<Score></Score>")).toEqual({ sections: [], meters: [] });
  });

  it("puts them into the timing map, within its measures", () => {
    const timing = buildScoreTiming(mpos, spos, [A4], {
      sections: [{ m: 2, label: "A" }, { m: 500, label: "Nowhere" }],
      meters: [{ m: 0, n: 4, d: 4 }]
    });
    expect(timing.sections).toEqual([{ m: 2, label: "A" }]);
    expect(timing.meters).toEqual([{ m: 0, n: 4, d: 4 }]);
    expect(buildScoreTiming(mpos, spos, [A4]).sections).toBeUndefined();
  });
});
