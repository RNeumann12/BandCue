import {
  createId,
  normalizeSong,
  normalizeStoredSong,
  mergeRoomScoreImports,
  nextSongIndex,
  previousSongIndex,
  adjustCurrentIndexAfterRemoval,
  moveSetlistSong,
  remapIndexAfterMove,
  restoreCurrentSongIndex,
  appliesToMuseScore,
  appliesToSongsterr,
  getSongsterrUrl,
  isOpenableSong,
  calculateClockSample,
  summarizeClock,
  calculateJitterMs,
  blendOffset,
  CLOCK_SAMPLE_WINDOW,
  CLOCK_WARMUP_SAMPLES,
  CLOCK_WARMUP_INTERVAL_MS,
  CLOCK_STEADY_INTERVAL_MS,
  clampManualOffset,
  getCalibrationKey,
  getTimingQuality,
  getReadyAdapters,
  songAdapters,
  canHostPlay,
  deviceHoldingPlay,
  CLOCK_MIN_SAMPLES,
  startBlockers,
  playBlockedReason,
  tempoBlockedReason,
  setlistLoadDecision,
  shouldAdvanceSetlistOnStop,
  afterSongEnded,
  normalizeAutoRunSettings,
  describeAutoRun,
  collectWarnings,
  clampHelixOffsetMs,
  sanitizeStartMeasure,
  applyGlobalHelixSettings,
  helixLeadReadiness,
  hostCueServerTime,
  formatElapsed,
  formatMs,
  formatSignedMs,
  formatSongMeta,
  DEFAULT_HOST_HOTKEYS,
  hostHotkeyActionForEvent,
  parseDurationInput
} from "./host-logic.js";
import { createScoreView } from "./score-view.js";

const params = new URLSearchParams(location.search);
const token = params.get("token");
const isHost = location.pathname === "/host" || params.get("host") === "1";
const wsProtocol = location.protocol === "https:" ? "wss:" : "ws:";
const wsUrl = `${wsProtocol}//${location.host}/ws?token=${encodeURIComponent(token ?? "")}`;
// The server replies to our 1 Hz clockSync, so no server contact for this long
// means a half-open socket. Force a reconnect instead of waiting for the browser
// to eventually tear the dead connection down.
const HEARTBEAT_TIMEOUT_MS = 6000;
const HEARTBEAT_CHECK_INTERVAL_MS = 2000;
// A connection attempt that neither opens nor fails (a Wi-Fi that swallows
// packets) would otherwise sit in CONNECTING for as long as the browser cares
// to wait -- minutes. Give up on it and try again.
const CONNECT_TIMEOUT_MS = 8000;
// Exponential backoff with jitter so a coordinator restart doesn't get hammered
// by every device reconnecting in lockstep.
const RECONNECT_BASE_MS = 1000;
const RECONNECT_CAP_MS = 20000;

function reconnectDelayMs(attempt) {
  const exponential = Math.min(RECONNECT_CAP_MS, RECONNECT_BASE_MS * 2 ** Math.min(attempt, 6));
  const jitter = exponential * 0.2 * (Math.random() * 2 - 1);
  return Math.max(500, Math.round(exponential + jitter));
}

// Centralized JSDoc casts so property access on the host UI's inputs, buttons,
// and forms type-checks under tsconfig.web.json; querySelector alone returns a
// bare Element. The markup ships with this file, so the casts are trusted.
const $ = (selector) => /** @type {HTMLElement} */ (document.querySelector(selector));
const $input = (selector) => /** @type {HTMLInputElement} */ (document.querySelector(selector));
const $button = (selector) => /** @type {HTMLButtonElement} */ (document.querySelector(selector));
const $select = (selector) => /** @type {HTMLSelectElement} */ (document.querySelector(selector));
const $form = (selector) => /** @type {HTMLFormElement} */ (document.querySelector(selector));
const $$ = (root, selector) => /** @type {HTMLElement[]} */ ([...root.querySelectorAll(selector)]);

const elements = {
  connectionBanner: $("#connectionBanner"),
  hostDeniedBanner: $("#hostDeniedBanner"),
  pageProblemBanner: $("#pageProblemBanner"),
  pageProblemText: $("#pageProblemText"),
  pageReloadButton: $button("#pageReloadButton"),
  pageProblemDismissButton: $button("#pageProblemDismissButton"),
  notices: $("#notices"),
  recentMessages: $("#recentMessages"),
  recentMessagesList: $("#recentMessagesList"),
  readoutLabel: $("#readoutLabel"),
  readoutSong: $("#readoutSong"),
  roomCode: $("#roomCode"),
  transportBadge: $("#transportBadge"),
  countdown: $("#countdown"),
  subline: $("#subline"),
  leaderName: $("#leaderName"),
  elapsedTime: $("#elapsedTime"),
  readySummary: $("#readySummary"),
  currentSongTitle: $("#currentSongTitle"),
  currentSongMeta: $("#currentSongMeta"),
  warnings: $("#warnings"),
  devices: $("#devices"),
  deviceNameForm: $form("#deviceNameForm"),
  deviceNameInput: $input("#deviceNameInput"),
  companionUrl: $("#companionUrl"),
  copyLinkButton: $button("#copyLinkButton"),
  adapterHostPort: $("#adapterHostPort"),
  hostPanel: $("#hostPanel"),
  hostWarning: $("#hostWarning"),
  armButton: $button("#armButton"),
  controlModeSelect: $select("#controlModeSelect"),
  safetyState: $("#safetyState"),
  globalHelixToggleButton: $button("#globalHelixToggleButton"),
  globalHelixOffsetInput: $input("#globalHelixOffsetInput"),
  globalHelixStatus: $("#globalHelixStatus"),
  globalHelixLead: $("#globalHelixLead"),
  globalHelixScheduleDebug: $("#globalHelixScheduleDebug"),
  autoAdvanceToggle: $input("#autoAdvanceToggle"),
  autoStartToggle: $input("#autoStartToggle"),
  autoRunStatus: $("#autoRunStatus"),
  partialStartToggle: $input("#partialStartToggle"),
  removeBlockerButton: $button("#removeBlockerButton"),
  removedDevices: $("#removedDevices"),
  removedDeviceList: $("#removedDeviceList"),
  playButton: $button("#playButton"),
  stopButton: $button("#stopButton"),
  setlistPanel: $("#setlistPanel"),
  setlistForm: $form("#setlistForm"),
  songFormDetails: /** @type {HTMLDetailsElement} */ (document.querySelector("#songFormDetails")),
  songFormSummary: $("#songFormSummary"),
  setlistUndo: $("#setlistUndo"),
  setlistUndoText: $("#setlistUndoText"),
  setlistUndoButton: $button("#setlistUndoButton"),
  setlistSubmitButton: $button("#setlistSubmitButton"),
  cancelEditButton: $button("#cancelEditButton"),
  setlistCount: $("#setlistCount"),
  setlistItems: $("#setlistItems"),
  songTitleInput: $input("#songTitleInput"),
  songSourceTypeInput: $select("#songSourceTypeInput"),
  songSourceInput: $input("#songSourceInput"),
  songSongsterrUrlInput: $input("#songSongsterrUrlInput"),
  songSongsterrBassUrlInput: $input("#songSongsterrBassUrlInput"),
  songSongsterrDrumUrlInput: $input("#songSongsterrDrumUrlInput"),
  songMuseScoreSourceInput: $input("#songMuseScoreSourceInput"),
  songDurationInput: $input("#songDurationInput"),
  songTempoInput: $input("#songTempoInput"),
  songStartMeasureInput: $input("#songStartMeasureInput"),
  songHelixSyncInput: $input("#songHelixSyncInput"),
  songHelixBpmInput: $input("#songHelixBpmInput"),
  songHelixBeatsInput: $input("#songHelixBeatsInput"),
  songHelixTargetMeasureInput: $input("#songHelixTargetMeasureInput"),
  songHelixOffsetInput: $input("#songHelixOffsetInput"),
  songNotesInput: $input("#songNotesInput"),
  previousSongButton: $button("#previousSongButton"),
  nextSongButton: $button("#nextSongButton"),
  clearSongButton: $button("#clearSongButton"),
  openSongButton: $button("#openSongButton"),
  exportSetlistButton: $button("#exportSetlistButton"),
  importSetlistButton: $button("#importSetlistButton"),
  importSetlistInput: $input("#importSetlistInput"),
  timingPanel: $("#timingPanel"),
  timingRows: $("#timingRows")
};

// The current MuseScore song's notes with a cursor on the room's downbeat
// (score-view.js). It reads room time the same way the countdown does.
const scoreView = createScoreView({
  root: $("#scoreView"),
  token: token ?? "",
  isHost,
  roomNow: displayRoomNow,
  // The host taps a bar of the notes to rehearse from there.
  onPickStart: isHost ? (measure) => setCurrentSongStartMeasure(measure) : undefined
});

const SETLIST_STORAGE_KEY = "bandcue:setlist";
const CALIBRATION_STORAGE_KEY = "bandcue:calibration";
const DEVICE_NAME_STORAGE_KEY = "bandcue:name";
const HELIX_SETTINGS_STORAGE_KEY = "bandcue:helix-settings";
const AUTO_RUN_STORAGE_KEY = "bandcue:auto-run";
const PARTIAL_START_STORAGE_KEY = "bandcue:allow-partial-start";
const LEGACY_SETLIST_STORAGE_KEY = "playsync:setlist";
const LEGACY_CALIBRATION_STORAGE_KEY = "playsync:calibration";
const LEGACY_DEVICE_NAME_STORAGE_KEY = "playsync:name";
migrateLegacyStorage();
let socket;
let clockTimer;
let reconnectTimer;
let heartbeatTimer;
let lastServerContactAt = 0;
let reconnectAttempts = 0;
// "connecting" before the first socket opens, "open" while in the room, and
// "offline" after a connection dropped or never came up. Drives the banner and
// keeps the host's transport buttons off while nothing they send can arrive.
let connectionState = "connecting";
// A host page opened with a plain join link: the room let it in as a
// companion, so it shows the room but none of the host controls.
let hostDenied = false;
// Set on every (re)join until the first room state has been reconciled with
// this page's setlist (see syncWithRoom).
let roomSyncPending = true;
// Setlist or current-song changes that could not be sent (made while offline).
let setlistUnsent = false;
let everConnected = false;
let connectionProblem = "";
// undefined until the first clockSyncResult so blendOffset adopts the first
// fresh sample as-is; seeding with 0 would slew a real offset from zero and
// leave a residual timing error after the warm-up burst.
let serverOffsetMs;
// The last offset this page measured, kept across reconnects -- for *showing*
// room time only. Every new connection starts its clock estimate from scratch
// (serverOffsetMs above), and for the moment until its first sample is back
// there would be no room time to show: the score cursor fell back to the
// song's start bar and the view began scrolling there, mid-song, on every
// reconnect. A clock that stepped while the device slept makes this estimate
// wrong for that same moment; the first sample replaces it. Nothing is ever
// *scheduled* against it (see hostCueServerTime).
let displayOffsetMs;
let samples = [];
let lastState;
let clientId;
let setlist = loadSetlist();
let globalHelixSettings = loadGlobalHelixSettings();
let currentSongIndex = -1;
let editingSongIndex = -1;
let calibrations = loadCalibrations();
let appliedCalibrationByClientId = {};
let transportRequestPending = false;
let removedByHost = false;
let autoRun = loadAutoRunSettings();
// Off by default: Play waits until every device that should play is ready and
// clock-synced (see startBlockers). The host can opt into starting with
// whoever is ready, e.g. when one member's device is broken for the evening.
let allowPartialStart = loadAllowPartialStart();
// Auto-runner phase: "idle" | "loading" (a song has been sent to the adapters
// and we are waiting for it to be loaded enough to play).
let setlistRunPhase = "idle";
let setlistLoadStartedAt = 0;
// An auto-start whose Play is on its way to the coordinator: the status line
// says "Playing" only once the room does, and says why if the room refuses.
/** @type {{ label: string, durationKnown: boolean, sentAt: number } | undefined} */
let autoStartRequest;
const AUTO_START_ANSWER_MS = 5000;
// Script errors reported to the coordinator's log (see reportPageProblem).
const PAGE_PROBLEM_REPORT_LIMIT = 3;
let pageProblemReports = 0;
let prevTransportStatus = "stopped";
// The song of the run the last state showed: a stopped transport no longer says.
let prevTransportSongId;
let lastStableRoomSignature = "";
let pendingTimingState;
let timingRenderTimer;
let countdownTimer;
let countdownIntervalMs;

