import { describe, expect, it, vi } from "vitest";
import type WebSocket from "ws";
import {
  EXTERNAL_HOTKEY_FUTURE_TOLERANCE_MS,
  MAX_SETLIST_SONGS,
  RoomController,
  type PersistedRoomState
} from "./room.js";
import type { AdapterStatus, SetlistSong, TransportState } from "../shared/protocol.js";

describe("RoomController", () => {
  it("lets a client host only over a host-token connection", () => {
    const room = new RoomController("ABC123", "http://room", "http://host", 1500);
    const messages: string[] = [];
    const follower = room.addClient(fakeSocket(messages), {
      type: "clientHello", deviceName: "Bandmate phone", role: "host", capabilities: []
    }, 1000, { canHost: false });

    expect(follower.role).toBe("companion");
    const sent = messages.map((raw) => JSON.parse(raw));
    expect(sent.find((message) => message.type === "serverHello")?.role).toBe("companion");
    expect(sent.some((message) => message.type === "error" && message.message.includes("cannot control"))).toBe(true);

    // And so it cannot touch the setlist or the transport.
    room.handleMessage(follower.id, { type: "setlistUpdate", songs: [{ id: "a", title: "A", sourceType: "other" }], updatedAt: 1010 }, 1010);
    room.handleMessage(follower.id, { type: "safetyUpdate", armed: true, updatedAt: 1020 }, 1020);
    expect(room.getState(1020).setlist.songs).toEqual([]);
    expect(room.getState(1020).safety.armed).toBe(false);

    const host = room.addClient(undefined, {
      type: "clientHello", deviceName: "Host", role: "host", capabilities: []
    }, 1030, { canHost: true });
    expect(host.role).toBe("host");
  });

  it("blocks non-100% play until every applicable adapter confirms tempo", () => {
    const room = new RoomController("ABC123", "http://room", "http://host", 1500);
    const hostMessages: string[] = [];
    const host = room.addClient(fakeSocket(hostMessages), {
      type: "clientHello", deviceName: "Host", role: "host", capabilities: []
    }, 1000);
    const adapter = room.addClient(undefined, {
      type: "clientHello", deviceName: "Guitar", role: "desktop-adapter",
      capabilities: [{ app: "songsterr", canPlay: true, canStop: true, canSetTempo: true }]
    }, 1000);
    room.handleMessage(host.id, { type: "currentSongUpdate", updatedAt: 1010, song: {
      id: "zombie", title: "Zombie", sourceType: "songsterr", source: "https://www.songsterr.com/a/wsa/x-s1", tempoPercent: 92
    } }, 1010);
    room.handleMessage(host.id, { type: "safetyUpdate", armed: true, updatedAt: 1020 }, 1020);
    room.handleMessage(host.id, { type: "transportRequest", action: "play", requestedAt: 1030 }, 1030);
    expect(room.getState(1030).transport.status).toBe("stopped");
    expect(hostMessages.some((raw) => JSON.parse(raw).type === "error" && JSON.parse(raw).message.includes("92%"))).toBe(true);

    room.handleMessage(adapter.id, {
      type: "adapterStatus", app: "songsterr", ready: true,
      tempo: { requestedPercent: 92, appliedPercent: 92, state: "applied" }
    }, 1040);
    room.handleMessage(host.id, { type: "transportRequest", action: "play", requestedAt: 1050 }, 1050);
    expect(room.getState(1050).transport.status).toBe("scheduled");
  });

  it("arms only while stopped, so a song cannot end with the room armed", () => {
    const room = new RoomController("ABC123", "http://room", "http://host", 1500);
    const hostMessages: string[] = [];
    const host = room.addClient(fakeSocket(hostMessages), {
      type: "clientHello", deviceName: "Host", role: "host", capabilities: []
    }, 1000);
    room.handleMessage(host.id, { type: "safetyUpdate", armed: true, updatedAt: 1010 }, 1010);
    room.handleMessage(host.id, { type: "transportRequest", action: "play", requestedAt: 1020 }, 1020);
    expect(room.getState(1020)).toMatchObject({ transport: { status: "scheduled" }, safety: { armed: false } });

    // A second host page's auto-start arrives a moment after the first one's.
    room.handleMessage(host.id, { type: "safetyUpdate", armed: true, controlMode: "leader-stop", updatedAt: 1030 }, 1030);
    expect(room.getState(1030).safety).toMatchObject({ armed: false, controlMode: "leader-stop" });
    expect(lastError(hostMessages)).toContain("only be armed while it is stopped");

    // Disarming is always allowed, and so is arming once the song is over.
    room.handleMessage(host.id, { type: "safetyUpdate", armed: false, updatedAt: 1040 }, 1040);
    room.handleMessage(host.id, { type: "transportRequest", action: "stop", requestedAt: 1050 }, 1050);
    room.handleMessage(host.id, { type: "safetyUpdate", armed: true, updatedAt: 1060 }, 1060);
    expect(room.getState(1060).safety.armed).toBe(true);
  });

  it("starts a host's arm-and-play in one step and leaves nothing armed when it is turned down", () => {
    const room = new RoomController("ABC123", "http://room", "http://host", 1500);
    const hostMessages: string[] = [];
    const host = room.addClient(fakeSocket(hostMessages), {
      type: "clientHello", deviceName: "Host", role: "host", capabilities: []
    }, 1000);
    const adapter = room.addClient(undefined, {
      type: "clientHello", deviceName: "Guitar", role: "desktop-adapter",
      capabilities: [{ app: "songsterr", canPlay: true, canStop: true, canSetTempo: true }]
    }, 1000);
    room.handleMessage(adapter.id, { type: "adapterStatus", app: "songsterr", ready: true }, 1005);
    room.handleMessage(host.id, { type: "safetyUpdate", controlMode: "everyone-can-stop", updatedAt: 1006 }, 1006);
    room.handleMessage(host.id, { type: "currentSongUpdate", updatedAt: 1010, song: {
      id: "zombie", title: "Zombie", sourceType: "songsterr", source: "https://www.songsterr.com/a/wsa/x-s1", tempoPercent: 92
    } }, 1010);

    // The adapter has not applied 92% yet: the auto-start is refused...
    room.handleMessage(host.id, { type: "transportRequest", action: "play", requestedAt: 1020, arm: true }, 1020);
    expect(lastError(hostMessages)).toContain("92%");
    // ...and the room is not left armed for the next stray Play.
    expect(room.getState(1020)).toMatchObject({ transport: { status: "stopped" }, safety: { armed: false } });

    // Only a host may arm that way.
    room.handleMessage(adapter.id, {
      type: "adapterStatus", app: "songsterr", ready: true,
      tempo: { requestedPercent: 92, appliedPercent: 92, state: "applied" }
    }, 1030);
    room.handleMessage(adapter.id, { type: "transportRequest", action: "play", requestedAt: 1040, arm: true }, 1040);
    expect(room.getState(1040).transport.status).toBe("stopped");

    room.handleMessage(host.id, { type: "transportRequest", action: "play", requestedAt: 1050, arm: true }, 1050);
    expect(room.getState(1050)).toMatchObject({ transport: { status: "scheduled" }, safety: { armed: false } });
  });

  it("sends a host's Stop to every device even when the room already says stopped", () => {
    const room = new RoomController("ABC123", "http://room", "http://host", 1500);
    const host = room.addClient(undefined, { type: "clientHello", deviceName: "Host", role: "host", capabilities: [] }, 1000);
    const adapterMessages: string[] = [];
    const adapter = room.addClient(fakeSocket(adapterMessages), {
      type: "clientHello", deviceName: "Guitar", role: "desktop-adapter",
      capabilities: [{ app: "songsterr", canPlay: true, canStop: true }]
    }, 1000);
    // A coordinator that restarted mid-song: stopped, sequence 0, device playing.
    room.handleMessage(adapter.id, { type: "adapterStatus", app: "songsterr", ready: true, playback: "playing" }, 1010);
    room.handleMessage(host.id, { type: "safetyUpdate", armed: true, updatedAt: 1015 }, 1015);

    room.handleMessage(host.id, { type: "transportRequest", action: "stop", requestedAt: 1020 }, 1020);

    const command = adapterMessages.map((raw) => JSON.parse(raw)).find((message) => message.type === "transportCommand");
    expect(command).toMatchObject({ action: "stop", sequenceId: 1, scheduledServerTime: 1020 });
    expect(room.getState(1020)).toMatchObject({
      transport: { status: "stopped", sequenceId: 1, stopReason: "manual" },
      // Stop makes the room safe: it does not stay armed.
      safety: { armed: false }
    });

    // The adapter itself may not: nothing in the room is running for it to stop.
    room.handleMessage(adapter.id, { type: "transportRequest", action: "stop", requestedAt: 1030 }, 1030);
    expect(room.getState(1030).transport.sequenceId).toBe(1);
  });

  it("logs a page's script errors, a few per connection", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const room = new RoomController("ABC123", "http://room", "http://host", 1500);
      const tablet = room.addClient(undefined, {
        type: "clientHello", deviceName: "Drums tablet", role: "companion", capabilities: []
      }, 1000);
      for (let index = 0; index < 8; index += 1) {
        room.handleMessage(tablet.id, { type: "clientError", message: `TypeError: boom ${index}` }, 1010 + index);
      }
      expect(warn).toHaveBeenCalledTimes(5);
      expect(warn.mock.calls[0]?.[0]).toBe("[page] Drums tablet (companion): TypeError: boom 0");
    } finally {
      warn.mockRestore();
    }
  });

  it("records which song a play started, so a later song change cannot borrow its downbeat", () => {
    const room = new RoomController("ABC123", "http://room", "http://host", 1500);
    const host = room.addClient(undefined, { type: "clientHello", deviceName: "Host", role: "host", capabilities: [] }, 1000);
    const song = { id: "creep", title: "Creep", sourceType: "musescore" as const, source: "Creep.mscz", startMeasure: 9 };
    room.handleMessage(host.id, { type: "currentSongUpdate", updatedAt: 1010, song }, 1010);
    room.handleMessage(host.id, { type: "safetyUpdate", armed: true, updatedAt: 1020 }, 1020);
    room.handleMessage(host.id, { type: "transportRequest", action: "play", requestedAt: 1030 }, 1030);
    expect(room.getState(1030).transport).toMatchObject({ status: "scheduled", song: { id: "creep", startMeasure: 9 } });
    room.handleMessage(host.id, { type: "currentSongUpdate", updatedAt: 1040, song: { ...song, id: "next", startMeasure: undefined } }, 1040);
    expect(room.getState(1040).transport.song).toEqual({ id: "creep", startMeasure: 9, tempoPercent: 100 });
    room.handleMessage(host.id, { type: "transportRequest", action: "stop", requestedAt: 1050 }, 1050);
    expect(room.getState(1050).transport.song).toBeUndefined();
  });

  it("names the stored scores the setlist uses", () => {
    const room = new RoomController("ABC123", "http://room", "http://host", 1500);
    const host = room.addClient(undefined, { type: "clientHello", deviceName: "Host", role: "host", capabilities: [] }, 1000);
    const helper = room.addClient(undefined, {
      type: "clientHello", deviceName: "MuseScore", role: "desktop-adapter",
      capabilities: [{ app: "musescore", canPlay: true, canStop: true }]
    }, 1000);
    const songs = [
      { id: "a", title: "A", sourceType: "musescore" as const, source: "A.mscz" },
      { id: "b", title: "B", sourceType: "musescore" as const, source: "B.mscz" }
    ];
    room.handleMessage(host.id, { type: "setlistUpdate", updatedAt: 1010, songs }, 1010);
    room.handleMessage(helper.id, {
      type: "adapterStatus", app: "musescore", ready: true,
      scores: [
        { songId: "a", relativePath: "A.mscz", status: "ready", scoreId: "1".repeat(32) },
        { songId: "gone", relativePath: "Gone.mscz", status: "ready", scoreId: "2".repeat(32) }
      ]
    }, 1020);
    expect([...room.scoresInUse()]).toEqual(["1".repeat(32)]);
  });

  it("broadcast state reflects a scheduled mock transport command", () => {
    const room = new RoomController("ABC123", "http://room", "http://host", 1500);
    const client = room.addClient(undefined, {
      type: "clientHello",
      deviceName: "Host",
      role: "host",
      capabilities: []
    }, 1000);

    room.handleMessage(client.id, {
      type: "safetyUpdate",
      armed: true,
      updatedAt: 1150
    }, 1150);

    room.handleMessage(client.id, {
      type: "currentSongUpdate",
      index: 1,
      total: 1,
      updatedAt: 1175,
      song: {
        id: "song-1",
        title: "Test Song",
        sourceType: "other"
      }
    }, 1100);

    room.handleMessage(client.id, {
      type: "transportRequest",
      action: "play",
      requestedAt: 1200
    }, 1200);

    expect(room.getState(1200).transport).toMatchObject({
      status: "scheduled",
      leaderId: client.id,
      sequenceId: 1,
      scheduledServerTime: 2700
    });
    expect(room.getState(1200).safety.armed).toBe(false);
    expect(room.getState(1200).currentSong?.song?.title).toBe("Test Song");
  });

  it("broadcasts play commands with a reset-to-start instruction", () => {
    const adapterMessages: string[] = [];
    const room = new RoomController("ABC123", "http://room", "http://host", 1500);
    const host = room.addClient(undefined, {
      type: "clientHello",
      deviceName: "Host",
      role: "host",
      capabilities: []
    }, 1000);
    room.addClient(fakeSocket(adapterMessages), {
      type: "clientHello",
      deviceName: "Songsterr",
      role: "desktop-adapter",
      capabilities: [{ app: "songsterr", canPlay: true, canStop: true }]
    }, 1000);

    room.handleMessage(host.id, {
      type: "safetyUpdate",
      armed: true,
      updatedAt: 1100
    }, 1100);
    adapterMessages.length = 0;

    room.handleMessage(host.id, {
      type: "transportRequest",
      action: "play",
      requestedAt: 1200
    }, 1200);

    const playCommand = adapterMessages
      .map((message) => JSON.parse(message))
      .find((message) => message.type === "transportCommand" && message.action === "play");
    expect(playCommand).toMatchObject({
      action: "play",
      resetBeforePlay: true
    });
  });

  it("schedules Helix-enabled songs from measure metadata", () => {
    const room = new RoomController("ABC123", "http://room", "http://host", 1500);
    const host = room.addClient(undefined, {
      type: "clientHello",
      deviceName: "Host",
      role: "host",
      capabilities: []
    }, 1000);

    room.handleMessage(host.id, {
      type: "currentSongUpdate",
      index: 1,
      total: 1,
      updatedAt: 1100,
      song: {
        id: "song-1",
        title: "Helix Song",
        sourceType: "other",
        helixSyncEnabled: true,
        helixBpm: 120,
        helixBeatsPerMeasure: 4,
        helixTargetMeasure: 2,
        helixOffsetMs: -80
      }
    }, 1100);
    room.handleMessage(host.id, { type: "safetyUpdate", armed: true, updatedAt: 1150 }, 1150);
    room.handleMessage(host.id, { type: "transportRequest", action: "play", requestedAt: 1200 }, 1200);

    expect(room.getState(1200).transport).toMatchObject({
      status: "scheduled",
      leaderId: host.id,
      sequenceId: 1,
      scheduledServerTime: 5120
    });
    expect(room.getState(1200).safety.armed).toBe(false);
  });

  it("holds a too-soon Helix target to the room's floor, never a whole extra measure", () => {
    const hostMessages: string[] = [];
    const room = new RoomController("ABC123", "http://room", "http://host", 1500);
    const host = room.addClient(fakeSocket(hostMessages), {
      type: "clientHello",
      deviceName: "Host",
      role: "host",
      capabilities: []
    }, 1000);
    const adapter = room.addClient(undefined, {
      type: "clientHello",
      deviceName: "Songsterr",
      role: "desktop-adapter",
      capabilities: [{ app: "songsterr", canPlay: true, canStop: true }]
    }, 1000);
    // 400 ms of dispatch lead + the fixed prep budget = a 1400 ms floor.
    room.handleMessage(adapter.id, {
      type: "adapterStatus",
      ready: true,
      app: "songsterr",
      requiredLeadMs: 400
    }, 1050);

    room.handleMessage(host.id, {
      type: "currentSongUpdate",
      index: 1,
      total: 1,
      updatedAt: 1100,
      song: {
        id: "song-1",
        title: "Too Soon",
        sourceType: "songsterr",
        source: "https://songsterr.test/too-soon",
        helixSyncEnabled: true,
        helixBpm: 200,
        helixBeatsPerMeasure: 4,
        helixTargetMeasure: 1,
        helixOffsetMs: 0
      }
    }, 1100);
    room.handleMessage(host.id, { type: "safetyUpdate", armed: true, updatedAt: 1150 }, 1150);
    hostMessages.length = 0;

    room.handleMessage(host.id, { type: "transportRequest", action: "play", requestedAt: 1200 }, 1200);

    expect(room.getState(1200).transport).toMatchObject({
      status: "scheduled",
      scheduledServerTime: 2600
    });
    expect(room.getState(1200).safety.armed).toBe(false);
    const parsedHostMessages = hostMessages.map((message) => JSON.parse(message));
    expect(parsedHostMessages.find((message) => message.type === "error")).toBeUndefined();
    expect(parsedHostMessages.find((message) => message.type === "helixScheduleUpdate")).toMatchObject({
      countInMs: 1200,
      cueLatencyMs: 0,
      requestedDelayMs: 1200,
      minimumDelayMs: 1400,
      appliedDelayMs: 1400,
      extendedMs: 200
    });
  });

  it("honors a short Helix count-in when no device in the room needs more lead", () => {
    // The default count-in (1500 ms here) is a comfort setting for button
    // presses, not a device requirement, so it must not push a Helix start off
    // the downbeat: only what the connected devices actually need may.
    const room = new RoomController("ABC123", "http://room", "http://host", 1500);
    const host = room.addClient(undefined, {
      type: "clientHello",
      deviceName: "Host",
      role: "host",
      capabilities: []
    }, 1000);

    room.handleMessage(host.id, {
      type: "currentSongUpdate",
      index: 1,
      total: 1,
      updatedAt: 1100,
      song: {
        id: "song-1",
        title: "Short Count-In",
        sourceType: "other",
        helixSyncEnabled: true,
        helixBpm: 200,
        helixBeatsPerMeasure: 4,
        helixTargetMeasure: 1,
        helixOffsetMs: 0
      }
    }, 1100);
    room.handleMessage(host.id, { type: "safetyUpdate", armed: true, updatedAt: 1150 }, 1150);

    room.handleMessage(host.id, { type: "transportRequest", action: "play", requestedAt: 1200 }, 1200);

    expect(room.getState(1200).transport).toMatchObject({
      status: "scheduled",
      scheduledServerTime: 2400
    });
  });

  it("takes the Helix cue's travel time off the count-in", () => {
    const hostMessages: string[] = [];
    const room = new RoomController("ABC123", "http://room", "http://host", 1500);
    const host = room.addClient(fakeSocket(hostMessages), {
      type: "clientHello",
      deviceName: "Host",
      role: "host",
      capabilities: []
    }, 1000);

    room.handleMessage(host.id, {
      type: "currentSongUpdate",
      index: 1,
      total: 1,
      updatedAt: 1100,
      song: {
        id: "song-1",
        title: "Helix Song",
        sourceType: "other",
        helixSyncEnabled: true,
        helixBpm: 120,
        helixBeatsPerMeasure: 4,
        helixTargetMeasure: 2,
        helixOffsetMs: 0
      }
    }, 1100);
    room.handleMessage(host.id, { type: "safetyUpdate", armed: true, updatedAt: 1150 }, 1150);
    hostMessages.length = 0;

    // The cue fired at 1140; the request only reached the room at 1200. The
    // downbeat still lands 4000 ms after the cue, not 4000 ms after now.
    room.handleMessage(host.id, {
      type: "transportRequest",
      action: "play",
      requestedAt: 1200,
      cueAtServerTime: 1140
    }, 1200);

    expect(room.getState(1200).transport).toMatchObject({
      status: "scheduled",
      scheduledServerTime: 5140
    });
    const parsedHostMessages = hostMessages.map((message) => JSON.parse(message));
    expect(parsedHostMessages.find((message) => message.type === "helixScheduleUpdate")).toMatchObject({
      countInMs: 4000,
      cueLatencyMs: 60,
      requestedDelayMs: 3940,
      appliedDelayMs: 3940,
      extendedMs: 0
    });
  });

  it("still attaches per-device manual offsets to Helix-scheduled play commands", () => {
    const adapterMessages: string[] = [];
    const room = new RoomController("ABC123", "http://room", "http://host", 1500);
    const host = room.addClient(undefined, {
      type: "clientHello",
      deviceName: "Host",
      role: "host",
      capabilities: []
    }, 1000);
    const adapter = room.addClient(fakeSocket(adapterMessages), {
      type: "clientHello",
      deviceName: "Songsterr",
      role: "desktop-adapter",
      capabilities: [{ app: "songsterr", canPlay: true, canStop: true }]
    }, 1000);

    room.handleMessage(host.id, {
      type: "calibrationUpdate",
      targetClientId: adapter.id,
      manualOffsetMs: 35
    }, 1050);
    room.handleMessage(host.id, {
      type: "currentSongUpdate",
      index: 1,
      total: 1,
      updatedAt: 1100,
      song: {
        id: "song-1",
        title: "Helix Song",
        sourceType: "songsterr",
        helixSyncEnabled: true,
        helixBpm: 120,
        helixBeatsPerMeasure: 4,
        helixTargetMeasure: 2,
        helixOffsetMs: 0
      }
    }, 1100);
    room.handleMessage(host.id, { type: "safetyUpdate", armed: true, updatedAt: 1150 }, 1150);
    adapterMessages.length = 0;

    room.handleMessage(host.id, { type: "transportRequest", action: "play", requestedAt: 1200 }, 1200);

    const playCommand = adapterMessages
      .map((message) => JSON.parse(message))
      .find((message) => message.type === "transportCommand" && message.action === "play");
    expect(playCommand).toMatchObject({
      scheduledServerTime: 5200,
      manualOffsetMs: 35
    });
  });

  it("stores clock telemetry from clients", () => {
    const room = new RoomController("ABC123", "http://room", "http://host", 1500);
    const client = room.addClient(undefined, {
      type: "clientHello",
      deviceName: "Phone",
      role: "companion",
      capabilities: []
    }, 1000);

    room.handleMessage(client.id, {
      type: "clockStatus",
      rttMs: 44,
      offsetMs: -7,
      jitterMs: 3
    }, 1100);

    expect(room.getState(1200).clients[0]?.clock).toEqual({
      rttMs: 44,
      offsetMs: -7,
      jitterMs: 3
    });
  });

  it("restores recent clock telemetry when a device reconnects quickly", () => {
    const room = new RoomController("ABC123", "http://room", "http://host", 1500);
    const firstConnection = room.addClient(undefined, {
      type: "clientHello",
      deviceName: "Songsterr tab",
      role: "desktop-adapter",
      capabilities: [{ app: "songsterr", canPlay: true, canStop: true }]
    }, 1000);

    room.handleMessage(firstConnection.id, {
      type: "clockStatus",
      rttMs: 12,
      offsetMs: 3,
      jitterMs: 1
    }, 1200);
    room.removeClient(firstConnection.id);

    const secondConnection = room.addClient(undefined, {
      type: "clientHello",
      deviceName: "Songsterr tab",
      role: "desktop-adapter",
      capabilities: [{ app: "songsterr", canPlay: true, canStop: true }]
    }, 2000);

    // Telemetry carries over, but the sample count restarts: the device is
    // building a fresh offset estimate and must not look synced yet.
    expect(room.getState(2000).clients.find((client) => client.id === secondConnection.id)?.clock)
      .toEqual({
        rttMs: 12,
        offsetMs: 3,
        jitterMs: 1,
        sampleCount: 0
      });
  });

  it("counts a WebSocket pong as proof of life for the idle sweep", () => {
    const room = new RoomController("ABC123", "http://room", "http://host", 1500);
    const throttledHost = room.addClient(undefined, {
      type: "clientHello",
      deviceName: "Host behind MuseScore",
      role: "host",
      capabilities: []
    }, 1000);

    // No application message for 20 s (page timers throttled), but the
    // connection keeps answering pings.
    room.markAlive(throttledHost.id, 18_000);
    room.sweepIdleClients(21_000);

    expect(room.getState(21_000).clients.map((client) => client.id)).toContain(throttledHost.id);
  });

  it("lets the host set manual calibration for a connected device", () => {
    const room = new RoomController("ABC123", "http://room", "http://host", 1500);
    const host = room.addClient(undefined, {
      type: "clientHello",
      deviceName: "Host",
      role: "host",
      capabilities: []
    }, 1000);
    const adapter = room.addClient(undefined, {
      type: "clientHello",
      deviceName: "MuseScore",
      role: "desktop-adapter",
      capabilities: [{ app: "musescore", canPlay: true, canStop: true }]
    }, 1000);

    room.handleMessage(host.id, {
      type: "calibrationUpdate",
      targetClientId: adapter.id,
      manualOffsetMs: -80
    }, 1100);

    expect(room.getState(1200).clients.find((client) => client.id === adapter.id)?.clock)
      .toMatchObject({
        manualOffsetMs: -80
      });

    room.handleMessage(adapter.id, {
      type: "clockStatus",
      rttMs: 32,
      offsetMs: 4,
      jitterMs: 2
    }, 1300);

    expect(room.getState(1400).clients.find((client) => client.id === adapter.id)?.clock)
      .toEqual({
        rttMs: 32,
        offsetMs: 4,
        jitterMs: 2,
        manualOffsetMs: -80
      });
  });

  it("rejects manual calibration updates from non-host clients", () => {
    const room = new RoomController("ABC123", "http://room", "http://host", 1500);
    const adapter = room.addClient(undefined, {
      type: "clientHello",
      deviceName: "MuseScore",
      role: "desktop-adapter",
      capabilities: [{ app: "musescore", canPlay: true, canStop: true }]
    }, 1000);

    room.handleMessage(adapter.id, {
      type: "calibrationUpdate",
      targetClientId: adapter.id,
      manualOffsetMs: -80
    }, 1100);

    expect(room.getState(1200).clients[0]?.clock).toBeUndefined();
  });

  it("preserves command feedback across adapter readiness polls", () => {
    const room = new RoomController("ABC123", "http://room", "http://host", 1500);
    const client = room.addClient(undefined, {
      type: "clientHello",
      deviceName: "MuseScore",
      role: "desktop-adapter",
      capabilities: [{ app: "musescore", canPlay: true, canStop: true }]
    }, 1000);

    room.handleMessage(client.id, {
      type: "adapterStatus",
      app: "musescore",
      ready: true,
      state: "last-command-succeeded",
      playback: "playing",
      playbackDetail: "Playback is inferred playing from the last successful BandCue command",
      detail: "Sent Space to MuseScore",
      lastCommand: {
        action: "play",
        sequenceId: 9,
        status: "succeeded",
        at: 1200,
        detail: "Sent Space to MuseScore",
        controlPath: "windows-sendkeys"
      }
    }, 1200);

    room.handleMessage(client.id, {
      type: "adapterStatus",
      app: "musescore",
      ready: true,
      title: "Score title",
      detail: "MuseScore window detected"
    }, 1300);

    expect(room.getState(1400).clients[0]?.status).toMatchObject({
      ready: true,
      state: "ready",
      playback: "playing",
      title: "Score title",
      lastCommand: {
        action: "play",
        sequenceId: 9,
        status: "succeeded",
        controlPath: "windows-sendkeys"
      }
    });
  });

  it("extends the count-in once a desktop adapter reports a required lead time", () => {
    const room = new RoomController("ABC123", "http://room", "http://host", 1500);
    const host = room.addClient(undefined, {
      type: "clientHello",
      deviceName: "Host",
      role: "host",
      capabilities: []
    }, 1000);
    const adapter = room.addClient(undefined, {
      type: "clientHello",
      deviceName: "MuseScore",
      role: "desktop-adapter",
      capabilities: [{ app: "musescore", canPlay: true, canStop: true }]
    }, 1000);

    // Round-trips through the same message sanitizer real WebSocket traffic
    // goes through, so a future field-whitelist regression fails here too.
    room.handleMessage(adapter.id, {
      type: "adapterStatus",
      app: "musescore",
      ready: true,
      requiredLeadMs: 1900
    }, 1100);

    expect(room.getState(1100).clients.find((c) => c.id === adapter.id)?.status)
      .toMatchObject({ requiredLeadMs: 1900 });

    room.handleMessage(host.id, { type: "safetyUpdate", armed: true, updatedAt: 1150 }, 1150);
    room.handleMessage(host.id, { type: "transportRequest", action: "play", requestedAt: 1200 }, 1200);

    // requiredLeadMs (1900) + the 1000 ms prep budget beats the 1500 ms default.
    expect(room.getState(1200).transport).toMatchObject({
      status: "scheduled",
      scheduledServerTime: 1200 + 2900
    });
  });

  it("caps adapter status text before rebroadcasting it", () => {
    const room = new RoomController("ABC123", "http://room", "http://host", 1500);
    const client = room.addClient(undefined, {
      type: "clientHello",
      deviceName: "MuseScore",
      role: "desktop-adapter",
      capabilities: [{ app: "musescore", canPlay: true, canStop: true }]
    }, 1000);

    room.handleMessage(client.id, {
      type: "adapterStatus",
      app: "musescore",
      ready: false,
      title: `  ${"t".repeat(200)}  `,
      playbackDetail: "p".repeat(700),
      detail: "d".repeat(700),
      lastCommand: {
        action: "play",
        status: "failed",
        at: 1234.8,
        detail: "c".repeat(700),
        controlPath: "x".repeat(120)
      }
    }, 1200);

    const status = room.getState(1300).clients[0]?.status;
    expect(status?.title).toHaveLength(140);
    expect(status?.playbackDetail).toHaveLength(500);
    expect(status?.detail).toHaveLength(500);
    expect(status?.lastCommand?.detail).toHaveLength(500);
    expect(status?.lastCommand?.controlPath).toHaveLength(80);
    expect(status?.lastCommand?.at).toBe(1235);
  });

  it("does not broadcast repeated identical adapter status", () => {
    const messages: string[] = [];
    const socket = fakeSocket(messages);
    const room = new RoomController("ABC123", "http://room", "http://host", 1500);
    const client = room.addClient(socket, {
      type: "clientHello",
      deviceName: "Songsterr tab",
      role: "desktop-adapter",
      capabilities: [{ app: "songsterr", canPlay: true, canStop: true }]
    }, 1000);
    messages.length = 0;

    const status = {
      type: "adapterStatus" as const,
      app: "songsterr" as const,
      ready: true,
      state: "ready" as const,
      title: "Song title",
      detail: "Songsterr tab detected"
    };

    room.handleMessage(client.id, status, 1100);
    room.handleMessage(client.id, status, 1200);

    const roomStates = messages
      .map((message) => JSON.parse(message))
      .filter((message) => message.type === "roomState");
    expect(roomStates).toHaveLength(1);
  });

  it("lets the host publish the current setlist song", () => {
    const room = new RoomController("ABC123", "http://room", "http://host", 1500);
    const host = room.addClient(undefined, {
      type: "clientHello",
      deviceName: "Host",
      role: "host",
      capabilities: []
    }, 1000);

    room.handleMessage(host.id, {
      type: "currentSongUpdate",
      index: 1,
      total: 3,
      updatedAt: 1200,
      song: {
        id: "song-1",
        title: "First Song",
        sourceType: "songsterr",
        source: "https://songsterr.com/a/song",
        notes: "Start at chorus"
      }
    }, 1200);

    expect(room.getState(1300).currentSong).toMatchObject({
      index: 1,
      total: 3,
      leaderId: host.id,
      updatedAt: 1200,
      song: {
        title: "First Song",
        sourceType: "songsterr",
        notes: "Start at chorus"
      }
    });
  });

  it("sanitizes current song updates like setlist songs", () => {
    const room = new RoomController("ABC123", "http://room", "http://host", 1500);
    const host = room.addClient(undefined, {
      type: "clientHello",
      deviceName: "Host",
      role: "host",
      capabilities: []
    }, 1000);

    room.handleMessage(host.id, {
      type: "currentSongUpdate",
      index: -5,
      total: 100_001,
      updatedAt: 1200,
      song: {
        id: "song-1",
        title: "  Long Song  ",
        sourceType: "not-real",
        source: "x".repeat(700),
        durationMs: 25 * 60 * 60 * 1000,
        notes: "n".repeat(700)
      }
    } as never, 1200);

    const currentSong = room.getState(1300).currentSong;
    expect(currentSong?.index).toBeUndefined();
    expect(currentSong?.total).toBeUndefined();
    expect(currentSong?.song).toMatchObject({
      id: "song-1",
      title: "Long Song",
      sourceType: "other"
    });
    expect(currentSong?.song?.source).toHaveLength(500);
    expect(currentSong?.song?.durationMs).toBeUndefined();
    expect(currentSong?.song?.notes).toHaveLength(500);
  });

  it("keeps a usable start measure and drops the ones that mean 'from the top'", () => {
    const room = new RoomController("ABC123", "http://room", "http://host", 1500);
    const host = room.addClient(undefined, {
      type: "clientHello",
      deviceName: "Host",
      role: "host",
      capabilities: []
    }, 1000);

    const startMeasureOf = (startMeasure: unknown) => {
      room.handleMessage(host.id, {
        type: "currentSongUpdate",
        updatedAt: 1200,
        song: { id: "song-1", title: "Song", sourceType: "songsterr", startMeasure }
      } as never, 1200);
      return room.getState(1300).currentSong?.song?.startMeasure;
    };

    expect(startMeasureOf(8)).toBe(8);
    expect(startMeasureOf(8.6)).toBe(9);
    expect(startMeasureOf(1)).toBeUndefined();
    expect(startMeasureOf(0)).toBeUndefined();
    expect(startMeasureOf(-4)).toBeUndefined();
    expect(startMeasureOf(1000)).toBeUndefined();
    expect(startMeasureOf("8")).toBeUndefined();
    expect(startMeasureOf(undefined)).toBeUndefined();
  });

  it("carries the current song's start measure to every adapter with the play command", () => {
    const adapterMessages: string[] = [];
    const room = new RoomController("ABC123", "http://room", "http://host", 1500);
    const host = room.addClient(undefined, {
      type: "clientHello",
      deviceName: "Host",
      role: "host",
      capabilities: []
    }, 1000);
    room.addClient(fakeSocket(adapterMessages), {
      type: "clientHello",
      deviceName: "Songsterr",
      role: "desktop-adapter",
      capabilities: [{ app: "songsterr", canPlay: true, canStop: true }]
    }, 1000);

    room.handleMessage(host.id, {
      type: "currentSongUpdate",
      updatedAt: 1100,
      song: { id: "song-1", title: "Song", sourceType: "songsterr", startMeasure: 8 }
    } as never, 1100);
    room.handleMessage(host.id, { type: "safetyUpdate", armed: true, updatedAt: 1150 }, 1150);
    room.handleMessage(host.id, { type: "transportRequest", action: "play", requestedAt: 1200 }, 1200);

    const command = adapterMessages
      .map((message) => JSON.parse(message))
      .find((message) => message.type === "transportCommand" && message.action === "play");
    expect(command.resetBeforePlay).toBe(true);
    expect(command.currentSong.song.startMeasure).toBe(8);
  });

  it("keeps the measure an adapter reports it started from, including the top", () => {
    const room = new RoomController("ABC123", "http://room", "http://host", 1500);
    const adapter = room.addClient(undefined, {
      type: "clientHello",
      deviceName: "Songsterr",
      role: "desktop-adapter",
      capabilities: [{ app: "songsterr", canPlay: true, canStop: true }]
    }, 1000);

    const reported = (startMeasure: unknown) => {
      room.handleMessage(adapter.id, {
        type: "adapterStatus",
        ready: true,
        app: "songsterr",
        lastCommand: { action: "play", sequenceId: 1, status: "succeeded", at: 1200, startMeasure }
      } as never, 1200);
      return room.getState(1300).clients[0].status?.lastCommand?.startMeasure;
    };

    expect(reported(8)).toBe(8);
    expect(reported(1)).toBe(1);
    expect(reported(0)).toBeUndefined();
    expect(reported("8")).toBeUndefined();
  });

  it("broadcasts a host request to open the current Songsterr song", () => {
    const hostMessages: string[] = [];
    const adapterMessages: string[] = [];
    const room = new RoomController("ABC123", "http://room", "http://host", 1500);
    const host = room.addClient(fakeSocket(hostMessages), {
      type: "clientHello",
      deviceName: "Host",
      role: "host",
      capabilities: []
    }, 1000);
    room.addClient(fakeSocket(adapterMessages), {
      type: "clientHello",
      deviceName: "Songsterr",
      role: "desktop-adapter",
      capabilities: [{ app: "songsterr", canPlay: true, canStop: true }]
    }, 1000);

    room.handleMessage(host.id, {
      type: "currentSongUpdate",
      index: 1,
      total: 1,
      updatedAt: 1200,
      song: {
        id: "song-1",
        title: "Correct Song",
        sourceType: "songsterr",
        source: "https://www.songsterr.com/a/wsa/correct-song-tab-s1"
      }
    }, 1200);
    hostMessages.length = 0;
    adapterMessages.length = 0;

    room.handleMessage(host.id, {
      type: "openSongRequest",
      requestedAt: 1300
    }, 1300);

    const command = adapterMessages
      .map((message) => JSON.parse(message))
      .find((message) => message.type === "openSongCommand");
    expect(command).toMatchObject({
      leaderId: host.id,
      sequenceId: 1,
      requestedAt: 1300,
      currentSong: {
        song: {
          title: "Correct Song",
          sourceType: "songsterr",
          source: "https://www.songsterr.com/a/wsa/correct-song-tab-s1"
        }
      }
    });
  });

  it("broadcasts a host request to open the current MuseScore song", () => {
    const adapterMessages: string[] = [];
    const room = new RoomController("ABC123", "http://room", "http://host", 1500);
    const host = room.addClient(undefined, {
      type: "clientHello",
      deviceName: "Host",
      role: "host",
      capabilities: []
    }, 1000);
    room.addClient(fakeSocket(adapterMessages), {
      type: "clientHello",
      deviceName: "MuseScore",
      role: "desktop-adapter",
      capabilities: [{ app: "musescore", canPlay: true, canStop: true }]
    }, 1000);

    room.handleMessage(host.id, {
      type: "currentSongUpdate",
      index: 1,
      total: 1,
      updatedAt: 1200,
      song: {
        id: "song-1",
        title: "Bad Moon Rising",
        sourceType: "musescore",
        source: "CCR/Bad Moon Rising"
      }
    }, 1200);
    adapterMessages.length = 0;

    room.handleMessage(host.id, {
      type: "openSongRequest",
      requestedAt: 1300
    }, 1300);

    const command = adapterMessages
      .map((message) => JSON.parse(message))
      .find((message) => message.type === "openSongCommand");
    expect(command).toMatchObject({
      leaderId: host.id,
      sequenceId: 1,
      requestedAt: 1300,
      currentSong: {
        song: {
          title: "Bad Moon Rising",
          sourceType: "musescore",
          source: "CCR/Bad Moon Rising"
        }
      }
    });
  });

  it("accepts malformed catalog payloads and never rebroadcasts entries", () => {
    const room = new RoomController("ABC123", "http://room", "http://host", 1500);
    const adapter = room.addClient(undefined, {
      type: "clientHello",
      deviceName: "MuseScore",
      role: "desktop-adapter",
      capabilities: [{ app: "musescore", canPlay: true, canStop: true }]
    }, 1000);

    expect(() => {
      room.handleMessage(adapter.id, {
        type: "adapterStatus",
        app: "musescore",
        ready: true,
        catalog: {
          entries: [
            null,
            "not-an-object",
            { title: "Bad Moon Rising", relativePath: "CCR/Bad Moon Rising.mscz" },
            { title: "Escapes", relativePath: "../secrets/escape.mscz" }
          ],
          total: 4
        }
      } as never, 1100);
    }).not.toThrow();

    const stored = room.getState(1200).clients.find((client) => client.id === adapter.id);
    // Entries stay on the adapter; room state only carries the counts so the
    // catalog is not rebroadcast to every client on each state update.
    expect(stored?.status?.catalog?.entries).toBeUndefined();
    expect(stored?.status?.catalog?.total).toBe(4);
  });

  it("associates matching adapter-reported duration with the current setlist song", () => {
    const room = new RoomController("ABC123", "http://room", "http://host", 1500);
    const host = room.addClient(undefined, {
      type: "clientHello",
      deviceName: "Host",
      role: "host",
      capabilities: []
    }, 1000);
    const adapter = room.addClient(undefined, {
      type: "clientHello",
      deviceName: "Songsterr",
      role: "desktop-adapter",
      capabilities: [{ app: "songsterr", canPlay: true, canStop: true }]
    }, 1000);

    room.handleMessage(host.id, {
      type: "setlistUpdate",
      updatedAt: 1100,
      songs: [{
        id: "song-1",
        title: "Correct Song",
        sourceType: "songsterr",
        source: "https://www.songsterr.com/a/wsa/correct-song-tab-s1"
      }]
    }, 1100);
    room.handleMessage(host.id, {
      type: "currentSongUpdate",
      index: 1,
      total: 1,
      updatedAt: 1200,
      song: {
        id: "song-1",
        title: "Correct Song",
        sourceType: "songsterr",
        source: "https://www.songsterr.com/a/wsa/correct-song-tab-s1"
      }
    }, 1200);

    room.handleMessage(adapter.id, {
      type: "adapterStatus",
      app: "songsterr",
      ready: true,
      title: "Correct Song Tab by Artist",
      source: "https://www.songsterr.com/a/wsa/correct-song-tab-s1?track=1",
      durationMs: 184_500,
      durationSource: "adapter"
    }, 1300);

    expect(room.getState(1400).currentSong?.song).toMatchObject({
      id: "song-1",
      durationMs: 184_500,
      durationSource: "adapter"
    });
    expect(room.getState(1400).setlist.songs[0]).toMatchObject({
      id: "song-1",
      durationMs: 184_500,
      durationSource: "adapter"
    });
  });

  it("associates Songsterr duration reported from an alternate drum URL", () => {
    const room = new RoomController("ABC123", "http://room", "http://host", 1500);
    const host = room.addClient(undefined, {
      type: "clientHello",
      deviceName: "Host",
      role: "host",
      capabilities: []
    }, 1000);
    const adapter = room.addClient(undefined, {
      type: "clientHello",
      deviceName: "Songsterr Drums",
      role: "desktop-adapter",
      capabilities: [{ app: "songsterr", canPlay: true, canStop: true }]
    }, 1000);

    const song = {
      id: "song-1",
      title: "Correct Song",
      sourceType: "musescore" as const,
      museScoreSource: "Correct Song.mscz",
      songsterrUrl: "https://www.songsterr.com/a/wsa/correct-song-tab-s1",
      songsterrDrumUrl: "https://www.songsterr.com/a/wsa/correct-song-easy-drum-tab-s2"
    };

    room.handleMessage(host.id, {
      type: "setlistUpdate",
      updatedAt: 1100,
      songs: [song]
    }, 1100);
    room.handleMessage(host.id, {
      type: "currentSongUpdate",
      index: 1,
      total: 1,
      updatedAt: 1200,
      song
    }, 1200);

    room.handleMessage(adapter.id, {
      type: "adapterStatus",
      app: "songsterr",
      ready: true,
      title: "Correct Song Easy Drum Tab by Artist",
      source: "https://www.songsterr.com/a/wsa/correct-song-easy-drum-tab-s2?track=1",
      durationMs: 184_500,
      durationSource: "adapter"
    }, 1300);

    expect(room.getState(1400).currentSong?.song).toMatchObject({
      id: "song-1",
      durationMs: 184_500,
      durationSource: "adapter"
    });
    expect(room.getState(1400).setlist.songs[0]).toMatchObject({
      id: "song-1",
      durationMs: 184_500,
      durationSource: "adapter"
    });
  });

  it("does not bind adapter duration to a song with a loose substring title overlap", () => {
    const room = new RoomController("ABC123", "http://room", "http://host", 1500);
    const host = room.addClient(undefined, {
      type: "clientHello",
      deviceName: "Host",
      role: "host",
      capabilities: []
    }, 1000);
    const adapter = room.addClient(undefined, {
      type: "clientHello",
      deviceName: "Songsterr",
      role: "desktop-adapter",
      capabilities: [{ app: "songsterr", canPlay: true, canStop: true }]
    }, 1000);

    // Current song "Black" must not absorb the duration reported for "Black Dog".
    room.handleMessage(host.id, {
      type: "currentSongUpdate",
      index: 1,
      total: 1,
      updatedAt: 1200,
      song: { id: "song-1", title: "Black", sourceType: "songsterr" }
    }, 1200);

    room.handleMessage(adapter.id, {
      type: "adapterStatus",
      app: "songsterr",
      ready: true,
      title: "Black Dog Tab by Led Zeppelin",
      durationMs: 296_000,
      durationSource: "adapter"
    }, 1300);

    expect(room.getState(1400).currentSong?.song?.durationMs).toBeUndefined();
  });

  it("binds adapter duration by title when only the tab descriptor differs", () => {
    const room = new RoomController("ABC123", "http://room", "http://host", 1500);
    const host = room.addClient(undefined, {
      type: "clientHello",
      deviceName: "Host",
      role: "host",
      capabilities: []
    }, 1000);
    const adapter = room.addClient(undefined, {
      type: "clientHello",
      deviceName: "Songsterr",
      role: "desktop-adapter",
      capabilities: [{ app: "songsterr", canPlay: true, canStop: true }]
    }, 1000);

    room.handleMessage(host.id, {
      type: "currentSongUpdate",
      index: 1,
      total: 1,
      updatedAt: 1200,
      song: { id: "song-1", title: "Black Dog", sourceType: "songsterr" }
    }, 1200);

    room.handleMessage(adapter.id, {
      type: "adapterStatus",
      app: "songsterr",
      ready: true,
      title: "Black Dog Bass Tab by Led Zeppelin",
      durationMs: 296_000,
      durationSource: "adapter"
    }, 1300);

    expect(room.getState(1400).currentSong?.song?.durationMs).toBe(296_000);
  });

  it("auto-stops the room state after a known duration without broadcasting stop", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(1000);
      const adapterMessages: string[] = [];
      const room = new RoomController("ABC123", "http://room", "http://host", 100);
      const host = room.addClient(undefined, {
        type: "clientHello",
        deviceName: "Host",
        role: "host",
        capabilities: []
      }, 1000);
      room.addClient(fakeSocket(adapterMessages), {
        type: "clientHello",
        deviceName: "Songsterr",
        role: "desktop-adapter",
        capabilities: [{ app: "songsterr", canPlay: true, canStop: true }]
      }, 1000);

      room.handleMessage(host.id, {
        type: "currentSongUpdate",
        index: 1,
        total: 1,
        updatedAt: 1000,
        song: {
          id: "song-1",
          title: "Short Song",
          sourceType: "songsterr",
          durationMs: 2_000,
          durationSource: "adapter"
        }
      }, 1000);
      room.handleMessage(host.id, {
        type: "safetyUpdate",
        armed: true,
        updatedAt: 1000
      }, 1000);
      adapterMessages.length = 0;

      room.handleMessage(host.id, {
        type: "transportRequest",
        action: "play",
        requestedAt: 1000
      }, 1000);

      await vi.advanceTimersByTimeAsync(100);
      expect(room.getState(1100).transport.status).toBe("running");

      await vi.advanceTimersByTimeAsync(2000);

      expect(room.getState(3100).transport).toMatchObject({
        status: "stopped",
        action: "stop",
        sequenceId: 2,
        stopReason: "auto-duration"
      });
      const stopCommands = adapterMessages
        .map((message) => JSON.parse(message))
        .filter((message) => message.type === "transportCommand" && message.action === "stop");
      expect(stopCommands).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not auto-stop on duration while an adapter still reports playing", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(1000);
      const room = new RoomController("ABC123", "http://room", "http://host", 100);
      const host = room.addClient(undefined, {
        type: "clientHello",
        deviceName: "Host",
        role: "host",
        capabilities: []
      }, 1000);
      const adapter = room.addClient(fakeSocket([]), {
        type: "clientHello",
        deviceName: "Songsterr",
        role: "desktop-adapter",
        capabilities: [{ app: "songsterr", canPlay: true, canStop: true }]
      }, 1000);

      room.handleMessage(host.id, {
        type: "currentSongUpdate",
        index: 1,
        total: 1,
        updatedAt: 1000,
        song: {
          id: "song-1",
          // The duration is wrong -- the real song runs longer.
          title: "Underestimated Song",
          sourceType: "songsterr",
          durationMs: 2_000,
          durationSource: "manual"
        }
      }, 1000);
      room.handleMessage(host.id, { type: "safetyUpdate", armed: true, updatedAt: 1000 }, 1000);
      room.handleMessage(host.id, { type: "transportRequest", action: "play", requestedAt: 1000 }, 1000);

      await vi.advanceTimersByTimeAsync(100);
      room.handleMessage(adapter.id, {
        type: "adapterStatus",
        app: "songsterr",
        ready: true,
        playback: "playing"
      }, 1100);

      // Well past the claimed duration: the adapter is still playing, so the room
      // stays running rather than declaring the song over.
      await vi.advanceTimersByTimeAsync(10_000);
      expect(room.getState(11_100).transport.status).toBe("running");

      // Once playback really ends, the duration timer's next pass finishes the run.
      room.handleMessage(adapter.id, {
        type: "adapterStatus",
        app: "songsterr",
        ready: true,
        playback: "stopped"
      }, 11_100);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(room.getState(13_100).transport.status).toBe("stopped");
    } finally {
      vi.useRealTimers();
    }
  });

  describe("a song that is running keeps its own length and players", () => {
    const songsterrSong = (id: string, durationMs?: number, extra: Partial<SetlistSong> = {}): SetlistSong => ({
      id,
      title: id,
      sourceType: "songsterr",
      source: `https://www.songsterr.com/a/wsa/${id}-tab-s${id.length}${id.charCodeAt(0)}`,
      ...(durationMs ? { durationMs, durationSource: "manual" as const } : {}),
      ...extra
    });
    const museScoreSong = (id: string, durationMs?: number): SetlistSong => ({
      id, title: id, sourceType: "musescore", source: `${id}.mscz`,
      ...(durationMs ? { durationMs, durationSource: "manual" as const } : {})
    });

    /** A room with a 100 ms count-in on fake timers; every helper uses the faked clock. */
    async function withRun(
      song: SetlistSong,
      others: SetlistSong[],
      devices: { name: string; app: "songsterr" | "musescore"; playback?: "stopped" }[],
      body: (run: {
        room: RoomController;
        select: (next: SetlistSong) => void;
        setlist: (songs: SetlistSong[]) => void;
        report: (name: string, status: Partial<AdapterStatus>) => void;
        leave: (name: string) => void;
        after: (ms: number) => Promise<TransportState>;
      }) => Promise<void>
    ): Promise<void> {
      vi.useFakeTimers();
      try {
        vi.setSystemTime(1000);
        const room = new RoomController("ABC123", "http://room", "http://host", 100);
        const host = room.addClient(undefined, {
          type: "clientHello", deviceName: "Host", role: "host", capabilities: []
        }, 1000);
        const ids = new Map(devices.map((device) => [device.name, room.addClient(fakeSocket([]), {
          type: "clientHello", deviceName: device.name, role: "desktop-adapter",
          capabilities: [{ app: device.app, canPlay: true, canStop: true, canSetTempo: true }]
        }, 1000).id]));
        const appOf = new Map(devices.map((device) => [device.name, device.app]));
        const report = (name: string, status: Partial<AdapterStatus>) => room.handleMessage(ids.get(name)!, {
          type: "adapterStatus", app: appOf.get(name)!, ready: true, ...status
        }, Date.now());
        const setlist = (songs: SetlistSong[]) => room.handleMessage(host.id, {
          type: "setlistUpdate", songs, updatedAt: Date.now()
        }, Date.now());
        const select = (next: SetlistSong) => room.handleMessage(host.id, {
          type: "currentSongUpdate", song: next, index: 1, total: 1 + others.length, updatedAt: Date.now()
        }, Date.now());
        const after = async (ms: number) => {
          await vi.advanceTimersByTimeAsync(ms);
          return room.getState(Date.now()).transport;
        };

        setlist([song, ...others]);
        select(song);
        for (const device of devices) {
          report(device.name, {
            playback: device.playback,
            tempo: { requestedPercent: song.tempoPercent ?? 100, appliedPercent: song.tempoPercent ?? 100, state: "applied" }
          });
        }
        room.handleMessage(host.id, { type: "transportRequest", action: "play", requestedAt: Date.now(), arm: true }, Date.now());
        expect((await after(100)).status).toBe("running");
        await body({ room, select, setlist, report, leave: (name) => room.removeClient(ids.get(name)!), after });
      } finally {
        vi.useRealTimers();
      }
    }

    it("does not end it when the host selects a shorter song, and ends it on its own length", async () => {
      const next = songsterrSong("next", 1_000);
      await withRun(songsterrSong("running", 60_000), [next], [], async ({ select, after }) => {
        await after(5_000);
        select(next);
        expect((await after(1_000)).status).toBe("running");
        expect((await after(53_900)).status).toBe("running");
        expect(await after(200)).toMatchObject({ status: "stopped", stopReason: "auto-duration" });
      });
    });

    it("does not end it from a song without a length, or with the next song's tempo", async () => {
      const next = songsterrSong("next", undefined, { tempoPercent: 50 });
      await withRun(songsterrSong("running", 10_000, { tempoPercent: 80 }), [next], [], async ({ select, after }) => {
        select(next);
        // 10 s at 80% is 12.5 s.
        expect((await after(12_400)).status).toBe("running");
        expect((await after(200)).status).toBe("stopped");
      });
    });

    it("still ends it on time when it is removed from the setlist while it plays", async () => {
      const next = songsterrSong("next", 1_000);
      await withRun(songsterrSong("running", 10_000), [next], [], async ({ setlist, after }) => {
        setlist([next]);
        expect((await after(9_900)).status).toBe("running");
        expect((await after(200)).status).toBe("stopped");
      });
    });

    it("follows a corrected length of the running song, also while another one is selected", async () => {
      const running = songsterrSong("running", 60_000);
      const next = songsterrSong("next", 1_000);
      await withRun(running, [next], [], async ({ select, setlist, after }) => {
        select(next);
        setlist([{ ...running, durationMs: 5_000 }, next]);
        expect((await after(4_900)).status).toBe("running");
        expect((await after(200)).status).toBe("stopped");
      });
    });

    it("ends a MuseScore song when MuseScore stops, whatever a Songsterr browser in the room says", async () => {
      await withRun(museScoreSong("score"), [], [
        { name: "MuseScore", app: "musescore", playback: "stopped" },
        { name: "Browser", app: "songsterr" }
      ], async ({ report, after }) => {
        report("MuseScore", { playback: "playing" });
        await after(5_000);
        report("MuseScore", { playback: "stopped" });
        expect(await after(800)).toMatchObject({ status: "stopped", stopReason: "auto-playback-ended" });
      });
    });

    it("ends a song both apps play when the one that can see playback stops", async () => {
      const both = { ...songsterrSong("both"), museScoreSource: "both.mscz" };
      await withRun(both, [], [
        { name: "MuseScore", app: "musescore", playback: "stopped" },
        { name: "Browser", app: "songsterr" }
      ], async ({ report, after }) => {
        report("MuseScore", { playback: "playing" });
        await after(5_000);
        report("MuseScore", { playback: "stopped" });
        expect((await after(800)).status).toBe("stopped");
      });
    });

    it("lets the length end a song whose player cannot see when it ends", async () => {
      await withRun(museScoreSong("score", 10_000), [], [
        { name: "MuseScore", app: "musescore", playback: "stopped" }
      ], async ({ report, after }) => {
        report("MuseScore", { playback: "unknown" });
        expect(await after(10_100)).toMatchObject({ status: "stopped", stopReason: "auto-duration" });
      });
    });

    it("is not held open by a player of an app the song does not use", async () => {
      await withRun(songsterrSong("running", 10_000), [], [
        { name: "MuseScore", app: "musescore", playback: "stopped" }
      ], async ({ report, after }) => {
        report("MuseScore", { playback: "playing" });
        expect((await after(10_100)).status).toBe("stopped");
      });
    });

    it("does not count a failed start, or a player that dropped off, as the end of the song", async () => {
      await withRun(museScoreSong("score"), [], [
        { name: "Laptop A", app: "musescore", playback: "stopped" },
        { name: "Laptop B", app: "musescore", playback: "stopped" }
      ], async ({ room, report, leave, after }) => {
        const sequenceId = room.getState(Date.now()).transport.sequenceId;
        report("Laptop A", { playback: "playing" });
        report("Laptop B", { playback: "playing" });
        report("Laptop B", {
          playback: "stopped",
          lastCommand: { action: "play", sequenceId, status: "failed", at: Date.now(), detail: "did not start" }
        });
        expect((await after(2_000)).status).toBe("running");
        leave("Laptop A");
        report("Laptop B", { playback: "stopped" });
        expect((await after(2_000)).status).toBe("running");
      });
    });
  });

  it("auto-stops the room when observed playback clients all report stopped", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(1000);
      const adapterMessages: string[] = [];
      const room = new RoomController("ABC123", "http://room", "http://host", 100);
      const host = room.addClient(undefined, {
        type: "clientHello",
        deviceName: "Host",
        role: "host",
        capabilities: []
      }, 1000);
      const adapter = room.addClient(fakeSocket(adapterMessages), {
        type: "clientHello",
        deviceName: "MuseScore",
        role: "desktop-adapter",
        capabilities: [{ app: "musescore", canPlay: true, canStop: true }]
      }, 1000);

      room.handleMessage(host.id, {
        type: "currentSongUpdate",
        index: 1,
        total: 1,
        updatedAt: 1000,
        song: {
          id: "song-1",
          title: "Song Without Duration",
          sourceType: "musescore"
        }
      }, 1000);
      room.handleMessage(host.id, {
        type: "safetyUpdate",
        armed: true,
        updatedAt: 1000
      }, 1000);
      adapterMessages.length = 0;

      room.handleMessage(host.id, {
        type: "transportRequest",
        action: "play",
        requestedAt: 1000
      }, 1000);

      await vi.advanceTimersByTimeAsync(100);
      expect(room.getState(1100).transport.status).toBe("running");

      room.handleMessage(adapter.id, {
        type: "adapterStatus",
        app: "musescore",
        ready: true,
        playback: "playing"
      }, 1100);
      room.handleMessage(adapter.id, {
        type: "adapterStatus",
        app: "musescore",
        ready: true,
        playback: "stopped"
      }, 1100);

      await vi.advanceTimersByTimeAsync(749);
      expect(room.getState(1849).transport.status).toBe("running");

      await vi.advanceTimersByTimeAsync(1);
      expect(room.getState(1850).transport).toMatchObject({
        status: "stopped",
        action: "stop",
        sequenceId: 2,
        stopReason: "auto-playback-ended"
      });
      const stopCommands = adapterMessages
        .map((message) => JSON.parse(message))
        .filter((message) => message.type === "transportCommand" && message.action === "stop");
      expect(stopCommands).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not auto-stop while a second adapter has not started playing yet", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(1000);
      const adapterMessages: string[] = [];
      const room = new RoomController("ABC123", "http://room", "http://host", 100);
      const host = room.addClient(undefined, {
        type: "clientHello",
        deviceName: "Host",
        role: "host",
        capabilities: []
      }, 1000);
      const fastAdapter = room.addClient(fakeSocket([]), {
        type: "clientHello",
        deviceName: "Songsterr",
        role: "desktop-adapter",
        capabilities: [{ app: "songsterr", canPlay: true, canStop: true }]
      }, 1000);
      const slowAdapter = room.addClient(fakeSocket(adapterMessages), {
        type: "clientHello",
        deviceName: "MuseScore",
        role: "desktop-adapter",
        capabilities: [{ app: "musescore", canPlay: true, canStop: true }]
      }, 1000);

      room.handleMessage(host.id, {
        type: "currentSongUpdate",
        index: 1,
        total: 1,
        updatedAt: 1000,
        song: {
          id: "song-1",
          title: "Song Without Duration",
          sourceType: "musescore"
        }
      }, 1000);
      room.handleMessage(host.id, {
        type: "safetyUpdate",
        armed: true,
        updatedAt: 1000
      }, 1000);
      adapterMessages.length = 0;

      room.handleMessage(host.id, {
        type: "transportRequest",
        action: "play",
        requestedAt: 1000
      }, 1000);

      await vi.advanceTimersByTimeAsync(100);
      expect(room.getState(1100).transport.status).toBe("running");

      // MuseScore hasn't reported anything since Play (still mid Windows
      // automation), but it's still ready=true with a lingering "stopped" status
      // from before Play. Songsterr blips through playing then stopped quickly.
      room.handleMessage(slowAdapter.id, {
        type: "adapterStatus",
        app: "musescore",
        ready: true,
        playback: "stopped"
      }, 1100);
      room.handleMessage(fastAdapter.id, {
        type: "adapterStatus",
        app: "songsterr",
        ready: true,
        playback: "playing"
      }, 1100);
      room.handleMessage(fastAdapter.id, {
        type: "adapterStatus",
        app: "songsterr",
        ready: true,
        playback: "stopped"
      }, 1100);

      await vi.advanceTimersByTimeAsync(1000);
      expect(room.getState(2100).transport.status).toBe("running");

      // Once MuseScore actually starts and later stops, the room can auto-stop.
      room.handleMessage(slowAdapter.id, {
        type: "adapterStatus",
        app: "musescore",
        ready: true,
        playback: "playing"
      }, 2100);
      room.handleMessage(slowAdapter.id, {
        type: "adapterStatus",
        app: "musescore",
        ready: true,
        playback: "stopped"
      }, 2100);

      // A ready adapter that connects after the downbeat did not participate
      // in this run and must not hold the room open forever.
      const lateAdapter = room.addClient(fakeSocket([]), {
        type: "clientHello",
        deviceName: "Late Songsterr",
        role: "desktop-adapter",
        capabilities: [{ app: "songsterr", canPlay: true, canStop: true }]
      }, 2100);
      room.handleMessage(lateAdapter.id, {
        type: "adapterStatus",
        app: "songsterr",
        ready: true,
        playback: "stopped"
      }, 2100);

      await vi.advanceTimersByTimeAsync(750);
      expect(room.getState(2850).transport).toMatchObject({
        status: "stopped",
        stopReason: "auto-playback-ended"
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects current song updates from companions", () => {
    const room = new RoomController("ABC123", "http://room", "http://host", 1500);
    const companion = room.addClient(undefined, {
      type: "clientHello",
      deviceName: "Phone",
      role: "companion",
      capabilities: []
    }, 1000);

    room.handleMessage(companion.id, {
      type: "currentSongUpdate",
      index: 0,
      total: 1,
      updatedAt: 1200,
      song: {
        id: "song-1",
        title: "Unauthorized Song",
        sourceType: "other"
      }
    }, 1200);

    expect(room.getState(1300).currentSong).toBeUndefined();
  });

  it("lets the host publish a shared setlist", () => {
    const room = new RoomController("ABC123", "http://room", "http://host", 1500);
    const host = room.addClient(undefined, {
      type: "clientHello",
      deviceName: "Host",
      role: "host",
      capabilities: []
    }, 1000);

    room.handleMessage(host.id, {
      type: "setlistUpdate",
      updatedAt: 1200,
      songs: [
        { id: "one", title: "One", sourceType: "songsterr", source: "https://songsterr.com/a/song" },
        { id: "two", title: "Two", sourceType: "musescore", source: "Two.mscz" }
      ]
    }, 1200);

    expect(room.getState(1300).setlist).toMatchObject({
      leaderId: host.id,
      updatedAt: 1200,
      songs: [
        { title: "One", sourceType: "songsterr" },
        { title: "Two", sourceType: "musescore" }
      ]
    });
  });

  it("rejects oversized setlists without replacing the current setlist", () => {
    const hostMessages: string[] = [];
    const room = new RoomController("ABC123", "http://room", "http://host", 1500);
    const host = room.addClient(fakeSocket(hostMessages), {
      type: "clientHello",
      deviceName: "Host",
      role: "host",
      capabilities: []
    }, 1000);

    room.handleMessage(host.id, {
      type: "setlistUpdate",
      updatedAt: 1100,
      songs: [{ id: "kept", title: "Keep me", sourceType: "other" }]
    }, 1100);
    hostMessages.length = 0;

    room.handleMessage(host.id, {
      type: "setlistUpdate",
      updatedAt: 1200,
      songs: Array.from({ length: MAX_SETLIST_SONGS + 1 }, (_, index) => ({
        id: `song-${index}`,
        title: `Song ${index}`,
        sourceType: "other" as const
      }))
    }, 1200);

    expect(room.getState(1300).setlist.songs.map((song) => song.id)).toEqual(["kept"]);
    expect(hostMessages.map((message) => JSON.parse(message))).toContainEqual({
      type: "error",
      message: `A setlist can contain at most ${MAX_SETLIST_SONGS} songs.`
    });
  });

  it("lets the host arm playback and change control mode", () => {
    const room = new RoomController("ABC123", "http://room", "http://host", 1500);
    const host = room.addClient(undefined, {
      type: "clientHello",
      deviceName: "Host",
      role: "host",
      capabilities: []
    }, 1000);

    room.handleMessage(host.id, {
      type: "safetyUpdate",
      armed: true,
      controlMode: "everyone-can-stop",
      updatedAt: 1200
    }, 1200);

    expect(room.getState(1300).safety).toMatchObject({
      armed: true,
      controlMode: "everyone-can-stop",
      leaderId: host.id
    });
  });

  it("keeps the band playing when the active leader disconnects", () => {
    const adapterMessages: string[] = [];
    const adapterSocket = fakeSocket(adapterMessages);
    const room = new RoomController("ABC123", "http://room", "http://host", 1500);
    const host = room.addClient(undefined, {
      type: "clientHello",
      deviceName: "Host",
      role: "host",
      capabilities: []
    }, 1000);
    room.addClient(adapterSocket, {
      type: "clientHello",
      deviceName: "MuseScore",
      role: "desktop-adapter",
      capabilities: [{ app: "musescore", canPlay: true, canStop: true }]
    }, 1000);

    room.handleMessage(host.id, {
      type: "safetyUpdate",
      armed: true,
      updatedAt: 1100
    }, 1100);
    room.handleMessage(host.id, {
      type: "transportRequest",
      action: "play",
      requestedAt: 1200
    }, 1200);

    room.removeClient(host.id);

    const stopCommand = adapterMessages
      .map((message) => JSON.parse(message))
      .find((message) => message.type === "transportCommand" && message.action === "stop");
    expect(stopCommand).toBeUndefined();
    expect(room.getState(1300).transport).toMatchObject({
      status: "scheduled",
      action: "play",
      leaderId: host.id
    });
  });

  it("lets a reconnected host stop a run whose leader is gone", () => {
    const adapterMessages: string[] = [];
    const room = new RoomController("ABC123", "http://room", "http://host", 1500);
    const host = room.addClient(undefined, {
      type: "clientHello",
      deviceName: "Host",
      role: "host",
      capabilities: []
    }, 1000);
    room.addClient(fakeSocket(adapterMessages), {
      type: "clientHello",
      deviceName: "MuseScore",
      role: "desktop-adapter",
      capabilities: [{ app: "musescore", canPlay: true, canStop: true }]
    }, 1000);

    room.handleMessage(host.id, { type: "safetyUpdate", armed: true, updatedAt: 1100 }, 1100);
    room.handleMessage(host.id, { type: "transportRequest", action: "play", requestedAt: 1200 }, 1200);
    room.removeClient(host.id);

    // The same laptop comes back as a new client, and can still call the room off.
    const rejoined = room.addClient(undefined, {
      type: "clientHello",
      deviceName: "Host",
      role: "host",
      capabilities: []
    }, 5000);
    room.handleMessage(rejoined.id, { type: "transportRequest", action: "stop", requestedAt: 5100 }, 5100);

    expect(room.getState(5200).transport).toMatchObject({
      status: "stopped",
      stopReason: "manual",
      leaderId: rejoined.id
    });
    const stopCommand = adapterMessages
      .map((message) => JSON.parse(message))
      .find((message) => message.type === "transportCommand" && message.action === "stop");
    expect(stopCommand).toMatchObject({ action: "stop" });
  });

  it("evicts clients that have gone silent past the idle timeout", () => {
    const room = new RoomController("ABC123", "http://room", "http://host", 1500);
    const stale = room.addClient(undefined, {
      type: "clientHello",
      deviceName: "Ghost",
      role: "companion",
      capabilities: []
    }, 1000);
    const fresh = room.addClient(undefined, {
      type: "clientHello",
      deviceName: "Live",
      role: "companion",
      capabilities: []
    }, 1000);

    // Keep the "fresh" client alive with a recent message.
    room.handleMessage(fresh.id, { type: "clockSync", clientSentAt: 20_000 }, 20_000);

    // 15s later: stale client (last seen at 1000) is well past the 12s timeout,
    // fresh client (last seen at 20000) is not.
    room.sweepIdleClients(21_000);

    const ids = room.getState(21_000).clients.map((client) => client.id);
    expect(ids).toContain(fresh.id);
    expect(ids).not.toContain(stale.id);
  });

  it("keeps transport running when the silent client was the leader", () => {
    const adapterMessages: string[] = [];
    const room = new RoomController("ABC123", "http://room", "http://host", 1500);
    const host = room.addClient(undefined, {
      type: "clientHello",
      deviceName: "Host",
      role: "host",
      capabilities: []
    }, 1000);
    room.addClient(fakeSocket(adapterMessages), {
      type: "clientHello",
      deviceName: "MuseScore",
      role: "desktop-adapter",
      capabilities: [{ app: "musescore", canPlay: true, canStop: true }]
    }, 1000);

    room.handleMessage(host.id, { type: "safetyUpdate", armed: true, updatedAt: 1100 }, 1100);
    room.handleMessage(host.id, { type: "transportRequest", action: "play", requestedAt: 1200 }, 1200);

    // The host never sends another message; sweep well past the timeout.
    room.sweepIdleClients(20_000);

    const stopCommand = adapterMessages
      .map((message) => JSON.parse(message))
      .find((message) => message.type === "transportCommand" && message.action === "stop");
    expect(stopCommand).toBeUndefined();
    expect(room.getState(20_000).transport.status).not.toBe("stopped");
    expect(room.getState(20_000).clients.map((client) => client.id)).not.toContain(host.id);
  });
});

