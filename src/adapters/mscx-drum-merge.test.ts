import { describe, expect, it } from "vitest";
import { mergeDrumVoices } from "./mscx-drum-merge.js";

const note = (pitch: number) => `<Note><pitch>${pitch}</pitch></Note>`;
/** `chord("eighth.", 36, 42)`: kick and hi-hat, a dotted eighth. */
const value = (written: string) =>
  `${written.endsWith(".") ? "<dots>1</dots>" : ""}<durationType>${written.replace(".", "")}</durationType>`;
const chord = (written: string, ...pitches: number[]) => `<Chord>${value(written)}${pitches.map(note).join("")}</Chord>`;
const rest = (written: string) => `<Rest>${value(written)}</Rest>`;
const voice = (...elements: string[]) => `<voice>${elements.join("")}</voice>`;
const bar = (...voices: string[]) => `<Measure>${voices.join("")}</Measure>`;

const score = (...bars: string[]) => `<museScore><Score>
  <Part id="1"><Staff><StaffType group="percussion"></StaffType></Staff></Part>
  <Part id="2"><Staff><StaffType group="pitched"></StaffType></Staff></Part>
  <Staff id="1">${bars.join("")}</Staff>
  <Staff id="2">${bar(voice(chord("half", 64), rest("half")), voice(rest("half"), chord("half", 60)))}</Staff>
  </Score></museScore>`;

/** The drum staff's bars in short: `[36+42]eighth`, `r:16th`, voices joined by ` | `. */
function drums(xml: string): string[] {
  const staff = /<Staff id="1">([\s\S]*?)<\/Staff>\s*<Staff id="2">/.exec(xml)![1]!;
  return [...staff.matchAll(/<Measure>([\s\S]*?)<\/Measure>/g)].map((measure) =>
    [...measure[1]!.matchAll(/<voice>([\s\S]*?)<\/voice>/g)].map((entry) =>
      [...entry[1]!.matchAll(/<(Chord|Rest|Tuplet|location|Dynamic)>([\s\S]*?)<\/\1>|<endTuplet\/>/g)].map(([element, tag]) => {
        const type = `${/<durationType>([^<]+)/.exec(element)?.[1]}${".".repeat(Number(/<dots>(\d)/.exec(element)?.[1] ?? 0))}`;
        switch (tag) {
          case "Chord": return `[${[...element.matchAll(/<pitch>(\d+)/g)].map((match) => match[1]).join("+")}]${type}`;
          case "Rest": return `${element.includes("<visible>0") ? "hidden" : "r"}:${type}`;
          case "Tuplet": return "(";
          case "location": return `@${/<fractions>([^<]+)/.exec(element)![1]}`;
          case "Dynamic": return /<subtype>([^<]+)/.exec(element)![1];
          default: return ")";
        }
      }).join(" ")).join(" | "));
}

const merged = (bars: string[], options?: { fillShortRests?: boolean }) => drums(mergeDrumVoices(score(...bars), [1], options).xml);

