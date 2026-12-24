export type ClientRole = "host" | "desktop-adapter" | "companion";

export type AppType = "musescore" | "songsterr" | "mock";

export type TransportAction = "play" | "stop";

export type AdapterCommandAction = TransportAction | "open-song";

export type TransportStatus = "stopped" | "scheduled" | "running";

/**
 * Why the room left the running state. `manual` is the only one that ever
 * carries a Stop command to the devices; the two `auto-` reasons just record
 * that the players finished on their own.
 *
 * `leader-disconnect` is legacy: coordinators used to stop the whole room when
 * the client that started playback dropped off, which turned a Wi-Fi blip on
 * the host laptop into a dead stop mid-song. No coordinator emits it any more —
 * it stays in the union so a client talking to an older coordinator still
 * understands what it is being told.
 */
export type StopReason = "manual" | "auto-duration" | "auto-playback-ended" | "leader-disconnect";

export type SongSourceType = "songsterr" | "musescore" | "other";

export type ControlMode = "host-only" | "leader-stop" | "everyone-can-stop";

export type AdapterState =
  | "ready"
  | "not-ready"
  | "command-pending"
  | "last-command-succeeded"
  | "last-command-failed";

export type AdapterCommandStatus = "pending" | "succeeded" | "failed";

export type AdapterPlaybackState = "playing" | "stopped" | "unknown";

export type SongDurationSource = "adapter" | "manual";

export interface AdapterCapability {
  app: AppType;
  canPlay: boolean;
  canStop: boolean;
  /** Whether this adapter can apply and verify a per-song playback tempo. */
  canSetTempo?: boolean;
  /**
   * Songsterr extension: it imports notes on the room's `scoreImportCommand`.
   * Off once the browser was found without Songsterr Plus.
   */
  canImportScores?: boolean;
}

export type AdapterTempoState = "pending" | "applied" | "failed" | "unsupported";

export interface AdapterTempoStatus {
  requestedPercent: number;
  appliedPercent?: number;
  state: AdapterTempoState;
  detail?: string;
}

export type CatalogMatchStatus = "matched" | "ambiguous" | "missing" | "not-applicable";

export interface SongCatalogEntry {
  title: string;
  relativePath: string;
  sourceId?: string;
}

export interface SongCatalogStatus {
  entries?: SongCatalogEntry[];
  total: number;
  rootCount?: number;
  scannedAt?: number;
  detail?: string;
}

export interface SongCatalogMatch {
  status: CatalogMatchStatus;
  count?: number;
  title?: string;
  relativePath?: string;
  detail?: string;
}

/**
 * A MuseScore helper's word on one setlist song's score-view export. The
 * helper matches the song to a local score and exports it; `scoreId` names the
 * files it published to the coordinator (`/api/scores/<scoreId>/…`) and is set
 * only once the upload is complete.
 */
export interface ScoreExportReport {
  songId: string;
  relativePath?: string;
  status: "queued" | "exporting" | "ready" | "failed";
  scoreId?: string;
  detail?: string;
  /** Set for the export of a Songsterr import (`ScoreImport.key`/`importId`). */
  importKey?: string;
  importId?: string;
  /**
   * The helper's exporter version (`SCORE_EXPORTER_VERSION`). When helpers of
   * different versions export the same song, the room keeps the newest export;
   * helpers older than this field count as version 0.
   */
  exporterVersion?: number;
}

/**
 * What the room tells every device about a song's score view: the local
 * MuseScore score (`status`/`scoreId`) and any Songsterr imports.
 */
export interface ScoreAvailability {
  songId: string;
  status: "ready" | "exporting" | "missing";
  scoreId?: string;
  detail?: string;
  imports?: ScoreImportAvailability[];
}

export interface ScoreImportAvailability {
  key: string;
  /** Which of the song's Songsterr URLs this import came from. */
  roles: ScoreImportRole[];
  status: "ready" | "exporting" | "missing";
  scoreId?: string;
  revision?: string;
  importedAt: number;
  detail?: string;
}

/** `manifest.json` of an exported score. */
export interface ScoreManifest {
  version: 1;
  scoreId: string;
  title: string;
  relativePath: string;
  museScoreVersion?: string;
  exportedAt: number;
  /** The full score first (`id: "score"`), then each instrument (guitar and bass as notes and tab). */
  parts: ScoreManifestPart[];
}

