# BandCue Architecture

This document explains how BandCue is put together: the components, how they talk, how timing
and scheduling work, and the shape of the room state they all share.

## Overview

BandCue is a small star network. One **coordinator** process holds the authoritative state and
talks to many clients over WebSocket. Clients fall into three roles — **host**, **desktop-adapter**,
**companion** — described in the [README](../README.md#roles).

```
   host (web /host) ──────┐
                          │  transportRequest / setlistUpdate / safetyUpdate / calibrationUpdate
   companion (web /) ─────┤        (clients → server)
                          ▼
                  ┌───────────────┐   roomState / transportCommand / openSongCommand
                  │  Coordinator  │ ───────────────────────────────────────────────►  all clients
                  │ RoomController│        (server → clients, broadcast)
                  └───────────────┘
                          ▲
   adapters ──────────────┘  adapterStatus / clockSync / clockStatus
   (browser, Android, MuseScore)
```

Nothing leaves the LAN. The coordinator serves the web UI, exposes a single WebSocket endpoint,
and runs two discovery responders (UDP + mDNS).

## Components

### Coordinator (`src/server/`)

| File | Responsibility |
| --- | --- |
| [`index.ts`](../src/server/index.ts) | Process entry. Creates the HTTP server, serves `web/`, generates the room code + token, builds the room URLs, renders the QR SVG, upgrades `/ws` WebSocket connections (token-gated), and starts the discovery responders. |
| [`room.ts`](../src/server/room.ts) | `RoomController` — the heart of BandCue. Tracks clients, transport state, setlist, current song, safety, and per-client clocks; schedules transport and auto-stop; sanitizes all client input; broadcasts room state. |
| [`discovery.ts`](../src/server/discovery.ts) | UDP responder. Answers `bandcue.discovery.request` datagrams with the room code + HTTP port. |
| [`mdns.ts`](../src/server/mdns.ts) | Multicast-DNS responder. Resolves `bandcue.local` / `bandcue-<code>.local` to the server's LAN IP. |

The HTTP surface is intentionally tiny:

| Route | Purpose |
| --- | --- |
| `GET /` | Companion view (`web/index.html`) |
| `GET /host` | Host controls (same HTML; the page reads the path) |
| `GET /api/room` | Current room state as JSON (used by discovery probes) |
| `GET /qr.svg` | QR code encoding the companion URL |
| `GET /<static>` | Files under `web/` (path-traversal guarded) |
| `GET /ws?token=…` | WebSocket upgrade; rejected with 401 if the token is wrong |

### Web client (`web/`)

A single static page ([`index.html`](../web/index.html) + [`app.js`](../web/app.js) +
[`styles.css`](../web/styles.css)) acts as **both** the host control panel (`/host`) and the
companion display (`/`). It connects to `/ws`, renders the broadcast room state (countdown,
leader, elapsed time, ready adapters, current song), and — on the host page — sends setlist,
safety, calibration, and transport messages. Host-side state (setlist, per-device calibration)
is persisted in the browser's local storage, not on the server.

### Shared library (`src/shared/`)

Pure, dependency-light modules reused across the server and the Node adapters (and conceptually
mirrored in the extension and Android clients):

| File | Responsibility |
| --- | --- |
| [`protocol.ts`](../src/shared/protocol.ts) | All wire types — the single source of truth for the [protocol](Protocol.md). |
| [`clock.ts`](../src/shared/clock.ts) | NTP-style clock sample math: offset, RTT, jitter, median summary, and `delayUntilServerTime`. |
| [`transport.ts`](../src/shared/transport.ts) | `decideTransportRequest` — the pure rule that accepts/rejects play/stop given transport + safety + role. |
| [`room-locator.ts`](../src/shared/room-locator.ts) | Turns a user-entered locator (URL / `host:port` / room code / port) into discovery candidates; mDNS host names; LAN subnet list. |
| [`lan-discovery.ts`](../src/shared/lan-discovery.ts) | UDP broadcast discovery client + request/response parsing + broadcast address computation. |
| [`lan-address.ts`](../src/shared/lan-address.ts) | Picks the best LAN IP to advertise from the OS network interfaces. |
| [`song-sources.ts`](../src/shared/song-sources.ts) | Resolves a `SetlistSong` to its Songsterr / MuseScore references, including optional bass/drum Songsterr overrides. |

### Adapters

See [Adapters.md](Adapters.md). In short: the **browser extension** (`extension/songsterr/`)
drives Songsterr tabs, the **Android app** (`android/`) drives Songsterr on a phone, and the
**MuseScore Windows helper** (`src/adapters/musescore-windows.ts`) drives MuseScore via keyboard
or a localhost bridge API. All three connect as `desktop-adapter` clients and report
`adapterStatus`.

### Tools (`src/tools/`)

| Script | Purpose |
| --- | --- |
| [`preflight.ts`](../src/tools/preflight.ts) | Pre-rehearsal checks: Node version, deps, extension/web files present, MuseScore window detected. |
| [`start-rehearsal.ts`](../src/tools/start-rehearsal.ts) | `npm run dev:all` — spawns the coordinator and the MuseScore helper together; handles bridge mode and `--public-host`. |
| [`package-extension.ts`](../src/tools/package-extension.ts) | Zips `extension/songsterr/` for distribution. |

## The Timing Model

The core problem BandCue solves is *starting together*. It does this with a synchronized clock
plus scheduled commands.

### Clock synchronization

Each client periodically sends a `clockSync { clientSentAt }`. The server replies with
`clockSyncResult { clientSentAt, serverReceivedAt, serverSentAt }`. From four timestamps the
client computes an NTP-style sample ([`clock.ts`](../src/shared/clock.ts)):

```
rtt    = (clientReceivedAt − clientSentAt) − (serverSentAt − serverReceivedAt)
offset = ((serverReceivedAt − clientSentAt) + (serverSentAt − clientReceivedAt)) / 2
```

Clients take several samples, keep the lowest-RTT ones, and report a summarized
`clockStatus { rttMs, offsetMs, jitterMs }` back. The server stores this per client and shows it
on the host page as **timing quality**. Recent clocks are cached by a client "identity" key
(role + device name + capabilities) for `RECENT_CLOCK_TTL_MS` (30 s), so a brief reconnect keeps
its calibration.

### Scheduled transport

When a play/stop request is accepted, the coordinator does **not** say "now". It picks a server
timestamp `scheduledServerTime = now + DEFAULT_SCHEDULE_DELAY_MS` (1500 ms) and broadcasts a
`transportCommand` carrying that time. Each client converts it to its own local clock:

```
localFireDelay = max(0, scheduledServerTime − (localNow + serverOffsetMs))
```

…and additionally applies its **manual calibration offset** (the per-device nudge). The result:
all devices fire at the same wall-clock instant despite different clocks and latencies. Stop is
scheduled for `now` (immediate).

### Reset-before-play

Every accepted **play** command sets `resetBeforePlay: true`. Each adapter seeks its player back
to the top of the song using that platform's official seek API on a best-effort basis, then plays
— so the band starts from the same bar. A failed reset must never block playback.

### Starting from a later measure

A setlist song can carry a `startMeasure`, and the play command's `currentSong` carries it to every
adapter: instead of rewinding to the top, each one seeks to that measure in its own player before
the downbeat. Two rules keep this from costing the thing BandCue exists for:

- **The seek happens during the count-in, never on the downbeat.** It is part of the same prep step
  as the reset it replaces (Songsterr: the extension's count-in prep; MuseScore: the prefix keys
  that run before the precise wait). The downbeat itself is still a single click or key dispatch.
- **The extra work is paid for up front.** The MuseScore adapter starts its setup earlier by
  exactly what its extra keys cost, so the measure jump cannot push setup past the lead time and
  grow the room's count-in for the rest of the session.

Adapters report the measure they really reached back in `adapterStatus.lastCommand.startMeasure`,
and the host warns about any device that ended up somewhere else — including platforms that cannot
honor it at all (see [Adapters.md](Adapters.md)).

### Per-client manual offset

The host sends `calibrationUpdate { targetClientId, manualOffsetMs }` (clamped to ±5000 ms). The
server stores it on the target's clock and includes it in that client's `transportCommand` as
`manualOffsetMs`. Negative starts earlier, positive later. The host persists offsets by device
name locally and re-applies them on reconnect.

## Room State

`RoomController.getState()` produces the `roomState` object broadcast to everyone. Its parts:

| Field | Meaning |
| --- | --- |
| `roomCode`, `serverTime` | Identity + the server's current time (anchors countdowns). |
| `clients[]` | Every connected client: role, device name, capabilities, last adapter status, and clock (rtt/offset/jitter/manualOffset). |
| `transport` | `{ status: stopped \| scheduled \| running, leaderId, action, sequenceId, scheduledServerTime, startedServerTime, stopReason }`. |
| `currentSong` | The published current setlist song + index/total. |
| `setlist` | The full ordered song list (host-owned). |
| `safety` | `{ armed, controlMode }`. |
| `companionUrl`, `hostUrl` | The canonical URLs (with token) for sharing / QR. |

### Transport lifecycle

```
 stopped ──play accepted──► scheduled ──(scheduledServerTime reached)──► running
    ▲                                                                       │
    └──────── stop accepted / automatic end detection ◄─────────────────────┘
```

- **scheduled → running**: a server timer fires at `scheduledServerTime` and flips the state.
- **Manual stop**: an accepted Stop request returns the room to stopped with
  `stopReason: "manual"` and broadcasts Stop to adapters. **This is the only thing that ever sends
  a Stop command to the devices.**
- **Leader disconnect is not a stop**: a client dropping off — including the one that started
  playback — leaves the transport alone. Rehearsal Wi-Fi drops sockets, and cutting the whole band
  off mid-song because a laptop blinked is worse than any state it leaves behind. A host can stop
  the room whatever `leaderId` the run carries, so a reconnected host always has the button.
- **Duration auto-stop**: if the current song has a known `durationMs`, the server schedules an
  auto-stop at `startedServerTime + durationMs`. This updates the room/UI state to **stopped**
  but deliberately **does not broadcast a Stop command** — clients that already auto-stopped
  shouldn't be toggled. (Stop on toggle-like players is fragile; see [Improvements.md](Improvements.md).)
  A duration is an estimate, so it never overrules an observation: while any adapter still reports
  `playback: "playing"`, the timer re-checks every 2 s rather than declaring the song over — which
  otherwise let a too-short duration hand the room to the host's auto-advance mid-song.
- **Playback auto-stop**: while running, the server tracks adapters that report `playback:
  "playing"`. Once those observed players all report `playback: "stopped"` and stay that way
  briefly, the server marks the room stopped with `stopReason: "auto-playback-ended"`, again
  without broadcasting Stop.

### Song duration discovery

Adapters may report `durationMs` in their `adapterStatus`. When a report matches the current song
(by normalized source URL, or by exact normalized title after stripping a Songsterr "… Tab by …"
suffix), the server records `durationSource: "adapter"` on the song and (re)arms the auto-stop
timer. The host's auto-load switch can also advance without a duration when adapter playback
status naturally settles from playing to stopped. Manual room Stop still uses
`stopReason: "manual"`, so the host knows not to advance.

## Safety & Permissions

`decideTransportRequest` ([`transport.ts`](../src/shared/transport.ts)) is the single gate for
every transport request. Summary of the rules:

- **Play** requires `safety.armed === true`, requires the room to be `stopped`, and — in
  `host-only` mode — requires the host. A non-host must be a *ready* adapter with both
  `canPlay` and `canStop` capabilities.
- **Stop** of a scheduled or running room depends on control mode: `host-only` (host only),
  `leader-stop` (host or the current leader), `everyone-can-stop` (anyone).
- A **host** may also send Stop while the room is already stopped. The room only knows what it last
  decided: after a coordinator restart mid-song it is "stopped" while the devices play on. The Stop
  command goes to every device; an adapter's Stop is a no-op on a player that is not playing.
- Accepting a play or a stop **disarms** safety, so the host must re-Arm for the next start.
- The room can only be **armed while it is stopped**. The setlist auto-start does not arm at all:
  it sends one play request flagged `arm`, so a refused auto-start leaves the room disarmed.

Host-only mutations (`setlistUpdate`, `currentSongUpdate`, `safetyUpdate`, `calibrationUpdate`,
`openSongRequest`, `removeDevice`, `readmitDevice`) are rejected with an `error` message if they
come from a non-host client.

A device the host **removes** stays connected but is not a member of the room: `RoomController`
moves it from `clients` to a separate list, so every rule that looks at the room's devices (Play
readiness, tempo, count-in length, end of song, commands) leaves it out without a special case. See
[`removeDevice`](Protocol.md#removedevice-host-only).

## Input Hardening

The server treats all client input as untrusted. `RoomController` sanitizes everything it stores:
text fields are whitespace-collapsed and length-capped; durations are bounded to (0, 24 h];
catalog relative paths are normalized and rejected if absolute or containing `..`; manual offsets
are clamped; song source types are constrained to the known enum. The HTTP file handler refuses
any resolved path that escapes `web/`.

## Related Reading

- [Protocol.md](Protocol.md) — every message type on the wire.
- [Networking.md](Networking.md) — discovery, mDNS, and the token model.
- [Adapters.md](Adapters.md) — how each adapter turns a command into a real play/stop.
</content>
