import { randomUUID } from "node:crypto";
import type WebSocket from "ws";
import type {
  AdapterStatus,
  AdapterTempoStatus,
  AdapterCommandStatus,
  CalibrationUpdate,
  ClientHello,
  ClientMessage,
  CurrentSongState,
  CurrentSongUpdate,
  ExternalCue,
  OpenSongCommand,
  OpenSongRequest,
  RemovedDevice,
  RoomClientSummary,
  RoomState,
  ScoreImportJob,
  ScoreImportProgress,
  ScoreImportRequest,
  ScoreAvailability,
  ScoreExportReport,
  ScoreImport,
  ScoreImportAvailability,
  SafetyState,
  SafetyUpdate,
  ServerMessage,
  SetlistSong,
  SongDurationSource,
  StopReason,
  SetlistState,
  SetlistUpdate,
  TransportCommand,
  TransportRequest,
  TransportState
} from "../shared/protocol.js";
import type { HelixScheduleInfo } from "../shared/transport.js";
import {
  DEFAULT_SCHEDULE_DELAY_MS,
  HELIX_MAX_CUE_AGE_MS,
  MANUAL_OFFSET_LIMIT_MS,
  MAX_SCHEDULE_DELAY_MS,
  MAX_START_MEASURE,
  clampHelixOffsetMs,
  decideTransportRequest,
  hasReadyTransportCapability,
  helixCueElapsedMs,
  helixMinimumDelayMs,
  helixScheduleInfo,
  sanitizeHelixBeatsPerMeasure,
  sanitizeHelixBpm,
  sanitizeHelixTargetMeasure,
  sanitizeStartMeasure,
  scheduleDelayForClients
} from "../shared/transport.js";
import {
  appliesToMuseScore,
  appliesToSongsterr,
  hasScoreView,
  museScoreReference,
  songsterrImportTargets,
  songsterrReferences
} from "../shared/song-sources.js";

interface RoomClient extends RoomClientSummary {
  socket?: WebSocket;
  /** The device's network address, only used to recognise it when it returns. */
  address?: string;
}

/** A device the host took out of the room, and how to recognise it. */
interface RemovedDeviceEntry extends Omit<RemovedDevice, "connected"> {
  key: string;
}

// The adapter converts the Windows input time with a continuously blended clock
// offset. A healthy estimate can briefly lead the coordinator by a few
// milliseconds, especially between sync samples. Treat that bounded skew as
// "now"; a materially future timestamp is still rejected.
export const EXTERNAL_HOTKEY_FUTURE_TOLERANCE_MS = 250;

type ClientClock = NonNullable<RoomClientSummary["clock"]>;

interface RecentClock {
  clock: ClientClock;
  savedAt: number;
}

const RECENT_CLOCK_TTL_MS = 30_000;
const PLAYBACK_END_SETTLE_MS = 750;
// A connected client sends clockSync at ~1 Hz (faster during warm-up), so silence
// for longer than this means the socket is half-open (Wi-Fi drop, laptop sleep,
// Android Doze, killed app) even though no TCP FIN ever arrived. The periodic
// sweep evicts such clients so the room list stays truthful. It never stops
// playback -- see removeClient.
const CLIENT_IDLE_TIMEOUT_MS = 12_000;
// How long the duration-based auto-stop waits before looking again when an
// adapter is still reporting playback past the song's expected end.
const AUTO_STOP_RECHECK_MS = 2_000;
const LIVENESS_SWEEP_INTERVAL_MS = 4_000;
export const MAX_SETLIST_SONGS = 500;
const MAX_SCORE_IMPORT_JOBS = 20;
const MAX_CLIENT_ERROR_LOGS = 5;
const DEVICE_REMOVED_MESSAGE =
  "The host removed this device from the room. The host page can let it back in, under Devices.";

/**
 * What the coordinator keeps across restarts: the setlist and the current song.
 * The room is the one place every host page and device reads them from, so a
 * coordinator restart must not leave it empty until some host browser happens
 * to republish its copy.
 */
export interface PersistedRoomState {
  setlist: SetlistState;
  currentSong?: CurrentSongState;
  /**
   * The last export of each song's own MuseScore score, so the notes stay
   * readable after a coordinator restart until the MuseScore laptop is back.
   */
  scores?: RememberedScore[];
}

interface RememberedScore {
  songId: string;
  scoreId: string;
  /** The song's MuseScore reference when it was exported (see museScoreReference). */
  reference: string;
  exporterVersion: number;
}

export class RoomController {
  private readonly clients = new Map<string, RoomClient>();
  /** Devices the host took out of the room, by entry id. Not kept across restarts. */
  private readonly removedDevices = new Map<string, RemovedDeviceEntry>();
  /**
   * Removed devices that are connected all the same: players reconnect on their
   * own within seconds, so turning them away would only make them knock again
   * and again. They are not part of the room -- no commands, no room state,
   * nothing waits for them -- and come back at once when the host allows it.
   */
  private readonly waitingClients = new Map<string, RoomClient>();
  private readonly recentClockByClientKey = new Map<string, RecentClock>();
  private transport: TransportState = {
    status: "stopped",
    sequenceId: 0
  };
  /**
   * The song the current run was started with. The selected song (`currentSong`)
   * can move on while it plays; the run's length, tempo and players cannot.
   */
  private runSong?: SetlistSong;
  private openSongSequence = 0;
  private currentSong?: CurrentSongState;
  private lastHelixScheduleInfo?: HelixScheduleInfo;
  private setlist: SetlistState = {
    songs: [],
    updatedAt: 0
  };
  private safety: SafetyState = {
    armed: false,
    controlMode: "host-only",
    updatedAt: 0
  };
  private runningTimer?: NodeJS.Timeout;
  private autoStopTimer?: NodeJS.Timeout;
  private playbackEndTimer?: NodeJS.Timeout;
  private playbackEndTracking?: {
    sequenceId: number;
    requiredClientIds: Set<string>;
    playingClientIds: Set<string>;
  };
  private pendingClockBroadcast?: NodeJS.Timeout;
  private livenessSweepTimer?: NodeJS.Timeout;
  // Last logged "<sequence>:<firedAt>" per client, to keep the per-play timing
  // log to one line per executed command.
  private readonly lastTimingLogByClientId = new Map<string, string>();
  /** Script errors a page reported, by client id (see logClientError). */
  private readonly clientErrorCounts = new Map<string, number>();
  private persistedStateListener?: (state: PersistedRoomState) => void;
  /** Each MuseScore helper's latest score-view export list, by client id. */
  private readonly scoreReports = new Map<string, ScoreExportReport[]>();
  /**
   * The last published export per song, kept after its helper leaves: the
   * files stay on the coordinator, so the band can keep reading while the
   * MuseScore laptop reconnects, and across coordinator restarts (the setlist
   * file carries them). Tied to the song's MuseScore reference, so pointing the
   * song at a different score forgets it.
   */
  private readonly rememberedScores = new Map<string, Omit<RememberedScore, "songId">>();
  /** Helpers already told off for an outdated exporter, so the log says it once per connection. */
  private readonly outdatedExporterLogged = new Set<string>();
  /** The latest Songsterr import the host asked for, per song id (insertion order = age). */
  private readonly scoreImportJobs = new Map<string, ScoreImportJob>();
  private scoreImportSequence = 0;
  private scoreAvailable?: (scoreId: string) => boolean;
  private readonly scoreAvailabilityCache = new Map<string, { available: boolean; checkedAt: number }>();

  constructor(
    private readonly roomCode: string,
    private readonly companionUrl: string,
    private readonly hostUrl: string,
    private readonly scheduleDelayMs = DEFAULT_SCHEDULE_DELAY_MS,
    // Time source for everything the room schedules or stamps. Production
    // passes the monotonic serverNow (src/server/server-clock.ts) so an OS
    // clock step cannot shift room time; tests keep the Date.now default.
    private readonly now: () => number = () => Date.now()
  ) {}

  /**
   * @param options.canHost whether this connection carried the host token. A
   * client asking to be the host without it joins as a companion: it still sees
   * the room, but cannot run the transport or change the setlist.
   * @param options.address where the connection comes from. Two devices often
   * share a default name ("Songsterr (Windows)"); the address tells apart the
   * one the host removed.
   */
  addClient(
    socket: WebSocket | undefined,
    hello: ClientHello,
    now = this.now(),
    options: { canHost?: boolean; address?: string } = {}
  ): RoomClient {
    const deniedHost = hello.role === "host" && options.canHost === false;
    const role = deniedHost ? "companion" : hello.role;
    const recentClock = this.getRecentClock(clientKeyFromHello({ ...hello, role }), now);
    const client: RoomClient = {
      id: randomUUID(),
      deviceName: hello.deviceName,
      role,
      connectedAt: now,
      lastSeenAt: now,
      capabilities: hello.capabilities,
      // The path telemetry (RTT, jitter) and the manual calibration carry over,
      // so a quick reconnect keeps its count-in budget and its nudge. The sample
      // count does not: every client starts a fresh clock estimate on connect,
      // and restoring the old count would show the host a device as synced
      // while it is still measuring its offset.
      clock: recentClock ? { ...recentClock, sampleCount: 0 } : undefined,
      socket,
      address: options.address
    };

    const removed = this.removedEntryFor(client);
    (removed ? this.waitingClients : this.clients).set(client.id, client);
    this.send(client, {
      type: "serverHello",
      clientId: client.id,
      roomCode: this.roomCode,
      serverTime: now,
      defaultScheduleDelayMs: this.scheduleDelayMs,
      role
    });
    if (deniedHost) {
      this.send(client, {
        type: "error",
        message: "This link joins the room but cannot control it. Open the host link the coordinator prints (\"Host controls\")."
      });
    }
    if (removed) {
      this.send(client, { type: "deviceRemoved", message: DEVICE_REMOVED_MESSAGE });
    }
    this.broadcastState();

    return client;
  }

  /**
   * Drops a client from the room. Deliberately does *not* touch the transport,
   * even when the client that leaves is the one that started playback.
   *
   * Earlier versions turned a vanished leader into a room-wide Stop. In a
   * rehearsal room that is exactly the wrong reaction: the leader is normally
   * the host laptop, and a Wi-Fi blip or a suspended page is enough to make it
   * vanish for a few seconds -- so a dropped socket cut the whole band off
   * mid-song, with nobody having touched Stop. Playback now only ever ends
   * because somebody asked for it (or because the players themselves reached
   * the end of the song), and a host can always stop the room once it is back,
   * whatever leaderId the run carries.
   */
  removeClient(clientId: string): void {
    this.clients.delete(clientId);
    this.waitingClients.delete(clientId);
    this.clientErrorCounts.delete(clientId);
    this.scoreReports.delete(clientId);
    this.outdatedExporterLogged.delete(clientId);
    this.broadcastState();
  }