const TIMING_RENDER_INTERVAL_MS = 1200;
// Auto-load: how long to let the next song's tab/score settle before starting,
// and how long to wait for a ready adapter before giving up on the load.
const SETLIST_LOAD_SETTLE_MS = 4500;
// Longer than the slowest legitimate load: a MuseScore that is not running yet
// opens the score in a new window and then starts BandCue Bridge in it, which
// can wait up to 30 s for MuseScore to come to the front plus 4 s for the
// plugin to attach (BRIDGE_FOCUS_WATCH_MS / BRIDGE_LAUNCH_ATTACH_WAIT_MS in
// src/adapters/musescore-windows.ts). The device says why it is not ready all
// along, and Stop calls the song off at any point.
const SETLIST_LOAD_TIMEOUT_MS = 45000;

window.addEventListener("error", (event) => reportPageProblem(event.error ?? event.message));
window.addEventListener("unhandledrejection", (event) => reportPageProblem(event.reason));
elements.pageReloadButton?.addEventListener("click", () => location.reload());
elements.pageProblemDismissButton?.addEventListener("click", () => {
  elements.pageProblemBanner.hidden = true;
});

if (!token) {
  setText(elements.roomCode, "Missing token");
  setText(elements.subline, "Open the room URL printed by the coordinator.");
} else {
  connect();
  // A phone that wakes up, or a laptop whose Wi-Fi comes back, should not sit
  // out the rest of a long reconnect backoff before rejoining the room.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      reconnectNow();
    }
  });
  window.addEventListener("online", reconnectNow);
}

if (isHost) {
  elements.hostPanel.hidden = false;
  elements.setlistPanel.hidden = false;
  elements.timingPanel.hidden = false;
  applyHostHotkeyHints();
  renderGlobalHelixSettings();
  renderAutoRunSettings();
  if (elements.partialStartToggle) {
    elements.partialStartToggle.checked = allowPartialStart;
  }
  document.addEventListener("keydown", handleHostHotkey);
  renderSetlist();
}

elements.playButton?.addEventListener("click", (event) => requestPlay(event));
elements.stopButton?.addEventListener("click", requestStop);
elements.autoAdvanceToggle?.addEventListener("change", () => {
  setAutoRun({ advance: elements.autoAdvanceToggle.checked });
});
elements.autoStartToggle?.addEventListener("change", () => {
  setAutoRun({ start: elements.autoStartToggle.checked });
});
elements.armButton?.addEventListener("click", toggleArm);
elements.removeBlockerButton?.addEventListener("click", () => {
  removeDevice(elements.removeBlockerButton.dataset.clientId);
});
elements.devices?.addEventListener("click", (event) => {
  const button = event.target instanceof Element ? event.target.closest("[data-device-remove]") : null;
  if (button instanceof HTMLElement) {
    removeDevice(button.dataset.clientId);
  }
});
elements.removedDeviceList?.addEventListener("click", (event) => {
  const button = event.target instanceof Element ? event.target.closest("[data-removed-id]") : null;
  if (button instanceof HTMLElement) {
    send({ type: "readmitDevice", removedId: button.dataset.removedId });
  }
});
elements.partialStartToggle?.addEventListener("change", () => {
  allowPartialStart = elements.partialStartToggle.checked;
  writeStorage(PARTIAL_START_STORAGE_KEY, JSON.stringify(allowPartialStart));
  if (lastState) {
    renderHostControls(lastState, getReadyAdapters(lastState));
  }
});
elements.controlModeSelect?.addEventListener("change", () => {
  publishSafety({ controlMode: elements.controlModeSelect.value });
});

elements.globalHelixToggleButton?.addEventListener("click", () => {
  globalHelixSettings.enabled = !globalHelixSettings.enabled;
  commitGlobalHelixSettings();
});

elements.globalHelixOffsetInput?.addEventListener("change", () => {
  globalHelixSettings.offsetMs = clampHelixOffsetMs(Number(elements.globalHelixOffsetInput.value || 0));
  commitGlobalHelixSettings();
});

elements.setlistForm?.addEventListener("submit", (event) => {
  event.preventDefault();
  submitSetlistForm();
});

elements.cancelEditButton?.addEventListener("click", () => {
  cancelEditSong();
});

elements.setlistItems?.addEventListener("click", (event) => {
  const target = event.target instanceof Element ? event.target : undefined;
  const button = /** @type {HTMLButtonElement | null} */ (target?.closest("button[data-setlist-action]") ?? null);
  if (!button) {
    return;
  }

  const index = Number.parseInt(button.dataset.index ?? "", 10);
  if (!Number.isInteger(index)) {
    return;
  }

  if (button.dataset.setlistAction === "select") {
    selectCurrentSong(index);
  }

  if (button.dataset.setlistAction === "edit") {
    startEditSong(index);
  }

  if (button.dataset.setlistAction === "remove") {
    removeSetlistSong(index);
  }

  if (button.dataset.setlistAction === "move-up") {
    moveSong(index, index - 1);
  }

  if (button.dataset.setlistAction === "move-down") {
    moveSong(index, index + 1);
  }

  if (button.dataset.setlistAction === "import-notes") {
    const song = setlist[index];
    if (song) {
      send({ type: "scoreImportRequest", songId: song.id });
    }
  }
});

elements.setlistUndoButton?.addEventListener("click", undoSetlistChange);

elements.previousSongButton?.addEventListener("click", selectPreviousSong);
elements.nextSongButton?.addEventListener("click", selectNextSong);

elements.clearSongButton?.addEventListener("click", () => {
  currentSongIndex = -1;
  publishCurrentSong();
  renderSetlist();
});

elements.openSongButton?.addEventListener("click", openCurrentSong);

elements.copyLinkButton?.addEventListener("click", async () => {
  const link = lastState?.companionUrl;
  if (!link) {
    return;
  }
  const copied = await copyText(link);
  setText(elements.copyLinkButton, copied ? "Copied" : "Copy failed");
  setTimeout(() => setText(elements.copyLinkButton, "Copy link"), 1800);
});

if (elements.deviceNameInput) {
  elements.deviceNameInput.value = storedDeviceName();
  elements.deviceNameInput.placeholder = defaultDeviceName();
}

// The room only reads a device's name when it joins, so a rename rejoins.
elements.deviceNameForm?.addEventListener("submit", (event) => {
  event.preventDefault();
  const name = elements.deviceNameInput.value.trim().slice(0, 80);
  if (name === storedDeviceName()) {
    return;
  }
  writeStorage(DEVICE_NAME_STORAGE_KEY, name);
  elements.deviceNameInput.value = name;
  if (socket?.readyState === WebSocket.OPEN) {
    socket.close();
    connect();
  }
});

elements.exportSetlistButton?.addEventListener("click", () => {
  exportSetlist();
});

elements.importSetlistButton?.addEventListener("click", () => {
  elements.importSetlistInput.click();
});

elements.importSetlistInput?.addEventListener("change", () => {
  importSetlist(elements.importSetlistInput.files?.[0]);
  elements.importSetlistInput.value = "";
});

elements.timingRows?.addEventListener("change", (event) => {
  const target = event.target instanceof HTMLInputElement ? event.target : undefined;
  if (!target?.matches("input[data-calibration-client-id]")) {
    return;
  }

  const clientId = target.dataset.calibrationClientId;
  const deviceName = target.dataset.calibrationDeviceName;
  if (!clientId || !deviceName) {
    return;
  }

  const manualOffsetMs = clampManualOffset(Number.parseInt(target.value || "0", 10));
  target.value = String(manualOffsetMs);
  setDeviceCalibration(clientId, deviceName, manualOffsetMs);
});

// Re-evaluate the loading->play settle on a timer: once an adapter is stably
// ready it stops sending status, so room-state events alone may not fire again.
setInterval(tickSetlistLoading, 250);

/**
 * @param {Event} [cueEvent] The input event that asked for this play. For a
 * Helix-synced song its instant is the cue the whole room is scheduled against,
 * so it is stamped in room time and sent along; the coordinator then takes the
 * cue's travel time off the count-in instead of starting the count from when the
 * request reached it. Plays with no external cue (setlist auto-start) pass none.
 */
function requestPlay(cueEvent) {
  requestPlayAtCue(cueEvent ? cueServerTimeForEvent(cueEvent) : undefined);
}

/**
 * @param {number | undefined} cueAtServerTime Room time of the external cue this
 * play is anchored to, if any. Every play goes through here so the host's guards
 * apply the same way whether the cue was typed into this window or relayed from
 * an adapter that claimed the combination system-wide.
 */
function requestPlayAtCue(cueAtServerTime) {
  if (transportRequestPending) {
    return;
  }

  if (!canHostPlay(lastState, { allowPartialStart })) {
    // The button is disabled in this state, so this is a hotkey or a pedal:
    // whoever pressed it is not looking at the line under the buttons.
    const reason = playBlockedReason(lastState, { allowPartialStart });
    setText(elements.hostWarning, reason);
    showNotice(`Play not sent: ${reason}`, "error");
    return;
  }

  transportRequestPending = sendTransportRequest({
    type: "transportRequest",
    action: "play",
    requestedAt: Date.now(),
    cueAtServerTime
  });
}

// Sends a transport request and reports whether it went out. A request that
// never left must not hold the buttons in their "pending" state until some
// later room update happens to clear it.
function sendTransportRequest(message) {
  if (send(message)) {
    return true;
  }
  showNotice(`Not connected to the coordinator; ${message.action} was not sent.`, "error");
  return false;
}

function cueServerTimeForEvent(event) {
  return hostCueServerTime({
    eventTimeStampMs: event?.timeStamp,
    timeOriginMs: typeof performance !== "undefined" ? performance.timeOrigin : undefined,
    localNowMs: Date.now(),
    serverOffsetMs
  });
}

function requestStop() {
  if (transportRequestPending) {
    return;
  }

  // Stop also cancels a song that is loading for an auto-start: the host wants
  // silence, not the next song kicking in a moment later. Stopping a *running*
  // song needs no extra handling -- it carries stopReason "manual", which never
  // advances the setlist.
  const calledOff = cancelPendingAutoLoad("Next song called off.");

  if (!lastState) {
    return;
  }

  // Calling the next song off while nothing plays is all that press was for:
  // its devices are busy loading, and a Stop would only make them report one
  // they could not carry out.
  if (calledOff && lastState.transport.status === "stopped") {
    return;
  }

  // Otherwise Stop always goes out, also when the room says "stopped": the
  // room only knows what it last decided, and after a coordinator restart
  // mid-song that is not what the devices are doing. Every adapter treats a
  // Stop on a player that is not playing as a no-op.
  transportRequestPending = sendTransportRequest({ type: "transportRequest", action: "stop", requestedAt: Date.now() });
}

function toggleArm() {
  const nextArmed = !lastState?.safety?.armed;
  publishSafety({ armed: nextArmed });
}

function selectPreviousSong() {
  if (!setlist.length) return;
  selectCurrentSong(previousSongIndex(currentSongIndex, setlist.length));
}

function selectNextSong() {
  if (!setlist.length) return;
  selectCurrentSong(nextSongIndex(currentSongIndex, setlist.length));
}

function toggleAutoAdvance() {
  setAutoRun({ advance: !autoRun.advance });
}

function toggleAutoStart() {
  setAutoRun({ start: !autoRun.start });
}

function handleHostHotkey(event) {
  if (hostDenied) {
    return;
  }
  const action = hostHotkeyActionForEvent(event);
  if (!action) {
    return;
  }

  event.preventDefault();
  runHostHotkeyAction(action, undefined, event);
}

/**
 * Runs one of the host's keyboard actions. System-wide shortcuts relayed by the
 * MuseScore helper come through the same dispatch table as local keydown events,
 * so focus changes cannot subtly change an action's safety or setlist behavior.
 */
function runHostHotkeyAction(action, cueAtServerTime, cueEvent) {
  const handler = {
    "toggle-arm": toggleArm,
    // The Helix triggers this hotkey at its cue; pass the event through so the
    // count-in is measured from the keystroke, not from when the request lands.
    play: () => cueAtServerTime === undefined
      ? requestPlay(cueEvent)
      : requestPlayAtCue(cueAtServerTime),
    stop: requestStop,
    "next-song": selectNextSong,
    "previous-song": selectPreviousSong,
    "open-current-song": openCurrentSong,
    "toggle-auto-advance": toggleAutoAdvance,
    "toggle-auto-start": toggleAutoStart
  }[action];
  handler?.();
}

function applyHostHotkeyHints() {
  for (const hotkey of DEFAULT_HOST_HOTKEYS) {
    const element = /** @type {HTMLElement | null} */ (document.querySelector(`[data-hotkey-action="${hotkey.action}"]`));
    if (!element) {
      continue;
    }

    const label = element.dataset.hotkeyLabel || element.textContent.trim() || hotkey.action;
    element.title = `${label} (${hotkey.label})`;
    element.setAttribute("aria-keyshortcuts", hotkey.label.replace("Ctrl", "Control"));
  }
}