describe("RoomController score view", () => {
  const SCORE_ID = "0123456789abcdef0123456789abcdef";
  const songs = [
    { id: "ruins", title: "In Ruins", sourceType: "musescore" as const, source: "In Ruins.mscz" },
    { id: "ghosts", title: "Like Ghosts", sourceType: "musescore" as const, source: "Like Ghosts.mscz" },
    { id: "zombie", title: "Zombie", sourceType: "songsterr" as const, source: "https://www.songsterr.com/a/wsa/x-s1" }
  ];

  function roomWithSetlist(stored = new Set<string>([SCORE_ID])) {
    const room = new RoomController("ABC123", "http://room", "http://host", 1500);
    room.setScoreAvailability((scoreId) => stored.has(scoreId));
    const host = room.addClient(undefined, { type: "clientHello", deviceName: "Host", role: "host", capabilities: [] }, 1000);
    room.handleMessage(host.id, { type: "setlistUpdate", songs, updatedAt: 1001 }, 1001);
    room.handleMessage(host.id, { type: "currentSongUpdate", song: songs[0], index: 1, total: 3, updatedAt: 1002 }, 1002);
    const helper = room.addClient(undefined, {
      type: "clientHello", deviceName: "MuseScore laptop", role: "desktop-adapter",
      capabilities: [{ app: "musescore", canPlay: true, canStop: true }]
    }, 1003);
    return { room, host, helper, stored };
  }

  it("tells every device which export belongs to the current song, and keeps the list out of the client summary", () => {
    const { room, helper } = roomWithSetlist();
    room.handleMessage(helper.id, {
      type: "adapterStatus", app: "musescore", ready: true,
      scores: [
        { songId: "ruins", relativePath: "In Ruins.mscz", status: "ready", scoreId: SCORE_ID },
        { songId: "ghosts", relativePath: "Like Ghosts.mscz", status: "exporting" }
      ]
    }, 1010);

    const state = room.getState(1010);
    expect(state.currentScore).toEqual({ songId: "ruins", status: "ready", scoreId: SCORE_ID });
    expect(state.setlistScores?.map((score) => [score.songId, score.status])).toEqual([
      ["ruins", "ready"],
      ["ghosts", "exporting"]
    ]);
    expect(JSON.stringify(state.clients)).not.toContain(SCORE_ID);
  });

  it("does not call a score ready before the coordinator has its files", () => {
    const { room, helper } = roomWithSetlist(new Set());
    room.handleMessage(helper.id, {
      type: "adapterStatus", app: "musescore", ready: true,
      scores: [{ songId: "ruins", status: "ready", scoreId: SCORE_ID }]
    }, 1010);
    expect(room.getState(1010).currentScore?.status).toBe("exporting");
  });

  it("keeps a published score readable while its helper reconnects", () => {
    const { room, helper } = roomWithSetlist();
    room.handleMessage(helper.id, {
      type: "adapterStatus", app: "musescore", ready: true,
      scores: [{ songId: "ruins", status: "ready", scoreId: SCORE_ID }]
    }, 1010);
    room.getState(1010);
    room.removeClient(helper.id);
    expect(room.getState(1020).currentScore).toMatchObject({ status: "ready", scoreId: SCORE_ID });
  });

  it("explains a missing score, and ignores score lists from anything but a MuseScore helper", () => {
    const { room, helper } = roomWithSetlist();
    expect(room.getState(1005).currentScore).toMatchObject({ status: "missing", detail: expect.stringContaining("No MuseScore helper") });

    const browser = room.addClient(undefined, {
      type: "clientHello", deviceName: "Phone", role: "companion", capabilities: []
    }, 1006);
    room.handleMessage(browser.id, {
      type: "adapterStatus", app: "musescore", ready: true,
      scores: [{ songId: "ruins", status: "ready", scoreId: SCORE_ID }]
    }, 1007);
    expect(room.getState(1007).currentScore?.status).not.toBe("ready");

    room.handleMessage(helper.id, {
      type: "adapterStatus", app: "musescore", ready: true,
      scores: [{ songId: "ruins", status: "failed", detail: "MuseScore crashed" }]
    }, 1010);
    expect(room.getState(1010).currentScore).toMatchObject({ status: "missing", detail: "Export failed: MuseScore crashed" });
    expect(room.isDesktopAdapter(helper.id)).toBe(true);
    expect(room.isDesktopAdapter(browser.id)).toBe(false);
  });

  it("forgets a remembered score once the song points at a different file", () => {
    const { room, host, helper } = roomWithSetlist();
    room.handleMessage(helper.id, {
      type: "adapterStatus", app: "musescore", ready: true,
      scores: [{ songId: "ruins", status: "ready", scoreId: SCORE_ID }]
    }, 1010);
    room.getState(1010);
    room.removeClient(helper.id);
    const retargeted = [{ ...songs[0]!, source: "In Ruins (live).mscz" }, songs[1]!, songs[2]!];
    room.handleMessage(host.id, { type: "setlistUpdate", songs: retargeted, updatedAt: 1020 }, 1020);
    room.handleMessage(host.id, { type: "currentSongUpdate", song: retargeted[0], index: 1, total: 3, updatedAt: 1021 }, 1021);
    expect(room.getState(1022).currentScore?.status).toBe("missing");
  });

  it("keeps a song's last export readable across a coordinator restart", () => {
    const { room, helper } = roomWithSetlist();
    const persisted: PersistedRoomState[] = [];
    room.onPersistedStateChange((state) => persisted.push(state));
    room.handleMessage(helper.id, {
      type: "adapterStatus", app: "musescore", ready: true,
      scores: [{ songId: "ruins", relativePath: "In Ruins.mscz", status: "ready", scoreId: SCORE_ID, exporterVersion: 7 }]
    }, 1010);
    room.getState(1010);
    const saved = JSON.parse(JSON.stringify(persisted.at(-1)));
    expect(saved.scores).toEqual([{ songId: "ruins", scoreId: SCORE_ID, reference: "In Ruins.mscz", exporterVersion: 7 }]);

    const restarted = new RoomController("ABC123", "http://room", "http://host", 1500);
    restarted.setScoreAvailability((scoreId) => scoreId === SCORE_ID);
    expect(restarted.restorePersistedState(saved)).toBe(3);
    expect(restarted.getState(2000).currentScore).toEqual({ songId: "ruins", status: "ready", scoreId: SCORE_ID });

    // A score pointed elsewhere meanwhile, or files the store lost, are not served.
    const moved = { ...saved, setlist: { ...saved.setlist, songs: saved.setlist.songs.map((song: SetlistSong) =>
      song.id === "ruins" ? { ...song, source: "In Ruins v2.mscz" } : song) } };
    const elsewhere = new RoomController("ABC123", "http://room", "http://host", 1500);
    elsewhere.setScoreAvailability(() => true);
    elsewhere.restorePersistedState(moved);
    expect(elsewhere.getState(2000).setlistScores?.[0]).toMatchObject({ songId: "ruins", status: "missing" });
    const emptyStore = new RoomController("ABC123", "http://room", "http://host", 1500);
    emptyStore.setScoreAvailability(() => false);
    emptyStore.restorePersistedState(saved);
    expect(emptyStore.getState(2000).setlistScores?.[0]).toMatchObject({ songId: "ruins", status: "missing" });
  });

  it("has no score view for a song that is not a MuseScore song", () => {
    const { room, host } = roomWithSetlist();
    room.handleMessage(host.id, { type: "currentSongUpdate", song: songs[2], index: 3, total: 3, updatedAt: 1030 }, 1030);
    expect(room.getState(1030).currentScore).toBeUndefined();
  });
});