  /**
   * Evict clients we have not heard from within CLIENT_IDLE_TIMEOUT_MS. A live
   * client sends clockSync every second, so prolonged silence means a half-open
   * socket that never produced a `close` event. We terminate the socket (best
   * effort) and drop the client via removeClient. A running transport is left
   * alone: a device falling off the Wi-Fi is not a reason to stop the band.
   */
  sweepIdleClients(now = this.now()): void {
    const stale = [...this.clients.values(), ...this.waitingClients.values()]
      .filter((client) => now - client.lastSeenAt > CLIENT_IDLE_TIMEOUT_MS);

    for (const { id, socket: staleSocket } of stale) {
      const socket = staleSocket as (WebSocket & { terminate?: () => void }) | undefined;
      if (socket && typeof socket.terminate === "function") {
        try {
          socket.terminate();
        } catch {
          // Best effort; removeClient below still drops it from the room.
        }
      }
      this.removeClient(id);
    }
  }

  /**
   * Records transport-level proof of life (a WebSocket pong) without any
   * application message. Keeps the idle sweep from evicting a client whose page
   * timers are throttled but whose connection is perfectly healthy.
   */
  markAlive(clientId: string, now = this.now()): void {
    const client = this.clients.get(clientId) ?? this.waitingClients.get(clientId);
    if (client) {
      client.lastSeenAt = now;
    }
  }

  /** Start the periodic liveness sweep. Returns a function that stops it. */
  startLivenessSweep(intervalMs = LIVENESS_SWEEP_INTERVAL_MS): () => void {
    this.stopLivenessSweep();
    this.livenessSweepTimer = setInterval(() => this.sweepIdleClients(), intervalMs);
    // The sweep alone should never keep the Node process alive.
    this.livenessSweepTimer.unref?.();
    return () => this.stopLivenessSweep();
  }

  stopLivenessSweep(): void {
    if (this.livenessSweepTimer) {
      clearInterval(this.livenessSweepTimer);
      this.livenessSweepTimer = undefined;
    }
  }

  handleMessage(clientId: string, message: ClientMessage, now = this.now()): void {
    const waiting = this.waitingClients.get(clientId);
    if (waiting) {
      this.handleWaitingMessage(waiting, message, now);
      return;
    }

    const client = this.clients.get(clientId);
    if (!client) {
      return;
    }

    client.lastSeenAt = now;

    if (message.type === "clockSync") {
      this.answerClockSync(client, message.clientSentAt, now);
      return;
    }

    if (message.type === "clockStatus") {
      this.updateClock(clientId, message.rttMs, message.offsetMs, message.jitterMs, message.sampleCount);
      return;
    }

    if (message.type === "calibrationUpdate") {
      this.updateCalibration(client, message);
      return;
    }

    if (message.type === "adapterStatus") {
      this.updateAdapterStatus(clientId, message, now);
      return;
    }

    if (message.type === "currentSongUpdate") {
      this.updateCurrentSong(client, message, now);
      return;
    }

    if (message.type === "setlistUpdate") {
      this.updateSetlist(client, message, now);
      return;
    }

    if (message.type === "safetyUpdate") {
      this.updateSafety(client, message, now);
      return;
    }

    if (message.type === "openSongRequest") {
      this.handleOpenSongRequest(client, message, now);
      return;
    }

    if (message.type === "scoreImportRequest") {
      this.handleScoreImportRequest(client, message, now);
      return;
    }

    if (message.type === "scoreImportProgress") {
      this.handleScoreImportProgress(client, message);
      return;
    }

    if (message.type === "transportRequest") {
      this.handleTransportRequest(client, message, now);
      return;
    }

    if (message.type === "externalCue") {
      this.handleExternalCue(client, message, now);
      return;
    }

    if (message.type === "removeDevice") {
      this.removeDevice(client, message.clientId, now);
      return;
    }

    if (message.type === "readmitDevice") {
      this.readmitDevice(client, message.removedId, now);
      return;
    }

    if (message.type === "clientError") {
      this.logClientError(client, message.message);
    }
  }

  private answerClockSync(client: RoomClient, clientSentAt: number, now: number): void {
    this.send(client, {
      type: "clockSyncResult",
      clientSentAt,
      serverReceivedAt: now,
      serverSentAt: this.now()
    });
  }

  /**
   * Takes a device out of the room for the host. Disconnecting it would not do:
   * the extension and the MuseScore helper reconnect by themselves within
   * seconds. So the room remembers the device and keeps it outside, where it
   * can neither hold Play up nor be started.
   */
  private removeDevice(host: RoomClient, targetId: string, now: number): void {
    if (host.role !== "host") {
      this.send(host, { type: "error", message: "Only a host can remove a device from the room." });
      return;
    }
    const target = this.clients.get(targetId);
    if (!target) {
      this.send(host, { type: "error", message: "That device is no longer connected." });
      return;
    }
    if (target.role === "host") {
      // Host pages share a name, so the host could lock itself out for good.
      this.send(host, { type: "error", message: "A host page cannot be removed. Close it on that device." });
      return;
    }

    const key = removalKey(target);
    const entry: RemovedDeviceEntry = {
      id: randomUUID(),
      key,
      deviceName: target.deviceName,
      role: target.role,
      apps: [...new Set(target.capabilities.map((capability) => capability.app))],
      removedAt: now
    };
    this.removedDevices.set(entry.id, entry);
    // The same device can be connected twice, e.g. two tabs of one tablet.
    for (const client of [...this.clients.values()].filter((candidate) => removalKey(candidate) === key)) {
      this.stopLeavingPlayer(client, now);
      this.clients.delete(client.id);
      this.waitingClients.set(client.id, client);
      this.send(client, { type: "deviceRemoved", message: DEVICE_REMOVED_MESSAGE });
    }
    console.log(`[room] "${target.deviceName}" was removed by the host.`);
    if (this.transport.status === "running" && this.shouldStopFromPlaybackEnd()) {
      // It was the only player still going after the others reached the end.
      this.schedulePlaybackEndStop(now);
    }
    this.broadcastState();
  }

  /**
   * A player that leaves during a song would play on by itself, with nobody
   * able to stop it from the room. The number is the one the room's own Stop of
   * this run will have, so the device never takes it for an old command.
   */
  private stopLeavingPlayer(client: RoomClient, now: number): void {
    if (client.role !== "desktop-adapter" || this.transport.status === "stopped" || !this.playsRunSong(client)) {
      return;
    }
    this.send(client, {
      type: "transportCommand",
      action: "stop",
      leaderId: this.transport.leaderId ?? client.id,
      sequenceId: this.transport.sequenceId + 1,
      scheduledServerTime: now,
      resetBeforePlay: false,
      currentSong: this.currentSong,
      manualOffsetMs: client.clock?.manualOffsetMs
    });
  }

  private readmitDevice(host: RoomClient, removedId: string, now: number): void {
    if (host.role !== "host") {
      this.send(host, { type: "error", message: "Only a host can let a device back into the room." });
      return;
    }
    const entry = this.removedDevices.get(removedId);
    if (!entry) {
      // Two host pages, both pressed it: nothing left to do.
      return;
    }
    this.removedDevices.delete(removedId);
    for (const client of [...this.waitingClients.values()].filter((candidate) => removalKey(candidate) === entry.key)) {
      this.waitingClients.delete(client.id);
      this.clients.set(client.id, client);
      const scores = this.scoreReports.get(client.id);
      if (scores) {
        this.adoptImportExports(client.id, scores, now);
      }
    }
    console.log(`[room] "${entry.deviceName}" was let back in by the host.`);
    this.broadcastState();
  }

  private removedEntryFor(client: RoomClient): RemovedDeviceEntry | undefined {
    if (client.role === "host") {
      return undefined;
    }
    const key = removalKey(client);
    return [...this.removedDevices.values()].find((entry) => entry.key === key);
  }

  /**
   * A removed device keeps its clock and its own status current, because it only
   * reports changes: without them it would come back as "not ready" and hold the
   * band up at once. Everything else it asks for is turned down.
   */
  private handleWaitingMessage(client: RoomClient, message: ClientMessage, now: number): void {
    client.lastSeenAt = now;
    if (message.type === "clockSync") {
      this.answerClockSync(client, message.clientSentAt, now);
    } else if (message.type === "clockStatus") {
      const { rttMs, offsetMs, jitterMs, sampleCount } = message;
      client.clock = { ...client.clock, rttMs, offsetMs, jitterMs, sampleCount };
    } else if (message.type === "adapterStatus") {
      client.status = nextAdapterStatus(client.status, message);
      const scores = scoreReportsFrom(client, message);
      if (scores) {
        this.scoreReports.set(client.id, scores);
      }
    } else if (message.type === "transportRequest") {
      this.send(client, { type: "error", message: DEVICE_REMOVED_MESSAGE });
    }
  }

  /**
   * A web page reporting a script error. The page shows it to whoever stands
   * in front of it; this line is for reading afterwards, on a coordinator
   * nobody watches during a rehearsal. A few per connection, so a page failing
   * on every frame cannot flood the log.
   */
  private logClientError(client: RoomClientSummary, message: string): void {
    const count = (this.clientErrorCounts.get(client.id) ?? 0) + 1;
    this.clientErrorCounts.set(client.id, count);
    if (count <= MAX_CLIENT_ERROR_LOGS) {
      console.warn(`[page] ${client.deviceName} (${client.role}): ${trimText(message, 300)}`);
    }
  }

  /**
   * Relays a system-wide shortcut captured by an adapter to the hosts. The input
   * never acts by itself: an adapter that claimed a hotkey has not acquired any
   * authority it did not already have. In particular, Play is still turned into
   * an ordinary request by the host, so room policy remains in force.
   */
  private handleExternalCue(client: RoomClientSummary, cue: ExternalCue, now: number): void {
    // A stale stamp cannot anchor a count-in, and reclaiming that much elapsed
    // time would start the room far too early. Mirrors HELIX_MAX_CUE_AGE_MS.
    const ageMs = now - cue.cueAtServerTime;
    if (ageMs < -EXTERNAL_HOTKEY_FUTURE_TOLERANCE_MS || ageMs > HELIX_MAX_CUE_AGE_MS) {
      this.send(client, {
        type: "error",
        message: `External hotkey ignored: its timestamp is ${Math.round(ageMs)} ms old.`
      });
      return;
    }

    const hosts = [...this.clients.values()].filter((candidate) => candidate.role === "host");
    if (hosts.length === 0) {
      this.send(client, {
        type: "error",
        message: "External hotkey ignored: no host is connected to act on it."
      });
      return;
    }

    const relayed: ExternalCue = {
      type: "externalCue",
      ...(cue.action ? { action: cue.action } : {}),
      // Do not relay a future stamp to the host: Play returns it in a transport
      // request, and clamping once here keeps the second hop unambiguous.
      cueAtServerTime: Math.min(cue.cueAtServerTime, now),
      source: cue.source ?? client.deviceName
    };
    for (const host of hosts) {
      this.send(host, relayed);
    }
  }

