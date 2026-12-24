// Drum parts that a score does not write as drums. Older Guitar Pro and
// Songsterr imports keep the drum track as a piano (or on a tab staff), one note
// per drum number: 36 for the kick, 38 for the snare. The drummer then reads low
// piano notes. This recognises such a part and rewrites it, for its own voice
// only, as a percussion staff with a drum kit.
//
// What Guitar Pro leaves behind (counted over the band's 71 MuseScore 4 files):
// - A drum track has "strings" too, all tuned to the same pitch. No instrument
//   that is really played on strings has that.
// - A note's <fret> is its drum number: fret 36 on a string of a "piano".
// - Some imports added the string's own pitch to the notes on the lowest string
//   only, so a snare (38) sounds at 78 or 102 while the kick next to it is 35.
// - Some lost the number of a cymbal altogether, see LOST_CYMBALS.

import { GUITAR_PRO_DRUMS, restoreDrumArticulations, TPC } from "./mscx-drum-articulations.js";
import { withStem } from "./mscx-drum-stems.js";
import { mapPartStaves, withStaffType } from "./mscx-part-staves.js";

/**
 * General MIDI's drums (with GM2's additions from 27): name, staff line (0 = top
 * line, counted downwards), notehead. The kit itself is drawn as MuseScore's
 * current Guitar Pro import draws it, so these parts look like the band's other
 * drum parts. The import also puts most hand percussion on the snare's line with
 * the snare's notehead, and the splash on the crash; these old drum tracks have
 * them on the kit's own staff, so here each gets a look of its own.
 */
const KIT: ReadonlyMap<number, readonly [name: string, line: number, head?: string]> = new Map([
  [27, ["High Q", 3, "slash"]],
  [28, ["Slap", 3, "slash"]],
  [29, ["Scratch Push", 3, "slash"]],
  [30, ["Scratch Pull", 3, "slash"]],
  [31, ["Sticks", 3, "slash"]],
  [32, ["Square Click", 3, "slash"]],
  [33, ["Metronome Click", 3, "slash"]],
  [34, ["Metronome Bell", 3, "slash"]],
  [35, ["Acoustic Bass Drum", 8]],
  [36, ["Bass Drum 1", 7]],
  [37, ["Side Stick", 3, "cross"]],
  [38, ["Acoustic Snare", 3]],
  [39, ["Hand Clap", 3, "triangle-up"]],
  [40, ["Electric Snare", 3]],
  [41, ["Low Floor Tom", 6]],
  [42, ["Closed Hi-Hat", -1, "cross"]],
  [43, ["High Floor Tom", 6]],
  [44, ["Pedal Hi-Hat", 9, "cross"]],
  [45, ["Low Tom", 5]],
  [46, ["Open Hi-Hat", -1, "xcircle"]],
  [47, ["Low-Mid Tom", 4]],
  [48, ["Hi-Mid Tom", 2]],
  [49, ["Crash Cymbal 1", -2, "cross"]],
  [50, ["High Tom", 1]],
  [51, ["Ride Cymbal 1", 0, "cross"]],
  [52, ["Chinese Cymbal", -3, "heavy-cross-hat"]],
  [53, ["Ride Bell", 0, "diamond"]],
  [54, ["Tambourine", 2, "diamond"]],
  [55, ["Splash Cymbal", -4, "cross"]],
  [56, ["Cowbell", 0]],
  [57, ["Crash Cymbal 2", -3, "cross"]],
  [58, ["Vibraslap", 3, "slash"]],
  [59, ["Ride Cymbal 2", 2, "cross"]],
  [60, ["Hi Bongo", 8, "triangle-down"]],
  [61, ["Low Bongo", 9, "triangle-down"]],
  [62, ["Mute Hi Conga", 5, "cross"]],
  [63, ["Open Hi Conga", 4, "cross"]],
  [64, ["Low Conga", 6, "cross"]],
  [65, ["High Timbale", 8, "triangle-up"]],
  [66, ["Low Timbale", 9, "triangle-up"]],
  [67, ["High Agogo", 1, "triangle-up"]],
  [68, ["Low Agogo", 1, "triangle-down"]],
  [69, ["Cabasa", 3, "triangle-down"]],
  [70, ["Maracas", 3, "plus"]],
  [71, ["Short Whistle", 3, "slash"]],
  [72, ["Long Whistle", 3, "slash"]],
  [73, ["Short Guiro", 3, "slash"]],
  [74, ["Long Guiro", 3, "slash"]],
  [75, ["Claves", 3, "slash"]],
  [76, ["Hi Wood Block", 3, "slash"]],
  [77, ["Low Wood Block", 3, "slash"]],
  [78, ["Mute Cuica", 3, "slash"]],
  [79, ["Open Cuica", 3, "slash"]],
  [80, ["Mute Triangle", 3, "slash"]],
  [81, ["Open Triangle", 3, "slash"]],
  [82, ["Shaker", 3, "circled"]],
  [83, ["Sleigh Bell", 3, "slash"]],
  [84, ["Mark Tree", 3, "slash"]],
  [85, ["Castanets", 3, "slash"]],
  [86, ["Mute Surdo", 3, "slash"]],
  [87, ["Open Surdo", 3, "slash"]]
]);
const LOWEST_DRUM = 27;
const HIGHEST_GM_DRUM = 87;

