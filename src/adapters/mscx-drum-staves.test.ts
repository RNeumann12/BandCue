import { describe, expect, it } from "vitest";
import { drumKeyEntries } from "./mscx-drum-legend.js";
import { hasLostDrums, isUnwrittenDrumPart, writeAsDrums } from "./mscx-drum-staves.js";

interface NoteOptions { fret?: number; string?: number; extra?: string }

const note = (pitch: number, { fret, string = 5, extra = "" }: NoteOptions = {}) =>
  `<Note>${extra}<pitch>${pitch}</pitch><tpc>14</tpc>${fret === undefined ? "" : `<fret>${fret}</fret><string>${string}</string>`}</Note>`;
const chord = (...notes: string[]) => `<Chord><durationType>eighth</durationType>${notes.join("")}</Chord>`;
const beat = (...pitches: number[]) => chord(...pitches.map((pitch) => note(pitch, { fret: 0 })));
const voice = (...elements: string[]) => `<voice>${elements.join("")}</voice>`;
const measure = (...voices: string[]) => `<Measure>${voices.join("")}</Measure>`;

const strings = (...pitches: number[]) =>
  `<StringData><frets>24</frets>${pitches.map((pitch) => `<string>${pitch}</string>`).join("")}</StringData>`;
/** Guitar Pro's drum tracks: strings all tuned alike. */
const DRUM_STRINGS = strings(12, 12, 12, 12, 12, 12);
const GUITAR_STRINGS = strings(76, 71, 67, 62, 57, 52);

function part({ id = "2", instrumentId = "keyboard.piano", tuning = "", staff = '<StaffType group="tablature"><name>tab6StrFull</name></StaffType>', drums = "" } = {}): string {
  return `<Part id="${id}">
      <Staff>
        ${staff}
        <defaultClef>TAB</defaultClef>
        </Staff>
      <trackName>Player</trackName>
      <Instrument id="piano">
        <instrumentId>${instrumentId}</instrumentId>
        ${drums}
        ${tuning}
        </Instrument>
      </Part>`;
}

const GUITAR = `<Part id="1">
      <Staff><StaffType group="pitched"><name>stdNormal</name></StaffType></Staff>
      <trackName>Guitar</trackName>
      <Instrument id="electric-guitar"><instrumentId>pluck.guitar.electric</instrumentId></Instrument>
      </Part>`;
const GUITAR_MUSIC = `<Staff id="1">${measure(voice(chord(note(0, { fret: 3 }), note(40, { fret: 0 }))))}</Staff>`;

const score = (drums: string, music: string) => `<museScore><Score>
    ${GUITAR}
    ${drums}
    ${GUITAR_MUSIC}
    <Staff id="2">${music}</Staff>
    </Score></museScore>`;
const staffOf = (xml: string, number: number) => new RegExp(`<Staff id="${number}">[\\s\\S]*?</Staff>`).exec(xml)![0];
const partOf = (xml: string, id: string) => new RegExp(`<Part id="${id}">[\\s\\S]*?</Part>`).exec(xml)![0];
const pitchesOf = (xml: string) => [...xml.matchAll(/<pitch>(\d+)<\/pitch>/g)].map((match) => Number(match[1]));

/** Kick, snare and hi-hat, as plain drum numbers. */
const BEAT = [beat(36, 42), beat(42), beat(38, 42), beat(42)].join("");
/** The same beat where the import added the lowest string's 64 to the notes on it. */
const SHIFTED = [
  chord(note(35, { fret: 35, string: 4 }), note(106, { fret: 42 })), chord(note(106, { fret: 42 })),
  chord(note(102, { fret: 38 }), note(106, { fret: 42 })), chord(note(110, { fret: 46 }))
].join("");