  updateClock(
    clientId: string,
    rttMs: number,
    offsetMs: number,
    jitterMs?: number,
    sampleCount?: number
  ): void {
    const client = this.clients.get(clientId);
    if (!client) {
      return;
    }

    client.clock = { ...client.clock, rttMs, offsetMs, jitterMs, sampleCount };
    this.rememberClock(client, this.now());
    this.scheduleClockBroadcast();
  }

  /** Called with the setlist and current song whenever either changes. */
  onPersistedStateChange(listener: (state: PersistedRoomState) => void): void {
    this.persistedStateListener = listener;
  }

  /**
   * Restores a saved setlist and current song (see PersistedRoomState). The data
   * comes from a file, so it goes through the same sanitizing as a host's
   * update; anything unusable is dropped. Returns how many songs were restored.
   */
  restorePersistedState(saved: unknown): number {
    if (!saved || typeof saved !== "object") {
      return 0;
    }

    const { setlist, currentSong } = saved as { setlist?: unknown; currentSong?: unknown };
    const rawSongs = (setlist as { songs?: unknown } | undefined)?.songs;
    const songs = (Array.isArray(rawSongs) ? rawSongs : [])
      .slice(0, MAX_SETLIST_SONGS)
      .filter((song): song is SetlistSong => isSongLike(song))
      .map(sanitizeSong)
      .filter((song): song is SetlistSong => Boolean(song));
    if (!songs.length) {
      return 0;
    }

    const updatedAt = Number((setlist as { updatedAt?: unknown }).updatedAt);
    this.setlist = { songs, updatedAt: Number.isFinite(updatedAt) ? updatedAt : 0 };

    const current = currentSong as { song?: unknown; updatedAt?: unknown } | undefined;
    const currentSaved = isSongLike(current?.song) ? sanitizeSong(current.song) : undefined;
    const index = currentSaved ? songs.findIndex((song) => song.id === currentSaved.id) : -1;
    if (currentSaved && index >= 0) {
      // The saved copy, not the setlist entry: it carries the host's global
      // Helix settings, which the setlist entry does not.
      this.currentSong = {
        song: currentSaved,
        index: index + 1,
        total: songs.length,
        updatedAt: Number.isFinite(Number(current?.updatedAt)) ? Number(current?.updatedAt) : 0
      };
    }

    const scores = (saved as { scores?: unknown }).scores;
    const songIds = new Set(songs.map((song) => song.id));
    for (const raw of Array.isArray(scores) ? scores.slice(0, MAX_SETLIST_SONGS) : []) {
      const entry = raw as Partial<RememberedScore> | undefined;
      if (entry && typeof entry.songId === "string" && songIds.has(entry.songId) &&
          typeof entry.scoreId === "string" && HASH_PATTERN.test(entry.scoreId) &&
          typeof entry.reference === "string") {
        this.rememberedScores.set(entry.songId, {
          scoreId: entry.scoreId,
          reference: entry.reference,
          exporterVersion: sanitizeExporterVersion(entry.exporterVersion) ?? 0
        });
      }
    }
    return songs.length;
  }

  private notifyPersistedStateChange(): void {
    if (!this.persistedStateListener) {
      return;
    }
    const currentSong = this.currentSong ? { ...this.currentSong, leaderId: undefined } : undefined;
    const songIds = new Set(this.setlist.songs.map((song) => song.id));
    const scores = [...this.rememberedScores]
      .filter(([songId]) => songIds.has(songId))
      .map(([songId, remembered]) => ({ songId, ...remembered }));
    this.persistedStateListener({
      setlist: { songs: this.setlist.songs, updatedAt: this.setlist.updatedAt },
      currentSong,
      ...(scores.length ? { scores } : {})
    });
  }

  getState(now = this.now()): RoomState {
    return {
      type: "roomState",
      roomCode: this.roomCode,
      serverTime: now,
      clients: this.clientSummaries(),
      transport: this.transport,
      currentSong: this.currentSong,
      ...this.scoreState(now),
      scoreImportJobs: this.scoreImportJobState(),
      setlist: this.setlist,
      safety: this.safety,
      ...(this.removedDevices.size ? { removedDevices: this.removedDeviceState() } : {}),
      companionUrl: this.companionUrl,
      hostUrl: this.hostUrl
    };
  }

  private removedDeviceState(): RemovedDevice[] {
    const waitingKeys = new Set([...this.waitingClients.values()].map(removalKey));
    return [...this.removedDevices.values()].map(({ key, ...device }) => ({
      ...device,
      connected: waitingKeys.has(key)
    }));
  }

  /** The room's devices, with every MuseScore helper on an old exporter marked. */
  private clientSummaries(): RoomClientSummary[] {
    const newest = this.newestExporterVersion();
    return [...this.clients.values()].map(({ socket: _socket, address: _address, ...client }) => {
      const reports = this.scoreReports.get(client.id);
      if (!reports?.length) {
        return client;
      }
      const version = Math.max(...reports.map((report) => report.exporterVersion ?? 0));
      return version < newest ? { ...client, outdatedExporter: { version, newest } } : client;
    });
  }

  /** The newest exporter any helper reported or any remembered export was made with. */
  private newestExporterVersion(): number {
    let newest = 0;
    for (const reports of this.scoreReports.values()) {
      for (const report of reports) {
        newest = Math.max(newest, report.exporterVersion ?? 0);
      }
    }
    for (const remembered of this.rememberedScores.values()) {
      newest = Math.max(newest, remembered.exporterVersion);
    }
    for (const song of this.setlist.songs) {
      for (const entry of song.scoreImports ?? []) {
        newest = Math.max(newest, exporterVersionOf(entry));
      }
    }
    return newest;
  }

  /**
   * Lets the room check that a reported export really is in the coordinator's
   * score store before it tells the band the notes are ready.
   */
  setScoreAvailability(check: (scoreId: string) => boolean): void {
    this.scoreAvailable = check;
    this.scoreAvailabilityCache.clear();
  }

  /**
   * The score store dropped scores: forget what was known about them and tell
   * the band, so no tablet keeps asking for files that are gone.
   */
  scoresRemoved(scoreIds: string[]): void {
    for (const scoreId of scoreIds) {
      this.scoreAvailabilityCache.delete(scoreId);
    }
    if (scoreIds.length) {
      this.broadcastState();
    }
  }

  /**
   * Every stored score the setlist uses -- exports of its songs (reported or
   * remembered) and Songsterr imports with their exports. The score store
   * never evicts these to make room.
   */
  scoresInUse(): Set<string> {
    const ids = new Set<string>();
    const songIds = new Set(this.setlist.songs.map((song) => song.id));
    const current = this.currentSong?.song;
    if (current) {
      songIds.add(current.id);
    }
    for (const reports of this.scoreReports.values()) {
      for (const report of reports) {
        if (songIds.has(report.songId) && report.scoreId) {
          ids.add(report.scoreId);
        }
      }
    }
    for (const [songId, remembered] of this.rememberedScores) {
      if (songIds.has(songId)) {
        ids.add(remembered.scoreId);
      }
    }
    for (const song of [...this.setlist.songs, ...(current ? [current] : [])]) {
      for (const entry of song.scoreImports ?? []) {
        ids.add(entry.importId);
        if (entry.scoreId) {
          ids.add(entry.scoreId);
        }
      }
    }
    return ids;
  }

  /**
   * Only connected desktop adapters may upload score-view exports. One the host
   * took out of the room still may: its notes are good even if its playback is not.
   */
  isDesktopAdapter(clientId: string | undefined): boolean {
    const client = clientId ? this.clients.get(clientId) ?? this.waitingClients.get(clientId) : undefined;
    return client?.role === "desktop-adapter";
  }

  /**
   * A song from a host's update. Songsterr imports are recorded by the room;
   * what a host sends (from its copy, or a setlist file) is merged with what
   * the room knows, the newer import per Songsterr song winning, so a host
   * whose copy is out of date never drops a newer import.
   */
  private sanitizeHostSong(song: SetlistSong): SetlistSong | undefined {
    if (song && typeof song === "object") {
      const known = this.findSong(String(song.id ?? ""));
      if (known?.scoreImports) {
        return sanitizeSong({ ...song, scoreImports: mergeScoreImports(song.scoreImports, known.scoreImports) });
      }
    }
    return sanitizeSong(song);
  }

  private findSong(songId: string): SetlistSong | undefined {
    if (!songId) {
      return undefined;
    }
    return this.setlist.songs.find((song) => song.id === songId) ??
      (this.currentSong?.song?.id === songId ? this.currentSong.song : undefined);
  }

  /** Applies a change to a song in the setlist and, if it is current, to the current song. */
  private updateSong(songId: string, change: (song: SetlistSong) => SetlistSong, now: number): boolean {
    let changed = false;
    const songs = this.setlist.songs.map((song) => {
      if (song.id !== songId) {
        return song;
      }
      changed = true;
      return change(song);
    });
    if (changed) {
      this.setlist = { ...this.setlist, songs, updatedAt: now };
    }
    if (this.currentSong?.song?.id === songId) {
      this.currentSong = { ...this.currentSong, song: change(this.currentSong.song) };
      changed = true;
    }
    return changed;
  }

  /**
   * Records a Guitar Pro file imported from one of a song's Songsterr pages
   * (already stored as `/api/scores/<importId>/source.gp`). It replaces an
   * earlier import of the same Songsterr song; the MuseScore helper sees it in
   * the setlist and exports it.
   */
  recordScoreImport(
    songId: string,
    key: string,
    importId: string,
    revision: string | undefined,
    now = this.now()
  ): { ok: true; roles: ScoreImportAvailability["roles"] } | { ok: false; message: string } {
    const song = this.findSong(songId);
    if (!song) {
      return { ok: false, message: "That song is not in the room's setlist." };
    }
    const target = songsterrImportTargets(song).find((candidate) => candidate.key === key);
    if (!target) {
      return { ok: false, message: "That Songsterr song is not one of this song's Songsterr URLs." };
    }
    const entry: ScoreImport = {
      key,
      importId,
      revision: trimText(revision ?? "", 40) || undefined,
      importedAt: now
    };
    this.updateSong(songId, (current) => ({
      ...current,
      scoreImports: [...(current.scoreImports ?? []).filter((existing) => existing.key !== key), entry]
    }), now);
    this.notifyPersistedStateChange();
    this.broadcastState();
    return { ok: true, roles: target.roles };
  }