/**
 * Guitar Pro's own drum numbers above General MIDI, and the General MIDI drum
 * each one is a variant of. restoreDrumArticulations gives them their looks.
 */
const GUITAR_PRO_BASE: ReadonlyMap<number, number> = new Map([
  [91, 38], [92, 42], [93, 51], [94, 51], [95, 55], [96, 52], [97, 49], [98, 57], [99, 56], [100, 56],
  [101, 56], [102, 56], [103, 56], [104, 60], [105, 60], [106, 61], [107, 61], [108, 64], [109, 64], [110, 63],
  [111, 54], [112, 54], [113, 54], [117, 69], [118, 70], [119, 70], [120, 70], [122, 82], [123, 84], [126, 59],
  [127, 59]
]);

/**
 * What a note without a drum number is. Imports of that time wrote pitch 0 for
 * the crash (49) and the splash (55): one of the band's files still has those
 * two numbers in the frets of its 251 pitch-0 notes, and none of the eleven
 * others has a 49 anywhere in the part, though most of these notes fall together
 * with the kick, often where a section starts. So a lost note is read as a crash,
 * and a second one in the same chord as the splash.
 */
const LOST_CYMBALS = [49, 55];

const KICKS = [35, 36];
const SNARES = [37, 38, 40, 91];
const CYMBALS = [42, 44, 46, 49, 51, 52, 53, 55, 57, 59, 92];

interface WrittenNote {
  pitch: number;
  fret?: number;
}

function writtenNote(body: string): WrittenNote {
  const fret = /<fret>(\d+)<\/fret>/.exec(body)?.[1];
  return { pitch: Number(/<pitch>(\d+)<\/pitch>/.exec(body)?.[1] ?? 0), fret: fret === undefined ? undefined : Number(fret) };
}

function writtenNotes(music: string): WrittenNote[] {
  return [...music.matchAll(/<Note>([\s\S]*?)<\/Note>/g)].map((match) => writtenNote(match[1]!));
}

function isDrumNumber(number: number | undefined): number is number {
  return number !== undefined && (KIT.has(number) || GUITAR_PRO_BASE.has(number));
}

/** A fret no fretted instrument has: a drum number. */
function isDrumFret(fret: number | undefined): fret is number {
  return fret !== undefined && fret >= KICKS[0]! && isDrumNumber(fret);
}

/** How far above their drum number the notes on the lowest string sound; 0 when they do not. */
function pitchShift(notes: WrittenNote[]): number {
  const shifts = new Map<number, number>();
  for (const { pitch, fret } of notes) {
    if (isDrumFret(fret) && pitch > fret) {
      shifts.set(pitch - fret, (shifts.get(pitch - fret) ?? 0) + 1);
    }
  }
  return [...shifts].sort((left, right) => right[1] - left[1])[0]?.[0] ?? 0;
}

/** The drum a note stands for; undefined when the import lost its number. */
function drumNumber({ pitch, fret }: WrittenNote, shift: number): number | undefined {
  if (pitch === 0) {
    return isDrumFret(fret) ? fret : undefined;
  }
  if (shift && pitch !== fret) {
    // MIDI ends at 127, where a high number plus the shift was cut off.
    if (isDrumFret(fret) && (pitch - fret === shift || pitch === 127)) {
      return fret;
    }
    // Moved to another string later, which changed the fret but not the pitch.
    if (pitch - shift >= KICKS[0]!) {
      return pitch - shift;
    }
  }
  return pitch < LOWEST_DRUM ? undefined : pitch;
}

/**
 * Whether a part on a normal or tab staff is really a drum part. `part` is its
 * `<Part>`, `music` the music of its staves. Pitches alone never decide: a bass
 * line lives on the same numbers.
 */
