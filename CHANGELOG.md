# Changelog

## Unreleased

### Added

- **The host can remove a device from the room.** A computer that joined by itself and does not
  work no longer holds the band's Play up. When Play waits for a device, *Remove … from the room*
  stands right under the reason; every device card has *Remove*, too. A removed device stays out,
  also when it reconnects by itself, until the host presses *Let back in* under Devices or the
  coordinator restarts. A player taken out during a song is stopped first, and the extension's
  popup, the MuseScore helper and the companion page say what happened. Works with extensions that
  have not been updated yet.
- **Score view: drums read like Songsterr, with a drum key.** Imported drum parts now have every
  stem down, so drums played together share one stem and beams run below the staff (they were
  split into hands up / feet down before). Every drum part opens with a *Drum key*: one note per
  drum the song plays, on its line and with its notehead, named (Kick, Snare, Hi-Hat, Crash, …),
  engraved by MuseScore like the part itself.
- **Score view: no more needless small rests in the drums.** Drums that the band's own MuseScore
  files write in two voices (hands and feet) are now shown in one, so the kick no longer drags 8th,
  16th and 32nd rests along while the hi-hat plays on. No hit moves and the files stay as they are.

- **Score view: read the current MuseScore song on any tablet in the room.** The companion page now
  shows the notes of the current MuseScore song with a cursor that stands on the note being played:
  it follows the room's downbeat, the song's tempo and start measure, repeats, D.S./Coda jumps and
  tempo changes, waits on the start measure during the count-in and freezes on Stop. The line being
  played sits near the top with the next lines below it (or, in page-turn mode, the next page beside
  the current one), each player picks their part once (Drums, Bass, …), guitarists and bassists
  switch between notes and tab, and the notes fill the companion's screen. Works in Safari on iPad, also started from the home screen.
- The MuseScore helper exports the setlist's MuseScore songs with MuseScore itself (pages and
  timing, each instrument on its own, guitar and bass as notes and as tab) and uploads them to the
  coordinator, which keeps them in
  `.bandcue-scores/` (1 GB, `BANDCUE_SCORE_STORE_MB`). `--no-score-export` turns it off. The host
  setlist shows per song whether its notes are ready.
- **Notes from Songsterr.** The extension's *Import notes from Songsterr* (needs Songsterr Plus in
  that browser) takes Songsterr's own Guitar Pro download of each of the current song's Songsterr
  pages, including a separate drum or bass arrangement, and the MuseScore helper converts and
  exports it beside the song's MuseScore file, which stays untouched. Each tablet chooses *Notes
  from › MuseScore file / Songsterr import*; the drummer can read the drum arrangement while the
  rest of the band keeps the hand-edited score. The import is kept on the coordinator and served
  offline from then on; Songsterr-only songs get a score view too. The host setlist has an *Import
  notes* button per song that hands the job to the connected extension with Plus and shows its
  progress.