  /**
   * Notes in each import the export the helper finished for it, so the Pi
   * keeps serving it once the MuseScore laptop is gone (and across restarts:
   * the setlist file carries it). A helper with an older exporter than the
   * one that made the recorded export never replaces it: two laptops on
   * different BandCue versions would otherwise flip the band's notes back to
   * the old look whenever the older one reported.
   */
  private adoptImportExports(clientId: string, reports: ScoreExportReport[], now: number): void {
    let changed = false;
    for (const report of reports) {
      if (!report.importKey || report.status !== "ready" || !report.scoreId) {
        continue;
      }
      const imported = this.findSong(report.songId)?.scoreImports
        ?.find((entry) => entry.key === report.importKey && entry.importId === report.importId);
      if (!imported || imported.scoreId === report.scoreId) {
        continue;
      }
      const exporterVersion = report.exporterVersion ?? 0;
      if (imported.scoreId && exporterVersion < (imported.exporterVersion ?? 0)) {
        this.logOutdatedExporter(clientId, exporterVersion, imported.exporterVersion ?? 0);
        continue;
      }
      // Asked fresh: a "not stored" answer cached while it was still uploading
      // would otherwise keep the finished export from ever being recorded.
      if (!(this.scoreAvailable?.(report.scoreId) ?? true)) {
        continue;
      }
      const scoreId = report.scoreId;
      changed = this.updateSong(report.songId, (song) => ({
        ...song,
        scoreImports: song.scoreImports?.map((entry) =>
          entry.key === report.importKey && entry.importId === report.importId
            ? { ...entry, scoreId, exporterVersion: exporterVersion || undefined }
            : entry)
      }), now) || changed;
    }
    if (changed) {
      this.notifyPersistedStateChange();
    }
  }

  /** Names, once per connection, the laptop whose MuseScore helper needs a BandCue update. */
  private logOutdatedExporter(clientId: string, version: number, newest: number): void {
    if (this.outdatedExporterLogged.has(clientId)) {
      return;
    }
    this.outdatedExporterLogged.add(clientId);
    const name = this.clients.get(clientId)?.deviceName ?? clientId;
    console.log(
      `[scores] "${name}" exports score views with exporter v${version}, older than v${newest}; ` +
        "the room keeps the newer exports. Update BandCue on that computer."
    );
  }

  /** The current song's score view and every other song's that has one, for roomState. */
  private scoreState(now: number): Pick<RoomState, "currentScore" | "setlistScores"> {
    const songs = this.setlist.songs.filter((song) => hasScoreView(song));
    const current = this.currentSong?.song;
    const setlistScores = songs.map((song) => this.scoreAvailabilityFor(song, now));
    const currentScore = current && hasScoreView(current)
      ? setlistScores.find((score) => score.songId === current.id) ?? this.scoreAvailabilityFor(current, now)
      : undefined;
    return {
      currentScore,
      setlistScores: setlistScores.length ? setlistScores : undefined
    };
  }

  private scoreAvailabilityFor(song: SetlistSong, now: number): ScoreAvailability {
    const local: ScoreAvailability = appliesToMuseScore(song)
      ? this.localScoreAvailabilityFor(song, now)
      : { songId: song.id, status: "missing", detail: "This song has no MuseScore score." };
    const imports = this.importAvailabilityFor(song, now);
    return imports.length ? { ...local, imports } : local;
  }

  private importAvailabilityFor(song: SetlistSong, now: number): ScoreImportAvailability[] {
    if (!song.scoreImports?.length) {
      return [];
    }
    const targets = songsterrImportTargets(song);
    const liveReports = [...this.scoreReports]
      .filter(([clientId]) => this.clients.has(clientId))
      .flatMap(([, reports]) => reports);
    return song.scoreImports.map((entry): ScoreImportAvailability => {
      const base = {
        key: entry.key,
        roles: targets.find((target) => target.key === entry.key)?.roles ?? [],
        revision: entry.revision,
        importedAt: entry.importedAt
      };
      if (entry.scoreId && this.isScoreStored(entry.scoreId, now)) {
        return { ...base, status: "ready", scoreId: entry.scoreId };
      }
      const report = liveReports.find((candidate) =>
        candidate.songId === song.id && candidate.importKey === entry.key && candidate.importId === entry.importId);
      if (report?.status === "ready" && report.scoreId && this.isScoreStored(report.scoreId, now)) {
        return { ...base, status: "ready", scoreId: report.scoreId };
      }
      if (report?.status === "failed") {
        return {
          ...base,
          status: "missing",
          detail: `Converting the Songsterr import failed${report.detail ? `: ${report.detail}` : "."}`
        };
      }
      if (report) {
        return { ...base, status: "exporting", detail: report.detail };
      }
      return { ...base, status: "missing", detail: "Waiting for the MuseScore laptop to convert the Songsterr import." };
    });
  }

  private localScoreAvailabilityFor(song: SetlistSong, now: number): ScoreAvailability {
    const reference = museScoreReference(song);
    let pending: ScoreExportReport | undefined;
    let failed: ScoreExportReport | undefined;
    let helperConnected = false;
    // With several helpers, the newest exporter's export (old BandCue laptops
    // still render the previous look of the notes).
    let ready: { clientId: string; scoreId: string; exporterVersion: number } | undefined;
    for (const [clientId, reports] of this.scoreReports) {
      if (!this.clients.has(clientId)) {
        continue;
      }
      helperConnected = true;
      const report = reports.find((candidate) => candidate.songId === song.id && !candidate.importKey);
      if (!report) {
        continue;
      }
      if (report.status === "ready" && report.scoreId && this.isScoreStored(report.scoreId, now)) {
        const exporterVersion = report.exporterVersion ?? 0;
        if (!ready || exporterVersion > ready.exporterVersion) {
          ready = { clientId, scoreId: report.scoreId, exporterVersion };
        }
      } else if (report.status === "failed") {
        failed ??= report;
      } else {
        pending ??= report;
      }
    }

    // Still being (re-)exported: an earlier export of the song stays readable,
    // and one from a newer exporter beats an older helper's.
    const remembered = this.rememberedScores.get(song.id);
    const rememberedUsable = Boolean(remembered && remembered.reference === reference &&
      this.isScoreStored(remembered.scoreId, now));
    if (ready && remembered && rememberedUsable && remembered.exporterVersion > ready.exporterVersion) {
      this.logOutdatedExporter(ready.clientId, ready.exporterVersion, remembered.exporterVersion);
      return { songId: song.id, status: "ready", scoreId: remembered.scoreId };
    }
    if (ready) {
      if (remembered?.scoreId !== ready.scoreId || remembered.reference !== reference ||
          remembered.exporterVersion !== ready.exporterVersion) {
        this.rememberedScores.set(song.id, { scoreId: ready.scoreId, reference, exporterVersion: ready.exporterVersion });
        this.notifyPersistedStateChange();
      }
      return { songId: song.id, status: "ready", scoreId: ready.scoreId };
    }
    if (remembered && rememberedUsable) {
      return { songId: song.id, status: "ready", scoreId: remembered.scoreId };
    }
    if (pending) {
      return { songId: song.id, status: "exporting", detail: pending.detail };
    }
    return {
      songId: song.id,
      status: "missing",
      detail: failed
        ? `Export failed${failed.detail ? `: ${failed.detail}` : "."}`
        : helperConnected
          ? "The MuseScore helper found no score for this song."
          : "No MuseScore helper is exporting score views."
    };
  }

  private isScoreStored(scoreId: string, now: number): boolean {
    if (!this.scoreAvailable) {
      return true;
    }
    const cached = this.scoreAvailabilityCache.get(scoreId);
    if (cached && (cached.available || now - cached.checkedAt < 2_000) && now - cached.checkedAt < 10_000) {
      return cached.available;
    }
    const available = this.scoreAvailable(scoreId);
    this.scoreAvailabilityCache.set(scoreId, { available, checkedAt: now });
    return available;
  }

  private updateAdapterStatus(clientId: string, status: AdapterStatus, now: number): void {
    const client = this.clients.get(clientId);
    if (!client) {
      return;
    }

    const nextStatus = nextAdapterStatus(client.status, status);
    const songDurationChanged = this.applyAdapterDurationToCurrentSong(client, nextStatus, now);
    let statusChanged = JSON.stringify(client.status ?? null) !== JSON.stringify(nextStatus);
    // Kept out of the client summary: the room condenses it into
    // currentScore/setlistScores instead of rebroadcasting every helper's list.
    const scores = scoreReportsFrom(client, status);
    if (scores && JSON.stringify(scores) !== JSON.stringify(this.scoreReports.get(clientId) ?? null)) {
      this.scoreReports.set(clientId, scores);
      this.adoptImportExports(clientId, scores, now);
      statusChanged = true;
    }
    this.logCommandTiming(client, nextStatus.lastCommand);
    client.status = nextStatus;
    client.lastSeenAt = now;
    if (songDurationChanged) {
      this.scheduleAutoStopForRun();
    }
    const playbackEnded = this.applyAdapterPlaybackToTransport(clientId, now);
    if (statusChanged || songDurationChanged || playbackEnded) {
      this.broadcastState();
    }
  }

  private updateCalibration(client: RoomClientSummary, update: CalibrationUpdate): void {
    if (client.role !== "host") {
      this.send(client, {
        type: "error",
        message: "Only a host can update device calibration."
      });
      return;
    }

    const target = this.clients.get(update.targetClientId);
    if (!target) {
      this.send(client, {
        type: "error",
        message: "Cannot calibrate a device that is no longer connected."
      });
      return;
    }

    target.clock = {
      ...target.clock,
      rttMs: target.clock?.rttMs ?? 0,
      offsetMs: target.clock?.offsetMs ?? 0,
      manualOffsetMs: clampManualOffset(update.manualOffsetMs)
    };
    target.lastSeenAt = this.now();
    this.rememberClock(target, target.lastSeenAt);
    this.broadcastState();
  }