function connect() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = undefined;
  }
  if (clockTimer) {
    clearInterval(clockTimer);
    clockTimer = undefined;
  }
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = undefined;
  }
  const ws = new WebSocket(wsUrl);
  socket = ws;
  let opened = false;
  let connectTimer;

  // Runs once per socket, when it is done for -- because the browser said so
  // (`close`), or because this page stopped believing in it. The second case
  // must not wait for the first: closing a connection whose other end is gone
  // (Wi-Fi dropped, coordinator lost power) starts a closing handshake nobody
  // answers, and the browser only fires `close` when its own timeout runs out.
  // Measured in Chromium: 68 s of a page that looked connected, with a stale
  // room and live buttons.
  const lose = ({ retryNow = false } = {}) => {
    if (ws !== socket) {
      return;
    }
    socket = undefined;
    clearTimeout(connectTimer);
    if (clockTimer) {
      clearInterval(clockTimer);
      clockTimer = undefined;
    }
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = undefined;
    }
    transportRequestPending = false;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
    }
    reconnectAttempts += 1;
    setConnectionState("offline");
    if (!opened) {
      diagnoseConnectionProblem();
    }
    try {
      ws.close();
    } catch {
      // Already closed, or never opened.
    }
    // A connection that was alive seconds ago gets one attempt right away;
    // if that fails too, the backoff takes over.
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined;
      connect();
    }, retryNow ? 0 : reconnectDelayMs(reconnectAttempts));
  };
  connectTimer = setTimeout(() => lose(), CONNECT_TIMEOUT_MS);

  ws.addEventListener("open", () => {
    clearTimeout(connectTimer);
    reconnectAttempts = 0;
    lastServerContactAt = Date.now();
    opened = true;
    everConnected = true;
    roomSyncPending = true;
    // Force the next room state through a full render: it may well match the
    // last one seen before the drop, and the volatile path would then leave
    // the offline badge and disabled buttons in place.
    lastStableRoomSignature = "";
    setConnectionState("open");
    // Start each connection from a clean clock estimate. Stale pre-disconnect
    // samples are dangerous after a sleep/resume, where the machine clock may
    // have just stepped; the warm-up burst rebuilds the offset from scratch.
    samples = [];
    serverOffsetMs = undefined;
    heartbeatTimer = setInterval(() => {
      if (Date.now() - lastServerContactAt > HEARTBEAT_TIMEOUT_MS) {
        lose({ retryNow: true });
      }
    }, HEARTBEAT_CHECK_INTERVAL_MS);
    send({
      type: "clientHello",
      deviceName: storedDeviceName() || defaultDeviceName(),
      role: isHost ? "host" : "companion",
      capabilities: []
    });

    // Warm up with a quick burst of samples so the clock offset converges within
    // ~2s, then fall back to the steady cadence. Avoids playing on a cold,
    // single-sample (and possibly seconds-off) offset estimate.
    const sendClockSync = () => send({ type: "clockSync", clientSentAt: Date.now() });
    let warmupRemaining = CLOCK_WARMUP_SAMPLES;
    sendClockSync();
    clockTimer = setInterval(() => {
      sendClockSync();
      warmupRemaining -= 1;
      if (warmupRemaining <= 0) {
        clearInterval(clockTimer);
        clockTimer = setInterval(sendClockSync, CLOCK_STEADY_INTERVAL_MS);
      }
    }, CLOCK_WARMUP_INTERVAL_MS);
  });

  ws.addEventListener("message", (event) => {
    if (ws !== socket) {
      return;
    }
    lastServerContactAt = Date.now();
    let message;
    try {
      message = JSON.parse(event.data);
    } catch {
      return;
    }
    // One message this page cannot handle must not cost it the next one.
    try {
      handleServerMessage(message);
    } catch (error) {
      reportPageProblem(error);
    }
  });

  ws.addEventListener("close", () => lose());

  function handleServerMessage(message) {
    if (message.type === "serverHello") {
      clientId = message.clientId;
      if (isHost && message.role && message.role !== "host") {
        denyHostControls();
      }
      // The setlist is reconciled with the room state that follows (see
      // syncWithRoom); announcing this page's copy here would overwrite the
      // room's, e.g. with the empty list of a browser that has nothing stored.
      return;
    }

    if (message.type === "clockSyncResult") {
      const sample = calculateClockSample(
        message.clientSentAt,
        Date.now(),
        message.serverReceivedAt,
        message.serverSentAt
      );
      samples.push(sample);
      samples = samples.slice(-CLOCK_SAMPLE_WINDOW);
      const summary = summarizeClock(samples);
      // Ease the new offset into the running estimate to damp jitter (large, real
      // clock steps are still adopted immediately by blendOffset).
      serverOffsetMs = blendOffset(serverOffsetMs, summary.offsetMs);
      displayOffsetMs = serverOffsetMs;
      send({
        type: "clockStatus",
        rttMs: summary.rttMs,
        offsetMs: serverOffsetMs,
        jitterMs: calculateJitterMs(samples),
        sampleCount: samples.length
      });
      return;
    }

    if (message.type === "deviceRemoved") {
      leaveRoomView();
      return;
    }

    if (message.type === "roomState") {
      transportRequestPending = false;
      lastState = message;
      if (removedByHost) {
        // The room only talks to devices that are in it: the host let us back.
        removedByHost = false;
        renderConnectionState();
      }
      // The notes on a music stand must keep following the room even if the
      // room panel trips over something in this state.
      try {
        renderState(message);
      } catch (error) {
        reportPageProblem(error);
      }
      scoreView.update(message);
      return;
    }

    if (message.type === "error") {
      transportRequestPending = false;
      // Not into the subline or the line under the buttons: both are rewritten
      // by the next room state, which is never more than a second away.
      showNotice(message.message, "error");
      if (autoStartRequest && Date.now() - autoStartRequest.sentAt < AUTO_START_ANSWER_MS) {
        setAutoRunStatus(`Auto-start of ${autoStartRequest.label} stopped: ${message.message}`);
        autoStartRequest = undefined;
      }
      if (lastState) {
        renderHostControls(lastState, getReadyAdapters(lastState));
      }
      return;
    }

    if (message.type === "helixScheduleUpdate") {
      renderHelixScheduleDebug(message);
      return;
    }

    // A shortcut that an adapter claimed system-wide. It is relayed here because
    // the host remains the authority for transport, safety, and setlist changes.
    // Missing action means Play for compatibility with older adapters.
    if (message.type === "externalCue") {
      const action = message.action || "play";
      showNotice(`${hotkeyActionLabel(action)} hotkey from ${message.source || "an adapter"}.`);
      runHostHotkeyAction(action, message.cueAtServerTime);
    }
  }
}

function hotkeyActionLabel(action) {
  return {
    "toggle-arm": "Arm",
    play: "Play",
    stop: "Stop",
    "next-song": "Next song",
    "previous-song": "Previous song",
    "open-current-song": "Open song",
    "toggle-auto-advance": "Auto-load",
    "toggle-auto-start": "Auto-start"
  }[action] ?? action;
}

// --- Notices ---------------------------------------------------------------
// Things that *happened* -- the room turned a request down, a pedal's hotkey
// arrived, a song was sent to the adapters. They get their own place because
// every other line of this page describes the room as it is now and is
// rewritten with each room state.
const NOTICE_MS = { info: 6000, error: 10000 };
const MAX_NOTICES = 4;
const RECENT_MESSAGE_LIMIT = 8;
const noticeTimers = new WeakMap();
/** @type {{ at: number, text: string, kind: string }[]} */
let recentMessages = [];

/**
 * @param {unknown} text
 * @param {"info" | "error"} [kind]
 */
function showNotice(text, kind = "info") {
  const message = String(text ?? "").trim();
  if (!message || !elements.notices) {
    return;
  }

  rememberMessage(message, kind);
  // The same thing said again (a hotkey pressed twice into a room that is not
  // ready) restarts its notice instead of stacking a copy.
  let notice = $$(elements.notices, ".notice").find((candidate) => candidate.dataset.text === message);
  if (!notice) {
    notice = document.createElement("div");
    notice.className = `notice ${kind}`;
    notice.dataset.text = message;
    if (kind === "error") {
      notice.setAttribute("role", "alert");
    }
    const body = document.createElement("span");
    body.textContent = message;
    const close = document.createElement("button");
    close.type = "button";
    close.className = "notice-close";
    close.setAttribute("aria-label", "Dismiss");
    close.textContent = "\u00d7";
    const created = notice;
    close.addEventListener("click", () => removeNotice(created));
    notice.append(body, close);
    elements.notices.append(notice);
    for (const extra of $$(elements.notices, ".notice").slice(0, -MAX_NOTICES)) {
      removeNotice(extra);
    }
  }

  elements.notices.hidden = false;
  clearTimeout(noticeTimers.get(notice));
  const shown = notice;
  noticeTimers.set(notice, setTimeout(() => removeNotice(shown), NOTICE_MS[kind] ?? NOTICE_MS.info));
}

function removeNotice(notice) {
  clearTimeout(noticeTimers.get(notice));
  notice.remove();
  if (elements.notices && !elements.notices.childElementCount) {
    elements.notices.hidden = true;
  }
}

// The last few, for the host who looked up a moment too late.
function rememberMessage(text, kind) {
  if (!isHost || !elements.recentMessages) {
    return;
  }

  recentMessages = [...recentMessages, { at: Date.now(), text, kind }].slice(-RECENT_MESSAGE_LIMIT);
  elements.recentMessages.hidden = hostDenied;
  elements.recentMessagesList.replaceChildren(
    ...[...recentMessages].reverse().map((entry) => {
      const item = document.createElement("li");
      item.className = entry.kind;
      const time = document.createElement("time");
      time.textContent = formatTime(entry.at);
      item.append(time, ` ${entry.text}`);
      return item;
    })
  );
}

// --- Page problems ---------------------------------------------------------
// A script error used to leave the page showing whatever it showed last, with
// nothing to say so. Now it says so, offers the one thing that helps, and
// tells the coordinator, whose log is the only one anybody can read afterwards.
function reportPageProblem(problem) {
  const message = problem instanceof Error
    ? `${problem.name}: ${problem.message}`
    : String(problem ?? "Unknown error");
  // Chromium reports a ResizeObserver that could not finish in one frame as a
  // window error. Nothing is broken; the next frame delivers it.
  if (/^ResizeObserver loop/i.test(message)) {
    return;
  }

  console.error("BandCue page problem:", problem);
  if (elements.pageProblemBanner) {
    setText(elements.pageProblemText, `This page hit a problem and may be out of date (${message.slice(0, 160)}).`);
    elements.pageProblemBanner.hidden = false;
  }
  if (pageProblemReports < PAGE_PROBLEM_REPORT_LIMIT) {
    pageProblemReports += 1;
    const where = problem instanceof Error && problem.stack
      ? ` @ ${problem.stack.split("\n").slice(1, 3).map((line) => line.trim()).join(" < ")}`
      : "";
    send({ type: "clientError", message: `${message}${where}`.slice(0, 300) });
  }
}

// The host took this device out of the room. The connection stays, so it comes
// back by itself; until then it shows a stopped room instead of following a
// song it no longer hears about.
function leaveRoomView() {
  removedByHost = true;
  renderConnectionState();
  if (lastState) {
    lastState = { ...lastState, transport: { ...lastState.transport, status: "stopped" } };
    renderState(lastState);
    scoreView.update(lastState);
  }
}

function denyHostControls() {
  if (hostDenied) {
    return;
  }
  hostDenied = true;
  elements.hostPanel.hidden = true;
  elements.setlistPanel.hidden = true;
  elements.timingPanel.hidden = true;
  if (elements.recentMessages) {
    elements.recentMessages.hidden = true;
  }
  if (elements.hostDeniedBanner) {
    elements.hostDeniedBanner.hidden = false;
  }
}

function reconnectNow() {
  if (!token || socket?.readyState === WebSocket.OPEN || socket?.readyState === WebSocket.CONNECTING) {
    return;
  }
  connect();
}

function setConnectionState(next) {
  connectionState = next;
  removedByHost = false;
  scoreView.setConnection(next);
  if (next === "open") {
    connectionProblem = "";
  }
  renderConnectionState();
}

function renderConnectionState() {
  document.body.dataset.connection = connectionState;
  const banner = elements.connectionBanner;
  if (!banner) {
    return;
  }

  if (removedByHost) {
    setText(banner, "The host removed this device from the room. It comes back here by itself when the host lets it in again.");
    banner.hidden = false;
    return;
  }

  if (connectionState !== "offline") {
    banner.hidden = true;
    return;
  }

  const where = location.host;
  const lead = everConnected
    ? `Lost the connection to the BandCue coordinator at ${where}.`
    : `Can't reach the BandCue coordinator at ${where}.`;
  const hint = connectionProblem
    || (everConnected
      ? "Devices that already have a start keep it. Reconnecting..."
      : "Check that it is running and that this device is on the rehearsal Wi-Fi. Retrying...");
  setText(banner, `${lead} ${hint}`);
  banner.hidden = false;
  setText(elements.transportBadge, "Offline");
  if (isHost) {
    elements.playButton.disabled = true;
    elements.stopButton.disabled = true;
    elements.armButton.disabled = true;
  }
}