export function isUnwrittenDrumPart(part: string, name: string, music: string): boolean {
  const notes = writtenNotes(music);
  const shift = pitchShift(notes);
  const drums = notes.map((note) => drumNumber(note, shift)).filter((number) => number !== undefined);
  if (drums.length <= notes.length / 2 || drums.filter(isDrumNumber).length < drums.length * 0.9) {
    return false;
  }
  const instrumentId = /<instrumentId>([^<]*)<\/instrumentId>/.exec(part)?.[1] ?? "";
  // Drums that play melodies: their pitches are pitches.
  if (/timpani|steel|roto|octoban|^pitched-percussion/i.test(instrumentId) || /timpani|pauke|steel/i.test(name)) {
    return false;
  }
  const strings = [...(/<StringData>([\s\S]*?)<\/StringData>/.exec(part)?.[1] ?? "").matchAll(/<string\b[^>]*>(\d+)<\/string>/g)]
    .map((match) => match[1]);
  if (/^drum/.test(instrumentId) || (strings.length >= 4 && new Set(strings).size === 1)) {
    return true;
  }
  const numbered = notes.filter(({ pitch, fret }) => isDrumFret(fret) && (pitch === fret || pitch - fret === shift)).length;
  if (numbered >= notes.length * 0.9) {
    return true;
  }
  const share = (kind: number[]) => drums.filter((number) => kind.includes(number)).length / drums.length;
  const kit = share(KICKS) >= 0.05 && share(SNARES) >= 0.05 && share(CYMBALS) >= 0.05;
  return kit && (numbered >= notes.length / 4 || /drum|schlag|percussion/i.test(name));
}

/** Whether a percussion staff has notes whose drum the import lost (pitch 0 is no drum). */
export function hasLostDrums(music: string): boolean {
  return /<pitch>0<\/pitch>/.test(music);
}

/**
 * The score with part `partId` written as drums on its staves with notes
 * (`staffNumbers`, global): percussion staff and clef, a drumset, every note on
 * its drum with the drum's notehead, stems the way a drummer reads them, and
 * nothing left of the tab or the piano (frets, strings, accidentals; a "dead"
 * note's cross would say side stick). Everything else stays as it is.
 *
 * A part that already has a percussion staff only gets its lost drums back
 * (see hasLostDrums).
 */
export function writeAsDrums(xml: string, partId: string, staffNumbers: number[]): string {
  const lastPart = xml.lastIndexOf("</Part>");
  if (lastPart < 0 || !staffNumbers.length) {
    return xml;
  }
  const musicStart = lastPart + "</Part>".length;
  const music = xml.slice(musicStart);
  const isDrumStaff = (number: string) => staffNumbers.includes(Number(number));
  const notes = [...music.matchAll(MUSIC_STAFF)].filter((match) => isDrumStaff(match[1]!)).flatMap((match) => writtenNotes(match[0]));
  const shift = pitchShift(notes);
  const used = new Set(notes.map((note) => drumNumber(note, shift)).filter((number) => number !== undefined));

  let kit: Kit = new Map();
  let onlyLost = false;
  const parts = xml.slice(0, musicStart).replace(/<Part id="([^"]+)">[\s\S]*?<\/Part>/g, (part, id: string) => {
    if (id !== partId) {
      return part;
    }
    onlyLost = /<StaffType group="percussion"/.test(part);
    const written = withKit(mapPartStaves(part, percussionStaff), used);
    kit = readKit(written);
    return written;
  });
  const rewritten = music.replace(MUSIC_STAFF, (staff, number: string) => {
    if (!isDrumStaff(number)) {
      return staff;
    }
    const drums = staff.replace(/<Chord>[\s\S]*?<\/Chord>/g, (chord) => drumChord(chord, shift, kit, onlyLost));
    return onlyLost ? drums : drums
      .replace(/\s*<Clef>[\s\S]*?<\/Clef>/g, "")
      .replace(/<Measure\b[\s\S]*?<\/Measure>/g, (measure) => drumStems(measure, kit));
  });
  // The frets left in drumChord are the Guitar Pro numbers this looks for.
  return restoreDrumArticulations(parts + rewritten, staffNumbers).replace(MUSIC_STAFF, (staff, number: string) =>
    isDrumStaff(number) ? staff.replace(/\s*<fret>\d+<\/fret>/g, "") : staff);
}

