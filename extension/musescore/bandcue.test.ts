import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { describe, expect, it } from "vitest";

// There is no QML engine here, but the handlers are plain JavaScript: these
// tests run the plugin's own code, lifted out of the file, against a stand-in
// for MuseScore's playback position and the clock.
const plugin = readFileSync(fileURLToPath(new URL("./bandcue.qml", import.meta.url)), "utf8").replaceAll("\r\n", "\n");

/** The body of `name: { ... }` or `function name(...) { ... }` after `from`. */
function body(name: string, from = 0): string {
  const start = plugin.indexOf(name, from);
  expect(start, name).toBeGreaterThan(-1);
  const open = plugin.indexOf("{", start);
  let depth = 0;
  for (let index = open; index < plugin.length; index += 1) {
    if (plugin[index] === "{") depth += 1;
    if (plugin[index] === "}" && --depth === 0) {
      return plugin.slice(open + 1, index);
    }
  }
  throw new Error(`unbalanced ${name}`);
}

describe("BandCue Bridge notices when a song ends", () => {
  const timer = plugin.indexOf("id: endTimer");

  /** Plays `positions` (one per 500 ms tick) and returns what the plugin reported, by tick. */
  function follow(positions: number[], tickMs = 500) {
    const reports: { tick: number; playback: string }[] = [];
    let tick = -1;
    const root = {
      playbackRunning: true,
      endTimeoutMs: Number(plugin.match(/property int endTimeoutMs: (\d+)/)?.[1]),
      rewoundTimeoutMs: Number(plugin.match(/property int rewoundTimeoutMs: (\d+)/)?.[1]),
      playPosition: () => positions[tick],
      sendStatus: (playback: string) => reports.push({ tick, playback }),
      log: () => undefined
    };
    const context = vm.createContext({
      root, lastPosition: 0, stillSince: 0, isNaN, NaN,
      Date: { now: () => 1_000_000 + (tick + 1) * tickMs }
    });
    vm.runInContext(body("onRunningChanged", timer), context);
    const onTriggered = vm.compileFunction(body("onTriggered", timer), [], { parsingContext: context });
    for (tick = 0; tick < positions.length && root.playbackRunning; tick += 1) {
      onTriggered();
    }
    return { reports, running: root.playbackRunning };
  }
  const moving = (count: number, from = 0) => Array.from({ length: count }, (_, index) => from + index / 1000);

  it("runs only while a song it started is playing", () => {
    expect(plugin.slice(timer, timer + 200)).toContain("running: root.playbackRunning && !root.dormant");
  });

  it("stays quiet while the position moves", () => {
    expect(follow(moving(200))).toEqual({ reports: [], running: true });
  });

  it("reports stopped once the position has stood still for two seconds", () => {
    // Ten seconds of music, then somebody pauses it.
    const { reports, running } = follow([...moving(20), ...Array(20).fill(0.019)]);
    expect(running).toBe(false);
    expect(reports).toHaveLength(1);
    expect(reports[0].playback).toBe("stopped");
    expect(reports[0].tick - 20).toBeGreaterThanOrEqual(3);
    expect(reports[0].tick - 20).toBeLessThanOrEqual(5);
  });

  it("does not wait that long once MuseScore has rewound to the start, as it does after a song", () => {
    const { reports } = follow([...moving(20, 0.98), ...Array(20).fill(0)]);
    expect(reports).toEqual([{ tick: 21, playback: "stopped" }]);
  });

  it("goes on when somebody sends the playing song back to the start", () => {
    expect(follow([...moving(20, 0.5), 0, ...moving(20, 0.001)]).reports).toEqual([]);
  });

  it("does not end a song over a short hiccup, or a jump back to an earlier bar", () => {
    const hiccup = [...moving(10), 0.009, 0.009, 0.009, ...moving(10, 0.01)];
    const jump = [...moving(10, 0.1), ...moving(10, 0.05)];
    expect(follow(hiccup).reports).toEqual([]);
    expect(follow(jump).reports).toEqual([]);
  });

  it("judges by the clock, not by the ticks, which run fast inside MuseScore", () => {
    const { reports } = follow([...moving(20), ...Array(40).fill(0.019)], 250);
    expect((reports[0].tick - 19) * 250).toBeGreaterThanOrEqual(2000);
  });

  it("treats a position it can no longer read as standing still", () => {
    expect(follow([...moving(10), ...Array(10).fill(NaN)]).reports).toEqual([expect.objectContaining({ playback: "stopped" })]);
  });

  it("tells the helper whether it can, and what is playing when it connects", () => {
    expect(body("function sendStatus(playback)")).toContain("tracksPlayback: !isNaN(root.playPosition())");
    expect(body("function connect()")).toContain('root.sendStatus(root.playbackRunning ? "playing" : "stopped")');
  });
});