- **Reading aids in the score view.** The bar label names the section (*Bar 12 / 40 · Chorus*,
  from the score's rehearsal marks), a yellow pill warns on the bar before a repeat or a jump
  (*↻ back to bar 9*), the count-in counts the start measure's beats (*Count-in 3*) and flashes
  along the top edge on each beat, and the bar shows the next song and whether its notes are ready.
  *View › Night mode* shows light notes on dark pages. Page turns can be *Half pages* (next page
  always in view, now with page numbers) or *Whole pages* in book order, and turn with a swipe,
  an edge tap or a page-turn pedal (arrow / Page keys), also while a song runs.
- **The host can tap a bar to start there.** *Set start bar* on the host page's notes, then tap a
  bar: it becomes the current song's start measure.
- **The screen stays on over plain `http://`.** Where the Wake Lock API is unavailable (a
  coordinator on a LAN address), the score view plays a tiny muted video loop after the first tap,
  which keeps phones and tablets awake while the notes fill the screen.
- A part choice is remembered per song as well as per device, and a second guitarist gets the
  second guitar part in a song that names its guitars differently.

### Fixed

- **Score view: no more blank or missing instruments.** An instrument that is hidden in the
  MuseScore score had empty pages, often the drums, and a score saved by MuseScore 4.4 or 4.5 only
  offered *Full score*. An export that MuseScore did not finish was also kept as if it were complete.
  Now every instrument with notes has its pages; an unfinished export is completed in a second run
  or reported as failed and tried again, and long songs get more time. Every score is exported again
  once.
- **Score view: drums that a score keeps as piano notes or tab read as drums.** Scores that came from
  older Guitar Pro or Songsterr files often have the drums on a piano or tab staff, one low note per
  drum, and the drummer got just that. Their part now has a percussion staff with the right lines and
  noteheads and its drum key, also when it is only named after the drummer. Notes such a file moved or
  lost are put back: a snare far above the staff is a snare again, and a cymbal without its number (drawn
  far below the staff) is read as a crash. The full score stays as the band wrote it.
- **Losing the connection no longer hides the notes.** In *Notes only* the "Lost the connection"
  banner stretched over the whole height of the notes while the band kept playing. The notes now
  stay readable: the score bar's *Offline – reconnecting* pill says so, and on the room page the
  banner scrolls away with the page instead of covering the top of the notes.
- **Switching setlists keeps the current notes.** The coordinator's score store grew from 200 MB to
  1 GB. At 200 MB, loading another setlist evicted the first one's exports, and when a laptop with
  an older BandCue then re-exported them, the band read the old look again (drums split into hands
  up / feet down, with rests in the kick voice). The room page now also marks such a laptop:
  *Old BandCue … Update BandCue on this computer.*
- **Choosing the next song no longer disturbs the one that is playing.** The room timed the end of
  a song from whichever song was selected, so lining up a short one ended the run at once. A song now
  keeps its own length and tempo until it is over: MuseScore and Songsterr set the next song's tempo
  only then, and auto-load loads the song you picked instead of the one after it.
- **Play only starts players the song uses.** A Songsterr-only song also started whatever score was
  open in MuseScore, and the other way round. Such a device now stays silent, and a Songsterr tab
  that is on another song reports that instead of playing it. Stop still reaches everything.
- **A MuseScore song ends by itself, so auto-load works with MuseScore.** The bridge plugin (now
  2.1, restart MuseScore once to load it) notices when playback stops and tells the room. With
  keyboard control nobody can see the end, so the song's length ends it. Songsterr browsers in the
  room no longer hold a MuseScore song open, and a start that failed or a laptop that dropped off
  the Wi-Fi no longer counts as the end of the song.
- **Restarting the MuseScore helper no longer loses the plugin.** The helper could take a connection
  the plugin had already given up on for the plugin, and send the real one away for good. MuseScore
  then had to be restarted, in the middle of a song if need be. A helper restarted mid-song now also
  leaves the song, its tempo and the cursor alone.
- **Stop during the count-in stops MuseScore under keyboard control, too.** The Play that was
  already on its way still went out on the old downbeat, and MuseScore started alone. It is now
  called off however late the Stop comes. With the plugin attached, the same Stop no longer leaves a
  false *accepted play but never confirmed it* behind.
- **A Songsterr tab in the background no longer loses track of an overruled Play.** When two commands
  waited in a hidden tab at once (Stop and Play again in quick succession, or a Stop on a device with
  a manual offset), the older one never finished. The tab then took a command to be on its way for
  good, and an iPad did not unlock its audio for later songs until the page was reloaded.
- **Play no longer needs a desktop adapter.** A room of only the host and companions (phones,
  tablets reading the score view) can now start a song: the room's clock, count-in and score cursor
  run without MuseScore or Songsterr attached. The coordinator always accepted such a Play; only
  the host page held it back. Adapters that are connected and play the song are still waited for,
  and setlist auto-start still waits for a song to load on them.
- **A dead connection went unnoticed for over a minute.** When the Wi-Fi dropped without a word,
  the host and companion pages kept looking connected — stale room, live buttons — until the
  browser gave up closing the socket (68 s in Chrome). The page now drops a connection that has
  been silent for 6 s, shows the offline banner at once and reconnects; a connection attempt that
  neither opens nor fails is given up after 8 s.
- **The room could end up armed with nobody having armed it.** The setlist auto-start armed the
  room and then asked for Play; when that Play was turned down (a device had not applied the
  song's tempo yet, or a second host page got its Play in first) the room stayed armed, during the
  song and after it. Auto-start now arms and plays in one request, the room only accepts an arm
  while it is stopped, the auto-start waits for a device that has not applied the song's tempo,
  and the status line says *Playing* only once the room does (and why not, if it refuses).
- **Messages from the room vanished within a second.** A refused request ("…has not applied 80%
  tempo", "Only a host can…"), a relayed pedal hotkey and the result of *Open Current Song* were
  written into lines that the next room update overwrote. They now appear as notices at the bottom
  of the window for 6–10 s, and the host page keeps the last few under *Recent messages*.
- **No way to stop the devices when the room said "stopped"** — after a coordinator restart
  mid-song, or with a player started by hand. The host's Stop now always goes out to every device
  (*Stop all* when a device reports that it is playing); a Stop on a player that is not playing
  does nothing.
- **A script error left the page standing still without a sign.** The page now says so, offers
  *Reload*, carries on with the next room update, keeps the notes following the room either way,
  and reports the error to the coordinator's log (`[page] Drums tablet (companion): …`).
- **A page of the notes stayed blank after a Wi-Fi blip.** A page image that failed to load was
  never asked for again. It is now retried (after 1 s, then doubling up to 8 s, and at once when
  the connection is back), and the page says *Page 3 – loading again…* meanwhile. Every page of the
  part on screen is also fetched ahead as soon as the score appears, so a connection that drops
  mid-song has nothing left to fetch.
- **"Loading the notes…" could stand for minutes** when a request got no answer at all. It is now
  given up after 10 s, says so, and is tried again.
- **Every reconnect during a song sent the score cursor back to the start bar** for a moment, and
  the view began scrolling there. The page now keeps its last clock estimate for display until the
  new connection has measured its own; the big elapsed-time readout no longer jumps either.
- **The drums fell back to their old look** (two voices, no drum key) when a second computer with
  an older BandCue ran a MuseScore helper against the same room: the room took whichever helper
  reported last. Helpers now report their exporter version, and the room keeps the newest
  exporter's notes, also against a host page or setlist file that still remembers an older export.
  The coordinator log names a helper that needs an update.
- **A score kept in two folders had no score view** ("Found 2 matching MuseScore files"), e.g. a
  MuseScore 3 original next to its MuseScore 4 re-save in a `MuseScore4` subfolder. The helper now
  takes the file saved by the newest MuseScore.
- **Drums-only scores (the drummer's own Songsterr tab) had no drum key**: the key went only to
  drum parts of scores with several instruments. Their full score now opens with it too.
- **After a coordinator restart, songs' own MuseScore scores were missing** until a MuseScore
  helper reconnected, although their exports were still on the coordinator. The room now keeps
  each song's last export in its setlist file.
- **After the host switched songs during playback, the new song's cursor ran** from the old
  song's downbeat although nobody played it. The room now records which song (start measure,
  tempo) a Play started; the score view says *Band is on another song* and waits on the new song's
  start, and picks the run up again when the host switches back.
- **The previous song's notes stayed on screen** under the new song's title while the new song
  loaded, and under the error when it could not load.
- **Browsing the notes while nothing plays no longer snaps back** to the start bar when the iPad
  turns, the window resizes or the tab comes back, nor to the stopped cursor when Stop came during
  a scroll to the next line (a busy tablet finished that scroll after the player had scrolled away).
- A song whose notes failed to load no longer delays the next song's notes by three seconds; the
  cursor lead no longer jumps back when Stop freezes the cursor; state changes are announced to
  screen readers.
- The coordinator never evicts the setlist's scores to make room (its store may grow past the
  budget instead), tells the band at once when it evicts others, and keeps a complete export as it
  is: a second upload under the same id changes nothing.
- The exporter version is 3 (rehearsal marks and time signatures in the timing map), so every
  score is exported again once.

### Changed

- CI now also runs on Windows, where the host runs: the unit suite, a Windows PowerShell parse of
  the launcher scripts, and the release package (without the APK), which every run uploads. The
  Android job lints and builds the debug APK as well; Node 26 joins the matrix. A browser test that
  fails on CI is retried once and reported as flaky, and the uploaded Playwright report holds its
  screenshot and the retry's trace. Tests check that the `.cmd` launchers only pass parameters
  their scripts declare, and that CI and `build-android.ps1` use the same Gradle version.
  Dependabot proposes action and npm updates monthly.

## 1.8.2 - 2026-10-11

### Fixed

- **A Stop pressed during the count-in was ignored, and the song started anyway.** The Stop found
  nothing playing yet and did nothing, and the Play it was meant to cancel still went out on the
  downbeat. On an iPad the count-in can last several seconds (the extension lengthens it for slow
  devices), so this was easy to hit. A newer command now cancels a Play that is still counting in,
  both before it is handed to the Songsterr tab and while the tab waits for the downbeat.
- **With Songsterr Plus, raising the tempo through fine tuning clicked "Back to presets"** instead
  of "+", and lowering it could overshoot (a 92% song ended up at 88% on an iPad). Fine tuning now
  uses the two buttons right beside the value and steps one percent at a time, reading the value
  back after each step until it reaches the song's tempo.

## 1.8.1 - 2026-10-11

### Fixed

- **Songsterr played the YouTube recording instead of the synth, and on iPad mostly nothing at
  all.** Songsterr replaced its Original/Synth radio buttons with a single toggle button and now
  defaults every fresh visitor to Original. The extension found no radios, guessed the source from
  whether a YouTube player existed — which stays in the page after switching — and so left the
  first Play on Original and flipped every second Play back to it. Songsterr also only switches to
  Original once the page has hydrated, after the extension had already looked. It now reads the
  toggle's state directly and keeps putting Synth back for the first seconds after a load. On an
  iPad this also means the one-tap audio priming starts Songsterr's synth engine rather than the
  YouTube player, which is why starts there stayed silent.
- **Stop could do nothing while Songsterr was playing.** Songsterr drops its play button's title
  once its tooltip has shown, and a new "Play current track solo" button sits next to it, so the
  extension could read a running song as stopped and treat Stop as a no-op (and a priming blip on
  iPad could keep playing). It now reads the play button's own pressed state and never mistakes
  the solo button for the transport.
- **The "Playback Speed — Subscribe in app" popup stayed open** over the player on iPad (or the
  Plus upsell on a free account) after the extension had checked the tempo. It is closed again.
- **With Songsterr Plus, tempos between the presets failed on a non-English UI.** A song at, say,
  92% needs Songsterr's fine tuning, and the extension recognised its "- | +" button only with the
  English label — on a German Songsterr ("Feineinstellung") it gave up. It now matches the button
  itself, never writes a percentage into the fine-tuning slider (that one is in BPM), and closes
  the speed panel again once the tempo is set.

## 1.8.0 - 2026-10-02

### Upgrading

- **Only the new host link controls the room.** The coordinator now keeps a separate host token and
  prints it as the *Host controls* link (the Windows launchers open it). Links and QR codes already
  handed out keep working as join links; a saved host bookmark from before this version joins as a
  follower and says so. Open the new link once and bookmark that. On a headless coordinator (the
  Pi), the link is in its log (`journalctl -u bandcue | grep "Host controls"`), or build it from
  `hostToken` in `.bandcue-room.json`.

### Security

- **A bandmate could take over the room from the QR code.** The join link and the host link used
  the same token, and a device became the host just by asking to, so anyone who scanned the QR
  code could open `/host` and run the transport and the setlist. Hosting now needs the host token,
  which never appears in the room state, the QR code, or `/api/room`.

### Fixed

- **The first MuseScore song after MuseScore starts could be lost.** After opening a score in a
  new MuseScore, the helper reported it ready and then typed the shortcut that starts BandCue
  Bridge. A Play pressed in that window went out as keystrokes while the plugin was starting, and
  when the plugin attached it reported MuseScore stopped, so the room ended the song a few seconds
  in. The device now stays "not ready — starting BandCue Bridge" until the plugin has attached (or
  the attempt is over), and Play waits for it. Verified against MuseScore 4.7.2 from a cold start:
  the first song now plays through the plugin 2 ms from the downbeat.
- **Phones showed the host's controls.** A layout rule overrode the `hidden` attribute, so every
  companion screen showed Arm / Play / Stop, control mode, setlist automation and Helix settings
  that did nothing there.
- **Opening the host page in a new browser emptied the room's setlist.** A host page with nothing
  stored announced its empty list on joining, wiping the setlist for every other device while
  still showing the songs itself. It now adopts the room's setlist.
- **A reloaded host page forgot the current song,** so Next jumped back to the top of the setlist.
  It now picks the room's current song back up.
- **The song form overflowed the page** on laptop-width windows (and the Helix fields overlapped
  Notes once it fit).
- **A Play or Stop pressed while disconnected** left the buttons stuck as "pending" with no
  feedback. Transport buttons are now off while the page is offline, and a request that could not
  be sent says so.

### Changed

- **The coordinator keeps the setlist.** The setlist and current song are saved next to the room
  identity (`.bandcue-room.setlist.json`) and restored when the coordinator starts, even after a
  hard kill or power loss. They used to live only in the host browser, so a restart with the host
  laptop closed left the room without a setlist.
- **Two host pages no longer overwrite each other.** A host page takes the room's setlist when it
  joins (keeping its own only for edits made while disconnected, or when the room has none) and
  follows edits and song changes made on another host page.
- **MuseScore is ready before the first song.** As soon as the setlist has a MuseScore song, the
  helper starts MuseScore and BandCue Bridge in it, so the first song opens in place like every
  other (measured: 1.8 s, down from about 8 s) instead of in a new MuseScore. Opt out with
  `--warm-up 0`. The host's auto-load now waits up to 45 s instead of 20 s, longer than the slowest
  legitimate MuseScore start, and says which device it is waiting for.
- **Bridge mode is the default.** `npm run dev:all`, `npm run dev:musescore` and *BandCue MuseScore
  Bridge - Connect.cmd* run the MuseScore helper with BandCue Bridge on port 4731. Keyboard-only
  control is still there with `--no-musescore-bridge` / `--no-bridge` / `-NoBridge` or
  `BANDCUE_MUSESCORE_BRIDGE=0`.
- **The host page says when it lost the coordinator.** A banner explains whether the coordinator is
  unreachable or rejected this room link (a stale link or QR code), and the page reconnects at once
  when a phone wakes up or the Wi-Fi comes back instead of sitting out its retry backoff.
- **Setlist editing:** songs can be reordered with ↑ / ↓; Remove and an Import that replaces the
  list can be undone for 15 seconds; a broken import file is reported. The add-song form folds away
  once there are songs, and the setlist now sits right under the transport controls.
- **The big readout names the song** ("Up next · 3 / 8 — Creep", "Playing …"), so band members can
  see from across the room what is about to start. The browser tab title shows it too.
- **Device cards only show what a device reports** instead of lines of "not reported".
- **Name a phone or tablet from its own page** (Devices → *This device's name*), so the host sees
  "Drums tablet" instead of four "Phone companion"s. The host page joins as "Host" rather than
  "Browser companion", which is also what the Leader field showed.
- **Copy link** in the Join panel puts the room link on the clipboard for the band chat (it also
  works on phones that open the room over plain http, where browsers withhold the clipboard API).
- The Timing panel and device cards are compact on phones and tablets instead of one value per line.
- **The Songsterr extension popup** says which room it is connected to and the room's current song,
  and its Disconnect button no longer overflows.
- The MuseScore helper describes the Shift+Space play key as such instead of "+".
- Browser storage failures (blocked site data, full quota) no longer break the host page.

## 1.7.0 - 2026-10-01

### Changed

- **MuseScore changes songs in place, in about a second.** BandCue Bridge 2.0 has no window, so it
  stays loaded when a score closes, and it switches songs itself: it closes the current score and
  opens the next one in the same MuseScore window. Every song change used to close MuseScore, start
  a new one, and start the plugin again through the Plug-Ins menu. Measured on MuseScore 4.7.2:
  0.8–0.9 s per change. Without an attached plugin the helper still opens the score in a new
  MuseScore, then starts the plugin there so the next change is an in-place one.
- **The helper installs and starts the plugin itself.** With `--bridge-port` it copies the current
  plugin into MuseScore's Plugins folder, enables it, and binds it to Ctrl+Alt+Shift+B (restart
  MuseScore once after the first setup). Whenever MuseScore runs without the plugin and nothing is
  playing or armed, the helper closes MuseScore's startup dialogs and presses that shortcut.
  Opt out with `--plugin-setup 0` / `--plugin-autostart 0`.
- **Play waits for every device.** Play and setlist auto-start stay blocked until every device that
  plays the current song is ready and has finished syncing its clock, so the band no longer starts
  with one member silent or a beat off. Devices whose app the song does not use never block. A new
  host switch, **Start without devices that are not ready**, starts with whoever is ready instead.
- **The launchers restart BandCue if it crashes.** `BandCue Host.cmd` and `npm run dev:all` restart
  a coordinator or MuseScore helper that exits unexpectedly (giving up after 5 crashes in a minute).

### Fixed

- **One malformed message could crash the coordinator mid-song.** Any client sending an oversized or
  invalid WebSocket frame made the coordinator exit. It now logs the error and drops only that
  client, and logs (instead of dying on) any other uncaught error.
- **A host page in the background was dropped from the room.** Chrome throttles a hidden page's
  timers to one wake-up a minute (a browser window fully covered by MuseScore counts as hidden), so
  its clock pings stopped and the 12 s idle check removed the host — relayed MuseScore/Helix
  hotkeys then failed with "no host is connected". WebSocket pongs now count as signs of life, and
  a pending auto-load keeps advancing on room updates.
- **A device that reconnected during a count-in started at the wrong time.** The first room state
  after joining arrives before any clock sample, and the Songsterr extension caught up on a missed
  Play using an assumed clock offset of 0 (minutes off against a Pi coordinator without internet).
  Catch-up now waits for the first clock sample, and the coordinator no longer shows a reconnected
  device as already synced.
- **The MuseScore helper now recovers like the other adapters.** It catches up on Play/Stop missed
  while disconnected (a Stop during a Wi-Fi blip used to leave MuseScore playing), detects a dead
  connection within 6 s instead of waiting for TCP to give up, and rebuilds its clock estimate on
  every reconnect.
- **A late MuseScore Bridge reply could stop the song it just started.** When the plugin had taken
  a command but answered after `--bridge-fallback-ms`, the helper also sent the keyboard Space
  toggle, undoing the plugin's start. A command the attached plugin claimed now never falls back to
  keys.
- **A Songsterr tab in the background started up to a second late.** The final wait before the
  downbeat no longer depends on timers Chrome throttles in hidden tabs.

- **The plugin launch after a song change failed whenever MuseScore showed a dialog.** Every new
  MuseScore opens with an update notice and a welcome tour, both modal, so the old `Alt+P`, `Down`,
  `Enter` launch typed into the dialog instead of the Plug-Ins menu. The launch now closes those
  dialogs first and uses a shortcut instead of the menu's order. It also no longer types blind: it
  sends keys only once MuseScore is verifiably the foreground window, so a launch that Windows keeps
  in the background can no longer land its keystrokes in whatever app is in front.
- **The plugin reconnects on its own.** MuseScore's plugin socket reports no disconnects, so a
  restarted helper used to leave the plugin talking to nobody until it was started again. The
  helper now pings once a second and the plugin reconnects when the pings stop.
- **MuseScore really starts, on the beat.** Three bugs found by testing end to end through the Helix
  Cue launcher against a real MuseScore 4.7.2:
  - The plugin's `play-from-selection` silently did nothing for a score MuseScore had opened at
    launch, and on repeat plays. The plugin now moves the playback position itself and sends a plain
    `play`.
  - Its QML Timer, which runs on Qt Quick's animation clock, fired a Play 866 ms early. Downbeats
    are now timed by the wall clock: measured 0–1 ms from the scheduled start.
  - A Stop sometimes went out as keystrokes because the plugin's claim lost a race. The helper now
    waits up to 300 ms for the claim.

  The plugin also checks that MuseScore's playback position actually moves after a Play, and
  reports a failure if it doesn't. A song counts as open and ready only once MuseScore has loaded
  its sounds.
- **Only one plugin copy takes commands.** Running the plugin twice no longer makes both copies
  start playback; the helper retires every copy but the first.
- **A status check no longer disables the keyboard count-in.** Reading the bridge's `GET /status`
  or `GET /catalog` counted as "a bridge is attached", which set the required lead time to 0 ms
  even though nothing could take the command.

### Added

- **MuseScore's Windows bridge can claim the full live-control hotkey set globally.** Arm, Play,
  Stop, Next, Previous, and Open now work while MuseScore has focus; auto-load and auto-start are
  available as opt-in global shortcuts. All captured actions are still relayed to the host, so the
  bridge gains no transport or setlist authority and host-only safety behavior is unchanged.

### Fixed

- **The MuseScore Helix Bridge now starts with global hotkeys enabled.** The hotkey flag table is
  initialized before startup argument parsing, avoiding the `GLOBAL_HOTKEY_FLAGS` temporal-dead-zone
  `ReferenceError` that previously aborted the helper immediately.
- **Global hotkeys no longer fail on harmless clock-sync jitter.** Adapter timestamps up to 250 ms
  ahead of the coordinator are normalized to its current time; materially future and stale inputs
  are still rejected.

## 1.6.3 - 2026-08-10

### Fixed

- **The extension kept scanning the network after it had been disconnected.** Discovery's last
  resort is a sweep of the documented rehearsal subnets — eleven of them, hosts `.1`–`.254`, about
  2800 probes. Most of those addresses are on networks the machine is not attached to, so the
  connection attempts leave through the default gateway and sit in the router's NAT table until
  they expire, which a home router feels. That sweep was running far more often than anyone asked
  for: every automatic reconnect re-ran discovery, and the storage restore at the top of the
  service worker did too — and Chrome evicts and revives that worker constantly, once a minute from
  the reconnect alarm alone. With the coordinator switched off, a browser nobody was touching put a
  full LAN sweep on the network every minute, indefinitely.

  The sweep is now reserved for a **Connect the user just pressed**. Automatic reconnects and
  service-worker restarts probe only hosts that have already served a room, and skip the scan
  entirely when there are none — so a coordinator that stays down costs a few probes per retry
  instead of thousands. Pressing Connect still runs the full search, including the slow
  weak-signal second pass. Scan concurrency also drops from 150 to 48 in-flight probes, since each
  probe to a dead host is a half-open connection the router has to hold state for.

  Disconnect already meant disconnected — it clears the alarm, the retry timer, and the socket, and
  nothing reconnects until you press Connect. What was missing is that *being offline* is no longer
  a reason to search the whole network on repeat.

## 1.6.2 - 2026-08-05

### Fixed

- **Playback stopped by itself, for the whole band, mid-song.** The coordinator used to turn a
  vanished transport leader into a room-wide Stop: whoever pressed Play owned the run, and if that
  client's socket dropped — a Wi-Fi blip on the host laptop, a suspended browser tab, or just 12 s
  of silence caught by the liveness sweep — every device was sent a real Stop command and the band
  cut out with nobody having touched the button. It no longer exists. A client leaving the room is
  now only a client leaving the room; the run keeps going, and a host that comes back can still
  stop it, whichever client id the run was started under. `leader-disconnect` stays in the protocol
  as a reason no coordinator emits, so clients talking to an older coordinator still understand it.

  The other way a song could end early was its own length. The duration-based end (which never
  commanded a Stop, but did end the run — and with auto-advance on, loaded the next song over the
  top of it) trusted a number that is an estimate: adapter-reported, tempo-scaled, or typed in by
  hand. It now yields to observation — while any adapter still reports that it is playing, the room
  looks again in 2 s instead of declaring the song over. The end of a song is still detected, from
  the players actually stopping.

- **A bridged MuseScore ignored the song's start measure.** With BandCue Bridge attached, the
  plugin claims the play command and the keyboard path — the one that knows how to drive MuseScore's
  Find / Go to — is deliberately suppressed. The plugin had no idea start measures existed, so it
  did what it always did and played from the top while everyone else came in at measure 10. The
  command now carries the measure and `selectStartPoint()` walks the measure chain to it, rewinding
  the cursor to that measure's first segment and falling back across tracks when voice 1 of the top
  staff rests there. It reports the measure it actually reached, so a score too short for the song
  shows up as a host warning instead of being discovered by ear.

- **The bridge's measure jump no longer waits for Play.** The adapter tells an attached plugin the
  start measure as soon as it knows it and nothing is running — when the bridge connects, when the
  score opens, when the current song changes, when the host arms, and after a Stop — so the cursor
  is already parked on the right bar, visibly on screen, well before the count-in, and the downbeat
  only has to start playback. The bridge window shows where it is parked ("Ready at measure 10").
  A Play still re-selects, so a missed message costs nothing and a click in the score between
  arming and Play cannot move where the song starts.

## 1.6.1 - 2026-08-03

### Fixed

- **Songsterr playback worked only with a Songsterr Plus account.** Changing playback speed is a
  Plus feature, and the extension refused every Play until a tempo was "applied" — so on a free
  account the room could not start a single song, not even at the default 100%. Two things were
  wrong. The current speed was read from the speed button's *tooltip*, which describes the range
  Songsterr supports ("Tempo ändern … für 15%–175%"), so a tab playing at 100% looked like 15% and
  BandCue tried to change it; on a free account that click opens the Plus upsell rather than a
  speed panel, and the failed tempo then blocked the transport. The speed is now read from the
  button's own text (and the panel's slider when it is open), and a song at the default 100% no
  longer needs a control that a free account does not have. Any other tempo is still refused, now
  naming Plus as the reason, so nothing quietly plays at the wrong speed.

  Verified live against a real Songsterr tab with no account: a room of eight starts (three from
  the top, five at a later measure) all played, and a song asking for 80% was still refused with
  *"Songsterr (Windows) has not applied 80% tempo: … changing speed needs Songsterr Plus (the
  player shows 100%)."*