// A refused WebSocket looks the same as an unreachable one from the page. The
// room's discovery endpoint answers without a token, so if it is up, the
// coordinator is fine and it is this page's room link it turned away.
let diagnosingConnection = false;

async function diagnoseConnectionProblem() {
  if (diagnosingConnection) {
    return;
  }

  diagnosingConnection = true;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    const response = await fetch("/api/room", { cache: "no-store", signal: controller.signal });
    clearTimeout(timer);
    connectionProblem = response.ok
      ? "The coordinator is running but did not accept this room link. Open the link or QR code it shows now."
      : "";
  } catch {
    // Unreachable: the generic message says so.
    connectionProblem = "";
  } finally {
    if (connectionState === "offline") {
      renderConnectionState();
    }
    diagnosingConnection = false;
  }
}

function renderState(state) {
  syncCountdownTimer();
  const stableSignature = getStableRoomSignature(state);
  if (stableSignature === lastStableRoomSignature) {
    renderVolatileState(state);
    return;
  }

  lastStableRoomSignature = stableSignature;
  pendingTimingState = undefined;
  const readyAdapters = getReadyAdapters(state);
  const desktopAdapters = state.clients.filter((device) => device.role === "desktop-adapter");
  const leader = state.clients.find((device) => device.id === state.transport.leaderId);
  const warnings = collectWarnings(state, readyAdapters, desktopAdapters);

  document.body.dataset.transport = state.transport.status;
  setText(elements.roomCode, state.roomCode);
  setText(elements.companionUrl, state.companionUrl);
  setText(elements.adapterHostPort, hostPortFromRoomUrl(state.companionUrl));
  setText(elements.transportBadge, formatStatus(state.transport.status));
  setText(elements.leaderName, leader ? leader.deviceName : "None");
  setText(elements.readySummary, `${readyAdapters.length} / ${desktopAdapters.length}`);
  renderCurrentSong(state.currentSong);
  renderReadout(state);
  renderDocumentTitle(state);
  renderDevices(state.clients);
  renderRemovedDevices(state.removedDevices ?? []);
  syncWithRoom(state);
  applySavedCalibrations(state);
  renderTimingRows(state);
  renderWarnings(warnings);
  renderHelixLeadReadiness();
  renderHostControls(state, readyAdapters);
  renderSetlistScoreBadges(state);
  driveSetlistRun(state);
  prevTransportStatus = state.transport.status;
  prevTransportSongId = state.transport.song?.id;
}

function renderVolatileState(state) {
  scheduleTimingRowsRender(state);
  // Clock-only updates arrive about once a second and are the one thing that
  // still runs on time in a backgrounded host page (its timers can be cut to
  // one wake-up a minute). Let them carry a pending auto-load forward too.
  tickSetlistLoading();
}

function scheduleTimingRowsRender(state) {
  if (!isHost || !elements.timingRows) {
    return;
  }

  pendingTimingState = state;
  if (timingRenderTimer) {
    return;
  }

  timingRenderTimer = setTimeout(() => {
    const nextState = pendingTimingState;
    pendingTimingState = undefined;
    timingRenderTimer = undefined;
    if (nextState) {
      renderTimingRows(nextState);
      // The Helix lead requirement moves with the room's live RTT/jitter, which
      // deliberately isn't part of the stable signature; refresh it on the same
      // throttled tick as the timing rows it is derived from.
      renderHelixLeadReadiness();
    }
  }, TIMING_RENDER_INTERVAL_MS);
}

function getStableRoomSignature(state) {
  return JSON.stringify({
    roomCode: state.roomCode,
    companionUrl: state.companionUrl,
    hostUrl: state.hostUrl,
    transport: state.transport,
    currentSong: state.currentSong,
    setlist: state.setlist,
    setlistScores: isHost ? state.setlistScores : undefined,
    safety: state.safety,
    removedDevices: state.removedDevices,
    clients: state.clients
      .map(getStableClientSignature)
      .sort((a, b) => a.id.localeCompare(b.id))
  });
}

function hostPortFromRoomUrl(value) {
  try {
    return new URL(value).host;
  } catch {
    return "Unavailable";
  }
}

function getStableClientSignature(client) {
  return {
    id: client.id,
    deviceName: client.deviceName,
    role: client.role,
    capabilities: client.capabilities,
    status: client.status,
    manualOffsetMs: client.clock?.manualOffsetMs,
    // Only the synced/syncing edge, not the live numbers: Play waits for a
    // freshly connected device to finish syncing and must re-enable when it does.
    clockSynced: (client.clock?.sampleCount ?? 0) >= CLOCK_MIN_SAMPLES
  };
}

function renderCurrentSong(currentSong) {
  if (!currentSong?.song) {
    setText(elements.currentSongTitle, "None");
    setText(elements.currentSongMeta, "No setlist song selected");
    return;
  }

  setText(elements.currentSongTitle, currentSong.song.title);
  setText(elements.currentSongMeta, formatSongMeta(
    currentSong.song,
    currentSong.index,
    currentSong.total
  ));
}

// The big readout is what band members glance at from across the room, so it
// names the song as well as counting it in.
function renderReadout(state) {
  const song = state.currentSong?.song;
  const status = state.transport.status;
  const position = song && state.currentSong.index && state.currentSong.total
    ? ` · ${state.currentSong.index} / ${state.currentSong.total}`
    : "";
  const label = status === "scheduled" ? "Starting" : status === "running" ? "Playing" : song ? "Up next" : "Now";
  setText(elements.readoutLabel, `${label}${position}`);
  setText(elements.readoutSong, song?.title ?? "");
  elements.readoutSong.hidden = !song;
}

function renderDocumentTitle(state) {
  const song = state.currentSong?.song?.title;
  const status = state.transport.status;
  const prefix = status === "running" ? "▶ " : status === "scheduled" ? "… " : "";
  document.title = `${prefix}${song ? `${song} · ` : ""}BandCue ${state.roomCode}`;
}

function renderHostControls(state, readyAdapters) {
  if (!isHost) {
    return;
  }

  const online = connectionState === "open";
  const playAvailable = online && canHostPlay(state, { allowPartialStart });
  elements.playButton.disabled = !playAvailable || transportRequestPending;
  updateStopAvailability(state);
  elements.armButton.disabled = !online || state.transport.status !== "stopped";
  elements.armButton.setAttribute("aria-pressed", String(Boolean(state.safety?.armed)));
  setText(elements.armButton, state.safety?.armed ? "Disarm" : "Arm");
  elements.controlModeSelect.value = state.safety?.controlMode || "host-only";
  setText(elements.safetyState, state.safety?.armed ? "Armed" : "Not armed");
  elements.safetyState.classList.toggle("armed", Boolean(state.safety?.armed));
  renderRemoveBlocker(online ? deviceHoldingPlay(state, { allowPartialStart }) : undefined);

  if (!state.safety?.armed && state.transport.status === "stopped") {
    setText(elements.hostWarning, "Arm playback before pressing Play.");
  } else if (state.transport.status !== "stopped") {
    setText(elements.hostWarning, "Transport is active. Stop before scheduling another play.");
  } else if (!playAvailable) {
    setText(elements.hostWarning, playBlockedReason(state, { allowPartialStart }));
  } else if (!readyAdapters.length) {
    setText(elements.hostWarning, songAdapters(state).length
      ? "Ready to start without the desktop adapters that are not ready."
      : "Ready: no desktop adapter for this song - Play runs the room clock for every connected device.");
  } else {
    setText(elements.hostWarning, "Ready to control: " + readyAdapters.map((device) => device.status.app).join(", "));
  }
}

// Right under the reason Play is waiting: take the device it waits for out of
// the room and carry on without it.
function renderRemoveBlocker(device) {
  const button = elements.removeBlockerButton;
  if (!button) {
    return;
  }
  button.hidden = !device;
  button.dataset.clientId = device?.id ?? "";
  setText(button, device ? `Remove ${device.deviceName} from the room` : "");
}

function removeDevice(targetId) {
  if (targetId) {
    send({ type: "removeDevice", clientId: targetId });
  }
}

function renderWarnings(warnings) {
  const signature = warnings.join("\n");
  if (elements.warnings.dataset.signature === signature) {
    elements.warnings.hidden = !warnings.length;
    return;
  }

  elements.warnings.dataset.signature = signature;
  if (!warnings.length) {
    elements.warnings.hidden = true;
    elements.warnings.innerHTML = "";
    return;
  }

  elements.warnings.hidden = false;
  elements.warnings.replaceChildren(
    ...warnings.map((warning) => {
      const element = document.createElement("div");
      element.className = "warning";
      element.textContent = warning;
      return element;
    })
  );
}

function renderDevices(clients) {
  if (!elements.devices) {
    return;
  }

  const sortedClients = getStableDeviceOrder(clients);
  const keyCounts = countDeviceKeys(sortedClients);
  const expectedKeys = new Set();

  for (const device of sortedClients) {
    const key = getDeviceRenderKey(device, keyCounts);
    expectedKeys.add(key);
    let card = getDeviceCardByKey(key);
    if (!card) {
      card = createDeviceCard(key);
      elements.devices.append(card);
    }
    updateDeviceCard(card, device);
  }

  for (const card of $$(elements.devices, "[data-device-key]")) {
    if (!expectedKeys.has(card.dataset.deviceKey)) {
      card.remove();
    }
  }
}

function renderRemovedDevices(removed) {
  if (!elements.removedDevices || !elements.removedDeviceList) {
    return;
  }

  const visible = isHost && !hostDenied && removed.length > 0;
  elements.removedDevices.hidden = !visible;
  elements.removedDeviceList.replaceChildren(...(visible ? removed : []).map((device) => {
    const item = document.createElement("li");
    const label = document.createElement("div");
    const name = document.createElement("strong");
    name.textContent = device.deviceName;
    const detail = document.createElement("span");
    detail.className = "small";
    detail.textContent = `${device.apps.join(", ") || device.role} · ${device.connected ? "connected, kept out" : "not connected"}`;
    label.append(name, detail);
    const button = document.createElement("button");
    button.type = "button";
    button.className = "secondary compact";
    button.dataset.removedId = device.id;
    button.textContent = "Let back in";
    button.setAttribute("aria-label", `Let ${device.deviceName} back in`);
    item.append(label, button);
    return item;
  }));
}

function createDeviceCard(key) {
  const card = document.createElement("div");
  card.className = "device";
  card.dataset.deviceKey = key;
  card.innerHTML = `
    <div class="device-head">
      <strong data-device-name></strong>
      <span class="pill" data-device-badge></span>
    </div>
    <div class="device-meta">
      <span data-device-self></span>
      <span data-device-capabilities></span>
    </div>
    <span class="small" data-device-title></span>
    <span class="small" data-device-catalog></span>
    <span class="small" data-device-playback></span>
    <span class="small" data-device-tempo></span>
    <span class="small" data-device-command></span>
    <span class="small" data-device-clock></span>
    <span class="small device-warning" data-device-outdated></span>
    <button class="secondary compact device-remove" type="button" data-device-remove hidden>Remove</button>
  `;
  return card;
}

function updateDeviceCard(card, device) {
  const status = device.status;
  const ready = Boolean(status?.ready);
  const state = status?.state || (ready ? "ready" : "not-ready");
  const badge = getDeviceBadge(device, state);
  const isAdapter = device.role === "desktop-adapter";
  // Companions and hosts report nothing but their clock; only an adapter's
  // missing reports are worth calling out, and only the ones it should send.
  const title = status?.title || status?.detail || (isAdapter ? "No adapter status yet" : "");
  const playback = status?.playback
    ? `${status.playback}${status.playbackDetail ? ` - ${status.playbackDetail}` : ""}`
    : "";
  const command = status?.lastCommand ? renderCommand(status.lastCommand) : "";
  const tempo = status?.tempo ? renderTempoStatus(status.tempo) : "";
  const catalog = status?.catalog || status?.songMatch ? renderCatalogMatch(status) : "";
  const clock = renderClock(device.clock);
  const self = device.id === clientId ? "this page" : device.role;

  card.className = `device ${state}`;
  setText(card.querySelector("[data-device-name]"), device.deviceName);
  setText(card.querySelector("[data-device-self]"), self);
  setText(card.querySelector("[data-device-capabilities]"), formatCapabilities(device));
  setDeviceLine(card, "[data-device-title]", title);
  setDeviceLine(card, "[data-device-catalog]", catalog);
  setDeviceLine(card, "[data-device-playback]", playback);
  setDeviceLine(card, "[data-device-tempo]", tempo);
  setDeviceLine(card, "[data-device-command]", command);
  setDeviceLine(card, "[data-device-clock]", clock);
  setDeviceLine(card, "[data-device-outdated]", device.outdatedExporter
    ? `Old BandCue: its notes use exporter v${device.outdatedExporter.version}, the room has seen v${device.outdatedExporter.newest}. ` +
      "Update BandCue on this computer, or its old-looking notes are served whenever no newer export is stored."
    : "");

  const removeButton = card.querySelector("[data-device-remove]");
  removeButton.hidden = !isHost || hostDenied || device.role === "host";
  removeButton.dataset.clientId = device.id;
  removeButton.title = "Take this device out of the room. It stays out until you let it back in.";
  removeButton.setAttribute("aria-label", `Remove ${device.deviceName} from the room`);

  const badgeElement = card.querySelector("[data-device-badge]");
  setText(badgeElement, badge.label);
  badgeElement.className = `pill ${badge.className}`;
}