describe("RoomController Songsterr score imports", () => {
  const LOCAL_ID = "0123456789abcdef0123456789abcdef";
  const IMPORT_ID = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const DRUM_SCORE_ID = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
  const song = {
    id: "zombie",
    title: "Zombie",
    sourceType: "musescore" as const,
    source: "Zombie.mscz",
    songsterrUrl: "https://www.songsterr.com/a/wsa/cranberries-zombie-tab-s27",
    songsterrDrumUrl: "https://www.songsterr.com/a/wsa/cranberries-zombie-drum-tab-s900"
  };

  function roomWithSong(stored = new Set<string>([LOCAL_ID, DRUM_SCORE_ID])) {
    const room = new RoomController("ABC123", "http://room", "http://host", 1500);
    room.setScoreAvailability((scoreId) => stored.has(scoreId));
    const persisted: unknown[] = [];
    room.onPersistedStateChange((state) => persisted.push(state));
    const host = room.addClient(undefined, { type: "clientHello", deviceName: "Host", role: "host", capabilities: [] }, 1000);
    room.handleMessage(host.id, { type: "setlistUpdate", songs: [song], updatedAt: 1001 }, 1001);
    room.handleMessage(host.id, { type: "currentSongUpdate", song, index: 1, total: 1, updatedAt: 1002 }, 1002);
    const helper = room.addClient(undefined, {
      type: "clientHello", deviceName: "MuseScore laptop", role: "desktop-adapter",
      capabilities: [{ app: "musescore", canPlay: true, canStop: true }]
    }, 1003);
    return { room, host, helper, persisted };
  }

  it("records an import of the drummer's Songsterr song beside the local score", () => {
    const { room } = roomWithSong();
    expect(room.recordScoreImport("zombie", "s900", IMPORT_ID, "2026-10-24", 1010)).toEqual({ ok: true, roles: ["drums"] });

    const state = room.getState(1010);
    expect(state.setlist.songs[0]?.scoreImports).toEqual([
      { key: "s900", importId: IMPORT_ID, revision: "2026-10-24", importedAt: 1010 }
    ]);
    expect(state.currentSong?.song?.scoreImports?.[0]?.importId).toBe(IMPORT_ID);
    expect(state.currentScore?.imports).toEqual([expect.objectContaining({
      key: "s900", roles: ["drums"], status: "missing", detail: expect.stringContaining("MuseScore laptop")
    })]);
  });

  it("refuses imports for unknown songs and Songsterr songs the song does not use", () => {
    const { room } = roomWithSong();
    expect(room.recordScoreImport("nope", "s27", IMPORT_ID, undefined, 1010)).toMatchObject({ ok: false });
    expect(room.recordScoreImport("zombie", "s5", IMPORT_ID, undefined, 1010)).toMatchObject({ ok: false });
  });

  it("serves the helper's export of an import, also after the helper is gone", () => {
    const { room, helper, persisted } = roomWithSong();
    room.recordScoreImport("zombie", "s900", IMPORT_ID, undefined, 1010);
    room.handleMessage(helper.id, {
      type: "adapterStatus", app: "musescore", ready: true,
      scores: [
        { songId: "zombie", status: "ready", scoreId: LOCAL_ID },
        { songId: "zombie", status: "exporting", importKey: "s900", importId: IMPORT_ID }
      ]
    }, 1020);
    expect(room.getState(1020).currentScore).toMatchObject({
      status: "ready", scoreId: LOCAL_ID, imports: [expect.objectContaining({ status: "exporting" })]
    });

    room.handleMessage(helper.id, {
      type: "adapterStatus", app: "musescore", ready: true,
      scores: [
        { songId: "zombie", status: "ready", scoreId: LOCAL_ID },
        { songId: "zombie", status: "ready", scoreId: DRUM_SCORE_ID, importKey: "s900", importId: IMPORT_ID }
      ]
    }, 1030);
    room.removeClient(helper.id);
    const state = room.getState(1040);
    expect(state.currentScore?.imports?.[0]).toMatchObject({ status: "ready", scoreId: DRUM_SCORE_ID });
    expect(state.setlist.songs[0]?.scoreImports?.[0]?.scoreId).toBe(DRUM_SCORE_ID);
    expect(JSON.stringify(persisted.at(-1))).toContain(DRUM_SCORE_ID);
  });

  it("keeps the newest exporter's export when a laptop with an older BandCue also exports", () => {
    const OLD_ID = "cccccccccccccccccccccccccccccccc";
    const NEW_LOCAL_ID = "dddddddddddddddddddddddddddddddd";
    const { room, helper, persisted } = roomWithSong(new Set([LOCAL_ID, DRUM_SCORE_ID, OLD_ID, NEW_LOCAL_ID]));
    room.recordScoreImport("zombie", "s900", IMPORT_ID, undefined, 1010);
    const oldLaptop = room.addClient(undefined, {
      type: "clientHello", deviceName: "Band laptop", role: "desktop-adapter",
      capabilities: [{ app: "musescore", canPlay: true, canStop: true }]
    }, 1011);
    const report = (clientId: string, local: string, drums: string, exporterVersion: number | undefined, at: number) =>
      room.handleMessage(clientId, {
        type: "adapterStatus", app: "musescore", ready: true,
        scores: [
          { songId: "zombie", status: "ready", scoreId: local, exporterVersion },
          { songId: "zombie", status: "ready", scoreId: drums, importKey: "s900", importId: IMPORT_ID, exporterVersion }
        ]
      }, at);

    // The old laptop came first; the up-to-date helper's exports replace its.
    report(oldLaptop.id, LOCAL_ID, OLD_ID, undefined, 1020);
    expect(room.getState(1020).currentScore).toMatchObject({ scoreId: LOCAL_ID, imports: [{ scoreId: OLD_ID }] });
    report(helper.id, NEW_LOCAL_ID, DRUM_SCORE_ID, 6, 1030);
    expect(room.getState(1030).currentScore).toMatchObject({ scoreId: NEW_LOCAL_ID, imports: [{ scoreId: DRUM_SCORE_ID }] });

    // The old laptop reporting again (or alone, once the helper left) changes nothing.
    report(oldLaptop.id, LOCAL_ID, OLD_ID, undefined, 1040);
    room.removeClient(helper.id);
    report(oldLaptop.id, LOCAL_ID, "e".repeat(32), undefined, 1050);
    const state = room.getState(1050);
    expect(state.currentScore).toMatchObject({ scoreId: NEW_LOCAL_ID, imports: [{ scoreId: DRUM_SCORE_ID }] });
    expect(state.setlist.songs[0]?.scoreImports?.[0]).toMatchObject({ scoreId: DRUM_SCORE_ID, exporterVersion: 6 });
    expect(JSON.stringify(persisted.at(-1))).toContain('"exporterVersion":6');
    // The room page names the laptop that needs a BandCue update.
    expect(state.clients.find((client) => client.id === oldLaptop.id)?.outdatedExporter).toEqual({ version: 0, newest: 6 });
  });

  it("marks a helper on an older exporter even when the newer exports are gone from the store", () => {
    const { room, helper } = roomWithSong(new Set([LOCAL_ID]));
    room.handleMessage(helper.id, {
      type: "adapterStatus", app: "musescore", ready: true,
      scores: [{ songId: "zombie", status: "ready", scoreId: LOCAL_ID, exporterVersion: 10 }]
    }, 1020);
    expect(room.getState(1020).clients.find((client) => client.id === helper.id)?.outdatedExporter).toBeUndefined();
    room.removeClient(helper.id);
    const oldLaptop = room.addClient(undefined, {
      type: "clientHello", deviceName: "Band laptop", role: "desktop-adapter",
      capabilities: [{ app: "musescore", canPlay: true, canStop: true }]
    }, 1030);
    room.handleMessage(oldLaptop.id, {
      type: "adapterStatus", app: "musescore", ready: true,
      scores: [{ songId: "zombie", status: "ready", scoreId: "c".repeat(32) }]
    }, 1040);
    expect(room.getState(1040).clients.find((client) => client.id === oldLaptop.id)?.outdatedExporter)
      .toEqual({ version: 0, newest: 10 });
  });

  it("never lets a host's stale copy of an import bring back an older export", () => {
    const OLD_ID = "cccccccccccccccccccccccccccccccc";
    const { room, host, helper } = roomWithSong(new Set([LOCAL_ID, DRUM_SCORE_ID, OLD_ID]));
    room.recordScoreImport("zombie", "s900", IMPORT_ID, undefined, 1010);
    room.handleMessage(helper.id, {
      type: "adapterStatus", app: "musescore", ready: true,
      scores: [{ songId: "zombie", status: "ready", scoreId: DRUM_SCORE_ID, importKey: "s900", importId: IMPORT_ID, exporterVersion: 6 }]
    }, 1020);
    room.removeClient(helper.id);

    const stale = { ...song, scoreImports: [{ key: "s900", importId: IMPORT_ID, importedAt: 1010, scoreId: OLD_ID }] };
    room.handleMessage(host.id, { type: "setlistUpdate", songs: [stale], updatedAt: 1030 }, 1030);
    room.handleMessage(host.id, { type: "currentSongUpdate", song: stale, index: 1, total: 1, updatedAt: 1031 }, 1031);
    expect(room.getState(1032).currentScore?.imports?.[0]).toMatchObject({ scoreId: DRUM_SCORE_ID });
  });

  it("keeps imports through host edits that do not mention them, and drops them with their URL", () => {
    const { room, host } = roomWithSong();
    room.recordScoreImport("zombie", "s900", IMPORT_ID, undefined, 1010);
    room.handleMessage(host.id, { type: "setlistUpdate", songs: [{ ...song, notes: "loud" }], updatedAt: 1020 }, 1020);
    room.handleMessage(host.id, { type: "currentSongUpdate", song, index: 1, total: 1, updatedAt: 1021 }, 1021);
    expect(room.getState(1022).setlist.songs[0]?.scoreImports?.[0]?.key).toBe("s900");
    expect(room.getState(1022).currentSong?.song?.scoreImports?.[0]?.key).toBe("s900");

    const withoutDrums = { ...song, songsterrDrumUrl: undefined };
    room.handleMessage(host.id, { type: "setlistUpdate", songs: [withoutDrums], updatedAt: 1030 }, 1030);
    expect(room.getState(1031).setlist.songs[0]?.scoreImports).toBeUndefined();
  });

  it("merges imports a host sends: a stale copy never drops a newer import, a setlist file brings its own back", () => {
    const { room, host } = roomWithSong();
    room.recordScoreImport("zombie", "s900", IMPORT_ID, "2026-10-24", 1010);
    const stale = { ...song, scoreImports: [{ key: "s900", importId: "d".repeat(32), importedAt: 500 }] };
    room.handleMessage(host.id, { type: "setlistUpdate", songs: [stale], updatedAt: 1020 }, 1020);
    expect(room.getState(1021).setlist.songs[0]?.scoreImports).toEqual([
      expect.objectContaining({ key: "s900", importId: IMPORT_ID, importedAt: 1010 })
    ]);

    // A fresh room (another setlist was loaded meanwhile) takes the file's imports.
    const fresh = roomWithSong();
    fresh.room.handleMessage(fresh.host.id, { type: "setlistUpdate", songs: [{ id: "other", title: "Other", sourceType: "musescore", source: "o.mscz" }], updatedAt: 1030 }, 1030);
    const fromFile = { ...song, scoreImports: [{ key: "s900", importId: IMPORT_ID, importedAt: 1010, scoreId: DRUM_SCORE_ID }] };
    fresh.room.handleMessage(fresh.host.id, { type: "setlistUpdate", songs: [fromFile], updatedAt: 1040 }, 1040);
    fresh.room.handleMessage(fresh.host.id, { type: "currentSongUpdate", song: fromFile, index: 1, total: 1, updatedAt: 1041 }, 1041);
    expect(fresh.room.getState(1042).currentScore?.imports?.[0]).toMatchObject({ status: "ready", scoreId: DRUM_SCORE_ID });
  });

  it("gives a Songsterr-only song a score view once it has an import", () => {
    const { room, host } = roomWithSong();
    const songsterrOnly = { id: "creep", title: "Creep", sourceType: "songsterr" as const, source: "https://www.songsterr.com/a/wsa/radiohead-creep-tab-s44" };
    room.handleMessage(host.id, { type: "setlistUpdate", songs: [song, songsterrOnly], updatedAt: 1010 }, 1010);
    room.handleMessage(host.id, { type: "currentSongUpdate", song: songsterrOnly, index: 2, total: 2, updatedAt: 1011 }, 1011);
    expect(room.getState(1012).currentScore).toBeUndefined();

    room.recordScoreImport("creep", "s44", IMPORT_ID, undefined, 1020);
    expect(room.getState(1020).currentScore).toMatchObject({
      songId: "creep", status: "missing", imports: [expect.objectContaining({ key: "s44", roles: ["main"] })]
    });
  });
});