## 1.6.0 - 2026-08-03

### Added

- **Start a song at a later measure.** A setlist song can carry a **Start at measure**, and Play
  then starts the whole room there instead of at the top — rehearse the second chorus without
  sitting through the intro. The measure travels with the song on the play command every adapter
  already receives, and each one resolves it in its own player:
  - **MuseScore**: `Ctrl+F`, the measure number, `Enter` (its own Find / Go to), sent as prefix
    keys during the count-in, then `play-from-selection` so the jump is what actually plays.
    Configurable with `--goto-measure-key`. Typing into the Find box uses a shorter gap than a
    transport key does — at the full command gap the extra keys overran the dispatch lead and the
    Play key fired ~90 ms late. Unlike every other command it is *typed*, not posted into
    MuseScore's message queue: posted, the digits land in the score view as note durations and
    edit the score (observed on MuseScore 4 — added beams and a system break). Typing needs the
    foreground, so when Windows refuses to bring MuseScore forward the song starts from the top
    instead and reports measure 1 rather than leaving that device silent.
  - **Songsterr in the browser**: clicks the bar under Songsterr's own measure number, then reads
    Songsterr's play cursor back to confirm it landed there. Songsterr sometimes draws repeated or
    empty measures compressed, and such a measure has no position of its own to start from — the
    tab then starts where Songsterr put the cursor (or at the top when the measure isn't drawn at
    all) and reports it, rather than clicking on until the cursor "looks right", which measurably
    bought a start a whole measure late.
  - **Songsterr on Android**: seeks the media session to the measure's position in time, which
    needs the song's BPM and beats per measure and a session that allows seeking (and is stretched
    by the song's tempo percentage, the same way its effective duration is). Where that is missing
    it plays from the top and says so.

  Timing is untouched: every adapter does the seek inside the count-in, never on the downbeat, and
  the extra work is paid for with an earlier hand-off rather than a longer count-in for everyone.
  Measured end to end against a live coordinator: with the real extension on a real Songsterr tab,
  starts with a measure jump landed within 0–2 ms of the scheduled downbeat (mean 0.4 ms over five
  jumps), and with the real MuseScore helper driving MuseScore 4, five jumps landed within 0–2 ms —
  in both cases the same as starts from the top in the same session. MuseScore's own position
  readout confirmed the jumps: measure 8 began playing at 0:00:14, measure 20 at 0:00:38, at
  120 BPM in 4/4.

  Adapters report the measure they really started from, and the host warns by device name when one
  of them differs from what the song asked for — so "one phone is playing the intro" is something
  you read rather than something you hear.