describe("mergeDrumVoices", () => {
  it("puts hands and feet into one voice, without the rests between the kicks", () => {
    const hands = voice(...Array.from({ length: 8 }, (_, index) => chord("eighth", ...(index % 4 === 2 ? [38, 42] : [42]))));
    const feet = voice(chord("eighth", 36), rest("eighth"), rest("quarter"), chord("eighth", 36), chord("eighth", 36), rest("quarter"));
    expect(merged([bar(hands, feet)])).toEqual([
      "[36+42]eighth [42]eighth [38+42]eighth [42]eighth [36+42]eighth [36+42]eighth [38+42]eighth [42]eighth"
    ]);
  });

  it("shortens a held note where another drum comes in, down to a 32nd", () => {
    // "Face to Face": the kick a 32nd after beat 4, with a 32nd rest written before it.
    const hands = voice(rest("half."), chord("quarter", 42));
    const feet = voice(chord("quarter", 38), rest("16th"), chord("16th", 42), chord("16th", 42), chord("16th", 42),
      chord("eighth", 36), chord("eighth", 42), rest("32nd"), chord("16th.", 36), chord("eighth", 42));
    expect(merged([bar(hands, feet)])).toEqual([
      // Beat 2 starts with a rest of its own: nobody plays there.
      "[38]quarter r:16th [42]16th [42]16th [42]16th [36]eighth [42]eighth [42]32nd [36]16th. [42]eighth"
    ]);
  });

  it("drops a second voice that is only rests", () => {
    const quarterRests = voice(rest("quarter"), rest("quarter"), rest("quarter"), rest("quarter"));
    const measureRest = "<Rest><durationType>measure</durationType><duration>4/4</duration></Rest>";
    expect(merged([
      bar(voice(chord("half", 36), chord("half", 38)), quarterRests),
      bar(voice(measureRest), quarterRests)
    ])).toEqual(["[36]half [38]half", "r:measure"]);
  });

  it("writes a drum both voices play once, and keeps the marks of both", () => {
    const accented = chord("quarter", 38).replace("<Note>", "<Articulation><subtype>articAccentAbove</subtype></Articulation><Note>");
    const { xml } = mergeDrumVoices(score(bar(
      voice(chord("quarter", 42, 49), rest("half.")),
      voice(accented.replace("</Chord>", `${note(42)}</Chord>`), rest("half."))
    )), [1]);
    expect(drums(xml)).toEqual(["[38+42+49]quarter r:quarter r:half"]);
    expect(xml).toContain("articAccentAbove");
  });

  it("keeps two lost drums (pitch 0), which are not the same drum", () => {
    expect(merged([bar(voice(chord("whole", 0)), voice(chord("whole", 0, 36)))])).toEqual(["[0+0+36]whole"]);
  });

  it("points parentheses at the same drum after the merge", () => {
    const ghost = "<NoteParenGroup><Notes><NoteIdx>0</NoteIdx></Notes></NoteParenGroup>";
    const { xml } = mergeDrumVoices(score(bar(
      voice(chord("whole", 42).replace("</Chord>", `${ghost}</Chord>`)),
      voice(chord("whole", 36))
    )), [1]);
    expect(drums(xml)).toEqual(["[36+42]whole"]);
    expect(xml).toContain("<NoteIdx>1</NoteIdx>");
  });

  it("lets the other voice's drums join a tuplet, and leaves a bar alone when they do not fall on it", () => {
    const triplet = ["<Tuplet><normalNotes>2</normalNotes><actualNotes>3</actualNotes></Tuplet>",
      chord("eighth", 38), chord("eighth", 38), rest("eighth"), "<endTuplet/>"];
    expect(merged([
      bar(voice(chord("quarter", 42), rest("half.")), voice(...triplet, rest("half."))),
      bar(voice(chord("eighth", 42), chord("eighth", 42), rest("half.")), voice(...triplet, rest("half.")))
    ])).toEqual([
      "( [38+42]eighth [38]eighth r:eighth ) r:quarter r:half",
      "[42]eighth [42]eighth r:half. | ( [38]eighth [38]eighth r:eighth ) r:half."
    ]);
  });

  it("keeps dynamics and gaps where they stood", () => {
    const loud = "<Dynamic><subtype>f</subtype></Dynamic>";
    const gap = "<location><fractions>1/4</fractions></location>";
    expect(merged([bar(
      voice(chord("half", 42), chord("half", 42)),
      voice(gap, loud, gap, chord("quarter", 36), gap)
    )])).toEqual(["[42]half @-1/4 f @1/4 [36+42]half"]);
  });

  it("hides a rest that was hidden in every voice", () => {
    const hidden = "<Rest><visible>0</visible><durationType>half</durationType></Rest>";
    expect(merged([bar(voice(chord("half", 42), hidden), voice(chord("half", 36), hidden))])).toEqual(["[36+42]half hidden:half"]);
  });

  it("fills short rests in one-voice bars only when asked to", () => {
    const bars = [
      bar(voice(chord("16th", 38), rest("16th"), chord("16th", 42), chord("16th", 42), chord("eighth", 36), rest("eighth"), rest("half"))),
      // A rest on the beat stays: nobody plays there.
      bar(voice(rest("eighth"), chord("eighth", 42), rest("eighth"), chord("eighth", 42), rest("half")))
    ];
    expect(merged(bars, { fillShortRests: true })).toEqual([
      "[38]eighth [42]16th [42]16th [36]quarter r:half",
      "r:eighth [42]eighth r:eighth [42]eighth r:half"
    ]);
    expect(mergeDrumVoices(score(...bars), [1])).toEqual({ xml: score(...bars), mergedStaves: [] });
  });

  it("counts in dotted beats in 6/8", () => {
    const sig = "<TimeSig><sigN>6</sigN><sigD>8</sigD></TimeSig>";
    expect(merged([bar(
      voice(sig, chord("eighth", 42), chord("eighth", 42), chord("eighth", 42), rest("quarter.")),
      voice(chord("eighth", 36), rest("quarter"), rest("quarter."))
    )])).toEqual(["[36+42]eighth [42]eighth [42]eighth r:quarter."]);
  });

  it("leaves bars it cannot read as they are", () => {
    const repeat = "<MeasureRepeat><durationType>measure</durationType><duration>4/4</duration></MeasureRepeat>";
    const overlapping = [chord("whole", 42), "<location><fractions>-1/4</fractions></location>", rest("quarter")];
    const xml = score(bar(voice(repeat), voice(rest("whole"))), bar(voice(...overlapping), voice(chord("whole", 36))));
    expect(mergeDrumVoices(xml, [1], { fillShortRests: true })).toEqual({ xml, mergedStaves: [] });
  });

  it("names the staves it merged and leaves the others alone", () => {
    const xml = score(bar(voice(chord("whole", 42)), voice(chord("whole", 36))));
    const result = mergeDrumVoices(xml, [1]);
    expect(result.mergedStaves).toEqual([1]);
    const guitar = (text: string) => text.slice(text.indexOf('<Staff id="2">'));
    expect(guitar(result.xml)).toBe(guitar(xml));
  });
});
