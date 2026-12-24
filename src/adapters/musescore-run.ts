import type { AdapterPlaybackState, SetlistSong, TransportState } from "../shared/protocol.js";

// What the MuseScore helper has to keep straight while a song is running, kept
// apart from the helper itself so it can be tested without a room connection, a
// MuseScore window, or a PowerShell spawn.

/**
 * Holds the one Play that is still on its way to MuseScore, and calls it off
 * when a newer command arrives. A Play spends its count-in in timers and
 * PowerShell waits; without this, a Stop pressed meanwhile ran first, and the
 * Play then started MuseScore alone on the old downbeat.
 *
 * Keyed by the Play itself rather than by its sequence number: a restarted
 * coordinator counts from the beginning again, so numbers cannot say which of
 * two commands is the newer one.
 */
export class PlayGate {
  private controller?: AbortController;
  private timer?: NodeJS.Timeout;

  /** Runs `play` after `delayMs` unless a newer command calls it off first. */
  schedule(delayMs: number, play: (signal: AbortSignal) => void): void {
    this.cancel();
    const controller = new AbortController();
    this.controller = controller;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      play(controller.signal);
    }, Math.max(0, delayMs));
  }

  /** Calls the pending Play off, however far it has got. */
  cancel(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.controller?.abort();
    this.controller = undefined;
  }
}

/**
 * MuseScore's playback as far as this helper knows it, and whether anybody is
 * watching it.
 *
 * "Playing" because a key was sent is a guess that nothing ever takes back: with
 * keyboard control MuseScore does not say when a song ends. The room lets a
 * player that says "playing" overrule the song's length, so a guess must not
 * reach it as if it were seen -- the song would never end.
 */
export class PlaybackKnowledge {
  private state: AdapterPlaybackState = "unknown";
  private observed = false;

  /** @param observed whether whoever says so also notices when it changes. */
  set(state: AdapterPlaybackState, observed: boolean): void {
    this.state = state;
    this.observed = observed;
  }

  /** @param watching whether the source of an observed state is still there. */
  reported(watching: boolean): AdapterPlaybackState {
    return this.state === "playing" && !(this.observed && watching) ? "unknown" : this.state;
  }

  detail(watching: boolean): string {
    if (this.observed && watching) {
      return "Playback state was reported through the local MuseScore bridge";
    }
    if (this.state === "playing") {
      return "MuseScore was started, but it does not say when the song ends; the room goes by the song's length";
    }
    if (this.state === "unknown") {
      return "Playback state is unknown until this helper successfully sends a play or stop command";
    }
    return `Playback is inferred ${this.state} from the last successful BandCue command`;
  }
}

/**
 * Whether the plugin may be set to the selected song now. It applies a song's
 * tempo at once, so while the band plays one song, the next one has to wait. A
 * change to the running song itself goes through.
 */
export function mayPrepareSong(transport: TransportState | undefined, songId: string | undefined): boolean {
  return transport?.status === "stopped" ||
    (transport?.song !== undefined && transport.song.id === songId);
}

/**
 * The song a plugin that attaches now should be set to: the one that is
 * running, as it was started, or the selected one.
 */
export function songForPlugin(
  transport: TransportState | undefined,
  selected: SetlistSong | undefined,
  setlist: SetlistSong[]
): SetlistSong | undefined {
  const run = transport?.status === "stopped" ? undefined : transport?.song;
  if (!run || run.id === selected?.id) {
    return selected;
  }
  const song = setlist.find((candidate) => candidate.id === run.id)
    ?? { id: run.id, title: "", sourceType: "musescore" as const };
  return { ...song, tempoPercent: run.tempoPercent, startMeasure: run.startMeasure };
}