  private updateCurrentSong(
    client: RoomClientSummary,
    update: CurrentSongUpdate,
    now: number
  ): void {
    if (client.role !== "host") {
      this.send(client, {
        type: "error",
        message: "Only a host can update the current song."
      });
      return;
    }

    this.currentSong = {
      song: update.song ? this.sanitizeHostSong(update.song) : undefined,
      index: sanitizeOptionalInteger(update.index, 1, 10_000),
      total: sanitizeOptionalInteger(update.total, 0, 10_000),
      leaderId: client.id,
      updatedAt: update.updatedAt || now
    };
    this.scheduleAutoStopForRun();
    this.notifyPersistedStateChange();
    this.broadcastState();
  }

  private updateSetlist(client: RoomClientSummary, update: SetlistUpdate, now: number): void {
    if (client.role !== "host") {
      this.send(client, {
        type: "error",
        message: "Only a host can update the setlist."
      });
      return;
    }

    if (update.songs.length > MAX_SETLIST_SONGS) {
      this.send(client, {
        type: "error",
        message: `A setlist can contain at most ${MAX_SETLIST_SONGS} songs.`
      });
      return;
    }

    const songs = update.songs
      .map((song) => this.sanitizeHostSong(song))
      .filter((song): song is SetlistSong => Boolean(song));
    this.setlist = {
      songs,
      leaderId: client.id,
      updatedAt: update.updatedAt || now
    };

    if (this.currentSong?.song) {
      const currentIndex = songs.findIndex((song) => song.id === this.currentSong?.song?.id);
      if (currentIndex >= 0) {
        this.currentSong = {
          ...this.currentSong,
          song: songs[currentIndex],
          index: currentIndex + 1,
          total: songs.length,
          updatedAt: now
        };
      } else {
        this.currentSong = undefined;
      }
    }
    this.scheduleAutoStopForRun();

    this.notifyPersistedStateChange();
    this.broadcastState();
  }

  private updateSafety(client: RoomClientSummary, update: SafetyUpdate, now: number): void {
    if (client.role !== "host") {
      this.send(client, {
        type: "error",
        message: "Only a host can update safety controls."
      });
      return;
    }

    // Arming is "the next Play may start the band". While a song is scheduled
    // or running there is no next Play to allow yet, and an arm accepted now
    // would outlive the song: the room would sit armed afterwards with nobody
    // having armed it, one stray hotkey away from starting. (Two host pages
    // that both auto-start the next song got it there.)
    const armRefused = update.armed === true && this.transport.status !== "stopped";
    if (armRefused) {
      this.send(client, {
        type: "error",
        message: "The room can only be armed while it is stopped."
      });
    }

    this.safety = {
      armed: armRefused ? this.safety.armed : update.armed ?? this.safety.armed,
      controlMode: update.controlMode ?? this.safety.controlMode,
      leaderId: client.id,
      updatedAt: update.updatedAt || now
    };
    this.broadcastState();
  }

  private handleTransportRequest(
    client: RoomClientSummary,
    request: TransportRequest,
    now: number
  ): void {
    if (request.action === "play") {
      const tempoError = this.tempoReadinessError();
      if (tempoError) {
        this.send(client, { type: "error", message: tempoError });
        return;
      }
    }
    const delayMs = request.action === "play"
      ? this.delayForPlayRequest(client, request, now)
      : this.scheduleDelayMs;
    if (delayMs === undefined) {
      return;
    }
    const decision = decideTransportRequest(
      this.transport,
      client,
      request.action,
      now,
      delayMs,
      // A host's auto-start arms and plays in one request (see TransportRequest.arm).
      request.action === "play" && request.arm === true && client.role === "host"
        ? { ...this.safety, armed: true }
        : this.safety
    );

    if (!decision.accepted || !decision.nextState) {
      this.send(client, {
        type: "error",
        message: decision.reason ?? "Transport request rejected."
      });
      return;
    }

    const playing = request.action === "play" ? this.currentSong?.song : undefined;
    this.runSong = playing;
    this.transport = playing
      ? {
          ...decision.nextState,
          song: {
            id: playing.id,
            ...(playing.startMeasure !== undefined ? { startMeasure: playing.startMeasure } : {}),
            ...(playing.tempoPercent !== undefined ? { tempoPercent: playing.tempoPercent } : {})
          }
        }
      : decision.nextState;
    if (request.action === "stop") {
      this.clearAutoStopTimer();
      this.clearPlaybackEndTracking();
    }
    const command: Omit<TransportCommand, "manualOffsetMs"> = {
      type: "transportCommand",
      action: request.action,
      leaderId: this.transport.leaderId ?? client.id,
      sequenceId: this.transport.sequenceId,
      // A Stop is for now. (The state of a room stopped twice keeps the first
      // stop's time; see decideTransportRequest.)
      scheduledServerTime: request.action === "stop" ? now : this.transport.scheduledServerTime ?? now,
      // Rehearsal sync: hitting play should start every device from the top of
      // the song so the band stays together. Each adapter performs the reset
      // through its platform's official seek API on a best-effort basis and
      // must never let a failed reset block playback.
      resetBeforePlay: request.action === "play",
      currentSong: this.currentSong
    };

    this.safety = {
      ...this.safety,
      armed: false,
      leaderId: client.id,
      updatedAt: now
    };
    this.broadcastTransportCommand(command);
    this.broadcastState();

    if (request.action === "play") {
      this.markRunningAt(command.scheduledServerTime);
      if (this.lastHelixScheduleInfo) {
        this.broadcast({
          type: "helixScheduleUpdate",
          ...this.lastHelixScheduleInfo
        });
      }
    }
  }

  private delayForPlayRequest(
    client: RoomClientSummary,
    request: TransportRequest,
    now: number
  ): number | undefined {
    this.lastHelixScheduleInfo = undefined;
    const song = this.currentSong?.song;
    if (!song?.helixSyncEnabled) {
      // A play's count-in adapts to the room: a transport-capable client on a
      // slow or jittery path gets a longer lead so its command still lands and
      // preps before the downbeat.
      return scheduleDelayForClients(this.clients.values(), this.scheduleDelayMs, song);
    }

    // A Helix start may not round its wait up to the comfortable default
    // count-in the way a button press does -- the Helix's downbeat is already
    // fixed, so the floor is only what the connected devices actually need.
    const requiredLeadMs = helixMinimumDelayMs(this.clients.values(), song);
    const info = helixScheduleInfo(
      song,
      requiredLeadMs,
      helixCueElapsedMs(request.cueAtServerTime, now)
    );
    if (info === undefined) {
      this.send(client, {
        type: "error",
        message: "Helix sync is enabled for this song, but it needs a valid BPM, beats per measure, and target measure."
      });
      return undefined;
    }

    this.lastHelixScheduleInfo = info;
    // The Helix decision in one line, next to the per-device [timing] lines, so a
    // room that lands off the backing track can be diagnosed from the coordinator
    // log alone instead of from whatever the host page happened to be showing.
    console.log(
      `[helix] count-in ${info.countInMs} ms (${info.measureDurationMs} ms/measure)` +
        `, cue travelled ${info.cueLatencyMs} ms, left ${info.requestedDelayMs} ms` +
        `, room floor ${info.minimumDelayMs} ms -> scheduled ${info.appliedDelayMs} ms` +
        (info.extendedMs > 0 ? ` (held ${info.extendedMs} ms past the Helix downbeat)` : " (on the downbeat)")
    );
    return info.appliedDelayMs;
  }

  /**
   * Hands a host's "Import notes from Songsterr" to every connected Songsterr
   * extension that can import (one logged in to Songsterr Plus). The room has
   * no Songsterr login of its own: the browser does the download.
   */
  private handleScoreImportRequest(client: RoomClientSummary, request: ScoreImportRequest, now: number): void {
    if (client.role !== "host") {
      this.send(client, { type: "error", message: "Only a host can import notes from Songsterr." });
      return;
    }
    const song = this.findSong(request.songId);
    if (!song || !songsterrImportTargets(song).length) {
      this.send(client, { type: "error", message: "That song has no Songsterr URL to import notes from." });
      return;
    }
    const importers = [...this.clients.values()].filter((candidate) => candidate.role === "desktop-adapter" &&
      candidate.capabilities.some((capability) => capability.app === "songsterr" && capability.canImportScores));
    if (!importers.length) {
      this.send(client, {
        type: "error",
        message: "No Songsterr extension that can import is connected. Connect the BandCue extension in a browser logged in to Songsterr Plus."
      });
      return;
    }
    this.scoreImportSequence += 1;
    const job: ScoreImportJob = {
      songId: song.id,
      requestId: this.scoreImportSequence,
      requestedAt: now,
      devices: importers.map((importer) => ({ clientId: importer.id, deviceName: importer.deviceName, state: "running" }))
    };
    this.scoreImportJobs.delete(song.id);
    this.scoreImportJobs.set(song.id, job);
    while (this.scoreImportJobs.size > MAX_SCORE_IMPORT_JOBS) {
      this.scoreImportJobs.delete(this.scoreImportJobs.keys().next().value!);
    }
    for (const importer of importers) {
      this.send(importer, { type: "scoreImportCommand", requestId: job.requestId, song });
    }
    this.broadcastState();
  }

  private handleScoreImportProgress(client: RoomClientSummary, progress: ScoreImportProgress): void {
    const job = [...this.scoreImportJobs.values()].find((candidate) => candidate.requestId === progress.requestId);
    // A browser whose connection dropped mid-import rejoins under a new client
    // id and goes on with the import: take its progress under the same name.
    const device = job?.devices.find((candidate) => candidate.clientId === client.id) ??
      job?.devices.find((candidate) => candidate.deviceName === client.deviceName && !this.clients.has(candidate.clientId));
    if (!device) {
      return;
    }
    device.clientId = client.id;
    device.state = progress.state;
    device.detail = trimText(progress.detail ?? "", 500) || undefined;
    this.broadcastState();
  }

  /** Import jobs for roomState; a browser that left mid-import counts as failed. */
  private scoreImportJobState(): ScoreImportJob[] | undefined {
    if (!this.scoreImportJobs.size) {
      return undefined;
    }
    return [...this.scoreImportJobs.values()].map((job) => ({
      ...job,
      devices: job.devices.map((device) => device.state === "running" && !this.clients.has(device.clientId)
        ? { ...device, state: "failed", detail: "The browser left the room before the import finished." }
        : device)
    }));
  }

