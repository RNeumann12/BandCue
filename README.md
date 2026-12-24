# BandCue

### Hit play once. Your whole band starts together.

You know the problem: everyone in the band has the tab or score open on their own
phone, tablet, or laptop — and hitting "play" by hand never lines up. One screen is a
beat ahead, another a beat behind.

**BandCue fixes it.** Press play once on the leader's device and *every* device counts
down to the same instant and starts on the beat — Songsterr in Chrome/Edge, Songsterr on
Android, or MuseScore on Windows. Phones and tablets can also join as companion displays
that mirror the countdown, the current song, and who's leading.

- 🎯 **Scheduled start** — the coordinator says "go at time T", not "go now", so devices
  sync to the same instant using a shared clock (NTP-style offset/RTT measurement).
- 🎚️ **Per-device calibration** — nudge a consistently-early or late device earlier or later.
- 📜 **Setlist automation** — two switches next to Play/Stop: auto-load the next song when one
  ends, and auto-start it too. Run the rehearsal hands-free, or keep the downbeat in your hands.
- 🔒 **Local-first** — runs entirely on your rehearsal Wi-Fi. No cloud, no account, no
  internet needed once installed. Nothing about your rehearsal leaves the room.

> **Free and open. Built to solve a real band's problem.**

**[⬇ Download the latest release](https://github.com/RNeumann12/BandCue/releases)** · **[📖 Docs](#documentation)**

---

## What it is, in one paragraph

BandCue keeps a whole band on the same beat. One machine runs a **coordinator** on the
rehearsal Wi-Fi. It sends *scheduled* transport commands (play / stop) to desktop and mobile
**adapters** that drive real players — Songsterr in Chrome/Edge, Songsterr on Android, or
MuseScore on Windows — so every device starts the song together. Phones and tablets can also
join as **companion** displays that mirror the countdown, leader, and current-song state.
Everything runs on the local network. There is no cloud service, no account, and no internet
dependency once the dependencies are installed.

---

## Table of Contents

- [Why BandCue](#why-bandcue)
- [How It Works](#how-it-works)
- [Quick Start](#quick-start)
- [Roles](#roles)
- [Joining a Room](#joining-a-room)
- [Using the Host Controls](#using-the-host-controls)
  - [Setlist Flow](#setlist-flow)
  - [Starting at a Later Measure](#starting-at-a-later-measure)
  - [Safety Controls](#safety-controls)
  - [Timing Calibration](#timing-calibration)
- [Adapters](#adapters)
  - [Songsterr in Chrome / Edge](#songsterr-in-chrome--edge)
  - [Songsterr on Android](#songsterr-on-android)
  - [MuseScore on Windows](#musescore-on-windows)
- [Running the Host on MuseScore (Bridge Mode)](#running-the-host-on-musescore-bridge-mode)
- [Reading the Notes on an iPad (Score View)](#reading-the-notes-on-an-ipad-score-view)
- [V1 Limits](#v1-limits)
- [Documentation](#documentation)
- [Project Layout](#project-layout)
- [Development](#development)

---

## Why BandCue

When a band rehearses with tabs or scores on multiple screens, hitting "play" by hand never
lines up — one phone is a beat ahead, a laptop a beat behind. BandCue solves the coordination
problem rather than the audio problem:

- **Scheduled start.** Instead of "go now", the coordinator says "go at server-time T". Every
  device counts down to the same instant using a synchronized clock, so they start together.
- **Per-device calibration.** Devices with consistent lag can be nudged earlier or later.
- **Reset-to-top.** Pressing Play seeks each player back to the start of the song first, so the
  band stays together even after someone scrolled around.
- **Local-first.** The coordinator, the web UI, and discovery all live on the rehearsal LAN.

## How It Works

```
                    rehearsal Wi-Fi / LAN
   ┌───────────────────────────────────────────────────────────┐
   │                                                            │
   │   ┌──────────────┐         WebSocket (/ws?token=…)         │
   │   │  Coordinator │◄───────────────┬───────────────┬──────┐ │
   │   │  (Node.js)   │                │               │      │ │
   │   │              │  HTTP + QR     │               │      │ │
   │   │  - room state│  UDP discovery │               │      │ │
   │   │  - scheduling│  mDNS          │               │      │ │
   │   └──────┬───────┘                │               │      │ │
   │          │ serves                 │               │      │ │
   │   ┌──────▼───────┐        ┌───────▼──────┐ ┌──────▼────┐ │ │
   │   │  Web host /  │        │  Browser     │ │  Android  │ │ │
   │   │  companion   │        │  extension   │ │  adapter  │ │ │
   │   │  (web/)      │        │  (Songsterr) │ │(Songsterr)│ │ │
   │   └──────────────┘        └──────────────┘ └───────────┘ │ │
   │                           ┌──────────────┐               │ │
   │                           │  MuseScore   │◄──────────────┘ │
   │                           │  Win helper  │                 │
   │                           └──────────────┘                 │
   └───────────────────────────────────────────────────────────┘
```

The coordinator assigns a **room code** and a secret **token**, keeps the authoritative room
state (transport, setlist, current song, safety, connected clients), and broadcasts that state
to everyone over WebSocket. Adapters report their readiness and playback status back. A
synchronized clock (NTP-style offset/RTT/jitter measurement) lets the coordinator schedule a
start time that all devices honor at once.

For the full picture, see [docs/Architecture.md](docs/Architecture.md).

## Quick Start

Requires **Node.js 20+** on the coordinator machine.

For the v1.0 public-beta Windows flow, double-click:

```text
BandCue Host.cmd
```

The launcher checks Node/dependencies, runs preflight, starts the coordinator, and opens the host
controls in your browser once the room is ready. For a MuseScore bridge host, use:

```text
BandCue Host - MuseScore Bridge.cmd
```

Developer/manual startup still works:

```powershell
npm install
npm run dev
```

The coordinator prints a host URL, a companion URL, a room code, and a WebSocket endpoint. Open
the **host** URL on the coordinator machine to drive the rehearsal. Band members open the
**companion** URL (or scan the QR code at `/qr.svg`).

Check your setup before rehearsal:

```powershell
npm run preflight
```

Run the coordinator **and** the local MuseScore helper together on one Windows machine:

```powershell
npm run dev:all
```

Package the Chrome/Edge extension into a distributable zip:

```powershell
npm run package:extension
```

Create the public-beta release bundle:

```powershell
npm run package:release
```

See [docs/Development.md](docs/Development.md) for every script, environment variable, and the
test/build workflow.

## Roles

Every connection identifies itself as one of three roles:

| Role              | What it is                                              | Can control transport? |
| ----------------- | ------------------------------------------------------- | ---------------------- |
| **host**          | The web control page (`/host`). Owns setlist & safety.  | Yes                    |
| **desktop-adapter** | A player driver: browser extension, Android app, MuseScore helper. | Yes, when ready and permitted by control mode |
| **companion**     | The web room page (`/`). A read-only mirror for screens. | No (display only)      |

## Joining a Room

Adapters and companions can reach the room several ways, in order of reliability:

1. **Full room URL** (with `?token=…`) — always works; copy it from the host page or terminal.
2. **`host:port`** — e.g. `192.168.1.23:4173`. Reliable when discovery is blocked.
3. **Room code** — the 6-character code (e.g. `47B06D`).
4. **Port only** — e.g. `4173`, when the coordinator is on a default subnet.

With a room code or port, adapters try (a) the local machine, (b) the OS mDNS resolver
(`bandcue.local` / `bandcue-<code>.local`), (c) a UDP broadcast (native clients only), and
(d) a scan of common rehearsal subnets. If your network uses an unusual subnet or blocks
broadcast/multicast, use the `host:port` or full-URL path. See
[docs/Networking.md](docs/Networking.md) for the discovery details.

> The **token** is the secret that authorizes a WebSocket connection. The room code is *not*
> secret — it only helps locate the host. Anyone with the room token can join the room; only the
> separate **host token** (in the *Host controls* link) can run it.

## Using the Host Controls

Open the **Host controls** link the coordinator prints at startup (`/host?token=…`; the Windows
launchers open it for you). It carries the host token: keep it to the host device(s) and share the
companion link or QR code with the band. The join link opened at `/host` only follows the room.

The host page is the only place the setlist, safety, and calibration are edited. The setlist and
current song live in the room: the coordinator saves them (`.bandcue-room.setlist.json`) and
restores them after a restart, and a second host page follows every edit made on the first.

### Setlist Flow

Use the **Setlist** panel to add songs for the rehearsal (the **Add a song** form folds away once
the list has songs, so the list sits right under the transport). Each song can carry a title, a 15–175%
playback tempo, a source
type, a main Songsterr URL, optional bass/drum Songsterr override URLs, a MuseScore score
reference, optional notes, and (once known) a duration.

- **Start at measure** rehearses a section: leave it empty (or `1`) to start at the top, or set
  e.g. `8` and every device seeks to bar 8 before the downbeat. See
  [Starting at a Later Measure](#starting-at-a-later-measure).
- **Make Current**, **Previous**, **Next** publish the current song to every companion. A host
  page that is reloaded picks the room's current song back up.
- **↑** / **↓** reorder songs. **Remove** and an **Import** that replaces the list can be undone
  from the notice above the list for 15 seconds.
- **Export** / **Import** move setlists between host browsers (the setlist is stored locally). A
  host page opened in a new browser with nothing stored adopts the room's setlist.
  See [examples/setlist.example.json](examples/setlist.example.json) for the file format.
- Tempo is applied and verified while the song loads. A non-100% song cannot start until every
  applicable adapter confirms the exact value. Songsterr playback speed requires Songsterr Plus;
  non-100% MuseScore playback requires the BandCue Bridge plugin.
- **Open Current Song** asks connected adapters to open the current song's source. The Songsterr
  adapter also opens the current URL automatically before a transport command when no matching
  tab is present.
- A single setlist entry can target **both** Songsterr and MuseScore at once (a `songsterrUrl`
  for band mates, optional `songsterrBassUrl` / `songsterrDrumUrl` fields when those parts use
  different Songsterr pages, and a `museScoreSource` for whoever drives MuseScore).

MuseScore songs open automatically when the MuseScore helper has a configured score folder and
exactly one local catalog entry matches the current item. The helper warns on a title mismatch,
or when the local match is missing or ambiguous.

### Setlist Automation

Two independent switches sit next to **Arm / Play / Stop** in the host panel and stay in effect
until you change them (they are remembered in the host browser):

- **Auto-load next song** (`Ctrl+Alt+R`) — when a song ends by itself, the host makes the next
  entry current and asks every adapter to load it. If you picked another song while the last one was
  still playing, that one is loaded instead.
- **Auto-start it** (`Ctrl+Alt+T`) — once that song has loaded, the host also arms and plays it.
  Switch it off to have each song loaded and waiting while you keep the downbeat: the status line
  reads *"… loaded - press Play when you are ready."* This switch only applies to auto-loaded
  songs, so it is greyed out while auto-load is off.

With both on, the room walks the list hands-free until the final song finishes. End detection uses
either the song's duration or adapter playback status: if every adapter observed playing reports
stopped, the room treats that as the end of the song. MuseScore reports this through the BandCue
Bridge plugin; with keyboard control only, give the song a time. Songsterr may also report a duration
automatically once a song is loaded, and any song can carry a manually entered time. A manual
**Stop** never advances, and pressing **Stop** while the next song is loading calls off its
auto-start.

### Starting at a Later Measure

Rehearsing the second chorus is not a reason to sit through the intro. Put the bar number in the
setlist song's **Start at measure** field and every device jumps there before the count-in ends —
the downbeat is still the same shared instant, so the band comes in together at bar 8 exactly the
way it does at bar 1. Leave the field empty (or set `1`) and Play behaves as it always has.

The seek happens **during the count-in**, never on the downbeat, so starting later costs nothing in
timing accuracy — measured on real devices (Songsterr in Chrome and MuseScore 4 on Windows), starts
with a measure jump land within 0–2 ms of the scheduled downbeat, the same as starts from the top.

Each player counts measures its own way, and each device confirms what it actually did:

- **MuseScore with the BandCue Bridge plugin** parks its cursor on the bar as soon as it knows
  which one — when the score opens, when you pick the song, when you press **Arm** — so you can see
  it sitting on the right measure long before anyone presses Play. Nothing has to be typed and
  MuseScore does not need to be the front window.
- **MuseScore without the plugin** jumps with its own Find / Go to (Ctrl+F), so any written measure
  works — but the measure has to be *typed*, so MuseScore must be the front window on that machine.
  If Windows won't bring it forward, that device starts from the top and says so instead of editing
  the score.
- **Songsterr (browser)** clicks the bar under Songsterr's own measure number and then checks
  Songsterr's play cursor really landed there. Some measures can't be jumped to at all: Songsterr
  draws repeated measures only once, and compresses runs of empty ones, and such a measure has no
  position of its own on screen. The device then starts from the top (or wherever Songsterr put the
  cursor), reports which measure that was, and says which measures the tab *can* start at.
- **Songsterr (Android)** can only seek by time, so it needs the song's **BPM** and **beats per
  measure** (the Helix fields) filled in, and a Songsterr media session that allows seeking. When
  it can't, it plays from the top and reports that.

Whenever a device reports a different measure than the song asked for, the host panel warns about
it by name — so "one phone is playing the intro" is something you read, not something you hear.

### Safety Controls

The host must press **Arm** before **Play** is available. Play auto-disarms after a request is
accepted, preventing accidental double starts. The host picks a control mode:

- **Host only** — only the host can start or stop.
- **Leader can stop** — the host starts; the current transport leader or host can stop.
- **Everyone can stop** — any connected device can stop playback.

**Play waits for every device.** Play (and a setlist auto-start) stays blocked until every device
that plays the current song is ready *and* has finished syncing its clock — a device that just
(re)connected needs about a second. A device whose app the song does not use (MuseScore during a
Songsterr-only song) never blocks. The host warning names the device being waited for. If one
member's device is broken for the evening, press **Remove … from the room** under that line (or
**Remove** on its card under *Devices*), or tick **Start without devices that are not ready** to
start with whoever is ready. A removed device stays out, also when it reconnects by itself, until
you press **Let back in** under *Devices* or restart the coordinator.

### Timing Calibration

The host page shows each device's round-trip time, clock offset, jitter, and an overall timing
quality. Use the **Timing** panel's manual offset when a device consistently starts early or
late: negative values start it earlier, positive later. Offsets are saved per device name in the
host browser and re-applied when that device reconnects.

### Helix Measure Sync

For songs driven from a Line 6 Helix/Stadium timeline, enable **Helix sync** on the setlist song
and leave the host's global **Start from Helix** switch on.
The Helix should send BandCue's normal Play hotkey (`Ctrl+Alt+P`) at **measure 1 beat 1**. BandCue
then converts the song's BPM, beats per measure, and count-in measures into the shared scheduled
start time. With the default count-in `2`, devices start two complete measures after the Helix cue.

Use the global **Helix offset ms** to move the whole BandCue room against the Helix timeline, then
use a song's **Song trim ms** only for a song-specific correction. Negative starts earlier and
positive starts later; the combined Helix range is ±60 seconds. This is separate from the
**Timing** panel's per-device manual offset, which still fixes one specific adapter that
consistently fires early or late.

**Where the cue is received.** The Helix's keystroke reaches BandCue through the **host page**, so
that page's window needs the keyboard focus. MuseScore does *not* compete for it — the Windows
adapter posts keys straight into MuseScore's window and never needs it in front — so leaving the
host page focused is enough.

If you would rather use MuseScore's window yourself during a song, or keep the host page on a
phone, start that machine's adapter with **`BandCue MuseScore Bridge - Helix Cue.cmd`** instead of
the plain Connect launcher. It claims the live controls `Ctrl+Alt+A/P/S/N/B/O` (Arm, Play, Stop,
Next, Previous, Open) system-wide, so they arrive whatever has focus. Use it on exactly one machine
per room. The console confirms each shortcut separately and says plainly if another application
already owns one. Captured actions are relayed to the host, so `host-only` control and the usual
safety checks keep working unchanged.

To pick different combinations, or to run it by hand, use the per-action hotkey flags
(`-PlayHotkey`/`-CueHotkey`, `-StopHotkey`, and so on in the launcher script) — see
[Configuration.md](docs/Configuration.md#external-cue-helix-and-other-pedals).

The count-in is measured **from the Helix's cue**, not from when the keystroke finished reaching
the coordinator. The host page stamps the keystroke the moment the browser creates it, converts it
to room time with its measured clock offset, and the coordinator deducts that travel time from the
count-in — so the band lands on the Helix downbeat instead of a Wi-Fi hop later, and the wobble of
that path no longer shows up as room-vs-Helix drift.

**How much count-in BandCue needs.** Only what the connected devices need to prepare, which the
Helix panel shows live for the current song ("Count-in 1 x 2000 ms = 2000 ms; this room needs
1400 ms — 600 ms spare"). As a rule of thumb: about **1.4 s** with the Songsterr extension or the
Android app, and about **1.6 s** with the Windows MuseScore adapter, which keeps a control process
resident instead of launching one inside every count-in. At 120 BPM in 4/4 a single count-in
measure is 2000 ms, so one measure covers any of them. If the panel says the count-in is short, it
also says how many measures would cover it.

If a room ever *does* need much more than that, read it as a warning rather than something to
absorb with extra measures: it means an adapter is falling back to launching a shell per command
(see [Adapters.md](docs/Adapters.md#musescore-on-windows)), and the count-in is paying for a
process launch every time you press play.

The Helix sends its cue once, at measure 1 beat 1, and keeps running its own timeline regardless
of what BandCue does next — it is not waiting for BandCue to catch up. So if the count-in (or a
negative offset) leaves too little Wi-Fi/device preparation time, BandCue holds the start to
exactly the lead time the room needs, never a whole extra measure: rolling forward to the next
measure would start BandCue a full measure behind a Helix count-in that can't be made any longer.
After a Helix-triggered Play, the host panel's status line reports whether the start landed on the
downbeat or was held back, and by how much — if it's regularly held back, add a count-in measure,
use a smaller negative offset, or improve the room's Wi-Fi rather than expecting BandCue to add
count-in time on its own.

## Adapters

Adapters are the drivers that turn a BandCue command into a real play/stop on a real player.
Full details for each one live in [docs/Adapters.md](docs/Adapters.md).

### Songsterr in Chrome / Edge

1. Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**.
2. Select `<project-folder>\extension\songsterr`.
3. Open a Songsterr song tab, click the BandCue extension icon.
4. Enter the room code, the coordinator port (e.g. `4173`), or the full room URL, then **Connect**.
   Chrome asks for local BandCue network access at that point so the extension can find or join the
   rehearsal coordinator.

The extension can't use raw UDP, so room-code/port lookup checks the local machine, the OS mDNS
name, and common LAN subnets. On an unusual subnet, enter `host:port`. **Disconnect** keeps the
extension offline until you press **Connect** again — it will not silently reconnect.

#### On iPad / iPhone

Chrome extensions **do not** run in Chrome or Safari on iPadOS/iOS. Use the
[Orion browser](https://browser.kagi.com/) instead — it supports loading Chrome/Firefox
extensions, so the BandCue Songsterr extension works there. On iPad/iPhone, auto-discovery
(room code, port, mDNS, LAN scan) does **not** work — you must connect with the full
`host:port` (e.g. `192.168.1.23:4173`) or the full room URL.

**Tap once, when the banner asks.** WebKit only lets audio start from a real touch, and that
permission belongs to the page's audio engine — not just to BandCue's. The extension shows a
**"Tap to enable BandCue audio"** banner whenever it is missing: tap anywhere on the Songsterr
page and the extension does the rest for you, including the short Play/Stop through Songsterr's
own transport that starts its audio engine (you may hear a blip; playback goes straight back to
the top). It repeats that by itself after each song BandCue loads for you, so one tap normally
lasts the whole session.

Until the banner is gone, a play command still flips Songsterr's button to Pause but stays silent,
and the host says so. If a start ever does come out silent anyway, the device reports **"the
player never moved"** and the banner comes back — tap once more. Keep the Songsterr tab in the
foreground and set **Auto-Lock** to **Never**, or iOS takes the audio session away.

### Songsterr on Android

A native Android adapter lives in `android/`. Build the debug APK with `npm run build:android`,
install it (`adb install -r android/app/build/outputs/apk/debug/app-debug.apk`), enable
**Notification Access** (and optionally the opt-in **Accessibility Fallback**), and connect with
a room URL, `host:port`, room code, or port.

It connects as a Songsterr desktop adapter and uses Android **media sessions** to request
play/pause first; if Songsterr exposes no active media session, the opt-in accessibility fallback
taps the visible transport control while Songsterr is foreground. **Disconnect** stops reconnect,
clock sync, pending work, the socket, and the foreground service. See
[android/README.md](android/README.md) for phone setup.

### MuseScore on Windows

Keep `npm run dev` running. Open a score in MuseScore Studio, then start the helper:

```powershell
npm run dev:musescore -- --name "MuseScore laptop"
```

On the default local port no room URL is needed. If you changed the port, pass `--port 5000`;
you can also pass `--room ABC123` (the room code) or the full room URL to target another host.
Do not pass the literal placeholders `HOST`, `TOKEN`, `YOUR_HOST`, or `ROOM_TOKEN`.

The helper detects a MuseScore window, confirms Windows made it the foreground app, and sends
keyboard shortcuts (when no local bridge handles the command first). For Stop it sends `{ESC}`.
For Play the default is safer than a single toggle: `{ESC}`, a short wait, then `Space`, so an
already-playing score isn't accidentally toggled off. Use `--play-mode single-key` for the old
behavior.

To publish and auto-open local scores, pass one or more folders:

```powershell
npm run dev:musescore -- --score-folder "C:\Users\you\Documents\MuseScore4\Scores"
```

It scans `.mscz`/`.mscx` files recursively and publishes only titles plus folder-relative paths —
full local paths stay private. Every CLI flag is documented in
[docs/Configuration.md](docs/Configuration.md).

## Running the Host on MuseScore (Bridge Mode)

When you want *this* host to play from MuseScore while the rest of the band uses Songsterr:

```powershell
npm run dev:all
```

The MuseScore helper runs in bridge mode by default (`--bridge-port 4731`): it installs and starts
the BandCue Bridge plugin, which starts MuseScore on the beat and at the right bar and changes songs
inside the running MuseScore. As soon as the setlist has a MuseScore song, the helper starts
MuseScore so the plugin is attached before the first song. Pass a custom port with
`--musescore-bridge 5050`, or fall back to keyboard-only control with `--no-musescore-bridge`
(`BANDCUE_MUSESCORE_BRIDGE=0`). `npm run dev:all:bridge` still works and means the same.

In bridge mode, also tick **Don't auto-open Songsterr tabs (MuseScore host)** in the extension
popup (or disconnect the extension) so this machine doesn't pop open Songsterr tabs.

External helpers (a MuseScore plugin or local script) can drive playback through the bridge HTTP
API on `127.0.0.1:4731`: report status to `POST /status`, poll `GET /commands`, claim/complete
with `POST /commands/{sequenceId}/claim` and `/result`, and read the privacy-safe local catalog
from `GET /catalog`. A command still unclaimed at the downbeat falls back to keyboard control
immediately; a command the attached plugin claimed never does, even when its result is late
(`--bridge-fallback-ms`, default 900 ms), because the keyboard path is a toggle that could undo a
start the plugin already made. Without an active bridge helper, Windows
activation/reset begins during the count-in (`--dispatch-lead-ms`, default 1000 ms) and only the
final Play key waits for the scheduled instant. The full bridge protocol is in
[docs/Adapters.md](docs/Adapters.md#musescore-bridge-api).

## Reading the Notes on an iPad (Score View)

Every device in the room can read the current MuseScore song along with the band: open the
companion link (or scan the QR code) on an iPad, an Android tablet or a laptop without MuseScore,
and the notes of the current song appear with a cursor that moves with the music. No app,
extension or MuseScore is needed on that device.

![Score view in "Notes only" mode on an iPad: the cursor stands on the note being played, inside a repeat taken the second time](assets/score-view/score-view-running.png)

- **The cursor moves with the music.** By default (*Beat glide*) it is exactly on every beat and
  moves at a steady speed within each beat. *View › Cursor style* offers *Beat step* (it jumps on
  each beat, like a metronome on the page), *Steady through each bar*, *Note by note* and *Bar +
  beats* (no line; the bar is lit, with a dot per beat under it). The *Cursor:* button, or the **C**
  key, switches to the next style while the band plays, so you can compare them. The cursor
  follows repeats, D.S./Coda jumps and tempo changes, and honours the song's tempo and start
  measure. During the count-in it waits on the start measure; Stop freezes it where the band
  stopped.
- **The next line is still before you get there.** The view moves to a new line a moment before
  the cursor reaches it (*View › Scroll ahead*, 1 s by default; readers' eyes run about a second
  ahead of their hands), never scrolling away the line still being played. In the last beat before
  a line ends, a repeat or a jump, the bar that comes next is outlined.
- **On the beat you hear.** If the cursor seems early or late on one device (Bluetooth speakers,
  a far-away amp), press *View › Calibrate* while the band plays and tap along with the beat eight
  times on the big target (or the space bar): the *Cursor lead* is set from your taps.
- **Read ahead like on Songsterr.** The line being played sits near the top of the screen and the
  next lines fill the rest. Pick *View › Current line at › Top* for the most read-ahead. *Page
  turns* shows two pages side by side in landscape and turns the left page as soon as you reach
  the right one, so the next page is always in view (each page shows its number); *Turn › Whole
  pages* keeps book order instead. Swipe, tap an edge or use a page-turn pedal (arrow or Page
  keys) to turn by hand, also while a song runs; the view follows the cursor again after a few
  seconds.
- **Know where you are and what comes.** The bar label names the section from the score's
  rehearsal marks (*Bar 12 / 40 · Chorus*); the bar before a repeat or a D.S./Coda jump shows
  where the music goes next (*↻ back to bar 9*); the count-in counts the start measure's beats
  and flashes along the top edge; and the next song shows whether its notes are ready.
- **Night mode** (*View*) shows light notes on dark pages for a dark stage.
- **Your part, not the whole score.** Pick *Part* once (say *Drums*); the choice is kept on that
  device and carried to the next song, even if that score calls the part *Schlagzeug*, and a second
  guitarist keeps the second guitar part. A choice made for one song is kept for that song. Guitar and
  bass switch between **Notes** and **Tab** next to it, whichever way the score was written;
  every other instrument reads from notes.
- **The notes are the companion's main view:** it opens on the score, filling the window (*Show
  room* brings the room info back). *Full screen* hides the browser's bars too, where the browser
  allows it (desktop, iPad Safari).
- Touch or scroll the score to look around: following pauses for a few seconds. While nothing
  plays, tap the left or right edge to page back and forth.
- **On the host page**, *Set start bar* and a tap on a bar makes it the current song's start
  measure.
- If the host moves on while the band still plays a song, the new song's notes wait on its start
  (*Band is on another song*) instead of running along with the old one.

Where the notes come from: the MuseScore helper (`npm run dev:musescore`, also part of
`npm run dev:all`) exports every MuseScore song of the setlist with MuseScore itself, the current
song first, and uploads the pages to the coordinator. The host setlist shows a badge per song
(*Notes ready*, *Exporting notes*, *No notes*). It needs `--score-folder` like auto-open does;
`--no-score-export` turns it off. Details in [docs/Adapters.md](docs/Adapters.md#score-view-export).

### Notes from Songsterr instead of the MuseScore file

When a MuseScore file is older than the Songsterr tab, or a player reads a different Songsterr
arrangement (the song's *Songsterr drums URL*, say), import the notes from Songsterr once:

1. Keep the BandCue extension connected in a browser that is **logged in to Songsterr Plus**
   (the room has no Songsterr login of its own; that browser does the download).
2. On the host page, press **Import notes** on the song in the setlist (or, in the extension, *Import
   notes from Songsterr* for the current song). The extension opens each of the song's Songsterr
   pages (main, bass, drums) in a background tab for a few seconds, takes Songsterr's own *Download ›
   Guitar Pro* file (every track) and sends it to the coordinator. Nothing lands in your Downloads
   folder. The setlist shows the progress, and why when it fails. A browser found without Plus
   stops offering to import, so the button only reaches browsers that can.
3. The MuseScore helper converts the file with MuseScore and exports it like a local score. The host
   setlist shows *Songsterr drums notes* (hover for Songsterr's revision date) next to *Notes ready*.

The band's MuseScore files are never touched: the import lives beside them. Each tablet picks
**Notes from › MuseScore file / Songsterr import** (shown on songs with an import, kept per
device): the drummer chooses *Songsterr import* once and reads the drum arrangement's own notes and
timing, everyone else keeps the hand-edited MuseScore file. A song without a MuseScore file gets a
score view too once it has an import.

The import follows the band's own score bar by bar: the band's MuseScore files start with a
count-in bar that Songsterr does not have, so the score view finds how many bars Songsterr lacks
(*View › Songsterr bar 1 is band bar*, *Auto* by default; set it by hand when it guesses wrong) and
runs the Songsterr cursor on the band's bars and tempo. It counts the count-in bar in, shows the
band's bar numbers, and does not drift where Songsterr's tempo differs. Imported drum parts look
like Songsterr's: every stem down, drums played together on one stem, beams below the staff. Drums
of the band's own MuseScore files that are written in two voices (hands and feet) are shown the same
way, without the small rests a second voice brings along; the file itself stays as it is. Every
drum part opens with a *Drum key* naming each line and notehead (Kick, Snare, Hi-Hat, Crash, …). After the import nothing goes online again: the coordinator
keeps the files and serves them with the MuseScore laptop switched off. Import again when the tab
changes on Songsterr (the newer import replaces the older one). The imports travel with the
setlist: *Export* writes them into the setlist file, and loading that file later brings them back
(as long as the coordinator still has the files; it keeps 1 GB of scores).

**On the iPad:** add the companion page to the home screen (*Share › Add to Home Screen*) to start
it full screen; the saved link keeps the room token. Set *Settings › Display & Brightness ›
Auto-Lock* to *Never* for the rehearsal if the screen still dims. Over the coordinator's plain
`http://` address the browser offers no Wake Lock, so the score view keeps the screen on with a
tiny muted video loop instead, which starts with the first tap on the page (*Tap the notes once to
keep this screen on* says when it waits for one).

## V1 Limits

- Same Wi-Fi only.
- MuseScore auto-open requires a configured score folder and a single matching local score;
  otherwise the host shows missing or ambiguous catalog status.
- Play / stop only.
- Starting at a later measure depends on the player: MuseScore always, Songsterr in the browser for
  every measure its tab actually draws, and Songsterr on Android only with a song BPM and a
  seekable media session. Devices that can't reach the measure play from the top and say so.
- Phones are companion displays by default; Android phones can be app controllers only through
  the native adapter.
- Only the leader's device should feed audible click / backing audio to the mixer.
- The score view shows MuseScore songs and songs with a Songsterr import, reads along without
  playing any audio, and cannot start or stop the room. Importing from Songsterr needs Songsterr
  Plus in that browser and the MuseScore helper to convert the file once; it automates Songsterr's
  own download button, so a Songsterr redesign can break it until the extension is updated.

## Documentation

| Doc | What's inside |
| --- | --- |
| [docs/Architecture.md](docs/Architecture.md) | Components, data flow, timing model, room state, safety |
| [docs/Protocol.md](docs/Protocol.md) | WebSocket message reference (client ↔ server) |
| [docs/Adapters.md](docs/Adapters.md) | Browser, Android, and MuseScore adapters + the bridge API |
| [docs/Networking.md](docs/Networking.md) | Room locators, mDNS, UDP discovery, LAN scan, token/auth |
| [docs/Configuration.md](docs/Configuration.md) | Every CLI flag, env var, and default |
| [docs/Development.md](docs/Development.md) | Scripts, tests, building the extension and APK |
| [docs/Improvements.md](docs/Improvements.md) | Living tracker of active reliability work |

## Project Layout

```
src/
  server/      Coordinator: HTTP + WebSocket, room state, discovery responders
  shared/      Protocol types, clock math, transport rules, discovery/locator helpers
  adapters/    MuseScore Windows helper + local score catalog
  tools/       preflight, one-command rehearsal start, extension packaging
web/           Host controls + companion view (static HTML/CSS/JS)
extension/     Chrome/Edge MV3 Songsterr adapter
android/       Native Kotlin Songsterr adapter (sideload/debug APK)
examples/      Example setlist; score-view/ holds the score the score-view tests run against
docs/          This documentation set
scripts/       build-android.ps1
```

## Development

```powershell
npm run check    # type-check (tsc --noEmit)
npm test         # unit tests (vitest)
npm run build    # compile TypeScript
```

Android JVM tests run via `npm run test:android`. See [docs/Development.md](docs/Development.md)
for the full workflow, including how the Android build bootstraps Gradle without Android Studio.

## License

BandCue is released under the [MIT License](LICENSE).

BandCue drives third-party players (Songsterr, MuseScore). It is an independent tool and is
not affiliated with or endorsed by them; their names and assets belong to their respective
owners. Use BandCue in accordance with those services' terms.
</content>
</invoke>