## 1.5.4 - 2026-08-02

### Fixed

- BandCue Bridge now minimizes its own MuseScore plugin window after startup.
  The dialog stays resident and connected but no longer covers the score or
  other rehearsal windows, including after automatic song-change handoffs.

## 1.5.3 - 2026-08-02

### Fixed

- Recovery after an unpacked Songsterr extension reload now reloads the tab and
  retries once. It no longer executes the content script twice in one document,
  which caused `Identifier 'lastControlDetail' has already been declared` and
  left the adapter unable to control tempo or transport.
- MuseScore song changes now start BandCue Bridge automatically in the newly
  opened MuseScore process. MuseScore 4 creates a new process even when its QML
  `readScore(path)` API is used, so keeping the old plugin alive only kept it
  attached to the old score; the helper now performs the process handoff for the
  user instead. Existing bridge dialogs retire before the switch, preventing an
  unsaved old score window from continuing to receive transport commands.

## 1.5.2 - 2026-08-02

### Fixed

- The Songsterr extension now injects and retries automatically when an
  already-open tab has no content script after an unpacked-extension reload.

## 1.5.1 - 2026-08-02

### Fixed

- The Songsterr browser extension now waits for the lazy-loaded speed panel and
  drives Songsterr's custom desktop slider or compact fine-tuning buttons instead
  of looking only for a native range input.