function setDeviceLine(card, selector, text) {
  const line = /** @type {HTMLElement | null} */ (card.querySelector(selector));
  if (!line) {
    return;
  }
  setText(line, text);
  line.hidden = !text;
}

function getDeviceCardByKey(key) {
  return $$(elements.devices, "[data-device-key]")
    .find((card) => card.dataset.deviceKey === key);
}

function getStableDeviceOrder(clients) {
  return [...clients].sort((a, b) => {
    const roleOrder = roleSortOrder(a.role) - roleSortOrder(b.role);
    if (roleOrder) return roleOrder;
    return getBaseDeviceKey(a).localeCompare(getBaseDeviceKey(b));
  });
}

function roleSortOrder(role) {
  if (role === "host") return 0;
  if (role === "desktop-adapter") return 1;
  return 2;
}

function countDeviceKeys(devices) {
  const counts = {};
  for (const device of devices) {
    const key = getBaseDeviceKey(device);
    counts[key] = (counts[key] || 0) + 1;
  }
  return counts;
}

function getDeviceRenderKey(device, keyCounts) {
  const baseKey = getBaseDeviceKey(device);
  return keyCounts[baseKey] > 1 ? `${baseKey}:${device.id}` : baseKey;
}

function getBaseDeviceKey(device) {
  return [
    device.role,
    getCalibrationKey(device),
    device.status?.app || formatCapabilities(device)
  ].join(":");
}

function applySavedCalibrations(state) {
  if (!isHost) {
    return;
  }

  for (const device of state.clients) {
    const saved = calibrations[getCalibrationKey(device)];
    if (saved === undefined) {
      continue;
    }

    if (device.clock?.manualOffsetMs === saved || appliedCalibrationByClientId[device.id] === saved) {
      continue;
    }

    appliedCalibrationByClientId[device.id] = saved;
    send({
      type: "calibrationUpdate",
      targetClientId: device.id,
      manualOffsetMs: saved
    });
  }
}

function renderTimingRows(state) {
  if (!isHost || !elements.timingRows) {
    return;
  }

  const devices = state.clients.filter((device) => device.role !== "host" || device.id !== clientId);
  if (!devices.length) {
    if (elements.timingRows.dataset.empty !== "true") {
      elements.timingRows.innerHTML = '<p class="small" data-empty-state>No other devices connected yet.</p>';
      elements.timingRows.dataset.empty = "true";
    }
    return;
  }

  elements.timingRows.dataset.empty = "false";
  elements.timingRows.querySelector("[data-empty-state]")?.remove();

  const keyCounts = countTimingKeys(devices);
  const expectedKeys = new Set();
  for (const device of devices) {
    const key = getTimingRenderKey(device, keyCounts);
    expectedKeys.add(key);
    let row = getTimingRowByKey(key);
    if (!row) {
      row = createTimingRow(key);
      elements.timingRows.append(row);
    }
    updateTimingRow(row, device);
  }

  for (const row of $$(elements.timingRows, "[data-timing-key]")) {
    if (!expectedKeys.has(row.dataset.timingKey)) {
      row.remove();
    }
  }
}

function createTimingRow(key) {
  const row = document.createElement("div");
  row.className = "timing-row";
  row.dataset.timingKey = key;
  row.innerHTML = `
    <div class="timing-device">
      <strong data-timing-device></strong>
      <span class="small" data-timing-role></span>
    </div>
    <div>
      <span class="timing-label">RTT</span>
      <div class="timing-value" data-timing-rtt></div>
    </div>
    <div>
      <span class="timing-label">Clock</span>
      <div class="timing-value" data-timing-clock></div>
    </div>
    <div>
      <span class="timing-label">Jitter</span>
      <div class="timing-value" data-timing-jitter></div>
    </div>
    <span class="quality" data-timing-quality></span>
    <label>
      <span>Manual Offset</span>
      <input
        class="manual-offset"
        type="number"
        min="-5000"
        max="5000"
        step="10"
      />
    </label>
  `;
  return row;
}

function updateTimingRow(row, device) {
  const clock = device.clock;
  const quality = getTimingQuality(clock);
  const saved = calibrations[getCalibrationKey(device)];
  const manualOffsetMs = clock?.manualOffsetMs ?? saved ?? 0;
  const input = row.querySelector(".manual-offset");
  const qualityElement = row.querySelector("[data-timing-quality]");

  setText(row.querySelector("[data-timing-device]"), device.deviceName);
  setText(row.querySelector("[data-timing-role]"), device.role);
  setText(row.querySelector("[data-timing-rtt]"), formatMs(clock?.rttMs));
  setText(row.querySelector("[data-timing-clock]"), formatSignedMs(clock?.offsetMs));
  setText(row.querySelector("[data-timing-jitter]"), formatMs(clock?.jitterMs));
  setText(qualityElement, quality.label);
  qualityElement.className = `quality ${quality.className}`;

  input.dataset.calibrationClientId = device.id;
  input.dataset.calibrationDeviceName = device.deviceName;
  if (document.activeElement !== input) {
    input.value = String(manualOffsetMs);
  }
}

function getTimingRowByKey(key) {
  return $$(elements.timingRows, "[data-timing-key]")
    .find((row) => row.dataset.timingKey === key);
}

function countTimingKeys(devices) {
  const counts = {};
  for (const device of devices) {
    const key = getBaseTimingKey(device);
    counts[key] = (counts[key] || 0) + 1;
  }
  return counts;
}

function getTimingRenderKey(device, keyCounts) {
  const baseKey = getBaseTimingKey(device);
  return keyCounts[baseKey] > 1 ? `${baseKey}:${device.id}` : baseKey;
}

function getBaseTimingKey(device) {
  return [
    device.role,
    getCalibrationKey(device),
    device.status?.app || formatCapabilities(device)
  ].join(":");
}

function submitSetlistForm() {
  if (editingSongIndex >= 0) {
    saveEditedSong();
  } else {
    addSetlistSong();
  }
}

function readSongForm() {
  const title = elements.songTitleInput.value.trim();
  if (!title) {
    return undefined;
  }

  const durationMs = parseDurationInput(elements.songDurationInput.value);
  const tempoPercent = Number(elements.songTempoInput.value);
  if (!Number.isInteger(tempoPercent) || tempoPercent < 15 || tempoPercent > 175) {
    elements.songTempoInput.setCustomValidity("Tempo must be a whole number from 15 to 175%.");
    elements.songTempoInput.reportValidity();
    return undefined;
  }
  elements.songTempoInput.setCustomValidity("");
  const helixSyncEnabled = elements.songHelixSyncInput.checked;
  return {
    title,
    sourceType: elements.songSourceTypeInput.value,
    source: elements.songSourceInput.value.trim(),
    songsterrUrl: elements.songSongsterrUrlInput.value.trim(),
    songsterrBassUrl: elements.songSongsterrBassUrlInput.value.trim(),
    songsterrDrumUrl: elements.songSongsterrDrumUrlInput.value.trim(),
    museScoreSource: elements.songMuseScoreSourceInput.value.trim(),
    durationMs,
    tempoPercent,
    durationSource: durationMs ? "manual" : undefined,
    startMeasure: sanitizeStartMeasure(Number(elements.songStartMeasureInput.value)),
    helixSyncEnabled,
    helixBpm: elements.songHelixBpmInput.value ? Number(elements.songHelixBpmInput.value) : undefined,
    helixBeatsPerMeasure: elements.songHelixBeatsInput.value ? Number(elements.songHelixBeatsInput.value) : undefined,
    helixTargetMeasure: elements.songHelixTargetMeasureInput.value
      ? Number(elements.songHelixTargetMeasureInput.value)
      : undefined,
    helixOffsetMs: clampHelixOffsetMs(Number(elements.songHelixOffsetInput.value || 0)),
    notes: elements.songNotesInput.value.trim()
  };
}

function addSetlistSong() {
  const fields = readSongForm();
  if (!fields) {
    return;
  }

  setlist.push({ id: createId(), ...fields, scoreImports: undefined });
  persistSetlist();
  publishSetlist();
  elements.setlistForm.reset();
  resetHelixFormDefaults();

  if (currentSongIndex < 0) {
    currentSongIndex = 0;
    publishCurrentSong();
  }

  renderSetlist();
}

function startEditSong(index) {
  if (index < 0 || index >= setlist.length) {
    return;
  }

  const song = setlist[index];
  editingSongIndex = index;
  elements.songTitleInput.value = song.title || "";
  elements.songSourceTypeInput.value = song.sourceType || "other";
  elements.songSourceInput.value = song.source || "";
  elements.songSongsterrUrlInput.value = song.songsterrUrl || "";
  elements.songSongsterrBassUrlInput.value = song.songsterrBassUrl || "";
  elements.songSongsterrDrumUrlInput.value = song.songsterrDrumUrl || "";
  elements.songMuseScoreSourceInput.value = song.museScoreSource || "";
  elements.songDurationInput.value = song.durationMs ? formatElapsed(song.durationMs) : "";
  elements.songTempoInput.value = String(song.tempoPercent ?? 100);
  elements.songStartMeasureInput.value = song.startMeasure ? String(song.startMeasure) : "";
  elements.songHelixSyncInput.checked = Boolean(song.helixSyncEnabled);
  elements.songHelixBpmInput.value = song.helixBpm ? String(song.helixBpm) : "";
  elements.songHelixBeatsInput.value = String(song.helixBeatsPerMeasure || 4);
  elements.songHelixTargetMeasureInput.value = String(song.helixTargetMeasure || 2);
  elements.songHelixOffsetInput.value = String(song.helixOffsetMs || 0);
  elements.songNotesInput.value = song.notes || "";

  setText(elements.setlistSubmitButton, "Save Changes");
  elements.cancelEditButton.hidden = false;
  renderSetlist();
  elements.songFormDetails.open = true;
  elements.songFormDetails.scrollIntoView({ block: "nearest", behavior: "smooth" });
  elements.songTitleInput.focus({ preventScroll: true });
}

function saveEditedSong() {
  const fields = readSongForm();
  if (!fields) {
    return;
  }

  if (editingSongIndex < 0 || editingSongIndex >= setlist.length) {
    cancelEditSong();
    return;
  }

  const editedIndex = editingSongIndex;
  setlist[editedIndex] = { id: setlist[editedIndex].id, ...fields, scoreImports: setlist[editedIndex].scoreImports };
  resetEditState();
  persistSetlist();
  publishSetlist();

  if (currentSongIndex === editedIndex) {
    publishCurrentSong();
  }

  renderSetlist();
}

function cancelEditSong() {
  resetEditState();
  renderSetlist();
}

function resetEditState() {
  editingSongIndex = -1;
  elements.setlistForm.reset();
  resetHelixFormDefaults();
  setText(elements.setlistSubmitButton, "Add Song");
  elements.cancelEditButton.hidden = true;
}

// The add/edit form is folded away once there are songs to rehearse, so the
// list -- what the host actually works from during a rehearsal -- sits right
// under the transport. It opens for an empty setlist and while editing.
function renderSongFormState() {
  if (!elements.songFormDetails) {
    return;
  }

  const editing = editingSongIndex >= 0;
  setText(
    elements.songFormSummary,
    editing ? `Edit song: ${setlist[editingSongIndex]?.title ?? ""}` : "Add a song"
  );
  if (editing || !setlist.length) {
    elements.songFormDetails.open = true;
  }
}

function resetHelixFormDefaults() {
  elements.songTempoInput.value = "100";
  elements.songHelixBeatsInput.value = "4";
  elements.songHelixTargetMeasureInput.value = "2";
  elements.songHelixOffsetInput.value = "0";
}

function commitGlobalHelixSettings() {
  persistGlobalHelixSettings();
  renderGlobalHelixSettings();
  publishCurrentSong();
  renderSetlist();
}

function renderGlobalHelixSettings() {
  if (!isHost) {
    return;
  }

  const enabled = globalHelixSettings.enabled;
  elements.globalHelixToggleButton.setAttribute("aria-pressed", String(enabled));
  setText(elements.globalHelixToggleButton, enabled ? "Start from Helix: On" : "Start from Helix: Off");
  elements.globalHelixOffsetInput.value = String(globalHelixSettings.offsetMs);
  elements.globalHelixOffsetInput.disabled = !enabled;
  setText(
    elements.globalHelixStatus,
    enabled
      ? `${formatSignedMs(globalHelixSettings.offsetMs)} global shift + each song's trim`
      : "Normal BandCue count-in active"
  );
  renderHelixLeadReadiness();
}

