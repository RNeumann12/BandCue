import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PlaybackKnowledge, PlayGate, mayPrepareSong, songForPlugin } from "./musescore-run.js";
import type { SetlistSong, TransportState } from "../shared/protocol.js";

describe("PlayGate", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("runs the Play when its time comes", () => {
    const gate = new PlayGate();
    const play = vi.fn();
    gate.schedule(500, play);

    vi.advanceTimersByTime(499);
    expect(play).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(play).toHaveBeenCalledOnce();
    expect(play.mock.calls[0][0].aborted).toBe(false);
  });

  it("never runs a Play that was called off during its count-in", () => {
    const gate = new PlayGate();
    const play = vi.fn();
    gate.schedule(500, play);
    gate.cancel();

    vi.advanceTimersByTime(5000);
    expect(play).not.toHaveBeenCalled();
  });

  it("tells a Play that is already under way that it was called off", () => {
    const gate = new PlayGate();
    let signal: AbortSignal | undefined;
    gate.schedule(0, (given) => {
      signal = given;
    });
    vi.advanceTimersByTime(0);
    expect(signal?.aborted).toBe(false);

    gate.cancel();
    expect(signal?.aborted).toBe(true);
  });

  it("lets a newer Play replace the one before it without touching the newer one", () => {
    const gate = new PlayGate();
    const first = vi.fn();
    const second = vi.fn();
    gate.schedule(100, first);
    gate.schedule(100, second);

    vi.advanceTimersByTime(100);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledOnce();
    expect(second.mock.calls[0][0].aborted).toBe(false);
  });

  it("runs a Play without any count-in left right away", () => {
    const gate = new PlayGate();
    const play = vi.fn();
    gate.schedule(-300, play);
    vi.advanceTimersByTime(0);
    expect(play).toHaveBeenCalledOnce();
  });
});

describe("PlaybackKnowledge", () => {
  it("never reports a playback it only assumes, so the room can end the song by its length", () => {
    const playback = new PlaybackKnowledge();
    expect(playback.reported(false)).toBe("unknown");

    playback.set("playing", false);
    expect(playback.reported(false)).toBe("unknown");
    // A bridge that is attached but does not follow playback changes nothing.
    expect(playback.reported(true)).toBe("unknown");
    expect(playback.detail(false)).toContain("song's length");
  });

  it("reports what a bridge sees, for as long as the bridge is there", () => {
    const playback = new PlaybackKnowledge();
    playback.set("playing", true);
    expect(playback.reported(true)).toBe("playing");
    expect(playback.reported(false)).toBe("unknown");
  });

  it("reports stopped either way: a Stop that was sent is not a guess about the future", () => {
    const playback = new PlaybackKnowledge();
    playback.set("stopped", false);
    expect(playback.reported(false)).toBe("stopped");
    playback.set("stopped", true);
    expect(playback.reported(true)).toBe("stopped");
  });
});

describe("songs and a running transport", () => {
  const song = (id: string, extra: Partial<SetlistSong> = {}): SetlistSong => ({
    id, title: id, sourceType: "musescore", source: `${id}.mscz`, ...extra
  });
  const running: TransportState = {
    status: "running", action: "play", sequenceId: 4, song: { id: "a", tempoPercent: 80, startMeasure: 5 }
  };

  it("prepares the next song only once nothing is running", () => {
    expect(mayPrepareSong({ status: "stopped", sequenceId: 1 }, "b")).toBe(true);
    expect(mayPrepareSong(running, "b")).toBe(false);
    expect(mayPrepareSong({ ...running, status: "scheduled" }, "b")).toBe(false);
  });

  it("lets a change to the running song itself through", () => {
    expect(mayPrepareSong(running, "a")).toBe(true);
  });

  it("holds back while it does not know what the room is doing", () => {
    expect(mayPrepareSong(undefined, "a")).toBe(false);
    // An older coordinator does not say which song is running.
    expect(mayPrepareSong({ ...running, song: undefined }, undefined)).toBe(false);
  });

  it("sets a plugin that attaches mid-song to the running song, as it was started", () => {
    const setlist = [song("a", { tempoPercent: 100 }), song("b", { tempoPercent: 60 })];
    expect(songForPlugin(running, setlist[1], setlist)).toMatchObject({ id: "a", tempoPercent: 80, startMeasure: 5 });
    // Also when the running song has left the setlist meanwhile.
    expect(songForPlugin(running, setlist[1], [setlist[1]])).toMatchObject({ id: "a", tempoPercent: 80 });
  });

  it("sets it to the selected song otherwise", () => {
    const setlist = [song("a"), song("b", { tempoPercent: 60 })];
    expect(songForPlugin({ status: "stopped", sequenceId: 5 }, setlist[1], setlist)).toBe(setlist[1]);
    expect(songForPlugin(undefined, undefined, [])).toBeUndefined();
  });
});