  private handleOpenSongRequest(
    client: RoomClientSummary,
    request: OpenSongRequest,
    now: number
  ): void {
    if (client.role !== "host") {
      this.send(client, {
        type: "error",
        message: "Only a host can ask adapters to open the current song."
      });
      return;
    }

    const currentSong = this.currentSong;
    const song = currentSong?.song;
    if (!currentSong || !song || (!appliesToSongsterr(song) && !appliesToMuseScore(song))) {
      this.send(client, {
        type: "error",
        message: "Select a current Songsterr or MuseScore setlist song before opening it."
      });
      return;
    }

    this.openSongSequence += 1;
    const command: OpenSongCommand = {
      type: "openSongCommand",
      leaderId: client.id,
      sequenceId: this.openSongSequence,
      requestedAt: request.requestedAt || now,
      currentSong
    };
    this.broadcast(command);
  }

  private markRunningAt(scheduledServerTime: number): void {
    if (this.runningTimer) {
      clearTimeout(this.runningTimer);
    }

    const delayMs = Math.max(0, scheduledServerTime - this.now());
    this.runningTimer = setTimeout(() => {
      if (this.transport.status !== "scheduled") {
        return;
      }

      this.transport = {
        ...this.transport,
        status: "running",
        startedServerTime: scheduledServerTime
      };
      this.startPlaybackEndTracking(this.transport.sequenceId);
      this.scheduleAutoStopForRun();
      this.broadcastState();
    }, delayMs);
  }

  /**
   * Times the end of the run from the song that was started, not from whichever
   * song is selected now: a host lining up the next song while the band plays
   * must not end the one that is running. Edits to the running song itself (a
   * corrected length, a duration an adapter just reported) still count.
   */
  private scheduleAutoStopForRun(): void {
    this.clearAutoStopTimer();

    this.runSong = this.latestVersionOf(this.runSong);
    const durationMs = effectiveDurationMs(this.runSong?.durationMs, this.runSong?.tempoPercent);
    const startedServerTime = this.transport.startedServerTime;
    if (
      this.transport.status !== "running" ||
      this.transport.action !== "play" ||
      !startedServerTime ||
      !durationMs
    ) {
      return;
    }

    const sequenceId = this.transport.sequenceId;
    const leaderId = this.transport.leaderId;
    const delayMs = Math.max(0, startedServerTime + durationMs - this.now());
    this.armAutoStopTimer(sequenceId, leaderId, delayMs);
  }

  private armAutoStopTimer(sequenceId: number, leaderId: string | undefined, delayMs: number): void {
    this.autoStopTimer = setTimeout(() => {
      this.autoStopTimer = undefined;
      if (
        this.transport.status !== "running" ||
        this.transport.action !== "play" ||
        this.transport.sequenceId !== sequenceId
      ) {
        return;
      }

      // A song length is an estimate -- adapter-reported, tempo-scaled, or typed
      // in by hand -- while an adapter saying "playing" is an observation. When
      // the two disagree the observation wins: a song that runs longer than the
      // room thought must not have the room declare it over, because the host's
      // auto-advance would then load the next song out from under a band that is
      // still playing. Check again shortly instead; the real end arrives either
      // through auto-playback-ended or through a later pass of this timer.
      if (this.hasAdapterReportingPlayback()) {
        this.armAutoStopTimer(sequenceId, leaderId, AUTO_STOP_RECHECK_MS);
        return;
      }

      if (this.stopRoomAutomatically("auto-duration", leaderId, this.now())) {
        this.broadcastState();
      }
    }, delayMs);
  }

  /** The song as the room knows it now, or as it was when it has left the setlist. */
  private latestVersionOf(song: SetlistSong | undefined): SetlistSong | undefined {
    if (!song) {
      return undefined;
    }
    return this.currentSong?.song?.id === song.id
      ? this.currentSong.song
      : this.setlist.songs.find((candidate) => candidate.id === song.id) ?? song;
  }

  /** Whether an adapter that plays this run's song reports that it is still playing. */
  private hasAdapterReportingPlayback(): boolean {
    for (const client of this.clients.values()) {
      if (client.status?.playback === "playing" && this.playsRunSong(client)) {
        return true;
      }
    }
    return false;
  }

  /**
   * Whether the running song uses this client's app. A Songsterr browser has no
   * part in a MuseScore-only song, so it can neither end that song nor hold it
   * open. A run without a song counts every player: there is nothing to go by.
   */
  private playsRunSong(client: RoomClientSummary): boolean {
    const app = client.status?.app
      ?? client.capabilities.find((capability) => capability.canPlay && capability.canStop)?.app;
    return !this.runSong || (app !== undefined && adapterAppliesToSong(app, this.runSong));
  }

  private tempoReadinessError(): string | undefined {
    const song = this.currentSong?.song;
    const requestedPercent = sanitizeTempoPercent(song?.tempoPercent);
    if (!song || requestedPercent === 100) {
      return undefined;
    }

    for (const adapter of this.clients.values()) {
      const app = adapter.status?.app ?? adapter.capabilities.find((capability) => capability.canPlay && capability.canStop)?.app;
      const applies = app === "songsterr"
        ? appliesToSongsterr(song)
        : app === "musescore"
          ? appliesToMuseScore(song)
          : false;
      if (!applies || !adapter.capabilities.some((capability) => capability.canPlay && capability.canStop)) {
        continue;
      }
      if (!adapter.capabilities.some((capability) => capability.canSetTempo)) {
        return `${adapter.deviceName} must be updated before it can set ${requestedPercent}% tempo.`;
      }
      const tempo = adapter.status?.tempo;
      if (tempo?.state !== "applied" || tempo.requestedPercent !== requestedPercent || tempo.appliedPercent !== requestedPercent) {
        return `${adapter.deviceName} has not applied ${requestedPercent}% tempo${tempo?.detail ? `: ${tempo.detail}` : "."}`;
      }
    }
    return undefined;
  }

  private clearAutoStopTimer(): void {
    if (!this.autoStopTimer) {
      return;
    }

    clearTimeout(this.autoStopTimer);
    this.autoStopTimer = undefined;
  }

  private startPlaybackEndTracking(sequenceId: number): void {
    this.clearPlaybackEndTimer();
    this.playbackEndTracking = {
      sequenceId,
      // Snapshot the adapters that were ready for this run. A device joining
      // later must not block auto-stop for a song it never participated in.
      requiredClientIds: new Set(
        [...this.clients.values()]
          // Status can lag the downbeat: include every adapter that was
          // connected and transport-capable when the run began, then let
          // shouldStopFromPlaybackEnd ignore any that remain not-ready.
          .filter((client) => client.capabilities.some(
            (capability) => capability.canPlay && capability.canStop
          ) && this.playsRunSong(client))
          .map((client) => client.id)
      ),
      playingClientIds: new Set()
    };
  }

  private clearPlaybackEndTracking(): void {
    this.clearPlaybackEndTimer();
    this.playbackEndTracking = undefined;
  }

  private clearPlaybackEndTimer(): void {
    if (!this.playbackEndTimer) {
      return;
    }

    clearTimeout(this.playbackEndTimer);
    this.playbackEndTimer = undefined;
  }

  private applyAdapterPlaybackToTransport(clientId: string, now: number): boolean {
    if (
      this.transport.status !== "running" ||
      this.transport.action !== "play"
    ) {
      return false;
    }

    if (!this.playbackEndTracking || this.playbackEndTracking.sequenceId !== this.transport.sequenceId) {
      this.startPlaybackEndTracking(this.transport.sequenceId);
    }

    const client = this.clients.get(clientId);
    if (!client || !this.playsRunSong(client)) {
      return false;
    }

    const playback = client.status?.playback;
    if (playback === "playing") {
      // Also include an adapter that became ready just after the downbeat but
      // demonstrably joined playback during this run.
      this.playbackEndTracking?.requiredClientIds.add(clientId);
      this.playbackEndTracking?.playingClientIds.add(clientId);
      this.clearPlaybackEndTimer();
      return false;
    }

    if (playback !== "stopped" || !this.shouldStopFromPlaybackEnd()) {
      return false;
    }

    this.schedulePlaybackEndStop(now);
    return false;
  }

  private shouldStopFromPlaybackEnd(): boolean {
    const tracking = this.playbackEndTracking;
    if (!tracking || tracking.sequenceId !== this.transport.sequenceId || !tracking.playingClientIds.size) {
      return false;
    }

    // Every ready adapter participating in this run must have both actually
    // started and currently report stopped. A disconnected/not-ready adapter
    // no longer participates, and a newly connected idle adapter is not in the
    // snapshot, so neither can hold the room open forever. The same goes for
    // one that cannot see playback (a Songsterr browser, MuseScore driven by
    // keystrokes) and one whose Play failed.
    let ended = false;
    for (const clientId of tracking.requiredClientIds) {
      const client = this.clients.get(clientId);
      const playback = client?.status?.playback;
      if (
        !client ||
        !hasReadyTransportCapability(client) ||
        playback === undefined ||
        playback === "unknown" ||
        playFailed(client, tracking.sequenceId)
      ) {
        continue;
      }

      if (!tracking.playingClientIds.has(clientId) || playback !== "stopped") {
        return false;
      }
      ended = true;
    }

    // Somebody has to have seen the end: a player that dropped off the Wi-Fi or
    // never started is not a song that is over.
    return ended;
  }

  private schedulePlaybackEndStop(now: number): void {
    if (this.playbackEndTimer) {
      return;
    }

    const sequenceId = this.transport.sequenceId;
    const leaderId = this.transport.leaderId;
    this.playbackEndTimer = setTimeout(() => {
      this.playbackEndTimer = undefined;
      if (
        this.transport.status !== "running" ||
        this.transport.action !== "play" ||
        this.transport.sequenceId !== sequenceId ||
        !this.shouldStopFromPlaybackEnd()
      ) {
        return;
      }

      if (this.stopRoomAutomatically("auto-playback-ended", leaderId, this.now())) {
        this.broadcastState();
      }
    }, Math.max(0, PLAYBACK_END_SETTLE_MS - Math.max(0, this.now() - now)));
  }

  private stopRoomAutomatically(reason: StopReason, leaderId: string | undefined, now: number): boolean {
    if (this.transport.status !== "running" || this.transport.action !== "play") {
      return false;
    }

    this.transport = {
      status: "stopped",
      leaderId,
      action: "stop",
      sequenceId: this.transport.sequenceId + 1,
      scheduledServerTime: now,
      stopReason: reason
    };
    this.runSong = undefined;
    this.clearAutoStopTimer();
    this.clearPlaybackEndTracking();
    return true;
  }