describe("isUnwrittenDrumPart", () => {
  it("knows Guitar Pro's drum track by its strings, whatever it is called", () => {
    expect(isUnwrittenDrumPart(part({ tuning: DRUM_STRINGS }), "Tré Cool", BEAT)).toBe(true);
    // One instrument of the kit alone, too: there is no beat to go by.
    expect(isUnwrittenDrumPart(part({ tuning: DRUM_STRINGS }), "Band", beat(54))).toBe(true);
  });

  it("believes a drum instrument and a drum's name", () => {
    expect(isUnwrittenDrumPart(part({ instrumentId: "drum.group" }), "Player", BEAT)).toBe(true);
    expect(isUnwrittenDrumPart(part(), "Schlagzeug", BEAT)).toBe(true);
  });

  it("knows drum numbers written as frets", () => {
    expect(isUnwrittenDrumPart(part({ tuning: GUITAR_STRINGS }), "Player", SHIFTED)).toBe(true);
    // Later edits moved notes to other strings, so only some still say it.
    const moved = SHIFTED + chord(note(106, { fret: 30, string: 0 })) + beat(35, 51) + beat(47);
    expect(isUnwrittenDrumPart(part({ tuning: GUITAR_STRINGS }), "Player", moved)).toBe(true);
    // A tambourine far above the staff.
    expect(isUnwrittenDrumPart(part({ tuning: GUITAR_STRINGS }), "Player", chord(note(118, { fret: 54 })))).toBe(true);
  });

  it("leaves everything else alone, however low it plays", () => {
    // The very same pitches, but nothing says they are drums.
    expect(isUnwrittenDrumPart(part(), "Piano", BEAT)).toBe(false);
    expect(isUnwrittenDrumPart(part({ instrumentId: "pluck.bass", tuning: strings(40, 45, 50, 55) }), "Bass",
      [36, 38, 42, 40].map((pitch) => chord(note(pitch, { fret: pitch - 33, string: 2 }))).join(""))).toBe(false);
    expect(isUnwrittenDrumPart(part({ instrumentId: "synth.bass", tuning: GUITAR_STRINGS }), "Synth", BEAT)).toBe(false);
    expect(isUnwrittenDrumPart(part({ instrumentId: "drum.timpani" }), "Timpani", beat(40, 45))).toBe(false);
    expect(isUnwrittenDrumPart(part({ instrumentId: "pitched-percussion.vibraphone" }), "Percussion", BEAT)).toBe(false);
    // Called percussion, but playing a tune.
    expect(isUnwrittenDrumPart(part(), "Percussion", beat(60) + beat(64) + beat(67))).toBe(false);
    expect(isUnwrittenDrumPart(part({ tuning: DRUM_STRINGS }), "Drums", "<Rest/>")).toBe(false);
  });
});