// Says up front whether the current song's Helix count-in covers what this room
// needs, so a too-short count-in is caught while there is still time to add a
// measure -- instead of only after a start has already landed late.
function renderHelixLeadReadiness() {
  if (!elements.globalHelixLead) {
    return;
  }

  const song = currentSongIndex >= 0 ? effectiveHelixSong(setlist[currentSongIndex]) : undefined;
  const readiness = helixLeadReadiness(lastState, song);
  if (!readiness) {
    setText(elements.globalHelixLead, "");
    elements.globalHelixLead.classList.remove("helix-global-debug--extended");
    return;
  }

  const shift = readiness.offsetMs ? ` ${formatSignedMs(readiness.offsetMs)} shift` : "";
  const countIn = `${readiness.targetMeasure} x ${readiness.measureDurationMs} ms${shift} = ${readiness.countInMs} ms`;
  setText(
    elements.globalHelixLead,
    readiness.ok
      ? `Count-in ${countIn}; this room needs ${readiness.minimumDelayMs} ms — ${readiness.spareMs} ms spare.`
      : `Count-in ${countIn} is ${-readiness.spareMs} ms short of the ${readiness.minimumDelayMs} ms this room needs right now, so starts land that late. Use ${readiness.measuresNeeded} count-in measure${readiness.measuresNeeded === 1 ? "" : "s"} at ${readiness.bpm} BPM.`
  );
  elements.globalHelixLead.classList.toggle("helix-global-debug--extended", !readiness.ok);
}

function renderHelixScheduleDebug(info) {
  if (!elements.globalHelixScheduleDebug) {
    return;
  }

  if (!info) {
    setText(elements.globalHelixScheduleDebug, "");
    return;
  }

  const extended = info.extendedMs > 0;
  // The cue's travel time is already deducted from the count-in, so it is shown
  // as information, not as an error: it explains why the applied delay is a bit
  // shorter than the configured count-in.
  const cue = info.cueLatencyMs > 0 ? `, cue reached BandCue in ${info.cueLatencyMs} ms` : "";
  const measuresNeeded = info.measureDurationMs > 0
    ? Math.max(1, Math.ceil((info.minimumDelayMs + info.cueLatencyMs) / info.measureDurationMs))
    : 0;
  setText(
    elements.globalHelixScheduleDebug,
    extended
      ? `Last start: count-in ${info.countInMs} ms${cue} left ${info.requestedDelayMs} ms, held to ${info.appliedDelayMs} ms — the room started ${info.extendedMs} ms after the Helix downbeat because its devices need ${info.minimumDelayMs} ms to prepare. Give the cue ${measuresNeeded} count-in measure${measuresNeeded === 1 ? "" : "s"} (or a smaller negative offset).`
      : `Last start: count-in ${info.countInMs} ms${cue}, started ${info.requestedDelayMs} ms later — on the Helix downbeat.`
  );
  elements.globalHelixScheduleDebug.classList.toggle("helix-global-debug--extended", extended);
}

function selectCurrentSong(index) {
  if (index < 0 || index >= setlist.length) {
    return;
  }

  currentSongIndex = index;
  publishCurrentSong();
  renderSetlist();
}

// --- Setlist automation (auto-load / auto-start) ---------------------------
// Both switches sit next to Arm/Play/Stop and are always live; there is no
// separate "run" to start. A song ending by itself is the only trigger.

function setAutoRun(update) {
  autoRun = normalizeAutoRunSettings({ ...autoRun, ...update });
  writeStorage(AUTO_RUN_STORAGE_KEY, JSON.stringify(autoRun));

  // A pending load only exists because auto-load put it there.
  if (!autoRun.advance) {
    cancelPendingAutoLoad("Auto-load off.");
  }

  renderAutoRunSettings();
}

function loadAllowPartialStart() {
  try {
    return JSON.parse(readStorage(PARTIAL_START_STORAGE_KEY) || "false") === true;
  } catch {
    return false;
  }
}

function loadAutoRunSettings() {
  try {
    return normalizeAutoRunSettings(JSON.parse(readStorage(AUTO_RUN_STORAGE_KEY) || "{}"));
  } catch {
    return normalizeAutoRunSettings({});
  }
}

function renderAutoRunSettings() {
  if (!isHost || !elements.autoAdvanceToggle) {
    return;
  }

  elements.autoAdvanceToggle.checked = autoRun.advance;
  elements.autoStartToggle.checked = autoRun.start;
  // Auto-start only ever acts on a song auto-load queued up, so it has nothing
  // to do on its own.
  elements.autoStartToggle.disabled = !autoRun.advance;
  updateStopAvailability();

  if (setlistRunPhase === "idle") {
    setAutoRunStatus(describeAutoRun(autoRun));
  }
}

// Stop is always there for a connected host: to stop the song, to call off a
// song that is loading for an auto-start, and -- while the room says "stopped"
// -- to stop devices the room does not know are playing (a coordinator
// restarted mid-song, a player started by hand). In that last state it is
// drawn quieter unless a device reports that it is playing.
function updateStopAvailability(state = lastState) {
  if (!isHost || !elements.stopButton) {
    return;
  }

  const stopped = (state?.transport?.status ?? "stopped") === "stopped";
  const callingOff = setlistRunPhase === "loading";
  const strayPlayback = stopped && (state?.clients ?? []).some((client) => client.status?.playback === "playing");
  elements.stopButton.disabled = transportRequestPending || (connectionState !== "open" && !callingOff);
  elements.stopButton.dataset.idle = String(stopped && !callingOff && !strayPlayback);
  setText(elements.stopButton, strayPlayback ? "Stop all" : "Stop");
  elements.stopButton.title = stopped && !callingOff
    ? "Send Stop to every device, whatever the room thinks is playing (Ctrl+Alt+S)"
    : "Stop (Ctrl+Alt+S)";
}

function beginLoadingCurrentSong() {
  setlistRunPhase = "loading";
  setlistLoadStartedAt = Date.now();
  updateStopAvailability();

  // Ask every adapter to load the song now (navigates the Songsterr tab / opens
  // the MuseScore score) so it is ready by the time we start playback.
  if (isOpenableSong(setlist[currentSongIndex])) {
    send({ type: "openSongRequest", requestedAt: Date.now() });
  }

  setAutoRunStatus(`Loading ${currentSongLabel()}...`);
}

// Drop a song waiting to be started without sending a transport command (the
// caller decides whether a stop is also needed).
function cancelPendingAutoLoad(reason) {
  if (setlistRunPhase === "idle") {
    return false;
  }

  setlistRunPhase = "idle";
  updateStopAvailability();
  setAutoRunStatus(reason || describeAutoRun(autoRun));
  return true;
}

function driveSetlistRun(state) {
  if (!isHost) {
    return;
  }

  if (autoStartRequest) {
    if (state.transport.status !== "stopped") {
      // The room took the auto-start.
      setAutoRunStatus(autoStartRequest.durationKnown
        ? `Playing ${autoStartRequest.label} - auto-advances at the end.`
        : `Playing ${autoStartRequest.label} - auto-advances when adapters stop.`);
      autoStartRequest = undefined;
    } else if (Date.now() - autoStartRequest.sentAt > AUTO_START_ANSWER_MS) {
      setAutoRunStatus(`Auto-start of ${autoStartRequest.label} got no answer from the room - press Play.`);
      autoStartRequest = undefined;
    }
  }

  if (setlistRunPhase === "loading") {
    const song = setlist[currentSongIndex];
    if (!song) {
      cancelPendingAutoLoad("Auto-load stopped: no current song.");
      return;
    }

    const decision = setlistLoadDecision(state, {
      needsAdapter: isOpenableSong(song),
      elapsedMs: Date.now() - setlistLoadStartedAt,
      settleMs: SETLIST_LOAD_SETTLE_MS,
      timeoutMs: SETLIST_LOAD_TIMEOUT_MS,
      allowPartialStart
    });

    if (decision === "timeout") {
      const blocker = autoStartBlocker(state);
      cancelPendingAutoLoad(blocker
        ? `Auto-start stopped: ${blocker.replace(/\.$/, "")}.`
        : "Auto-load stopped: no ready adapter for the next song.");
    } else if (decision === "play") {
      finishLoadingCurrentSong();
    } else {
      const blocker = autoStartBlocker(state);
      setAutoRunStatus(blocker
        ? `Loading ${currentSongLabel()}: waiting - ${blocker.replace(/\.$/, "")}...`
        : `Loading ${currentSongLabel()}...`);
    }
    return;
  }

  // Advance when a song ends on its own, however it was started -- a manual Play
  // and an auto-started one both hand over to the next song.
  if (autoRun.advance && shouldAdvanceSetlistOnStop(state, prevTransportStatus)) {
    handleSongFinished(prevTransportSongId);
  }
}

// What a loading song is still waiting for, in words: a device that has not
// applied the song's tempo (the room refuses to start without it), or a device
// that is not ready or not synced.
function autoStartBlocker(state) {
  return tempoBlockedReason(state) ?? (allowPartialStart ? undefined : startBlockers(state)[0]);
}

function finishLoadingCurrentSong() {
  setlistRunPhase = "idle";
  updateStopAvailability();

  if (!autoRun.start) {
    setAutoRunStatus(`${currentSongLabel()} loaded - press Play when you are ready.`);
    return;
  }

  playCurrentSongForRun();
}

function playCurrentSongForRun() {
  const song = setlist[currentSongIndex];
  if (!song) {
    setAutoRunStatus("Auto-start stopped: no current song.");
    return;
  }

  // Arm and play as one request. Arming first and asking second left the room
  // armed whenever the Play was then turned down (a device that had not applied
  // the song's tempo yet, a second host page that got its Play in first) -- an
  // armed room nobody armed, one stray hotkey away from starting.
  transportRequestPending = sendTransportRequest({
    type: "transportRequest",
    action: "play",
    requestedAt: Date.now(),
    arm: true
  });
  if (!transportRequestPending) {
    setAutoRunStatus(`Auto-start of ${currentSongLabel()} stopped: not connected to the coordinator.`);
    return;
  }

  // "Playing" is for the room to say (see driveSetlistRun). Auto-advance can
  // come from a known duration or from adapters naturally reporting stopped.
  autoStartRequest = {
    label: currentSongLabel(),
    durationKnown: Boolean(song.durationMs) || appliesToSongsterr(song),
    sentAt: Date.now()
  };
  setAutoRunStatus(`Starting ${currentSongLabel()}...`);
}

function handleSongFinished(endedSongId) {
  const next = afterSongEnded(setlist, currentSongIndex, endedSongId);
  if (next === "finished") {
    setAutoRunStatus("Setlist finished.");
    return;
  }
  if (next === "hold") {
    setAutoRunStatus(`The song that ended is no longer in the setlist - ${currentSongLabel()} is selected.`);
    return;
  }

  if (next === "advance") {
    selectCurrentSong(nextSongIndex(currentSongIndex, setlist.length));
  }
  beginLoadingCurrentSong();
}

// Drives only the loading branch (which is time-based); the end-of-song branch
// is event-driven from renderState so one stop never advances twice.
function tickSetlistLoading() {
  if (isHost && (setlistRunPhase === "loading" || autoStartRequest) && lastState) {
    driveSetlistRun(lastState);
  }
}

function currentSongLabel() {
  return setlist[currentSongIndex]?.title || "song";
}

function setAutoRunStatus(text) {
  setText(elements.autoRunStatus, text);
}

function removeSetlistSong(index) {
  if (index < 0 || index >= setlist.length) {
    return;
  }

  offerSetlistUndo(`Removed ${setlist[index].title}.`);
  setlist.splice(index, 1);
  currentSongIndex = adjustCurrentIndexAfterRemoval(currentSongIndex, index);

  if (editingSongIndex === index) {
    resetEditState();
  } else if (editingSongIndex > index) {
    editingSongIndex -= 1;
  }

  persistSetlist();
  publishSetlist();
  publishCurrentSong();
  renderSetlist();
}

function moveSong(from, to) {
  const moved = moveSetlistSong(setlist, from, to);
  if (moved === setlist) {
    return;
  }

  setlist = moved;
  currentSongIndex = remapIndexAfterMove(currentSongIndex, from, to);
  editingSongIndex = remapIndexAfterMove(editingSongIndex, from, to);
  persistSetlist();
  publishSetlist();
  // The room re-derives the current song's position from the new order, but it
  // swaps in the bare setlist entry; re-send it so the global Helix settings
  // still apply to it.
  publishCurrentSong();
  renderSetlist();
  // Keep keyboard focus on the moved song's button so repeated presses keep
  // moving the same song.
  const direction = to < from ? "move-up" : "move-down";
  /** @type {HTMLButtonElement | null} */ (
    elements.setlistItems.querySelector(`button[data-setlist-action="${direction}"][data-index="${to}"]`)
  )?.focus();
}