  private applyAdapterDurationToCurrentSong(
    client: RoomClientSummary,
    status: Omit<AdapterStatus, "type">,
    now: number
  ): boolean {
    const durationMs = sanitizeDurationMs(status.durationMs);
    const currentSong = this.currentSong?.song;
    if (!durationMs || !currentSong || !adapterStatusMatchesSong(status, currentSong)) {
      return false;
    }

    if (
      currentSong.durationMs === durationMs &&
      currentSong.durationSource === "adapter"
    ) {
      return false;
    }

    const nextSong: SetlistSong = {
      ...currentSong,
      durationMs,
      durationSource: "adapter"
    };
    this.currentSong = {
      ...this.currentSong,
      song: nextSong,
      leaderId: this.currentSong?.leaderId ?? client.id,
      updatedAt: now
    };

    const setlistIndex = this.setlist.songs.findIndex((song) => song.id === nextSong.id);
    if (setlistIndex >= 0) {
      this.setlist = {
        ...this.setlist,
        songs: this.setlist.songs.map((song, index) => index === setlistIndex ? nextSong : song),
        updatedAt: now
      };
    }

    this.notifyPersistedStateChange();
    return true;
  }

  /**
   * One structured line per executed transport command with a measured fire
   * time, so "we were out of sync on song 4" is answerable after rehearsal.
   * Deviation is relative to the scheduled downbeat of the same sequence and
   * includes any intentional manual calibration offset.
   */
  private logCommandTiming(
    client: RoomClientSummary,
    lastCommand: NonNullable<RoomClientSummary["status"]>["lastCommand"]
  ): void {
    if (
      !lastCommand?.firedAtServerTime ||
      lastCommand.sequenceId === undefined ||
      lastCommand.sequenceId !== this.transport.sequenceId ||
      !this.transport.scheduledServerTime
    ) {
      return;
    }

    const key = `${lastCommand.sequenceId}:${lastCommand.firedAtServerTime}`;
    if (this.lastTimingLogByClientId.get(client.id) === key) {
      return;
    }
    this.lastTimingLogByClientId.set(client.id, key);

    const deviationMs = Math.round(lastCommand.firedAtServerTime - this.transport.scheduledServerTime);
    const signed = deviationMs >= 0 ? `+${deviationMs}` : `${deviationMs}`;
    console.log(
      `[timing] ${client.deviceName}: ${lastCommand.action}#${lastCommand.sequenceId} fired ${signed} ms vs scheduled start`
    );
  }

  private broadcastState(): void {
    if (this.pendingClockBroadcast) {
      clearTimeout(this.pendingClockBroadcast);
      this.pendingClockBroadcast = undefined;
    }
    this.broadcast(this.getState());
  }

  private scheduleClockBroadcast(): void {
    if (this.pendingClockBroadcast) {
      return;
    }

    this.pendingClockBroadcast = setTimeout(() => {
      this.pendingClockBroadcast = undefined;
      this.broadcast(this.getState());
    }, 400);
  }

  private broadcast(message: ServerMessage): void {
    // Serialize once; the same JSON goes to every client, and stringifying a
    // large roomState (setlist + adapter status) per socket adds up at the
    // 400 ms clock-rebroadcast cadence.
    const serialized = JSON.stringify(message);
    for (const client of this.clients.values()) {
      this.sendSerialized(client, serialized);
    }
  }

  private broadcastTransportCommand(command: Omit<TransportCommand, "manualOffsetMs">): void {
    for (const client of this.clients.values()) {
      this.send(client, {
        ...command,
        manualOffsetMs: client.clock?.manualOffsetMs
      });
    }
  }

  private send(client: RoomClient, message: ServerMessage): void {
    this.sendSerialized(client, JSON.stringify(message));
  }

  private sendSerialized(client: RoomClient, serialized: string): void {
    if (!client.socket || client.socket.readyState !== client.socket.OPEN) {
      return;
    }

    client.socket.send(serialized);
  }

  private rememberClock(client: RoomClientSummary, now: number): void {
    if (!client.clock) {
      return;
    }

    this.recentClockByClientKey.set(clientKeyFromSummary(client), {
      clock: client.clock,
      savedAt: now
    });
  }

  private getRecentClock(key: string, now: number): ClientClock | undefined {
    const cached = this.recentClockByClientKey.get(key);
    if (!cached) {
      return undefined;
    }

    if (now - cached.savedAt > RECENT_CLOCK_TTL_MS) {
      this.recentClockByClientKey.delete(key);
      return undefined;
    }

    return cached.clock;
  }
}

function clampManualOffset(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }

  return Math.max(-MANUAL_OFFSET_LIMIT_MS, Math.min(MANUAL_OFFSET_LIMIT_MS, Math.round(value)));
}

function isSongLike(value: unknown): value is SetlistSong {
  return Boolean(value) && typeof value === "object" && typeof (value as { title?: unknown }).title === "string";
}

function sanitizeSong(song: SetlistSong): SetlistSong | undefined {
  const title = trimText(song.title, 140);
  if (!title) {
    return undefined;
  }

  const sourceType = ["songsterr", "musescore", "other"].includes(song.sourceType)
    ? song.sourceType
    : "other";

  const sanitized: SetlistSong = {
    id: trimText(song.id, 80) || randomUUID(),
    title,
    sourceType,
    source: trimText(song.source ?? "", 500) || undefined,
    songsterrUrl: trimText(song.songsterrUrl ?? "", 500) || undefined,
    songsterrBassUrl: trimText(song.songsterrBassUrl ?? "", 500) || undefined,
    songsterrDrumUrl: trimText(song.songsterrDrumUrl ?? "", 500) || undefined,
    museScoreSource: trimText(song.museScoreSource ?? "", 500) || undefined,
    tempoPercent: sanitizeTempoPercent(song.tempoPercent),
    durationMs: sanitizeDurationMs(song.durationMs),
    durationSource: sanitizeDurationSource(song.durationSource),
    startMeasure: sanitizeStartMeasure(song.startMeasure),
    helixSyncEnabled: Boolean(song.helixSyncEnabled),
    helixBpm: sanitizeHelixBpm(song.helixBpm),
    helixBeatsPerMeasure: sanitizeHelixBeatsPerMeasure(song.helixBeatsPerMeasure),
    helixTargetMeasure: sanitizeHelixTargetMeasure(song.helixTargetMeasure),
    helixOffsetMs: clampHelixOffsetMs(song.helixOffsetMs),
    notes: trimText(song.notes ?? "", 500) || undefined
  };
  const scoreImports = sanitizeScoreImports(song.scoreImports, sanitized);
  return scoreImports ? { ...sanitized, scoreImports } : sanitized;
}

const HASH_PATTERN = /^[a-f0-9]{16,64}$/;

/**
 * Per Songsterr song, the newer import. For the same import, the room's own
 * export wins unless the host's copy knows one from a newer exporter: a host
 * page (or setlist file) saved before the last re-export still carries the
 * old export, and must not bring the old look of the notes back.
 */
function mergeScoreImports(sent: unknown, known: ScoreImport[]): ScoreImport[] {
  const byKey = new Map<string, ScoreImport>();
  const candidates = [...known, ...(Array.isArray(sent) ? sent : [])] as Partial<ScoreImport>[];
  for (const entry of candidates) {
    if (!entry || typeof entry !== "object" || typeof entry.key !== "string") {
      continue;
    }
    const importedAt = Number.isFinite(entry.importedAt) ? Number(entry.importedAt) : 0;
    const current = byKey.get(entry.key);
    const betterExport = current && importedAt === current.importedAt && entry.importId === current.importId &&
      Boolean(entry.scoreId) && (!current.scoreId || exporterVersionOf(entry) > exporterVersionOf(current));
    if (!current || importedAt > current.importedAt || betterExport) {
      byKey.set(entry.key, { ...entry, importedAt } as ScoreImport);
    }
  }
  return [...byKey.values()];
}

function exporterVersionOf(entry: Partial<ScoreImport>): number {
  return typeof entry.exporterVersion === "number" && Number.isFinite(entry.exporterVersion) ? entry.exporterVersion : 0;
}

/** A helper's exporter version, if it sent a plausible one. */
function sanitizeExporterVersion(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value < 10_000 ? value : undefined;
}

/** Keeps the imports of the song's current Songsterr URLs, one per Songsterr song. */
function sanitizeScoreImports(value: unknown, song: SetlistSong): ScoreImport[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const keys = new Set(songsterrImportTargets(song).map((target) => target.key));
  const imports: ScoreImport[] = [];
  for (const raw of value.slice(0, 10)) {
    if (!raw || typeof raw !== "object") {
      continue;
    }
    const entry = raw as Partial<ScoreImport>;
    const key = typeof entry.key === "string" ? entry.key : "";
    const importId = typeof entry.importId === "string" ? entry.importId : "";
    if (!keys.has(key) || !HASH_PATTERN.test(importId) || imports.some((existing) => existing.key === key)) {
      continue;
    }
    const scoreId = typeof entry.scoreId === "string" && HASH_PATTERN.test(entry.scoreId) ? entry.scoreId : undefined;
    imports.push({
      key,
      importId,
      revision: trimText(typeof entry.revision === "string" ? entry.revision : "", 40) || undefined,
      importedAt: Number.isFinite(entry.importedAt) ? Number(entry.importedAt) : 0,
      scoreId,
      exporterVersion: scoreId ? sanitizeExporterVersion(entry.exporterVersion) : undefined
    });
  }
  return imports.length ? imports : undefined;
}

function sanitizeTempoPercent(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return 100;
  }
  return Math.max(15, Math.min(175, Math.round(value)));
}

function sanitizeTempoStatus(value: AdapterTempoStatus): AdapterTempoStatus {
  return {
    requestedPercent: sanitizeTempoPercent(value.requestedPercent),
    appliedPercent: value.appliedPercent === undefined ? undefined : sanitizeTempoPercent(value.appliedPercent),
    state: ["pending", "applied", "failed", "unsupported"].includes(value.state) ? value.state : "failed",
    detail: trimText(value.detail ?? "", 500) || undefined
  };
}

function effectiveDurationMs(durationMs: number | undefined, tempoPercent: number | undefined): number | undefined {
  const duration = sanitizeDurationMs(durationMs);
  return duration === undefined ? undefined : Math.round(duration * 100 / sanitizeTempoPercent(tempoPercent));
}

function sanitizeDurationMs(value: number | undefined): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return undefined;
  }

  const rounded = Math.round(value);
  return rounded > 0 && rounded <= 24 * 60 * 60 * 1000 ? rounded : undefined;
}

/**
 * The measure an adapter reports it started from. Unlike a song's configured
 * start measure, 1 is meaningful here — it is how an adapter says "I had to
 * start from the top" — so it is kept rather than collapsed to undefined.
 */
function sanitizeReportedStartMeasure(value: number | undefined): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return undefined;
  }

  const rounded = Math.round(value);
  return rounded >= 1 && rounded <= MAX_START_MEASURE ? rounded : undefined;
}