const MUSIC_STAFF = /<Staff id="(\d+)">[\s\S]*?(?=<Staff id="|<\/Score>)/g;

function percussionStaff(staff: string): string {
  return /<StaffType group="percussion"/.test(staff)
    ? staff
    : withStaffType(staff, "<StaffType group=\"percussion\">\n          <name>perc5Line</name>\n          <keysig>0</keysig>\n          </StaffType>\n        <defaultClef>PERC</defaultClef>");
}

/** The part with a drumset: its own if it has one, plus every drum that is missing there. */
function withKit(part: string, used: Set<number>): string {
  const present = new Set([...part.matchAll(/<Drum pitch="(\d+)">/g)].map((match) => Number(match[1])));
  const unknown = [...used].filter((number) => number > HIGHEST_GM_DRUM && !GUITAR_PRO_BASE.has(number));
  const drums = [...KIT.keys(), ...unknown].filter((number) => !present.has(number)).map((number) => {
    const [name, line, head] = KIT.get(number) ?? [`Drum ${number}`, 3];
    return [
      `        <Drum pitch="${number}">`,
      `<head>${head ?? "normal"}</head>`,
      `<line>${line}</line>`,
      "<voice>0</voice>",
      `<name>${name}</name>`,
      "<stem>2</stem>",
      "</Drum>"
    ].join("\n          ");
  });
  return part
    .replace(/\s*<StringData>[\s\S]*?<\/StringData>/, "")
    .replace(/\s*<useDrumset>[^<]*<\/useDrumset>/, "")
    .replace(/\s*<clef>[^<]*<\/clef>/g, "")
    .replace(/\s*<\/Instrument>/, (end) => `\n        <useDrumset>1</useDrumset>${drums.length ? `\n${drums.join("\n")}` : ""}${end}`);
}

/** How the part's drumset draws each drum. */
type Kit = Map<number, { head: string; line: number }>;

function readKit(part: string): Kit {
  return new Map([...part.matchAll(/<Drum pitch="(\d+)">([\s\S]*?)<\/Drum>/g)].map((match) => [Number(match[1]), {
    head: /<head>([^<]*)<\/head>/.exec(match[2]!)?.[1] ?? "normal",
    line: Number(/<line>(-?\d+)<\/line>/.exec(match[2]!)?.[1] ?? 0)
  }]));
}

function drumChord(chord: string, shift: number, kit: Kit, onlyLost: boolean): string {
  const played = new Set(writtenNotes(chord).map((note) => drumNumber(note, shift)));
  return chord.replace(/<Note>([\s\S]*?)<\/Note>/g, (note, body: string) => {
    const written = writtenNote(body);
    if (onlyLost && written.pitch !== 0) {
      return note;
    }
    let number = drumNumber(written, shift);
    if (number === undefined) {
      number = LOST_CYMBALS.find((cymbal) => !played.has(cymbal)) ?? LOST_CYMBALS[0]!;
      played.add(number);
    }
    const guitarPro = GUITAR_PRO_DRUMS.has(number) && GUITAR_PRO_BASE.has(number) ? number : undefined;
    const pitch = guitarPro === undefined ? number : GUITAR_PRO_BASE.get(guitarPro)!;
    const head = kit.get(pitch)?.head ?? "normal";
    const drum = [
      `<pitch>${pitch}</pitch>`,
      `<tpc>${TPC[pitch % 12]}</tpc>`,
      ...(head === "normal" ? [] : [`<head>${head}</head>`]),
      ...(guitarPro === undefined ? [] : [`<fret>${guitarPro}</fret>`])
    ].join("\n              ");
    return `<Note>${body
      .replace(/\s*<Accidental>[\s\S]*?<\/Accidental>/g, "")
      .replace(/\s*<(tpc2?|head|fret|string|dead)>[^<]*<\/\1>/g, "")
      .replace(/<pitch>\d+<\/pitch>/, drum)}</Note>`;
  });
}

/**
 * Stems down, all drums of a beat on one, as in Songsterr's drum tabs. Where a
 * bar has two voices, the one with the higher drums (cymbals over kick and
 * snare) turns up instead, or the beams of both would run through each other.
 */
function drumStems(measure: string, kit: Kit): string {
  const height = (voice: string) => {
    const lines = writtenNotes(voice).map(({ pitch }) => kit.get(pitch)?.line ?? 0);
    return lines.length ? lines.reduce((sum, line) => sum + line, 0) / lines.length : undefined;
  };
  const heights = (measure.match(VOICE) ?? []).map(height);
  const playing = heights.filter((line) => line !== undefined);
  const top = playing.length > 1 ? heights.indexOf(Math.min(...playing)) : -1;
  let index = 0;
  return measure.replace(VOICE, (voice) => {
    const stem = index++ === top ? "up" : "down";
    return voice.replace(/<Chord>[\s\S]*?<\/Chord>/g, (chord) => withStem(chord, stem));
  });
}

const VOICE = /<voice>[\s\S]*?<\/voice>/g;