describe("RoomController Songsterr import requests", () => {
  const song = {
    id: "zombie", title: "Zombie", sourceType: "songsterr" as const,
    source: "https://www.songsterr.com/a/wsa/cranberries-zombie-tab-s431"
  };

  function setup() {
    const room = new RoomController("ABC123", "http://room", "http://host", 1500);
    const hostMessages: string[] = [];
    const plusMessages: string[] = [];
    const freeMessages: string[] = [];
    const host = room.addClient(fakeSocket(hostMessages), { type: "clientHello", deviceName: "Host", role: "host", capabilities: [] }, 1000);
    room.handleMessage(host.id, { type: "setlistUpdate", songs: [song], updatedAt: 1001 }, 1001);
    const plus = room.addClient(fakeSocket(plusMessages), {
      type: "clientHello", deviceName: "My Chrome", role: "desktop-adapter",
      capabilities: [{ app: "songsterr", canPlay: true, canStop: true, canImportScores: true }]
    }, 1002);
    const free = room.addClient(fakeSocket(freeMessages), {
      type: "clientHello", deviceName: "Drummer Chrome", role: "desktop-adapter",
      capabilities: [{ app: "songsterr", canPlay: true, canStop: true }]
    }, 1003);
    const parsed = (messages: string[]) => messages.map((message) => JSON.parse(message));
    return { room, host, plus, free, hostMessages: () => parsed(hostMessages), plusMessages: () => parsed(plusMessages), freeMessages: () => parsed(freeMessages) };
  }

  it("hands the host's import to the extensions that can import, and tracks their progress", () => {
    const { room, host, plus, plusMessages, freeMessages } = setup();
    room.handleMessage(host.id, { type: "scoreImportRequest", songId: "zombie" }, 1010);

    const command = plusMessages().find((message) => message.type === "scoreImportCommand");
    expect(command).toMatchObject({ requestId: 1, song: { id: "zombie" } });
    expect(freeMessages().some((message) => message.type === "scoreImportCommand")).toBe(false);
    expect(room.getState(1010).scoreImportJobs).toEqual([{
      songId: "zombie", requestId: 1, requestedAt: 1010,
      devices: [{ clientId: plus.id, deviceName: "My Chrome", state: "running" }]
    }]);

    room.handleMessage(plus.id, { type: "scoreImportProgress", requestId: 1, state: "done", detail: "main tab: imported" }, 1020);
    expect(room.getState(1020).scoreImportJobs?.[0]?.devices[0]).toMatchObject({ state: "done", detail: "main tab: imported" });
  });

  it("counts a browser that leaves mid-import as failed, and ignores progress from others", () => {
    const { room, host, plus, free } = setup();
    room.handleMessage(host.id, { type: "scoreImportRequest", songId: "zombie" }, 1010);
    room.handleMessage(free.id, { type: "scoreImportProgress", requestId: 1, state: "done" }, 1011);
    expect(room.getState(1011).scoreImportJobs?.[0]?.devices).toHaveLength(1);
    room.removeClient(plus.id);
    expect(room.getState(1020).scoreImportJobs?.[0]?.devices[0]).toMatchObject({ state: "failed", detail: expect.stringContaining("left") });
  });

  it("takes progress from the same browser after it rejoined mid-import", () => {
    const { room, host, plus } = setup();
    room.handleMessage(host.id, { type: "scoreImportRequest", songId: "zombie" }, 1010);
    room.removeClient(plus.id);
    const rejoined = room.addClient(fakeSocket([]), {
      type: "clientHello", deviceName: "My Chrome", role: "desktop-adapter",
      capabilities: [{ app: "songsterr", canPlay: true, canStop: true, canImportScores: true }]
    }, 1020);
    room.handleMessage(rejoined.id, { type: "scoreImportProgress", requestId: 1, state: "done", detail: "main tab: imported" }, 1030);
    expect(room.getState(1030).scoreImportJobs?.[0]?.devices[0]).toMatchObject({ clientId: rejoined.id, state: "done" });
  });

  it("refuses non-hosts, songs without Songsterr URLs, and rooms without an importer", () => {
    const { room, host, plus, free, hostMessages, freeMessages } = setup();
    room.handleMessage(free.id, { type: "scoreImportRequest", songId: "zombie" }, 1010);
    expect(freeMessages().at(-1)).toMatchObject({ type: "error" });

    room.handleMessage(host.id, { type: "scoreImportRequest", songId: "nope" }, 1011);
    expect(hostMessages().at(-1)).toMatchObject({ type: "error", message: expect.stringContaining("no Songsterr URL") });

    room.removeClient(plus.id);
    room.handleMessage(host.id, { type: "scoreImportRequest", songId: "zombie" }, 1012);
    expect(hostMessages().at(-1)).toMatchObject({ type: "error", message: expect.stringContaining("Songsterr Plus") });
    expect(room.getState(1012).scoreImportJobs).toBeUndefined();
  });
});