function sanitizeRequiredLeadMs(value: number | undefined): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return undefined;
  }

  return Math.round(Math.min(value, MAX_SCHEDULE_DELAY_MS));
}

function sanitizeOptionalInteger(
  value: number | undefined,
  min: number,
  max: number
): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return undefined;
  }

  const rounded = Math.round(value);
  return rounded >= min && rounded <= max ? rounded : undefined;
}

function sanitizeDurationSource(value: SongDurationSource | undefined): SongDurationSource | undefined {
  return value === "adapter" || value === "manual" ? value : undefined;
}

function sanitizeStatusText(
  value: string | undefined,
  previous: string | undefined,
  maxLength: number
): string | undefined {
  return value === undefined ? previous : trimText(value, maxLength) || undefined;
}

function sanitizeLastCommand(
  command: NonNullable<AdapterStatus["lastCommand"]>
): NonNullable<AdapterStatus["lastCommand"]> {
  return {
    action: command.action,
    sequenceId: Number.isFinite(command.sequenceId) ? Math.max(0, Math.round(command.sequenceId ?? 0)) : undefined,
    status: command.status as AdapterCommandStatus,
    at: Number.isFinite(command.at) ? Math.max(0, Math.round(command.at)) : 0,
    detail: trimText(command.detail ?? "", 500) || undefined,
    controlPath: trimText(command.controlPath ?? "", 80) || undefined,
    startMeasure: sanitizeReportedStartMeasure(command.startMeasure),
    firedAtServerTime: Number.isFinite(command.firedAtServerTime)
      ? Math.max(0, Math.round(command.firedAtServerTime ?? 0))
      : undefined
  };
}

function sanitizeCatalog(value: AdapterStatus["catalog"]): AdapterStatus["catalog"] | undefined {
  if (!value || typeof value !== "object") {
    return undefined;
  }

  // Individual entries are deliberately not kept in room state: nothing in the
  // room consumes them (matching happens on the adapter, the host UI shows
  // only totals and match status), and rebroadcasting up to 500 titles/paths
  // to every phone on every state update wastes rehearsal-Wi-Fi airtime.
  const validEntryCount = Array.isArray(value.entries)
    ? value.entries
      .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry) && typeof entry === "object")
      .map((entry) => ({
        title: trimText(entry.title, 140),
        relativePath: normalizeRelativeCatalogPath(entry.relativePath)
      }))
      .filter((entry) => entry.title && entry.relativePath)
      .length
    : undefined;
  const total = Number.isFinite(value.total)
    ? Math.max(0, Math.min(100_000, Math.round(value.total)))
    : validEntryCount ?? 0;

  return {
    total,
    rootCount: Number.isFinite(value.rootCount)
      ? Math.max(0, Math.min(100, Math.round(value.rootCount ?? 0)))
      : undefined,
    scannedAt: Number.isFinite(value.scannedAt)
      ? Math.max(0, Math.round(value.scannedAt ?? 0))
      : undefined,
    detail: trimText(value.detail ?? "", 500) || undefined
  };
}

const SCORE_REPORT_STATUSES = new Set<ScoreExportReport["status"]>(["queued", "exporting", "ready", "failed"]);

function sanitizeScoreReports(value: AdapterStatus["scores"]): ScoreExportReport[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }

  return value
    .filter((report): report is ScoreExportReport => Boolean(report) && typeof report === "object")
    // A song's local score plus up to three Songsterr imports.
    .slice(0, MAX_SETLIST_SONGS * 4)
    .flatMap((report) => {
      const songId = trimText(report.songId ?? "", 120);
      if (!songId || !SCORE_REPORT_STATUSES.has(report.status)) {
        return [];
      }
      const scoreId = typeof report.scoreId === "string" && /^[a-f0-9]{16,64}$/.test(report.scoreId)
        ? report.scoreId
        : undefined;
      return [{
        songId,
        relativePath: normalizeRelativeCatalogPath(report.relativePath ?? "") || undefined,
        status: report.status === "ready" && !scoreId ? "failed" : report.status,
        scoreId,
        detail: trimText(report.detail ?? "", 300) || undefined,
        importKey: typeof report.importKey === "string" && /^s\d{1,12}$/.test(report.importKey) ? report.importKey : undefined,
        importId: typeof report.importId === "string" && HASH_PATTERN.test(report.importId) ? report.importId : undefined,
        exporterVersion: sanitizeExporterVersion(report.exporterVersion)
      }];
    });
}

function sanitizeSongMatch(value: AdapterStatus["songMatch"]): AdapterStatus["songMatch"] | undefined {
  if (!value || typeof value !== "object") {
    return undefined;
  }

  const status = ["matched", "ambiguous", "missing", "not-applicable"].includes(value.status)
    ? value.status
    : "not-applicable";

  return {
    status,
    count: Number.isFinite(value.count)
      ? Math.max(0, Math.min(1000, Math.round(value.count ?? 0)))
      : undefined,
    title: trimText(value.title ?? "", 140) || undefined,
    relativePath: normalizeRelativeCatalogPath(value.relativePath ?? "") || undefined,
    detail: trimText(value.detail ?? "", 500) || undefined
  };
}

function normalizeRelativeCatalogPath(value: string): string {
  const normalized = trimText(value, 260).replace(/\\/g, "/");
  if (!normalized || normalized.startsWith("/") || /^[a-z]:\//i.test(normalized) || normalized.includes("../")) {
    return "";
  }

  return normalized;
}

function adapterStatusMatchesSong(
  status: Omit<AdapterStatus, "type">,
  song: SetlistSong
): boolean {
  if (!adapterAppliesToSong(status.app, song)) {
    return false;
  }

  const references = adapterReferencesForSong(status.app, song);
  if (status.source && references.some((reference) => sameNormalizedSource(status.source!, reference))) {
    return true;
  }

  // Fall back to title only on a full match. A loose substring overlap would
  // wrongly bind, e.g. a song titled "Black" absorbing the duration reported
  // for "Black Dog". Songsterr titles look like "Song Name Tab by Artist", so
  // strip that trailing descriptor before requiring exact normalized equality.
  const statusTitle = stripTabSuffix(normalizeSongIdentity(status.title ?? ""));
  const songTitle = stripTabSuffix(normalizeSongIdentity(song.title));
  return Boolean(statusTitle && songTitle && statusTitle === songTitle);
}

/** Whether the client answered the Play of this run with a failure. */
function playFailed(client: RoomClientSummary, sequenceId: number): boolean {
  const command = client.status?.lastCommand;
  return command?.action === "play" && command.sequenceId === sequenceId && command.status === "failed";
}

function adapterAppliesToSong(app: AdapterStatus["app"], song: SetlistSong): boolean {
  if (app === "songsterr") {
    return appliesToSongsterr(song);
  }

  if (app === "musescore") {
    return appliesToMuseScore(song);
  }

  return false;
}

function adapterReferencesForSong(app: AdapterStatus["app"], song: SetlistSong): string[] {
  if (app === "songsterr") {
    return songsterrReferences(song);
  }

  if (app === "musescore") {
    const reference = museScoreReference(song);
    return reference ? [reference] : [];
  }

  return [];
}

function stripTabSuffix(value: string): string {
  return value
    .replace(/\s+(bass |rhythm |lead |acoustic |electric |guitar |drum )?(tab|tabs|chords)( by .*)?$/i, "")
    .trim();
}

function sameNormalizedSource(left: string, right: string): boolean {
  try {
    const leftUrl = new URL(left);
    const rightUrl = new URL(right);
    return (
      leftUrl.hostname.toLowerCase() === rightUrl.hostname.toLowerCase() &&
      normalizeSourcePath(leftUrl.pathname) === normalizeSourcePath(rightUrl.pathname)
    );
  } catch {
    return normalizeSongIdentity(left) === normalizeSongIdentity(right);
  }
}

function normalizeSourcePath(pathname: string): string {
  return pathname.replace(/\/+$/, "").toLowerCase();
}

function normalizeSongIdentity(value: string): string {
  return value
    .replace(/\.(mscz|mscx)$/i, "")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function trimText(value: string, maxLength: number): string {
  return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, maxLength);
}

/** An adapter's status after a report: what it left out keeps its last value. */
function nextAdapterStatus(
  previous: RoomClientSummary["status"],
  status: AdapterStatus
): NonNullable<RoomClientSummary["status"]> {
  return {
    ...previous,
    ready: status.ready,
    app: status.app,
    state: status.state ?? (status.ready ? "ready" : "not-ready"),
    playback: status.playback ?? previous?.playback,
    playbackDetail: sanitizeStatusText(status.playbackDetail, previous?.playbackDetail, 500),
    title: sanitizeStatusText(status.title, previous?.title, 140),
    source: trimText(status.source ?? previous?.source ?? "", 500) || undefined,
    durationMs: sanitizeDurationMs(status.durationMs) ?? previous?.durationMs,
    durationSource: sanitizeDurationSource(status.durationSource) ?? previous?.durationSource,
    catalog: sanitizeCatalog(status.catalog) ?? previous?.catalog,
    songMatch: sanitizeSongMatch(status.songMatch) ?? previous?.songMatch,
    detail: sanitizeStatusText(status.detail, previous?.detail, 500),
    requiredLeadMs: sanitizeRequiredLeadMs(status.requiredLeadMs) ?? previous?.requiredLeadMs,
    tempo: status.tempo ? sanitizeTempoStatus(status.tempo) : previous?.tempo,
    lastCommand: status.lastCommand
      ? sanitizeLastCommand(status.lastCommand)
      : previous?.lastCommand
  };
}

function scoreReportsFrom(client: RoomClientSummary, status: AdapterStatus): ScoreExportReport[] | undefined {
  return status.app === "musescore" && client.role === "desktop-adapter"
    ? sanitizeScoreReports(status.scores)
    : undefined;
}

/** The same device again: its name, role and apps, from the same address. */
function removalKey(client: RoomClient): string {
  return `${clientKeyFromSummary(client)}@${client.address?.replace(/^::ffff:/, "") ?? ""}`;
}

function clientKeyFromHello(hello: ClientHello): string {
  return [
    hello.role,
    normalizeKey(hello.deviceName),
    hello.capabilities.map((capability) => capability.app).sort().join(",")
  ].join(":");
}

function clientKeyFromSummary(client: RoomClientSummary): string {
  return [
    client.role,
    normalizeKey(client.deviceName),
    client.capabilities.map((capability) => capability.app).sort().join(",")
  ].join(":");
}

function normalizeKey(value: string): string {
  return value.trim().toLowerCase();
}