export interface ScoreManifestPart {
  id: string;
  name: string;
  /** Voices of the same instrument share this (`score` for the full score). */
  instrument?: string;
  /** Guitar and bass come twice: as notes and as tab. */
  notation?: "notes" | "tab";
  /** SVG page files, in page order. */
  pages: string[];
  /** The part's `ScoreTiming` file. */
  timing: string;
  /** Drum parts: the drum key (one note per drum, named), an SVG cropped to it. */
  legend?: { file: string; width: number; height: number };
  measureCount: number;
  durationMs: number;
}

/** A measure's box on its page, in SVG units of that page. */
export interface ScoreTimingMeasure {
  page: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** One measure as it is played (a repeated measure appears once per pass). */
export interface ScoreTimingEvent {
  /** Measure index, 0-based; BandCue's measure numbers are this plus one. */
  m: number;
  /** Start and end of the pass, ms from the top of the song at 100 % tempo. */
  t: number;
  e: number;
  /** Cursor anchors `[ms, x]`: each note onset, then where the pass ends. */
  b: [number, number][];
}

/** A rehearsal mark ("A", "Chorus") at the start of measure `m` (0-based). */
export interface ScoreTimingSection {
  m: number;
  label: string;
}

/** A time signature `n`/`d` from measure `m` (0-based) on. */
export interface ScoreTimingMeter {
  m: number;
  n: number;
  d: number;
}

export interface ScoreTiming {
  version: 1;
  /**
   * SVG units. `top`/`bottom`: the band of the page MuseScore drew notes and
   * text on (no running header or footer); scroll mode shows only that band.
   * Missing from exports before exporter version 9.
   */
  pages: { width: number; height: number; top?: number; bottom?: number }[];
  measures: (ScoreTimingMeasure | null)[];
  events: ScoreTimingEvent[];
  durationMs: number;
  /** Exporter v3 on: rehearsal marks, in measure order. */
  sections?: ScoreTimingSection[];
  /** Exporter v3 on: time signatures, in measure order (for the count-in beats). */
  meters?: ScoreTimingMeter[];
}

export interface ClientHello {
  type: "clientHello";
  deviceName: string;
  role: ClientRole;
  capabilities: AdapterCapability[];
}

export interface ServerHello {
  type: "serverHello";
  clientId: string;
  roomCode: string;
  serverTime: number;
  defaultScheduleDelayMs: number;
  /**
   * The role the room actually gave this client. A client that asked to be the
   * host over a link without the host token joins as a companion instead.
   */
  role?: ClientRole;
}

export interface ClockSyncRequest {
  type: "clockSync";
  clientSentAt: number;
}

export interface ClockSyncResult {
  type: "clockSyncResult";
  clientSentAt: number;
  serverReceivedAt: number;
  serverSentAt: number;
}

export interface ClockStatus {
  type: "clockStatus";
  rttMs: number;
  offsetMs: number;
  jitterMs?: number;
  /** How many clock samples this estimate is based on (for sync-readiness). */
  sampleCount?: number;
}

export interface CalibrationUpdate {
  type: "calibrationUpdate";
  targetClientId: string;
  manualOffsetMs: number;
}

export interface AdapterStatus {
  type: "adapterStatus";
  ready: boolean;
  app: AppType;
  state?: AdapterState;
  playback?: AdapterPlaybackState;
  playbackDetail?: string;
  title?: string;
  source?: string;
  durationMs?: number;
  durationSource?: SongDurationSource;
  catalog?: SongCatalogStatus;
  songMatch?: SongCatalogMatch;
  detail?: string;
  /**
   * How much dispatch lead (ms) this adapter's control path needs before a
   * scheduled Play to reliably land on time (e.g. process spawn + window
   * activation on a slow machine). The room's count-in grows to cover it —
   * see scheduleDelayForClients in shared/transport.ts.
   */
  requiredLeadMs?: number;
  tempo?: AdapterTempoStatus;
  /**
   * Score-view exports of the setlist's MuseScore songs (MuseScore helper
   * only). Like `catalog`, it is sent when it changes and the room keeps the
   * last list; the room turns it into `RoomState.currentScore`.
   */
  scores?: ScoreExportReport[];
  lastCommand?: {
    action: AdapterCommandAction;
    sequenceId?: number;
    status: AdapterCommandStatus;
    at: number;
    detail?: string;
    controlPath?: string;
    /**
     * Which measure this command actually started the player from, when the
     * song asked for a later start. Adapters report the measure they reached
     * (1 when they had to fall back to the top), so the host can warn that one
     * device is about to play a different part of the song rather than leaving
     * it to be discovered by ear.
     */
    startMeasure?: number;
    /**
     * When the control action actually executed, in server time (local fire
     * time + measured clock offset). Lets the host show each device's real
     * start deviation from the scheduled downbeat and suggest calibration.
     */
    firedAtServerTime?: number;
  };
}

export interface TransportRequest {
  type: "transportRequest";
  action: TransportAction;
  requestedAt: number;
  /**
   * When the external cue that asked for this play actually happened, in server
   * time (the requester's local event time plus its measured clock offset). Only
   * meaningful for a play triggered by something with its own timeline -- today
   * the Helix's Play keystroke on the host page. The coordinator subtracts the
   * time the cue spent in transit from the Helix count-in so the room lands on
   * the Helix downbeat rather than a transit time later. Omit it when the play
   * has no external anchor (button press, setlist auto-start).
   */
  cueAtServerTime?: number;
  /**
   * Host only, Play only: arm and start in one step (the setlist's auto-start).
   * The room's `armed` flag is not touched, so a Play that is turned down leaves
   * nothing armed behind -- which arming first and asking second did.
   */
  arm?: boolean;
}

/**
 * A script error on a web page, for the coordinator's log: a tablet on a music
 * stand has no console anyone reads. Never changes room state.
 */
export interface ClientError {
  type: "clientError";
  message: string;
}

/** Host actions that may be relayed from a system-wide shortcut listener. */
export type ExternalHotkeyAction =
  | "toggle-arm"
  | "play"
  | "stop"
  | "next-song"
  | "previous-song"
  | "open-current-song"
  | "toggle-auto-advance"
  | "toggle-auto-start";

/**
 * An external hotkey captured by an adapter that claimed the combination
 * system-wide, rather than by the host page.
 *
 * It is deliberately *not* a `transportRequest`. Who may start playback is a room
 * policy -- in host-only mode nobody but the host may -- and a key press is not a
 * new authority. The coordinator relays this to the host, which runs the matching
 * local action. Play becomes the host's ordinary request carrying
 * `cueAtServerTime`, so every safety rule still applies unchanged. `action` is
 * optional for compatibility with adapters that predate multi-action global
 * hotkeys; omitted still means Play.
 */
export interface ExternalCue {
  type: "externalCue";
  action?: ExternalHotkeyAction;
  /** Room time of the input; Play uses it to anchor the count-in to the pedal's beat. */
  cueAtServerTime: number;
  /** Human-readable origin for host status text, e.g. "Ctrl+Alt+P on MASTASURFACE". */
  source?: string;
}

export interface OpenSongRequest {
  type: "openSongRequest";
  requestedAt: number;
}

/** Host: have the Songsterr extensions import a song's notes from Songsterr. */
export interface ScoreImportRequest {
  type: "scoreImportRequest";
  songId: string;
}

/** Room to each Songsterr extension that can import: import this song's Songsterr pages. */
export interface ScoreImportCommand {
  type: "scoreImportCommand";
  requestId: number;
  song: SetlistSong;
}

/** Extension to room: how a `scoreImportCommand` is going on this browser. */
export interface ScoreImportProgress {
  type: "scoreImportProgress";
  requestId: number;
  state: "running" | "done" | "failed";
  detail?: string;
}

/** The latest import the host asked for, per song, with each extension's progress. */
export interface ScoreImportJob {
  songId: string;
  requestId: number;
  requestedAt: number;
  devices: { clientId: string; deviceName: string; state: ScoreImportProgress["state"]; detail?: string }[];
}

export interface TransportCommand {
  type: "transportCommand";
  action: TransportAction;
  leaderId: string;
  sequenceId: number;
  scheduledServerTime: number;
  manualOffsetMs?: number;
  resetBeforePlay?: boolean;
  currentSong?: CurrentSongState;
}

export interface OpenSongCommand {
  type: "openSongCommand";
  leaderId: string;
  sequenceId: number;
  requestedAt: number;
  currentSong: CurrentSongState;
}

export interface SetlistSong {
  id: string;
  title: string;
  sourceType: SongSourceType;
  source?: string;
  /**
   * Optional Songsterr tab URL for this song. Lets a single setlist entry be
   * opened in Songsterr (e.g. by band mates) independently of its primary
   * source. When unset, a Songsterr adapter falls back to `source` if
   * `sourceType` is "songsterr".
   */
  songsterrUrl?: string;
  /**
   * Optional alternate Songsterr URL for bass players. Use this when Songsterr's
   * bass arrangement is a different song page, not just the same tab URL with a
   * bass slug.
   */
  songsterrBassUrl?: string;
  /**
   * Optional alternate Songsterr URL for drummers. Use this when Songsterr's
   * drum arrangement is a different song page, not just the same tab URL with a
   * drum slug.
   */
  songsterrDrumUrl?: string;
  /**
   * Optional local MuseScore score reference (relative path or title) for this
   * song. Lets the same entry also be opened in MuseScore. When unset, the
   * MuseScore adapter falls back to `source` if `sourceType` is "musescore".
   */
  museScoreSource?: string;
  /** Playback speed as an integer percentage. Missing legacy values mean 100%. */
  tempoPercent?: number;
  durationMs?: number;
  durationSource?: SongDurationSource;
  /**
   * Which measure a Play should start from, 1-based. Undefined or 1 means the
   * top of the song (the classic reset-before-play). Anything higher asks every
   * adapter to seek that far in before the downbeat, so the band can rehearse a
   * later section together. Each adapter resolves it in its own player's measure
   * numbering — see docs/Adapters.md.
   */
  startMeasure?: number;
  helixSyncEnabled?: boolean;
  helixBpm?: number;
  helixBeatsPerMeasure?: number;
  helixTargetMeasure?: number;
  helixOffsetMs?: number;
  notes?: string;
  /**
   * Guitar Pro files imported from this song's Songsterr pages, one per
   * Songsterr song id. They sit beside the local MuseScore score and never
   * replace it; each tablet chooses which one it reads.
   */
  scoreImports?: ScoreImport[];
}

/** Which of a song's Songsterr URLs a Songsterr song id serves. */
export type ScoreImportRole = "main" | "bass" | "drums";

/**
 * One import of a Songsterr tab (every track, as Guitar Pro). The coordinator
 * keeps the file as `/api/scores/<importId>/source.gp`; the MuseScore helper
 * converts and exports it like a local score, and `scoreId` names that export
 * once it is on the coordinator.
 */
export interface ScoreImport {
  /** Songsterr song id, `s<digits>`. */
  key: string;
  /** Content hash of the Guitar Pro file. */
  importId: string;
  /** Songsterr's revision date of the tab, as Songsterr names the file. */
  revision?: string;
  importedAt: number;
  scoreId?: string;
  /** The exporter version that made `scoreId` (see `ScoreExportReport.exporterVersion`). */
  exporterVersion?: number;
}

export interface CurrentSongState {
  song?: SetlistSong;
  index?: number;
  total?: number;
  leaderId?: string;
  updatedAt: number;
}

export interface CurrentSongUpdate {
  type: "currentSongUpdate";
  song?: SetlistSong;
  index?: number;
  total?: number;
  updatedAt: number;
}

export interface SetlistState {
  songs: SetlistSong[];
  updatedAt: number;
  leaderId?: string;
}

export interface SetlistUpdate {
  type: "setlistUpdate";
  songs: SetlistSong[];
  updatedAt: number;
}

export interface SafetyState {
  armed: boolean;
  controlMode: ControlMode;
  updatedAt: number;
  leaderId?: string;
}

export interface SafetyUpdate {
  type: "safetyUpdate";
  armed?: boolean;
  controlMode?: ControlMode;
  updatedAt: number;
}

export interface RoomClientSummary {
  id: string;
  deviceName: string;
  role: ClientRole;
  connectedAt: number;
  lastSeenAt: number;
  capabilities: AdapterCapability[];
  status?: Omit<AdapterStatus, "type">;
  /**
   * Set on a MuseScore helper whose exporter is older than one the room has
   * already seen: that computer runs an old BandCue, and the notes it exports
   * look the old way (served only while no newer export of a song is stored).
   */
  outdatedExporter?: { version: number; newest: number };
  clock?: {
    rttMs: number;
    offsetMs: number;
    jitterMs?: number;
    sampleCount?: number;
    manualOffsetMs?: number;
  };
}

/**
 * A device the host took out of the room. It stays out, also when it reconnects
 * by itself, until the host lets it back in or the coordinator restarts.
 */
export interface RemovedDevice {
  id: string;
  deviceName: string;
  role: ClientRole;
  /** What it controls, for a desktop adapter. */
  apps: AdapterCapability["app"][];
  removedAt: number;
  /** Whether it is connected right now, waiting to be let back in. */
  connected: boolean;
}

export interface TransportState {
  status: TransportStatus;
  leaderId?: string;
  action?: TransportAction;
  sequenceId: number;
  scheduledServerTime?: number;
  startedServerTime?: number;
  stopReason?: StopReason;
  /**
   * A play's song as it was when the play was scheduled: which song, from which
   * measure, at which tempo. The current song can change while it runs (the
   * players keep playing what they started); the score view must not move the
   * new song's cursor from the old song's downbeat.
   */
  song?: { id: string; startMeasure?: number; tempoPercent?: number };
}

export interface RoomState {
  type: "roomState";
  roomCode: string;
  serverTime: number;
  clients: RoomClientSummary[];
  transport: TransportState;
  currentSong?: CurrentSongState;
  /** The current song's score view, when it is a MuseScore song. */
  currentScore?: ScoreAvailability;
  /** Score views of every MuseScore song in the setlist, in setlist order. */
  setlistScores?: ScoreAvailability[];
  /** Imports from Songsterr the host asked for (see ScoreImportRequest). */
  scoreImportJobs?: ScoreImportJob[];
  setlist: SetlistState;
  safety: SafetyState;
  /** Devices the host took out of the room, when there are any. */
  removedDevices?: RemovedDevice[];
  companionUrl: string;
  /** The host page's address, without its token (which never leaves the host). */
  hostUrl: string;
}

/**
 * Host only: takes a connected device out of the room, so that a computer that
 * joined by itself and does not work cannot hold the band up.
 */
export interface RemoveDeviceRequest {
  type: "removeDevice";
  clientId: string;
}

/** Host only: lets a removed device back in. */
export interface ReadmitDeviceRequest {
  type: "readmitDevice";
  /** The id from RoomState.removedDevices. */
  removedId: string;
}

/**
 * Tells a device that the host took it out of the room. Its connection stays
 * open, but it gets no room state and no commands; the next roomState it
 * receives means that it is back in.
 */
export interface DeviceRemoved {
  type: "deviceRemoved";
  message: string;
}

export interface ErrorMessage {
  type: "error";
  message: string;
}

/**
 * Sent right after a Helix-synced Play, so host UIs can show whether the
 * configured count-in/offset was honored as-is or held to the room's
 * network/device-prep floor.
 */
export interface HelixScheduleUpdate {
  type: "helixScheduleUpdate";
  /** Configured count-in plus offset, measured from the Helix cue itself. */
  countInMs: number;
  /** How long the cue took to reach the coordinator; already deducted below. */
  cueLatencyMs: number;
  requestedDelayMs: number;
  minimumDelayMs: number;
  appliedDelayMs: number;
  extendedMs: number;
  measureDurationMs: number;
}

export type ClientMessage =
  | ClientHello
  | ClockSyncRequest
  | ClockStatus
  | CalibrationUpdate
  | AdapterStatus
  | CurrentSongUpdate
  | SetlistUpdate
  | SafetyUpdate
  | OpenSongRequest
  | ScoreImportRequest
  | ScoreImportProgress
  | TransportRequest
  | ExternalCue
  | RemoveDeviceRequest
  | ReadmitDeviceRequest
  | ClientError;

export type ServerMessage =
  | ServerHello
  | ClockSyncResult
  | TransportCommand
  | OpenSongCommand
  | ScoreImportCommand
  | RoomState
  | DeviceRemoved
  | ErrorMessage
  | HelixScheduleUpdate
  | ExternalCue;