describe("RoomController removing a device", () => {
  const songsterrHello = (deviceName: string) => ({
    type: "clientHello" as const,
    deviceName,
    role: "desktop-adapter" as const,
    capabilities: [{ app: "songsterr" as const, canPlay: true, canStop: true, canSetTempo: true }]
  });
  const types = (messages: string[]) => messages.map((raw) => JSON.parse(raw).type);

  function roomWithStuckPc() {
    const room = new RoomController("ABC123", "http://room", "http://host", 1500);
    const hostMessages: string[] = [];
    const pcMessages: string[] = [];
    const host = room.addClient(fakeSocket(hostMessages), {
      type: "clientHello", deviceName: "Host", role: "host", capabilities: []
    }, 1000, { canHost: true, address: "192.168.1.10" });
    const pc = room.addClient(fakeSocket(pcMessages), songsterrHello("Songsterr (Windows)"), 1000, { address: "192.168.1.20" });
    room.handleMessage(host.id, { type: "currentSongUpdate", updatedAt: 1010, song: {
      id: "zombie", title: "Zombie", sourceType: "songsterr", source: "https://www.songsterr.com/a/wsa/x-s1", tempoPercent: 92
    } }, 1010);
    room.handleMessage(host.id, { type: "safetyUpdate", armed: true, updatedAt: 1020 }, 1020);
    return { room, host, hostMessages, pc, pcMessages };
  }

  it("lets the band play again once the device that held it up is out", () => {
    const { room, host, hostMessages, pc, pcMessages } = roomWithStuckPc();
    room.handleMessage(host.id, { type: "transportRequest", action: "play", requestedAt: 1030 }, 1030);
    expect(room.getState(1030).transport.status).toBe("stopped");
    expect(lastError(hostMessages)).toContain("Songsterr (Windows) has not applied 92% tempo");

    room.handleMessage(host.id, { type: "removeDevice", clientId: pc.id }, 1040);
    const state = room.getState(1040);
    expect(state.clients.map((client) => client.deviceName)).toEqual(["Host"]);
    expect(state.removedDevices).toEqual([expect.objectContaining({
      deviceName: "Songsterr (Windows)", role: "desktop-adapter", apps: ["songsterr"], connected: true
    })]);
    // Nothing was playing, so there is nothing to stop on it.
    expect(types(pcMessages)).not.toContain("transportCommand");
    expect(types(pcMessages).at(-1)).toBe("deviceRemoved");

    pcMessages.length = 0;
    room.handleMessage(host.id, { type: "transportRequest", action: "play", requestedAt: 1050 }, 1050);
    expect(room.getState(1050).transport.status).toBe("scheduled");
    expect(pcMessages).toEqual([]);
  });

  it("keeps it out when it reconnects, but not another device with the same name", () => {
    const { room, host, pc } = roomWithStuckPc();
    room.handleMessage(host.id, { type: "removeDevice", clientId: pc.id }, 1040);
    room.removeClient(pc.id);
    expect(room.getState(1050).removedDevices).toMatchObject([{ connected: false }]);

    const messages: string[] = [];
    // Node reports an IPv4 peer of a dual-stack socket this way.
    room.addClient(fakeSocket(messages), songsterrHello("Songsterr (Windows)"), 1060, { address: "::ffff:192.168.1.20" });
    expect(types(messages)).toEqual(["serverHello", "deviceRemoved"]);
    expect(room.getState(1060).removedDevices).toMatchObject([{ connected: true }]);
    expect(room.getState(1060).clients).toHaveLength(1);

    const bandmate = room.addClient(undefined, songsterrHello("Songsterr (Windows)"), 1070, { address: "192.168.1.30" });
    expect(room.getState(1070).clients.map((client) => client.id)).toEqual([host.id, bandmate.id]);
  });

  it("lets it back in with the status and clock it reported meanwhile", () => {
    const { room, host, pc, pcMessages } = roomWithStuckPc();
    room.handleMessage(host.id, { type: "removeDevice", clientId: pc.id }, 1040);
    pcMessages.length = 0;

    // It stays connected: its clock is answered, its reports are kept.
    room.handleMessage(pc.id, { type: "clockSync", clientSentAt: 5 }, 1050);
    room.handleMessage(pc.id, { type: "clockStatus", rttMs: 8, offsetMs: 3, jitterMs: 1, sampleCount: 9 }, 1060);
    room.handleMessage(pc.id, {
      type: "adapterStatus", app: "songsterr", ready: true,
      tempo: { requestedPercent: 92, appliedPercent: 92, state: "applied" }
    }, 1070);
    expect(types(pcMessages)).toEqual(["clockSyncResult"]);

    const [removed] = room.getState(1080).removedDevices ?? [];
    room.handleMessage(host.id, { type: "readmitDevice", removedId: removed!.id }, 1080);
    expect(types(pcMessages).at(-1)).toBe("roomState");
    const state = room.getState(1080);
    expect(state.removedDevices).toBeUndefined();
    expect(state.clients.find((client) => client.id === pc.id)).toMatchObject({
      status: { ready: true, tempo: { appliedPercent: 92 } },
      clock: { rttMs: 8, sampleCount: 9 }
    });
    room.handleMessage(host.id, { type: "transportRequest", action: "play", requestedAt: 1090 }, 1090);
    expect(room.getState(1090).transport.status).toBe("scheduled");
  });

  it("stops a player it takes out in the middle of a song", () => {
    const { room, host, pc, pcMessages } = roomWithStuckPc();
    room.handleMessage(pc.id, {
      type: "adapterStatus", app: "songsterr", ready: true,
      tempo: { requestedPercent: 92, appliedPercent: 92, state: "applied" }
    }, 1030);
    room.handleMessage(host.id, { type: "transportRequest", action: "play", requestedAt: 1040 }, 1040);
    const play = room.getState(1040).transport;
    expect(play.status).toBe("scheduled");
    pcMessages.length = 0;

    room.handleMessage(host.id, { type: "removeDevice", clientId: pc.id }, 1050);
    const sent = pcMessages.map((raw) => JSON.parse(raw));
    expect(sent.map((message) => message.type)).toEqual(["transportCommand", "deviceRemoved"]);
    expect(sent[0]).toMatchObject({ action: "stop", sequenceId: play.sequenceId + 1, scheduledServerTime: 1050 });
    // The band plays on.
    expect(room.getState(1060).transport).toMatchObject({ status: "scheduled", sequenceId: play.sequenceId });
  });

  it("ignores what a removed device asks for", () => {
    const { room, host, hostMessages, pc, pcMessages } = roomWithStuckPc();
    room.handleMessage(host.id, { type: "safetyUpdate", controlMode: "everyone-can-stop", updatedAt: 1030 }, 1030);
    room.handleMessage(host.id, { type: "removeDevice", clientId: pc.id }, 1040);
    room.handleMessage(host.id, { type: "transportRequest", action: "play", requestedAt: 1050 }, 1050);
    hostMessages.length = 0;

    room.handleMessage(pc.id, { type: "transportRequest", action: "stop", requestedAt: 1060 }, 1060);
    room.handleMessage(pc.id, { type: "externalCue", action: "stop", cueAtServerTime: 1060 }, 1060);
    expect(room.getState(1060).transport.status).toBe("scheduled");
    expect(lastError(pcMessages)).toContain("removed this device");
    expect(hostMessages).toEqual([]);
  });

  it("is up to the host, and never removes a host page", () => {
    const { room, host, hostMessages, pc } = roomWithStuckPc();
    const phoneMessages: string[] = [];
    const phone = room.addClient(fakeSocket(phoneMessages), {
      type: "clientHello", deviceName: "Phone", role: "companion", capabilities: []
    }, 1030, { address: "192.168.1.40" });
    room.handleMessage(phone.id, { type: "removeDevice", clientId: pc.id }, 1040);
    expect(lastError(phoneMessages)).toContain("Only a host");
    room.handleMessage(host.id, { type: "removeDevice", clientId: host.id }, 1050);
    expect(lastError(hostMessages)).toContain("cannot be removed");
    expect(room.getState(1050).clients).toHaveLength(3);

    room.handleMessage(host.id, { type: "removeDevice", clientId: pc.id }, 1060);
    const [removed] = room.getState(1060).removedDevices ?? [];
    room.handleMessage(phone.id, { type: "readmitDevice", removedId: removed!.id }, 1070);
    expect(room.getState(1070).removedDevices).toHaveLength(1);
  });

  it("forgets the connection of a removed device that went silent", () => {
    const { room, host, pc } = roomWithStuckPc();
    room.handleMessage(host.id, { type: "removeDevice", clientId: pc.id }, 1040);
    room.markAlive(host.id, 20_000);
    room.sweepIdleClients(20_000);
    expect(room.getState(20_000).removedDevices).toMatchObject([{ connected: false }]);
    expect(room.getState(20_000).clients).toHaveLength(1);
  });

  it("keeps network addresses to itself", () => {
    const { room, host, pc } = roomWithStuckPc();
    room.handleMessage(host.id, { type: "removeDevice", clientId: pc.id }, 1040);
    expect(JSON.stringify(room.getState(1040))).not.toContain("192.168.1.");
  });
});