// A notice bar above the setlist. It also carries one level of undo for the
// edits that lose work -- removing a song and replacing the whole list with an
// import -- for a while, after which the change sticks.
const SETLIST_NOTICE_MS = 15000;
let setlistUndoSnapshot;
let setlistUndoTimer;

function offerSetlistUndo(message) {
  showSetlistNotice(message);
  setlistUndoSnapshot = {
    setlist: setlist.map((song) => ({ ...song })),
    currentSongIndex
  };
  elements.setlistUndoButton.hidden = false;
}

function showSetlistNotice(message) {
  setlistUndoSnapshot = undefined;
  elements.setlistUndoButton.hidden = true;
  setText(elements.setlistUndoText, message);
  elements.setlistUndo.hidden = false;
  clearTimeout(setlistUndoTimer);
  setlistUndoTimer = setTimeout(dismissSetlistUndo, SETLIST_NOTICE_MS);
}

function dismissSetlistUndo() {
  clearTimeout(setlistUndoTimer);
  setlistUndoTimer = undefined;
  setlistUndoSnapshot = undefined;
  if (elements.setlistUndo) {
    elements.setlistUndo.hidden = true;
  }
}

function undoSetlistChange() {
  const snapshot = setlistUndoSnapshot;
  dismissSetlistUndo();
  if (!snapshot) {
    return;
  }

  if (editingSongIndex >= 0) {
    resetEditState();
  }
  setlist = snapshot.setlist;
  currentSongIndex = snapshot.currentSongIndex;
  persistSetlist();
  publishSetlist();
  publishCurrentSong();
  renderSetlist();
}

/**
 * Makes `measure` the current song's start measure, as if typed into its form.
 *
 * @param {number} measure 1-based
 */
function setCurrentSongStartMeasure(measure) {
  if (!isHost || currentSongIndex < 0 || currentSongIndex >= setlist.length) {
    return;
  }
  const startMeasure = sanitizeStartMeasure(measure);
  setlist[currentSongIndex] = { ...setlist[currentSongIndex], startMeasure };
  if (editingSongIndex === currentSongIndex && elements.songStartMeasureInput) {
    elements.songStartMeasureInput.value = startMeasure ? String(startMeasure) : "";
  }
  persistSetlist();
  publishSetlist();
  publishCurrentSong();
  renderSetlist();
}

function publishSetlist() {
  if (!isHost || hostDenied) {
    return;
  }

  const sent = send({
    type: "setlistUpdate",
    songs: setlist.map(normalizeSong),
    updatedAt: Date.now()
  });
  setlistUnsent = setlistUnsent || !sent;
}

function publishCurrentSong() {
  if (!isHost || hostDenied) {
    return;
  }

  const song = currentSongIndex >= 0 ? effectiveHelixSong(setlist[currentSongIndex]) : undefined;
  const sent = send({
    type: "currentSongUpdate",
    song,
    index: song ? currentSongIndex + 1 : undefined,
    total: setlist.length,
    updatedAt: Date.now()
  });
  setlistUnsent = setlistUnsent || !sent;
}

function effectiveHelixSong(song) {
  return applyGlobalHelixSettings(song, globalHelixSettings);
}

function renderSetlist() {
  if (!isHost || !elements.setlistItems) {
    return;
  }

  setText(elements.setlistCount, `${setlist.length} ${setlist.length === 1 ? "song" : "songs"}`);
  renderSongFormState();
  elements.previousSongButton.disabled = setlist.length < 2;
  elements.nextSongButton.disabled = setlist.length < 1;
  elements.clearSongButton.disabled = currentSongIndex < 0;
  elements.openSongButton.disabled = !getCurrentOpenableSong();

  if (!setlist.length) {
    elements.setlistItems.innerHTML = '<p class="small">No songs yet. Add one above, or import a setlist you exported earlier.</p>';
    return;
  }

  elements.setlistItems.innerHTML = setlist
    .map((song, index) => renderSetlistItem(song, index))
    .join("");
}

// The room is where the setlist and the current song live: the coordinator
// keeps them across its own restarts, and every host page reads them from it.
// This page's copy (also cached in local storage) is a working copy.
//
// On (re)joining, the page takes the room's list -- unless the room has none
// (a coordinator without a saved setlist) or this page holds edits that never
// reached it (made while disconnected); then the page's list is the one to
// keep and goes to the room. Afterwards, an edit made by another host page
// replaces this page's copy too, so two host pages never fight over the list.
function syncWithRoom(state) {
  if (!isHost || hostDenied || !clientId) {
    return;
  }

  const roomSongs = state.setlist?.songs ?? [];
  // Imports from Songsterr are recorded by the room; keep this copy (and so
  // local storage and exported files) up to date with them.
  const withImports = mergeRoomScoreImports(setlist, roomSongs);
  if (withImports !== setlist) {
    setlist = withImports;
    persistSetlist();
  }
  if (roomSyncPending) {
    roomSyncPending = false;
    if (setlistUnsent || !roomSongs.length) {
      setlistUnsent = false;
      if (setlist.length) {
        publishSetlist();
      }
      if (currentSongIndex >= 0) {
        publishCurrentSong();
      }
      return;
    }
    adoptRoomSetlist(state);
    return;
  }

  const fromOtherHost = (leaderId) => Boolean(leaderId) && leaderId !== clientId;
  if (fromOtherHost(state.setlist?.leaderId) && !sameSongs(roomSongs, setlist)) {
    adoptRoomSetlist(state);
  } else if (fromOtherHost(state.currentSong?.leaderId)) {
    const index = restoreCurrentSongIndex(setlist, state.currentSong);
    if (index !== currentSongIndex) {
      currentSongIndex = index;
      renderSetlist();
    }
  }
}

function adoptRoomSetlist(state) {
  const editingId = editingSongIndex >= 0 ? setlist[editingSongIndex]?.id : undefined;
  setlist = (state.setlist?.songs ?? []).map(normalizeStoredSong).filter(Boolean);
  currentSongIndex = restoreCurrentSongIndex(setlist, state.currentSong);
  persistSetlist();
  if (editingId) {
    const index = setlist.findIndex((song) => song.id === editingId);
    if (index < 0) {
      resetEditState();
    } else {
      editingSongIndex = index;
    }
  }
  renderSetlist();
}

function sameSongs(a, b) {
  return JSON.stringify(a.map(normalizeStoredSong)) === JSON.stringify(b.map(normalizeStoredSong));
}

function publishSafety(update) {
  if (!isHost) {
    return;
  }

  send({
    type: "safetyUpdate",
    ...update,
    updatedAt: Date.now()
  });
}

function openCurrentSong() {
  const song = getCurrentOpenableSong();
  if (!song) {
    showNotice("Current song needs a Songsterr URL or a MuseScore score.", "error");
    return;
  }

  // The room broadcasts the open request to every adapter; each adapter resolves
  // its own reference (Songsterr URL or MuseScore score), so a single song can
  // open on both at once. We only inspect connected adapters here for feedback
  // and for the local Songsterr browser-tab fallback.
  const requestSent = send({ type: "openSongRequest", requestedAt: Date.now() });
  const songTitle = song.title || "current song";
  const songsterrUrl = getSongsterrUrl(song);
  const opensMuseScore = appliesToMuseScore(song);

  const adapters = lastState?.clients.filter((device) => device.role === "desktop-adapter") ?? [];
  const songsterrAdapters = adapters.filter((device) => device.status?.app === "songsterr");
  const museScoreAdapters = adapters.filter((device) => device.status?.app === "musescore");
  const messages = [];

  if (songsterrUrl) {
    if (requestSent && songsterrAdapters.length) {
      messages.push(`asked ${songsterrAdapters.length} Songsterr adapter${songsterrAdapters.length === 1 ? "" : "s"}`);
    } else {
      window.open(songsterrUrl, "_blank", "noopener,noreferrer");
      messages.push(requestSent ? "opened Songsterr locally (no adapter)" : "opened Songsterr locally (room not ready)");
    }
  }

  if (opensMuseScore) {
    if (requestSent && museScoreAdapters.length) {
      messages.push(`asked ${museScoreAdapters.length} MuseScore adapter${museScoreAdapters.length === 1 ? "" : "s"}`);
    } else {
      messages.push(requestSent ? "MuseScore skipped (no adapter connected)" : "MuseScore skipped (room not ready)");
    }
  }

  showNotice(`Open ${songTitle}: ${messages.join("; ")}.`);
}

function getCurrentOpenableSong() {
  const song = currentSongIndex >= 0 ? setlist[currentSongIndex] : lastState?.currentSong?.song;
  return isOpenableSong(song) ? song : undefined;
}