describe("writeAsDrums", () => {
  const CLEF = "<Clef><concertClefType>TAB</concertClefType><transposingClefType>TAB</transposingClefType></Clef>";

  it("turns a tab staff into a percussion staff with a kit", () => {
    const xml = score(part({ tuning: DRUM_STRINGS }), measure(voice(CLEF, BEAT)));
    const drums = writeAsDrums(xml, "2", [2]);
    const written = partOf(drums, "2");
    expect(written).toMatch(/<StaffType group="percussion">\s*<name>perc5Line<\/name>\s*<keysig>0<\/keysig>\s*<\/StaffType>\s*<defaultClef>PERC<\/defaultClef>/);
    expect(written).not.toMatch(/tablature|TAB|StringData/);
    expect(written.match(/<useDrumset>1<\/useDrumset>/g)).toHaveLength(1);
    expect(written).toMatch(/<Drum pitch="36">\s*<head>normal<\/head>\s*<line>7<\/line>[\s\S]*?<name>Bass Drum 1<\/name>/);
    const music = staffOf(drums, 2);
    expect(music).not.toMatch(/<Clef>|<fret>|<string>/);
    expect(pitchesOf(music)).toEqual([36, 42, 42, 38, 42, 42]);
    expect(music).toMatch(/<pitch>42<\/pitch>\s*<tpc>20<\/tpc>\s*<head>cross<\/head>/);
    expect(music).toMatch(/<pitch>38<\/pitch>\s*<tpc>16<\/tpc><\/Note>/);
    // The rest of the score is as it was.
    expect(partOf(drums, "1")).toBe(partOf(xml, "1"));
    expect(staffOf(drums, 1)).toBe(staffOf(xml, 1));
  });

  it("gives the drum key something to read", () => {
    const drums = writeAsDrums(score(part({ tuning: DRUM_STRINGS }), measure(voice(BEAT))), "2", [2]);
    expect(drumKeyEntries(drums, "2", [2]).map(({ name, line, head }) => [name, line, head])).toEqual([
      ["Hi-Hat", -1, "cross"], ["Snare", 3, undefined], ["Kick", 7, undefined]
    ]);
  });

  it("drops accidentals and dead notes, but keeps ghost notes and ties", () => {
    const accidental = "<Accidental><subtype>accidentalSharp</subtype></Accidental>";
    const tie = '<Spanner type="Tie"><Tie/><next><location><fractions>1/8</fractions></location></next></Spanner>';
    const music = voice(chord(note(38, { fret: 0, extra: `${accidental}${tie}<ghost>1</ghost>` })), chord(note(40, { fret: 0, extra: "<dead>1</dead><head>cross</head>" })));
    const drums = staffOf(writeAsDrums(score(part({ tuning: DRUM_STRINGS }), measure(music)), "2", [2]), 2);
    expect(drums).not.toMatch(/Accidental|<dead>|<head>/);
    expect(drums).toContain(`${tie}<ghost>1</ghost>`);
  });

  it("takes the string's own pitch off again", () => {
    const music = SHIFTED +
      // Moved to the top string, and cut off at MIDI's 127 (Guitar Pro's rimshot, 91).
      chord(note(121, { fret: 45, string: 0 })) + chord(note(127, { fret: 91 })) + chord(note(76, { fret: 76, string: 1 }));
    const drums = writeAsDrums(score(part({ tuning: GUITAR_STRINGS }), measure(voice(music))), "2", [2]);
    expect(pitchesOf(staffOf(drums, 2))).toEqual([35, 42, 42, 38, 42, 46, 57, 91, 76]);
  });

  it("gives Guitar Pro's own drums their names and noteheads", () => {
    const drums = writeAsDrums(score(part({ tuning: DRUM_STRINGS }), measure(voice(BEAT, beat(92), beat(98)))), "2", [2]);
    const names = drumKeyEntries(drums, "2", [2]).map((entry) => entry.name);
    expect(names).toContain("Half-Open Hi-Hat");
    expect(names).toContain("Crash 2 Choke");
    expect(staffOf(drums, 2)).toContain("<subtype>articStaccatoAbove</subtype>");
    expect(staffOf(drums, 2)).not.toContain("<fret>");
  });

  it("reads notes without a drum number as the cymbals such imports lost", () => {
    const music = voice(
      chord(note(0), note(36, { fret: 0 })),
      // Two at once are two cymbals, and next to a crash it is the other one.
      chord(note(0), note(0), note(36, { fret: 0 })), chord(note(0), note(49, { fret: 0 })),
      // Some still know their number.
      chord(note(0, { fret: 55, string: -2 }), note(0, { fret: 49, string: -2 })),
      beat(11, 36), BEAT);
    const drums = staffOf(writeAsDrums(score(part({ tuning: DRUM_STRINGS }), measure(music)), "2", [2]), 2);
    expect(pitchesOf(drums).slice(0, 11)).toEqual([49, 36, 49, 55, 36, 55, 49, 55, 49, 49, 36]);
  });

  it("points all stems down, but keeps two voices apart", () => {
    const hats = voice(beat(42), beat(42));
    const feet = voice(beat(36), beat(38));
    const stems = (...voices: string[]) => {
      const drums = staffOf(writeAsDrums(score(part({ tuning: DRUM_STRINGS }), measure(...voices)), "2", [2]), 2);
      return [...drums.matchAll(/<StemDirection>(\w+)<\/StemDirection>/g)].map((match) => match[1]);
    };
    expect(stems(voice(BEAT))).toEqual(["down", "down", "down", "down"]);
    expect(stems(hats, feet)).toEqual(["up", "up", "down", "down"]);
    expect(stems(feet, hats)).toEqual(["down", "down", "up", "up"]);
    expect(stems(voice(BEAT), voice("<Rest/>"))).toEqual(["down", "down", "down", "down"]);
  });

  it("draws no other percussion like a drum of the kit", () => {
    const drums = partOf(writeAsDrums(score(part({ tuning: DRUM_STRINGS }), measure(voice(BEAT))), "2", [2]), "2");
    const looks = new Map<string, number[]>();
    for (const match of drums.matchAll(/<Drum pitch="(\d+)">\s*<head>([^<]*)<\/head>\s*<line>(-?\d+)<\/line>/g)) {
      looks.set(`${match[2]} ${match[3]}`, [...looks.get(`${match[2]} ${match[3]}`) ?? [], Number(match[1])]);
    }
    const inKit = (pitch: number) => pitch >= 35 && pitch <= 59 && pitch !== 58;
    const alike = [...looks.values()].filter((pitches) => pitches.length > 1 && pitches.some(inKit));
    // The two snares and the two floor toms, as in MuseScore's own imports.
    expect(alike).toEqual([[38, 40], [41, 43]]);
  });

  it("only repairs the lost drums of a part that is a percussion staff already", () => {
    const kit = "<useDrumset>1</useDrumset>" + [[36, "Kick", 7, "normal"], [42, "Hat", -1, "xcircle"]].map(([pitch, name, line, head]) =>
      `<Drum pitch="${pitch}"><head>${head}</head><line>${line}</line><name>${name}</name></Drum>`).join("");
    const own = chord(note(36, { extra: "<head>slash</head>" }));
    const xml = score(part({ staff: '<StaffType group="percussion"><name>perc5Line</name></StaffType>', drums: kit }),
      measure(voice(own, chord(note(0, { fret: 42 })), chord(note(0)))));
    expect(hasLostDrums(staffOf(xml, 2))).toBe(true);
    const drums = writeAsDrums(xml, "2", [2]);
    expect(staffOf(drums, 2)).toContain(own);
    expect(staffOf(drums, 2)).not.toContain("StemDirection");
    expect(pitchesOf(staffOf(drums, 2))).toEqual([36, 42, 49]);
    // Its own drumset stays; only what it lacks is added.
    expect(staffOf(drums, 2)).toContain("<head>xcircle</head>");
    expect(partOf(drums, "2").match(/<Drum pitch="36">/g)).toHaveLength(1);
    expect(drumKeyEntries(drums, "2", [2]).map((entry) => entry.name)).toEqual(["Crash", "Hat", "Kick"]);
  });
});