- The MuseScore plugin no longer treats `open-song` as Stop and falsely reports
  `open-song fired`; it delegates opening to the Windows helper's local score
  catalog.

## 1.5.0 - 2026-08-02

### Added

- Per-song playback tempo from 15% to 175%, shared by the Songsterr browser
  extension, the MuseScore desktop bridge, and the Songsterr Android adapter.
- Tempo editing in the setlist UI and preservation through JSON import/export.
- Tempo readiness reporting and Play blocking when an applicable adapter cannot
  confirm the requested non-default tempo.
- Tempo-aware automatic song duration while keeping stored durations normalized
  to 100% speed.

## 1.4.4 - 2026-08-02

### Fixed

- **A Songsterr device's Stop was holding the whole band's downbeat.** Found while verifying the
  iPad audio fix against a real device: after a few songs the iPad was asking the room for a
  2500 ms count-in — the hard cap — and the coordinator raises the floor under *every* Play to
  match (`scheduleDelayForClients`), so one device that stops perfectly well was delaying everyone
  by two and a half seconds.

  The cause is that a Stop is scheduled for *now* (`scheduledServerTime: now`), so it always
  reports reaching its deadline with no lead left — the IPC hop alone guarantees it. That fed the
  self-correcting dispatch lead, which only ever grows, so every Stop ratcheted it upwards until it
  pegged. Only a Play adjusts the lead now: a Stop has no downbeat to hit and nothing to prepare.

  Observed on the device: with the lead pegged at 2500 ms the first Play still landed 630 ms late,
  while the following three landed within 15 ms of the downbeat.

## 1.4.3 - 2026-08-02

### Fixed

- **Orion for iPadOS tells extensions it is Chrome**, and BandCue believed it. The gesture-gated
  audio handling identified WebKit the classic way — `AppleWebKit` present, `Chrome` absent — which
  is precisely backwards for the one browser the feature exists for: Orion hosts *Chrome*
  extensions, so the user agent an extension sees on an iPad claims Chrome. Together with the
  `AudioContext` requirement removed in 1.4.2, that is the second reason nothing ever ran on a real
  iPad. Verified against the device: the extension reported the untouched `Songsterr content script
  ready` and never a word about audio, through three releases.

  The device is now identified by what it *is* rather than what its browser claims to be: an Apple
  platform token plus a touch screen. A desktop OS token (Windows/Android/CrOS/Linux) still stays
  out — those devices have their own adapters and do not gate audio this way.
- The reason a device skips the handling is now reported unconditionally, with the user agent that
  decided it (`gesture-gated audio handling off (apple=0 touch=1 …) ua="…"`). Every wrong guess
  about this device was made from somewhere other than the content script's own world; now it says
  so itself.
- The room was told the count-in had been extended to `556.5126953125 ms`. The self-adjusting lead
  is derived from a fractional clock offset and is now rounded.

## 1.4.2 - 2026-08-02

### Fixed

- **The iPad audio handling had never actually run on an iPad.** Measured against a real device
  (Orion on iPadOS): the extension decided whether a device gates audio behind a user gesture by
  asking, among other things, whether it could construct an `AudioContext` — and Orion's
  *content-script sandbox* presents no such constructor, even though the page it is injected into
  gates audio exactly as assumed. One missing constructor in the wrong world therefore switched off
  the entire feature: no "tap to enable" banner, no arming, and — since 1.4.1 — no priming either,
  on the one platform all of it exists for. It has been inert since it shipped in 1.3.2, which is
  why a member still had to press Play and Stop by hand after every load.

  The gesture-gated decision is now made from the browser alone (WebKit + touch), and the two
  halves are independent: priming Songsterr's own engine is pure DOM and runs everywhere the
  decision holds, while the arming of BandCue's own context switches itself off where no
  `AudioContext` exists. A device in that state reports **"priming only; no Web Audio in this
  context"** and is no longer counted as un-armed forever — an arm that can never be observed must
  not permanently mark a working device as dead.
- A device that skips the gesture-gated handling now says so on its first status when it is a
  WebKit-family browser (`gesture-gated audio handling is off here (touchPoints=…,
  audioContext=…)`). "The feature never ran" and "the feature ran and found nothing to do" used to
  look identical from the host, which is what hid the bug above through two releases.

## 1.4.1 - 2026-08-02

### Fixed

- Songsterr on iPad/iPhone (Orion) stayed silent unless a member pressed Play and Stop by hand
  after every load. 1.3.2 unlocked the extension's *own* AudioContext from a real touch, which is
  necessary but not sufficient: WebKit carries the "must start from a user gesture" restriction on
  each AudioContext, and Songsterr's is a different object from ours. Unlocking ours only proved a
  touch had happened — nothing had reached the engine that actually renders the Synth source, so
  the device could report itself armed and still play nothing. Pressing Play by hand worked because
  that gesture *did* reach Songsterr's engine, which is why the ritual had to be repeated per load
  rather than once per session.

  The extension now performs that ritual itself. On the touch that arms the device it also starts
  Songsterr through the player's own transport and stops it again 140 ms later, synchronously
  inside the gesture — the start runs while the document's user activation is still live, which is
  what lets Songsterr's context begin — then sends the score back to the top. Afterwards our
  synthetic clicks drive a running engine. It costs a blip of sound rather than a silent set.

  The same cycle re-runs by itself ~700 ms after each in-page song switch, so a member who tapped
  once at the start of the night does not have to tap again for every song BandCue loads for them.

  Priming never goes near the downbeat: it is refused while a transport command is pending or a
  BandCue play is running, it is cancelled the instant a command arrives (leaving playback
  stopped), a switch made inside a count-in is told not to prime at all, and a tap on Songsterr's
  own transport is left alone rather than clicked over. Playback that ends by itself — which is
  never followed by a Stop command — is noticed on the status tick, so priming does not stay
  blocked after the first song.
- A play that WebKit swallowed silently used to be reported as a clean start: the click lands and
  Songsterr's button flips to Pause whether or not any sound follows. The device now looks at
  whether the player's position actually moved a second into the song, and when it did not, tells
  the host **"the player never moved (silent start)"** and puts the "tap once" banner back instead
  of leaving the member to discover it by ear. Devices that expose no position are left alone
  rather than guessed at.
- An armed iPad could go quiet again after sitting through a song, because iPadOS reclaims an
  *idle* audio session when the tab is backgrounded or the screen locks. The arming context now
  holds one silent looping source (through a gain of zero) for as long as the page lives, so the
  session is not idle to begin with.
- A Songsterr transport command that threw left the content script believing a command was still
  pending, which blocked audio priming for the rest of the session and closed the reply channel
  with no reason attached. The failure is now reported to the host like any other.

### Changed