function exportSetlist() {
  const payload = {
    version: 2,
    exportedAt: new Date().toISOString(),
    songs: setlist.map(normalizeSong)
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `bandcue-setlist-${new Date().toISOString().slice(0, 10)}.json`;
  link.click();
  URL.revokeObjectURL(url);
}

function importSetlist(file) {
  if (!file) {
    return;
  }

  const reader = new FileReader();
  reader.addEventListener("load", () => {
    try {
      const parsed = JSON.parse(String(reader.result || "{}"));
      const songs = Array.isArray(parsed) ? parsed : parsed.songs;
      if (!Array.isArray(songs)) {
        throw new Error("No songs array found.");
      }

      const invalidTempoIndex = songs.findIndex((song) => (
        song?.tempoPercent !== undefined &&
        (!Number.isInteger(Number(song.tempoPercent)) || Number(song.tempoPercent) < 15 || Number(song.tempoPercent) > 175)
      ));
      if (invalidTempoIndex >= 0) {
        const label = songs[invalidTempoIndex]?.title || `song ${invalidTempoIndex + 1}`;
        throw new Error(`${label} has an invalid tempo; use a whole percentage from 15 to 175.`);
      }

      const imported = songs.map(normalizeStoredSong).filter(Boolean);
      if (!imported.length) {
        throw new Error("The file has no songs with a title.");
      }

      const importedLabel = `${imported.length} ${imported.length === 1 ? "song" : "songs"}`;
      if (setlist.length) {
        offerSetlistUndo(`Imported ${importedLabel} from ${file.name}, replacing ${setlist.length}.`);
      } else {
        showSetlistNotice(`Imported ${importedLabel} from ${file.name}.`);
      }
      if (editingSongIndex >= 0) {
        resetEditState();
      }
      setlist = imported;
      currentSongIndex = 0;
      persistSetlist();
      publishSetlist();
      publishCurrentSong();
      renderSetlist();
    } catch (error) {
      const reason = error instanceof SyntaxError ? "the file is not valid JSON." : error.message;
      showSetlistNotice(`Setlist import failed: ${reason}`);
    }
  });
  reader.readAsText(file);
}

let lastScoreBadgeSignature = "";

// The score-view status of each MuseScore song arrives with the room state, not
// with the setlist, so it gets its own cheap re-render.
function renderSetlistScoreBadges(state) {
  const signature = JSON.stringify([state.setlistScores ?? [], state.scoreImportJobs ?? [], canImportFromSongsterr(state)]);
  if (!isHost || signature === lastScoreBadgeSignature) {
    return;
  }
  lastScoreBadgeSignature = signature;
  renderSetlist();
}

function renderScoreBadge(song) {
  const score = lastState?.setlistScores?.find((candidate) => candidate.songId === song.id);
  if (!score) {
    return "";
  }
  const label = score.status === "ready" ? "Notes ready" : score.status === "exporting" ? "Exporting notes" : "No notes";
  const title = score.detail ? ` title="${escapeHtml(score.detail)}"` : "";
  const hasMuseScore = song.sourceType === "musescore" || Boolean(song.museScoreSource?.trim());
  const local = !hasMuseScore
    ? ""
    : `<span class="score-badge ${escapeHtml(score.status)}"${title}>${label}</span>`;
  return local + (score.imports ?? []).map(renderImportBadge).join("");
}

/** Whether a connected Songsterr extension can import notes (it has Songsterr Plus). */
function canImportFromSongsterr(state) {
  return (state?.clients ?? []).some((client) =>
    client.capabilities?.some((capability) => capability.app === "songsterr" && capability.canImportScores));
}

function hasSongsterrUrl(song) {
  return Boolean(song.songsterrUrl?.trim() || song.songsterrBassUrl?.trim() || song.songsterrDrumUrl?.trim() ||
    (song.sourceType === "songsterr" && song.source?.trim()));
}

function renderImportButton(song, index) {
  if (!hasSongsterrUrl(song)) {
    return "";
  }
  const job = lastState?.scoreImportJobs?.find((candidate) => candidate.songId === song.id);
  const running = job?.devices.some((device) => device.state === "running");
  const available = canImportFromSongsterr(lastState);
  const title = available
    ? "Import this song's notes from Songsterr (every Songsterr URL of the song) through the BandCue extension"
    : "Needs the BandCue extension connected in a browser logged in to Songsterr Plus";
  return `<button class="link-button" type="button" data-setlist-action="import-notes" data-index="${index}"
            title="${escapeHtml(title)}"${available && !running ? "" : " disabled"}>${running ? "Importing…" : "Import notes"}</button>`;
}

/** What the last import of this song did, while it runs and when it failed. */
function renderImportJob(song) {
  const job = lastState?.scoreImportJobs?.find((candidate) => candidate.songId === song.id);
  if (!job) {
    return "";
  }
  const running = job.devices.find((device) => device.state === "running");
  const done = job.devices.find((device) => device.state === "done");
  const failed = job.devices.filter((device) => device.state === "failed");
  if (running) {
    return `<span class="small">Songsterr import: ${escapeHtml(running.detail || "starting…")}</span>`;
  }
  if (done || !failed.length) {
    return "";
  }
  const reasons = failed.map((device) => `${device.deviceName}: ${device.detail || "failed"}`).join(" · ");
  return `<span class="small">Songsterr import did not finish – ${escapeHtml(reasons)}</span>`;
}

function renderImportBadge(entry) {
  const roles = entry.roles.filter((role) => role !== "main");
  const what = roles.length ? `Songsterr ${roles.join("/")} notes` : "Songsterr notes";
  const label = entry.status === "ready" ? what : entry.status === "exporting" ? `Converting ${what}` : `${what} waiting`;
  const detail = [entry.revision ? `Songsterr revision ${entry.revision}` : "", entry.detail ?? ""].filter(Boolean).join(" – ");
  const title = detail ? ` title="${escapeHtml(detail)}"` : "";
  return ` <span class="score-badge ${escapeHtml(entry.status)}"${title}>${escapeHtml(label)}</span>`;
}

function renderSetlistItem(song, index) {
  const isCurrent = index === currentSongIndex;
  const isEditing = index === editingSongIndex;
  const meta = formatSongMeta(song, index + 1, setlist.length);
  const notes = song.notes ? `<span class="small">${escapeHtml(song.notes)}</span>` : "";

  const title = escapeHtml(song.title);
  return `
    <div class="setlist-item ${isCurrent ? "current" : ""} ${isEditing ? "editing" : ""}"${isCurrent ? ' aria-current="true"' : ""}>
      <div class="setlist-item-head">
        <strong class="setlist-item-title">${title}</strong>
        <div class="setlist-item-actions">
          <button class="link-button move-button" type="button" data-setlist-action="move-up" data-index="${index}"
            aria-label="Move ${title} up" title="Move up"${index === 0 ? " disabled" : ""}>&uarr;</button>
          <button class="link-button move-button" type="button" data-setlist-action="move-down" data-index="${index}"
            aria-label="Move ${title} down" title="Move down"${index === setlist.length - 1 ? " disabled" : ""}>&darr;</button>
          <button class="link-button" type="button" data-setlist-action="select" data-index="${index}"${isCurrent ? " disabled" : ""}>
            ${isCurrent ? "Current" : "Make Current"}
          </button>
          ${renderImportButton(song, index)}
          <button class="link-button" type="button" data-setlist-action="edit" data-index="${index}">
            ${isEditing ? "Editing" : "Edit"}
          </button>
          <button class="link-button" type="button" data-setlist-action="remove" data-index="${index}">
            Remove
          </button>
        </div>
      </div>
      <span class="small">${escapeHtml(meta)} ${renderScoreBadge(song)}</span>
      ${renderImportJob(song)}
      ${notes}
    </div>
  `;
}

function updateCountdown() {
  if (!lastState) {
    return;
  }

  const transport = lastState.transport;
  const serverNow = displayRoomNow() ?? Date.now();

  if (transport.status === "scheduled" && transport.scheduledServerTime) {
    const remaining = Math.max(0, transport.scheduledServerTime - serverNow);
    setText(elements.countdown, (remaining / 1000).toFixed(2));
    setText(elements.elapsedTime, "00:00");
    setText(elements.subline, "Scheduled start is armed");
    return;
  }

  if (transport.status === "running" && transport.startedServerTime) {
    const elapsed = Math.max(0, serverNow - transport.startedServerTime);
    const elapsedText = formatElapsed(elapsed);
    setText(elements.countdown, elapsedText);
    setText(elements.elapsedTime, elapsedText);
    setText(elements.subline, "Playback running");
    return;
  }

  setText(elements.countdown, "--");
  setText(elements.elapsedTime, "00:00");
  setText(elements.subline, "Waiting for a transport command");
}

/**
 * Room time for what this page shows (the countdown, the elapsed time, the
 * score cursor): from this connection's clock estimate, or -- until that has
 * its first sample -- from the last one measured. Undefined before any.
 */
function displayRoomNow() {
  const offsetMs = serverOffsetMs ?? displayOffsetMs;
  return offsetMs === undefined ? undefined : Date.now() + offsetMs;
}

function syncCountdownTimer() {
  const status = lastState?.transport?.status;
  const desiredIntervalMs = status === "scheduled" ? 60 : status === "running" ? 250 : undefined;
  if (countdownTimer && countdownIntervalMs !== desiredIntervalMs) {
    clearInterval(countdownTimer);
    countdownTimer = undefined;
    countdownIntervalMs = undefined;
  }

  if (desiredIntervalMs !== undefined && !countdownTimer) {
    updateCountdown();
    countdownIntervalMs = desiredIntervalMs;
    countdownTimer = setInterval(updateCountdown, desiredIntervalMs);
    return;
  }

  if (desiredIntervalMs === undefined) {
    updateCountdown();
  }
}

function getDeviceBadge(device, state) {
  if (state === "command-pending") return { label: "pending", className: "pending" };
  if (state === "last-command-succeeded") return { label: "ok", className: "ready" };
  if (state === "last-command-failed") return { label: "failed", className: "failed" };
  if (device.status?.ready) return { label: "ready", className: "ready" };
  if (device.role === "desktop-adapter") return { label: "not ready", className: "waiting" };
  return { label: device.id === clientId ? "you" : device.role, className: "neutral" };
}

function renderCommand(command) {
  const when = formatTime(command.at);
  const path = command.controlPath ? ` via ${command.controlPath}` : "";
  const fired = renderFiredDeviation(command);
  // Only worth saying when it isn't the plain start of the song.
  const measure = command.startMeasure > 1 ? ` from measure ${command.startMeasure}` : "";
  const detail = command.detail ? `: ${command.detail}` : "";
  return `${command.action} ${command.status}${path}${measure} at ${when}${fired}${detail}`;
}

function renderTempoStatus(tempo) {
  if (!tempo) return "tempo not reported";
  const applied = tempo.appliedPercent === undefined ? "" : `; applied ${tempo.appliedPercent}%`;
  const detail = tempo.detail ? ` - ${tempo.detail}` : "";
  return `tempo ${tempo.state}: requested ${tempo.requestedPercent}%${applied}${detail}`;
}

// Measured start deviation vs the scheduled downbeat (adapter-reported fire
// time in server time). Only meaningful while the transport still holds the
// same sequence, i.e. the schedule the command was fired against.
function renderFiredDeviation(command) {
  const transport = lastState?.transport;
  if (
    !command.firedAtServerTime ||
    !transport?.scheduledServerTime ||
    transport.sequenceId !== command.sequenceId
  ) {
    return "";
  }
  const deviationMs = Math.round(command.firedAtServerTime - transport.scheduledServerTime);
  return ` (started ${formatSignedMs(deviationMs)} vs schedule)`;
}

function renderCatalogMatch(status) {
  if (!status?.catalog && !status?.songMatch) {
    return "catalog not reported";
  }

  const catalog = status.catalog
    ? `${status.catalog.total ?? 0} local score${status.catalog.total === 1 ? "" : "s"}`
    : "catalog pending";
  const match = status.songMatch;
  if (!match || match.status === "not-applicable") {
    return catalog;
  }

  const target = match.relativePath || match.title || match.detail || "";
  return target ? `${catalog}; ${match.status}: ${target}` : `${catalog}; ${match.status}`;
}

function renderClock(clock) {
  if (!clock) {
    return "clock pending";
  }

  const jitter = clock.jitterMs === undefined ? "" : `, ${Math.round(clock.jitterMs)} ms jitter`;
  const manual = clock.manualOffsetMs ? `, ${clock.manualOffsetMs} ms manual` : "";
  return `${Math.round(clock.rttMs)} ms RTT, ${Math.round(clock.offsetMs)} ms offset${jitter}${manual}`;
}

function formatCapabilities(device) {
  if (!device.capabilities.length) {
    return "display only";
  }

  return device.capabilities
    .map((capability) => capability.app)
    .join(", ");
}

function formatStatus(status) {
  return status.replace("-", " ");
}

function formatTime(timestamp) {
  if (!timestamp) {
    return "unknown";
  }

  return new Date(timestamp).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  });
}

function send(message) {
  if (socket?.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(message));
    return true;
  }

  return false;
}

function storedDeviceName() {
  return (readStorage(DEVICE_NAME_STORAGE_KEY) || readStorage(LEGACY_DEVICE_NAME_STORAGE_KEY) || "").trim();
}

function defaultDeviceName() {
  if (isHost) {
    return "Host";
  }
  const mobile = matchMedia("(pointer: coarse)").matches ? "Phone" : "Browser";
  return `${mobile} companion`;
}

function loadSetlist() {
  try {
    const parsed = JSON.parse(readStorage(SETLIST_STORAGE_KEY) || "[]");
    if (!Array.isArray(parsed)) {
      return [];
    }

    return parsed
      .map(normalizeStoredSong)
      .filter(Boolean);
  } catch {
    return [];
  }
}

function loadGlobalHelixSettings() {
  try {
    const parsed = JSON.parse(readStorage(HELIX_SETTINGS_STORAGE_KEY) || "{}");
    return {
      // Enabled by default so existing per-song Helix configuration keeps its
      // behavior until the host explicitly switches the global master off.
      enabled: parsed.enabled !== false,
      offsetMs: clampHelixOffsetMs(Number(parsed.offsetMs || 0))
    };
  } catch {
    return { enabled: true, offsetMs: 0 };
  }
}

function persistGlobalHelixSettings() {
  writeStorage(HELIX_SETTINGS_STORAGE_KEY, JSON.stringify(globalHelixSettings));
}

function migrateLegacyStorage() {
  for (const [legacyKey, nextKey] of [
    [LEGACY_SETLIST_STORAGE_KEY, SETLIST_STORAGE_KEY],
    [LEGACY_CALIBRATION_STORAGE_KEY, CALIBRATION_STORAGE_KEY],
    [LEGACY_DEVICE_NAME_STORAGE_KEY, DEVICE_NAME_STORAGE_KEY]
  ]) {
    const legacyValue = readStorage(legacyKey);
    if (readStorage(nextKey) === null && legacyValue !== null) {
      writeStorage(nextKey, legacyValue);
    }
  }
}

function persistSetlist() {
  writeStorage(SETLIST_STORAGE_KEY, JSON.stringify(setlist.map(normalizeSong)));
}

function loadCalibrations() {
  try {
    const parsed = JSON.parse(readStorage(CALIBRATION_STORAGE_KEY) || "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }

    return Object.fromEntries(
      Object.entries(parsed)
        .map(([deviceName, value]) => [deviceName, clampManualOffset(Number(value))])
        .filter(([, value]) => Number.isFinite(value))
    );
  } catch {
    return {};
  }
}

function setDeviceCalibration(targetClientId, deviceName, manualOffsetMs) {
  const key = getCalibrationKey({ deviceName });
  if (manualOffsetMs === 0) {
    delete calibrations[key];
  } else {
    calibrations[key] = manualOffsetMs;
  }

  appliedCalibrationByClientId[targetClientId] = manualOffsetMs;
  persistCalibrations();
  send({
    type: "calibrationUpdate",
    targetClientId,
    manualOffsetMs
  });
}

function persistCalibrations() {
  writeStorage(CALIBRATION_STORAGE_KEY, JSON.stringify(calibrations));
}

// The Clipboard API only exists on secure origins, and a phone opening the room
// at http://192.168.x.x is not one -- fall back to the old copy command there.
async function copyText(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to the legacy path.
  }

  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.append(area);
  area.select();
  let copied = false;
  try {
    copied = document.execCommand("copy");
  } catch {
    copied = false;
  }
  area.remove();
  return copied;
}

// Storage can throw (blocked site data, some private windows, a full quota).
// Everything stored here is a convenience -- the room still works without it --
// so a failure must never take the page down with it.
function readStorage(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Keep running on in-memory state.
  }
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function setText(element, value) {
  if (!element) {
    return;
  }

  const next = String(value ?? "");
  if (element.textContent !== next) {
    element.textContent = next;
  }
}