describe("RoomController external cue", () => {
  function roomWithHostAndAdapter() {
    const room = new RoomController("ABC123", "http://room", "http://host", 1500);
    const hostMessages: string[] = [];
    const adapterMessages: string[] = [];
    const host = room.addClient(fakeSocket(hostMessages), {
      type: "clientHello",
      deviceName: "Host",
      role: "host",
      capabilities: []
    }, 1000);
    const adapter = room.addClient(fakeSocket(adapterMessages), {
      type: "clientHello",
      deviceName: "MuseScore laptop",
      role: "desktop-adapter",
      capabilities: [{ app: "musescore", canPlay: true, canStop: true }]
    }, 1000);
    return { room, host, adapter, hostMessages, adapterMessages };
  }

  function parsed(messages: string[], type: string) {
    return messages
      .map((message) => JSON.parse(message) as { type: string })
      .filter((message) => message.type === type);
  }

  it("relays a cue to the host instead of starting playback itself", () => {
    const { room, adapter, hostMessages } = roomWithHostAndAdapter();

    room.handleMessage(adapter.id, {
      type: "externalCue",
      cueAtServerTime: 1950
    }, 2000);

    // The room must not start on the adapter's word: who may start playback is a
    // room policy, and a pedal press grants no new authority.
    expect(room.getState(2000).transport.status).toBe("stopped");
    expect(parsed(hostMessages, "externalCue")).toEqual([
      { type: "externalCue", cueAtServerTime: 1950, source: "MuseScore laptop" }
    ]);
  });

  it("keeps the adapter's action and label when it supplies them", () => {
    const { room, adapter, hostMessages } = roomWithHostAndAdapter();

    room.handleMessage(adapter.id, {
      type: "externalCue",
      action: "stop",
      cueAtServerTime: 1950,
      source: "ctrl+alt+p on MASTASURFACE"
    }, 2000);

    expect(parsed(hostMessages, "externalCue")[0]).toMatchObject({
      action: "stop",
      source: "ctrl+alt+p on MASTASURFACE"
    });
  });

  it("rejects a stale cue rather than starting the room far too early", () => {
    const { room, adapter, hostMessages, adapterMessages } = roomWithHostAndAdapter();

    room.handleMessage(adapter.id, {
      type: "externalCue",
      cueAtServerTime: 1000
    }, 9000);

    expect(parsed(hostMessages, "externalCue")).toEqual([]);
    expect(parsed(adapterMessages, "error")).toHaveLength(1);
  });

  it("rejects a cue stamped in the future", () => {
    const { room, adapter, hostMessages } = roomWithHostAndAdapter();

    room.handleMessage(adapter.id, {
      type: "externalCue",
      cueAtServerTime: 5000
    }, 2000);

    expect(parsed(hostMessages, "externalCue")).toEqual([]);
  });

  it("accepts small clock-estimation lead and normalizes it to coordinator time", () => {
    const { room, adapter, hostMessages, adapterMessages } = roomWithHostAndAdapter();

    room.handleMessage(adapter.id, {
      type: "externalCue",
      action: "toggle-arm",
      cueAtServerTime: 2015
    }, 2000);

    expect(parsed(adapterMessages, "error")).toEqual([]);
    expect(parsed(hostMessages, "externalCue")).toContainEqual({
      type: "externalCue",
      action: "toggle-arm",
      cueAtServerTime: 2000,
      source: "MuseScore laptop"
    });
  });

  it("still rejects a timestamp beyond the clock-skew tolerance", () => {
    const { room, adapter, hostMessages, adapterMessages } = roomWithHostAndAdapter();

    room.handleMessage(adapter.id, {
      type: "externalCue",
      action: "stop",
      cueAtServerTime: 2000 + EXTERNAL_HOTKEY_FUTURE_TOLERANCE_MS + 1
    }, 2000);

    expect(parsed(hostMessages, "externalCue")).toEqual([]);
    expect(parsed(adapterMessages, "error")).toHaveLength(1);
  });

  it("tells the adapter when no host is there to act on the cue", () => {
    const room = new RoomController("ABC123", "http://room", "http://host", 1500);
    const adapterMessages: string[] = [];
    const adapter = room.addClient(fakeSocket(adapterMessages), {
      type: "clientHello",
      deviceName: "MuseScore laptop",
      role: "desktop-adapter",
      capabilities: [{ app: "musescore", canPlay: true, canStop: true }]
    }, 1000);

    room.handleMessage(adapter.id, {
      type: "externalCue",
      cueAtServerTime: 1950
    }, 2000);

    expect(parsed(adapterMessages, "error")).toHaveLength(1);
  });

  it("still relays in host-only mode, because the host is the one who acts", () => {
    const { room, host, adapter, hostMessages } = roomWithHostAndAdapter();
    room.handleMessage(host.id, {
      type: "safetyUpdate",
      controlMode: "host-only",
      updatedAt: 1100
    }, 1100);

    room.handleMessage(adapter.id, {
      type: "externalCue",
      cueAtServerTime: 1950
    }, 2000);

    // The whole point of relaying: an adapter's own transportRequest would be
    // refused here, so a pedal would be dead in host-only mode.
    expect(parsed(hostMessages, "externalCue")).toHaveLength(1);
  });
});

/** The text of the latest `error` message a fake socket received. */
function lastError(messages: string[]): string {
  const errors = messages.map((raw) => JSON.parse(raw)).filter((message) => message.type === "error");
  return String(errors.at(-1)?.message ?? "");
}

function fakeSocket(messages: string[]): WebSocket {
  return {
    OPEN: 1,
    readyState: 1,
    send: (message: string) => {
      messages.push(message);
    }
  } as unknown as WebSocket;
}