- The host now distinguishes the two halves of the iPad audio state: *not armed* (no touch yet),
  *engine is not started* (touched, but Songsterr's own audio has not run), and armed **and**
  primed. Previously both dead states read the same, and the second was invisible.

## 1.4.0 - 2026-07-30

### Changed

- Setlist mode is gone as a mode. It was a third place to start and stop playback — turning the
  toggle on loaded, armed and played the current song, turning it off stopped the room, and a
  manual Stop silently switched it back off — so it never sat still next to the Arm/Play/Stop the
  host actually uses. Its behaviour is now two switches inside the host's transport panel, both
  simply on or off and remembered across reloads:
  - **Auto-load next song** (`Ctrl+Alt+R`): when a song ends by itself, make the next entry
    current and ask every adapter to load it.
  - **Auto-start it** (`Ctrl+Alt+T`): once that song has loaded, arm and play it too. Off, the
    next song sits loaded and waiting for the host's Play — which is the split the old single
    toggle could not express. Only meaningful for auto-loaded songs, so it greys out with
    auto-load off.

  Play and Stop keep their plain meaning: nothing is auto-started unless a song ended on its own,
  a manual Stop never advances the list, and Stop pressed while the next song is still loading
  calls off its auto-start.

### Changed

- **The Windows MuseScore adapter no longer needs MuseScore in the foreground.** Keystrokes are
  posted straight into its window's message queue (`WM_KEYDOWN`/`WM_KEYUP`) instead of typed into
  whatever window has the keyboard focus. `SendKeys` had made a foreground MuseScore a hard
  requirement, and that requirement could not be met: Windows only permits a foreground change when
  the caller is already the foreground process, was started by it, or received the last input event,
  and an adapter launched from an unfocused console meets none of them — the activation is simply
  refused, silently. It failed exactly when it mattered, too, since on a Helix rig the host page
  needs that same focus to receive the cue. Verified against a real MuseScore 4 window while another
  application held the focus. Keys whose SendKeys spelling cannot be expressed as a single
  keystroke keep the old path, per sequence rather than per key. The lead the adapter asks of the
  room is now **550 ms**, and the Play key landed 1–21 ms off the downbeat.

### Added

- **A MuseScore Studio plugin** (`extension/musescore/bandcue.qml`) that runs BandCue's play/stop
  from inside MuseScore, and with it the only reliable way to start a song from bar 1. Keystrokes
  cannot do it, and that is MuseScore's own doing rather than a delivery problem: `Ctrl+Home`
  (`first-element`) moves the cursor and the view but not the playback position, `rewind` does
  nothing while playback is stopped and ships unbound anyway, and `play-from-selection` starts at
  the cursor — which `Ctrl+Home` leaves on the score's first *element*, usually a title frame
  rather than a note. So a reset looked like it almost worked: the score scrolled back to the top
  while playback carried on from wherever it was last clicked. Inside a plugin the cursor API can
  select the first real chord or rest (`cursor.rewind(0)` → `selection.select(cursor.element)`),
  which is exactly what keystrokes could not express.

  The plugin reaches the adapter's `--bridge-port` over a WebSocket on the same port as the HTTP
  API, because MuseScore's plugin sandbox has no HTTP client but does expose
  `api.websocket.open(port, callback)`. Commands are pushed rather than polled, so no poll interval
  sits between the count-in and the downbeat, and `claim`/`result`/`status` route through the same
  handlers as the HTTP endpoints so the two transports cannot drift apart. While the plugin is
  attached the adapter asks the room for **no extra count-in at all** (`requiredLeadMs: 0`): there
  is no window to foreground and no shell to launch. If it claims a command and then reports
  nothing within `--bridge-fallback-ms`, keyboard control still runs.
- **`--cue-hotkey` on the Windows MuseScore adapter**, which claims the cue combination (e.g.
  `ctrl+alt+p`) system-wide and turns it into a Play request stamped with the instant Windows
  generated the input. It exists to resolve a standoff that had no solution inside BandCue: the
  host page can only see a pedal's keystroke while the browser holds the keyboard focus, and
  MuseScore can only be driven by keystrokes while *it* holds the focus. On a machine doing both —
  the normal Helix setup — one of them always lost, and a background adapter is usually refused
  the foreground outright, so every Play fell back to the slow path and landed several hundred
  milliseconds late. With the cue claimed system-wide, MuseScore keeps the foreground all night,
  activation becomes a no-op, and the host page can live on a phone. Use it on one machine per
  room; the room must still be armed. Also exposed as `-CueHotkey` on the adapter launcher and
  `BANDCUE_CUE_HOTKEY`, and as a double-clickable
  **`BandCue MuseScore Bridge - Helix Cue.cmd`** for the machine the pedal is plugged into.

  A captured cue is sent as a new `externalCue` message, **not** as a play request: the coordinator
  relays it to the host, which then makes its own ordinary Play. Who may start playback is a room
  policy — in host-only mode nobody but the host may — and owning a hotkey must not promote an
  adapter into an authority it did not have. So the pedal behaves exactly like the host pressing
  its own Play hotkey, host-only keeps meaning what it says, and a cue with a stamp in the future,
  older than 3 s, or with no host connected is refused with a reason.

### Fixed

- The MuseScore adapter could report that it needed only a few hundred milliseconds of count-in
  while every command was in fact falling back to the slow shell-per-command path, which needs
  seconds. The room sized its count-in for the fast path, the fallback could not make it, and
  starts landed late with nothing in the logs to say why. A fallback now says so on the console
  and immediately reports the lead time it really needs.
- A Helix-synced room started about a beat behind the backing track, and no count-in or offset
  setting would move it. The Windows MuseScore adapter did all of its work *inside* the count-in —
  launch `powershell.exe`, load the SendKeys/AppActivate assemblies, scan every process, foreground
  the window, send the reset key — which measured ~2.3 s on a real machine. It asked the room for
  that much lead time, the coordinator raised the floor under every start to match, and since one
  4/4 measure at 128 BPM is only 1875 ms, every Helix start was held ~1.1 s past the Helix's
  downbeat. Because the floor swallowed the whole count-in, the global Helix offset and the
  count-in measures had no effect at all — the symptom that made this look like a scheduling bug
  rather than a slow adapter. (Before the adapter had grown its lead, the room *was* scheduled on
  the downbeat and MuseScore simply fired 1162 ms late instead; the lateness moved, it never left.)

  The adapter now keeps one PowerShell resident for the session and moves everything it can off
  the count-in:
  - the shell launch and assembly load (~1.8 s together) happen once, at adapter startup;
  - the MuseScore window is looked up when the room **arms**, without touching the foreground —
    the cue is a keystroke, so taking focus early would send it into MuseScore instead of the
    host page and no Play would ever be requested;
  - the count-in only has to cover taking the window and sending the reset.

  Measured on a real window: startup 1.0 s (once), arm-time lookup ~16 ms, and setup using
  248–294 ms of its lead with the Play key landing on the downbeat. The lead the adapter asks of
  the room drops from 2298 ms to 600 ms, so a single count-in measure now clears the floor and the
  Helix offset does what it says again. A trigger that dies, times out, or cannot take the window
  falls back to the old shell-per-command path, and the room hears the higher lead requirement
  immediately.
- Helix-triggered starts landed a Wi-Fi hop late, every time. The Helix's count-in was timed from
  the moment its Play request reached the coordinator, so everything the cue spent on its way there
  — input handling on the host page, the browser's event loop, the LAN hop, the coordinator's own
  queue — was added on top of the configured count-in instead of counted as part of it. The room
  stayed perfectly in sync with itself and consistently behind the backing track, and the variance
  of that path came through as start-to-start wobble against the Helix. The host page now stamps
  the cue keystroke in room time (from the browser's own event timestamp, so a busy page cannot
  shift it) and the coordinator schedules the downbeat one count-in after *that*, ignoring stamps
  that are missing, in the future, or more than 3 s old. Measured against a live coordinator: a cue
  152 ms in transit now lands the downbeat 2000 ms after the Helix beat at 120 BPM, where it
  previously landed at 2151 ms.
- A Helix start could be pushed off the downbeat by the room's *default* count-in rather than by
  any real device need. The floor a Helix start had to clear started at the 1500 ms default —
  a comfort setting for button presses, where nothing external is waiting. It is now only what the
  connected devices actually report needing, so a short count-in is honoured whenever the room can
  in fact make it (e.g. a single 1200 ms measure at 200 BPM in a Songsterr-only room now starts on
  the beat instead of 300 ms late).
- The host's Helix panel now says up front whether the current song's count-in covers what this
  room needs, and how many count-in measures it would take if not, instead of only reporting the
  shortfall after a start had already landed late. The post-start line now also shows the cue's
  travel time and whether the start landed on the Helix downbeat.
- MuseScore only sometimes jumped back to the start of the score before playing. The reset key
  (Ctrl+Home) was read back out of the bridge command queue, but `queueBridgeCommand` drops the
  command entirely when no bridge server is listening — which is every session started with
  `Start-BandCueMuseScoreAdapter.ps1` / *BandCue MuseScore Bridge - Connect.cmd*, since that
  launcher passes no `--bridge-port`. The reset therefore resolved to `false` and only Esc was
  sent, so playback resumed from MuseScore's own start position: correct whenever that already was
  bar 1, wrong as soon as playback had last been started anywhere else. The requested reset now
  travels with the scheduled command instead of via the bridge queue.

## 1.3.5 - 2026-07-29

### Fixed

- Songsterr is now identified by its song id rather than its URL slug. Songsterr canonicalizes the
  address after loading — it rewrites the *whole* slug from the id (a request for
  `.../metallica-nothing-else-matters-tab-s437` lands on
  `.../limp-bizkit-rollin-air-raid-vehicle-tab-s437`) and appends a per-track `t<n>`. The setlist's
  stored URL therefore almost never matches the player's own address literally, so BandCue decided
  the member was on the wrong song and re-routed the player — re-rendering the whole score just as
  playback should have started, which reads as a reload and leaves the song dead. The `-s<id>` is
  the only stable part of a Songsterr address, and is what both sides now compare.
- The content script now echoes the request id on its in-page navigation answer. 1.3.4 changed the
  background to match answers by request id but did not update the sender, so every answer on that
  channel was dropped and each switch fell back to a full reload after the timeout. The background
  test fakes the content script and so could not see it; a content-script test now covers the seam.

## 1.3.4 - 2026-07-29

### Fixed

- A Songsterr tab already showing the right song could still be reloaded on the downbeat, which
  reset the song and left playback dead — on iPad it also discarded the armed audio. Two callers
  open a song at once (the host's `openSongCommand`, and the eager pre-open at the start of the
  count-in), and the in-page switch introduced in 1.3.2 tracked its pending answer per *tab*. The
  second caller overwrote the first's resolver, so one call could never complete and the other was
  answered by the first's timeout with a spurious "the router refused" — which triggered exactly
  the full reload the switch exists to avoid.

  Pending switches are now tracked per request, and concurrent opens of the same song share one
  operation instead of racing two switches down the same tab.

## 1.3.3 - 2026-07-29

### Fixed

- The in-page song switch added in 1.3.2 no longer silently falls back to reloading the tab on
  iPad. The content script's answer was only carried on the `sendMessage` reply channel, and
  Safari-derived browsers — Orion on iPadOS, the one platform the whole path exists for — do not
  reliably hold that channel open for the second or so Songsterr's router takes. A lost answer
  looks exactly like a refusal, so every switch fell back to the full reload it was meant to
  avoid. The answer is now also sent over the `runtime.sendMessage` channel that status reports
  already use successfully from those devices, and whichever arrives first wins.

### Changed

- The host now says *how* a song was reached: `switched in place, no reload`, `reloaded the tab —
  the in-page switch was not confirmed`, `tab was already on the song`, or `opened a new tab`.
  A member who sees their tab reload can tell whether the in-page switch was tried and refused or
  never attempted, instead of the host reporting only that the song opened.

**Note on 1.3.2:** its published extension zip was replaced in place about 35 minutes after
release, and the two builds share a filename and version. If Songsterr still reloads on every song
change, an install taken from the earlier zip is the likely cause — this release carries a distinct
version number so the installed build can be identified.

## 1.3.2 - 2026-07-29

### Changed

- Switching songs no longer reloads the Songsterr tab. Songsterr is a single-page app, so the
  extension now asks its router for the next song inside the same document instead of navigating
  the tab. This is the other half of the iPad fix below: arming the audio is worth little on its
  own, because every song change would tear the document down and throw the unlocked session away
  again, leaving the member to tap the screen before each song. The arm now survives a song change.

  The result is verified before it is trusted — the switch counts as successful only once the
  player has actually loaded the new song — and anything else falls back to the full tab
  navigation used before, so a change to Songsterr's router can only cost the optimization, not
  correctness. An in-page switch is also faster than a page load, so the tab is ready for the
  downbeat sooner.

### Fixed

- A Songsterr tab that is already in front is no longer re-activated when a song is selected.
  iPadOS purges background tabs under memory pressure and reloads them when they are activated,
  which could undo the in-page switch above.

- Songsterr on iPad/iPhone (Orion) no longer goes silent after switching songs. WebKit only lets
  Web Audio start from inside a *trusted* user gesture and re-imposes that rule on every new
  document, so once BandCue navigated the tab to the next song, the synthetic click still reached
  Songsterr — the button flipped to Pause — while its audio context stayed suspended: no sound, and
  the play cursor never moved. The extension now rides along on any real touch on the Songsterr
  page to unlock the document's audio session, shows a "Tap to enable BandCue audio" banner while
  that touch is still missing, and reports the unarmed state to the host so a dark iPad is visible
  before the count-in instead of after. Chromium and desktop Safari are unaffected — they grant a
  page sticky activation after one interaction, so none of this runs there.

  Arming happens on the player's tap and never on the downbeat: the scheduled transport path is
  unchanged, and the control action still reads only a boolean, so start timing is untouched.

## 1.3.1 - 2026-07-29

### Changed

- Songsterr devices can now be told apart in the room. Each member can name their device in the
  extension popup; left empty, the name is derived from their instrument and platform
  (`Bass Songsterr (Windows)`, or `Songsterr (Windows)` on Auto) instead of every device reporting
  the identical `"Songsterr tab"`. Chrome gives an extension no way to read the computer's own
  name — the only API that does is ChromeOS-and-policy-only, and no permission unlocks it
  elsewhere — so the name is the member's to set, as it already was in the Android app and the
  MuseScore adapter.

### Fixed

- Per-device timing calibration now applies to the device it was set for. The host keys saved
  manual offsets by device name, so while every extension reported `"Songsterr tab"` they shared a
  single entry and one member's offset was pushed to every Songsterr device in the room.
- A joining Songsterr device no longer adopts another member's clock estimate. The coordinator
  caches a recently-seen clock per `role + name + apps` to survive reconnects; identical names made
  every Songsterr device share one cache entry, including its manual offset.

**Upgrading:** saved calibrations are keyed by device name, so offsets stored under the old shared
`"Songsterr tab"` name stop matching once devices are renamed and need setting once more. They were
being cross-applied to every Songsterr device before this release, so this is a reset rather than a
loss.

## 1.3.0 - 2026-07-29

Start-timing release. Every adapter now does its setup during the count-in and only
triggers playback on the downbeat, and the host gains room-wide Helix controls.

### Changed

- Songsterr starts are now noticeably tighter between devices. The extension used to
  resolve *which* control to press only after the scheduled instant had already passed:
  two document-wide button scans, each forcing a layout, measured at ~5 ms apiece on a
  real Songsterr page and scaling with DOM size and CPU — a per-device head start that
  clock sync cannot compensate for. Forcing the Synth source, resetting to the song
  start, and picking the control now all happen during the count-in, so the downbeat is
  a single click. The final wait also aims early by a measured, capped estimate of how
  long that click takes, so playback *starts* on the beat instead of just being asked to.
- The Songsterr extension now finds the player's transport button on non-English
  Songsterr UIs. It previously matched English labels only ("Play" / "Resume"), so on a
  German player ("Abspielen") it matched nothing and silently fell back to a blind
  Space-key toggle after paying for both scans. The button is now also matched by its
  language-independent CSS-module class, and only used when toggling actually moves
  playback the way the command intends.
- The Songsterr extension reports how far its start landed from the scheduled downbeat,
  grows its own dispatch lead when a command runs out of count-in (reporting it as
  `requiredLeadMs` so the room's count-in grows to match), and warns when a command fired
  from a background tab — Chrome clamps timers in hidden tabs to ≥ 1 s, which no in-page
  scheduling can undo. Keep the Songsterr tab visible while playing.
- A MuseScore adapter no longer stretches the count-in for songs that don't use MuseScore. Its
  setup lead is only added when the current song actually has a MuseScore source, so a
  Songsterr-only or Helix-only song keeps its short count-in.
- Helix Stadium starts now use the configured number of complete count-in measures and support
  room-wide and per-song timing shifts up to ±60 seconds. If a negative offset leaves too little
  device-prep lead time, BandCue holds the start to exactly the lead time needed instead of
  rolling it forward a whole extra measure -- the Helix cue fires once and keeps its own timeline
  regardless of BandCue, so an extra measure of BandCue-side delay would desync it from a Helix
  count-in that cannot be made any longer. A host status line reports whether the last
  Helix-triggered Play was honored as requested or held back (and by how much) to meet that floor.
- The host now has a persistent global Helix master switch and room-wide offset control, while
  keeping per-song timing trims for exceptional songs.
- Fixed a race where the room could auto-stop playback seconds after Play if one adapter (e.g.
  Songsterr) started and briefly re-reported "stopped" before a slower adapter (e.g. MuseScore,
  mid multi-step Windows automation) had reported "playing" for the first time -- the slower
  adapter's still-stale "stopped" status from before Play was mistaken for "already finished".
  Auto-stop now requires every ready, transport-capable adapter to have actually started this run
  before treating it as finished.
- MuseScore keyboard playback now activates the window and performs stop/reset during the
  count-in, then sends the final Play key at the scheduled instant. Unclaimed bridge commands no
  longer incur the 900 ms post-downbeat fallback wait, stale bridge activity expires, and the
  adapter reports its measured key-fire deviation in the host timing view.

## 1.2.2 - 2026-07-16

Reliability and project-quality release; no new user-facing features. The
Android app is unchanged apart from the version bump.

### Changed

- Coordinator: Ctrl+C / SIGTERM now shuts down gracefully — every connected device
  receives a WebSocket close frame ("Coordinator shutting down") immediately instead
  of discovering the dead server via its heartbeat timeout.
- Coordinator: an unexpected error while answering an HTTP request (e.g. QR
  rendering) now returns a 500 response instead of crashing the whole process
  mid-rehearsal.
- The web client and the entire Songsterr extension are now statically type-checked
  (`checkJs` via `tsconfig.web.json` and per-context configs in
  `extension/songsterr/`), wired into `npm run check`, `verify`, and CI. This fixed
  two latent type mismatches in the host setlist form (numeric Helix values assigned
  to text inputs).
- CI now also runs the Android JVM unit tests (Gradle 8.10.2, no emulator) and a
  Playwright browser smoke test that boots the real coordinator, drives the host
  page, joins a fake adapter, and schedules/stops a play (`npm run test:e2e`).

### Fixed

- The packaged Chrome extension zip no longer risks picking up development-only
  files; tests, type-check configs, and type declarations are excluded explicitly.

### Docs

- README: removed the dead placeholder demo link; the setlist Export/Import section
  now links to a documented example file (`examples/setlist.example.json`).
- A committed personal setlist export was removed from the repository and
  `bandcue-setlist-*.json` is now gitignored.

## 1.2.1 - 2026-07-04

### Fixed

- Songsterr extension: room joins are more tolerant of weak rehearsal Wi-Fi. Direct host, full URL, mDNS, and LAN-scan discovery now get a slower fallback pass, remembered room hosts are tried before broad scans, and reconnects keep trying the last known WebSocket endpoint when rediscovery is flaky.

## 1.2.0 - 2026-07-02

### Changed

- Browser devices now hit the downbeat, not shortly after it: the extension forwards transport commands to the Songsterr tab ~400 ms ahead of the scheduled start, runs the pre-play work (Synth source, reset-to-start) during the count-in, and waits out the final stretch inside the page so the play action itself lands on the beat. Multiple Songsterr tabs are dispatched in parallel.
- Coordinator restarts no longer kick everyone out of the room: the room token and code persist in a local `.bandcue-room.json` (delete it to rotate them; `BANDCUE_TOKEN`/`BANDCUE_ROOM_CODE` still override), so saved URLs and QR codes keep working and every client reconnects on its own.
- Devices that were briefly offline now catch up from room state: a play scheduled while they were disconnected still starts on the beat (when enough count-in remains), and a manual Stop they missed is applied on reconnect. Automatic end-of-song stops are deliberately not replayed.
- Clock offset estimates no longer start biased toward zero after a (re)connect; the first fresh sample is adopted as-is, removing a residual timing error of up to tens of milliseconds after Wi-Fi blips.
- Room time on the coordinator is now derived from a monotonic clock, so an OS/NTP clock step mid-rehearsal can no longer shift scheduled starts or auto-stop timers.
- The count-in now adapts to the room: a playing device on a slow or jittery connection extends the scheduled delay (up to 5 s) so its command still arrives and preps in time; companion displays never extend it.
- Each device now reports when its play/stop actually executed, in room time: the host device list shows "started ±N ms vs schedule" per device, and the coordinator logs one `[timing]` line per executed command — sync issues become diagnosable (and calibratable) instead of guesswork.
- Room-state broadcasts no longer carry MuseScore catalog entries (up to 500 titles/paths went to every phone on every update); only the counts and match status are shared. The server also pings every client every 4 s to catch dead connections faster, and warns when the machine's LAN address changes mid-session and the QR/URLs go stale.
- New automated sync-accuracy harness: a simulated rehearsal with jittery Wi-Fi, latency spikes, and badly skewed device clocks asserts that all devices start within 30 ms of each other — regressions to timing code now fail CI instead of surfacing at rehearsal.

### Fixed

- Songsterr extension: when the browser blocks autoplay because the tab was never interacted with, the host now sees "Browser blocked autoplay — click once inside the Songsterr tab" instead of a generic failure.
- Android: fragmented WebSocket messages are now reassembled instead of silently dropped (latent — the current server never fragments).
- Coordinator: a client spamming messages (over 80 per 2 s) is disconnected instead of consuming the room's CPU.
- Android: WebSocket frame writes are now synchronized, closing a race where a keepalive pong from the read thread could corrupt the stream and drop the connection mid-rehearsal.
- Android: the WebSocket handshake gets its own 5 s read timeout, so a peer that accepts TCP but never answers the upgrade can no longer stall reconnecting forever.
- Coordinator: static-file path guard could be bypassed into a sibling directory whose name shares the `web` prefix; the room token is now compared in constant time; room-state broadcasts are serialized once instead of once per client.

## 1.1.0 - 2026-07-01

### Changed

- Hardened connection stability against half-open sockets (Wi-Fi drops, laptop sleep, Android Doze, killed apps) that never send a TCP close:
  - The coordinator now runs a liveness sweep that evicts clients it hasn't heard from within ~12 s (every client sends clockSync at ~1 Hz), so ghost devices no longer linger in the room and a vanished transport leader still triggers the leader-disconnect Stop promptly. New sockets that never send `clientHello` are also closed after a timeout.
  - The web and Songsterr-extension clients add a heartbeat watchdog that forces a reconnect when the server goes silent, instead of talking to a dead socket until the browser eventually tears it down.
  - The Android client enables TCP keepalive and a read timeout so a half-open connection fails and reconnects instead of blocking forever.
  - All clients now reconnect with exponential backoff + jitter (instead of a fixed delay) and reuse the last resolved endpoint between retries, so a coordinator restart isn't hammered by a LAN-scan storm. The extension adds a `chrome.alarms` backstop so a reconnect still happens after the MV3 service worker is evicted.
  - Every client now clears its clock samples and offset on (re)connect, so timing re-converges cleanly from the warm-up burst instead of blending in stale samples from before a sleep/resume (when the device clock may have just stepped).
  - The coordinator enables TCP keepalive on WebSocket connections so the OS also helps detect peers that vanish without a TCP close.

## 1.0.4 - 2026-06-29

### Changed

- The Songsterr extension now forces the player's "Synth" playback source instead of "Original" (YouTube) on page load and before every synced play, so sync stays reliable on weak connections where the original video stalls or drifts.

## 1.0.3 - 2026-06-29

### Changed

- Improved automatic clock sync so device timing converges in ~2 s instead of ~10 s: a warm-up burst of rapid samples on connect, a lowest-RTT (NTP-style) offset estimator with a wider sample window, and EMA smoothing that still adopts real clock steps immediately. Adds a "syncing…" readiness badge and a pre-Play warning when an adapter's clock hasn't settled.
- Raised the manual offset cap to ±5000 ms to cover genuine output/Bluetooth latency.

## 1.0.2 - 2026-06-25

### Added

- Added Chrome Web Store privacy, listing, reviewer, and asset-generation materials for the Songsterr extension.
- Added generated Chrome Web Store screenshot and small promo tile assets.

### Changed

- Changed the Songsterr extension's broad local-network HTTP permission to an optional host permission requested when the user connects to a BandCue room.

## 1.0.1 - 2026-06-24

### Fixed

- Fixed the public-beta host launcher preflight so release bundles accept the packaged Songsterr extension zip instead of requiring unpacked extension source files.

## 1.0.0 - 2026-06-24

### Added

- Added BandCue public-beta branding with generated browser-extension and Android launcher icons.
- Added double-click Windows host launchers for the standard coordinator and MuseScore bridge mode.
- Added a v1.0 release packaging script that builds icons, packages the extension, collects the Android APK, writes checksums, and creates a public-beta zip.

### Changed

- Bumped the Node package, Songsterr extension, and Android adapter to version 1.0.0.
- Android now declares launcher and round launcher icons.
- Extension packaging now emits both stable and versioned zip filenames.

## 0.6.0 - 2026-06-24

### Added

- Added setlist mode so the host can auto-load, arm, play, and advance through the rehearsal list until the final song finishes.
- Added manual song duration entry and adapter-reported duration binding so setlist playback can stop and advance at the right time.
- Added per-member Songsterr instrument support, including host-entered bass/drum override URLs and member-side instrument selection in the extension.
- Added QR code scanning to the Songsterr extension popup for faster room joining from BandCue room URLs.
- Added Android protocol support for bass/drum Songsterr URLs and instrument-specific URL resolution.
- Added an example exported setlist for June 24, 2026.

### Changed

- Songsterr tabs now reuse/open each member's own instrument part from a single host Songsterr URL when possible.
- Automatic setlist stops now record why playback stopped, so the host only advances when a song ended automatically rather than after a manual stop.
- The MuseScore helper pins `dev:all` sessions to the local coordinator by default.
- Extension packaging now stages the whole extension tree, including vendor scanner files, while still excluding tests.
- Documentation now covers iPad/iPhone usage through Orion browser and the new setlist, Songsterr, Android, MuseScore, and protocol behavior.

### Fixed

- Fixed scanned full room URLs by verifying that they point to an active BandCue room before connecting.
- Fixed automatic setlist end handling when adapters report that playback naturally stopped.
