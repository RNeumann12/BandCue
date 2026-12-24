import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import WebSocket, { WebSocketServer } from "ws";
import { RoomController } from "../server/room.js";
import type { ClientMessage, SetlistSong } from "../shared/protocol.js";

// The helper starts on import, so it is tested as what it is: a process of its
// own, between a real room and a stand-in for the MuseScore plugin. It is told
// to look for a program that does not exist, so it can never find a window to
// send keys to.

type Message = Record<string, unknown> & { type: string };

const HELPER = "src/adapters/musescore-windows.ts";

async function until<T>(what: string, probe: () => T | undefined | false, timeoutMs = 10_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = probe();
    if (value) {
      return value;
    }
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${what}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/** The tests run side by side, so each one hands in its own way to clean up. */
type OnFinished = typeof onTestFinished;

async function startRehearsal(songs: SetlistSong[], onFinished: OnFinished, countInMs = 1200) {
  const room = new RoomController("ABC123", "http://room", "http://host", countInMs);
  const server = createServer();
  const sockets = new WebSocketServer({ server });
  sockets.on("connection", (socket) => {
    let clientId: string | undefined;
    socket.on("message", (raw) => {
      const message = JSON.parse(raw.toString()) as ClientMessage;
      if (message.type === "clientHello") {
        clientId = room.addClient(socket, message, Date.now()).id;
      } else if (clientId) {
        room.handleMessage(clientId, message, Date.now());
      }
    });
    socket.on("close", () => clientId && room.removeClient(clientId));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const bridgePort = await freePort();
  const folder = mkdtempSync(join(tmpdir(), "bandcue-helper-"));

  const helper: ChildProcess = spawn(process.execPath, [
    "--import", "tsx", HELPER,
    "--room", `http://127.0.0.1:${(server.address() as AddressInfo).port}/?token=TEST`,
    "--name", "MuseScore", "--bridge-port", String(bridgePort), "--score-folder", folder,
    "--process-match", "^NoSuchProgramForBandCueTests$",
    "--plugin-setup", "false", "--plugin-autostart", "false", "--warm-up", "false", "--no-score-export"
  ], { stdio: "ignore", env: { ...process.env, BANDCUE_MUSESCORE_PLUGIN_SETUP: "0", BANDCUE_MUSESCORE_FOLDERS: "" } });
  onFinished(async () => {
    const exited = new Promise((resolve) => helper.once("exit", resolve));
    if (helper.exitCode === null && helper.kill()) {
      await exited;
    }
    sockets.close();
    server.close();
    server.closeAllConnections();
    rmSync(folder, { recursive: true, force: true });
  });

  const host = room.addClient(undefined, {
    type: "clientHello", deviceName: "Host", role: "host", capabilities: []
  }, Date.now(), { canHost: true });
  // A host stays in the room only while it is heard from.
  const alive = setInterval(() => tell({ type: "clockSync", clientSentAt: Date.now() }), 1000);
  onFinished(() => clearInterval(alive));
  const tell = (message: ClientMessage) => room.handleMessage(host.id, message, Date.now());
  const state = () => room.getState(Date.now());
  const device = () => state().clients.find((client) => client.deviceName === "MuseScore");
  const select = (song: SetlistSong) => tell({
    type: "currentSongUpdate", song, index: songs.indexOf(song) + 1, total: songs.length, updatedAt: Date.now()
  });

  /** Attaches a plugin the way MuseScore's would; `tracks` is what version 2.1 added. */
  async function attachPlugin({ tracks = true, playing = false, instanceId = "plugin-1" } = {}) {
    const received: Message[] = [];
    let playback = playing ? "playing" : "stopped";
    let tempo = 100;
    const live = new WebSocket(`ws://127.0.0.1:${bridgePort}`);
    const send = (message: Message) => live.send(JSON.stringify(message));
    const status = (withPlayback = false) => send({
      type: "status", ready: true, playReady: true, title: "Score", version: "test", canOpenScores: true, instanceId,
      ...(tracks ? { tracksPlayback: true } : {}),
      ...(withPlayback ? { playback } : {}),
      tempo: { requestedPercent: tempo, appliedPercent: tempo, state: "applied", detail: "test" }
    });
    let pending: Message | undefined;
    const execute = (command: Message) => {
      if (pending !== command) {
        return;
      }
      pending = undefined;
      playback = command.action === "play" ? "playing" : "stopped";
      send({ type: "result", sequenceId: command.sequenceId, status: "succeeded", playback, controlPath: "musescore-plugin" });
      status(true);
    };
    live.on("message", (raw) => {
      const message = JSON.parse(raw.toString()) as Message;
      if (message.type === "ping") {
        return;
      }
      received.push(message);
      const song = message.currentSong as SetlistSong | undefined;
      if (["hello", "song", "command"].includes(message.type)) {
        tempo = song?.tempoPercent ?? 100;
        status();
      }
      if (message.type === "command") {
        pending = message;
        send({ type: "claim", sequenceId: message.sequenceId, controlPath: "musescore-plugin" });
        const delay = message.action === "play" ? (message.dueLocalAt as number) - Date.now() : 0;
        setTimeout(() => execute(message), Math.max(0, delay));
      }
    });
    // Listening first: the helper says hello in the same breath as it accepts.
    await new Promise((resolve, reject) => live.once("open", resolve).once("error", reject));
    status(true);
    const keepAlive = setInterval(() => status(), 1000);
    onFinished(() => clearInterval(keepAlive));
    return {
      received,
      of: (type: string) => received.filter((message) => message.type === type),
      tempo: () => tempo,
      songEnds: () => {
        playback = "stopped";
        status(true);
      },
      detach: () => {
        clearInterval(keepAlive);
        live.close();
      }
    };
  }

  tell({ type: "setlistUpdate", songs, updatedAt: Date.now() });
  select(songs[0]);
  await until("the helper to join and sync its clock", () => (device()?.clock?.sampleCount ?? 0) >= 3, 20_000);
  return {
    state,
    device,
    select,
    attachPlugin,
    /** A connection the plugin has given up on: it is open, and nobody is there. */
    attachNobody: async () => {
      const socket = new WebSocket(`ws://127.0.0.1:${bridgePort}`);
      await new Promise((resolve, reject) => socket.once("open", resolve).once("error", reject));
    },
    remove: () => tell({ type: "removeDevice", clientId: device()!.id }),
    letBackIn: () => tell({ type: "readmitDevice", removedId: state().removedDevices![0].id }),
    play: () => tell({ type: "transportRequest", action: "play", requestedAt: Date.now(), arm: true }),
    stop: () => tell({ type: "transportRequest", action: "stop", requestedAt: Date.now() }),
    running: () => until("the song to run", () => state().transport.status === "running")
  };
}

const score = (id: string, extra: Partial<SetlistSong> = {}): SetlistSong => ({
  id, title: id, sourceType: "musescore", source: `${id}.mscz`, ...extra
});

// The helper is a Windows program: without PowerShell it has nothing to run.
describe.skipIf(process.platform !== "win32").concurrent("MuseScore helper while a song runs", () => {
  it("leaves the running song alone when the next one is selected, and sees it end", async ({ onTestFinished: onFinished }) => {
    const [first, next] = [score("first", { tempoPercent: 90 }), score("next", { tempoPercent: 60, startMeasure: 9 })];
    const band = await startRehearsal([first, next], onFinished);
    const plugin = await band.attachPlugin();
    await until("the first song's tempo", () => band.device()?.status?.tempo?.requestedPercent === 90);
    band.play();
    await band.running();
    await until("MuseScore to report playing", () => band.device()?.status?.playback === "playing");

    plugin.received.length = 0;
    band.select(next);
    await wait(700);
    expect(plugin.received).toEqual([]);
    expect(plugin.tempo()).toBe(90);

    // A plugin that has to reconnect mid-song is set to the running song, too.
    plugin.detach();
    await until("the helper to stop vouching for playback", () => band.device()?.status?.playback === "unknown");
    const again = await band.attachPlugin({ playing: true });
    await until("hello", () => again.of("hello").length);
    expect(again.of("hello")[0].currentSong).toMatchObject({ id: "first", tempoPercent: 90 });
    await wait(300);
    expect(again.of("prepare")).toEqual([]);
    expect(band.state().transport.status).toBe("running");

    again.songEnds();
    await until("the room to notice the end", () => band.state().transport.status === "stopped");
    expect(band.state().transport.stopReason).toBe("auto-playback-ended");
    await until("the next song's tempo", () => again.tempo() === 60);
    expect(again.of("song").at(-1)).toMatchObject({ startMeasure: 9 });
    expect(again.of("prepare").at(-1)).toMatchObject({ startMeasure: 9 });
  }, 40_000);

  it("ends a song by its length when the plugin cannot tell that it is over", async ({ onTestFinished: onFinished }) => {
    const band = await startRehearsal([score("first", { durationMs: 2000, durationSource: "manual" })], onFinished);
    const plugin = await band.attachPlugin({ tracks: false });
    band.play();
    await band.running();
    await until("the Play to be answered", () => band.device()?.status?.lastCommand?.status === "succeeded");
    expect(plugin.of("command")).toHaveLength(1);
    expect(band.device()?.status?.playback).toBe("unknown");

    await until("the room to end the song", () => band.state().transport.status === "stopped", 6000);
    expect(band.state().transport.stopReason).toBe("auto-duration");
  }, 40_000);

  it("stops MuseScore when the host removes this computer, and is ready again once let back in", async ({ onTestFinished: onFinished }) => {
    const [first, next] = [score("first"), score("next", { tempoPercent: 60 })];
    const band = await startRehearsal([first, next], onFinished);
    const plugin = await band.attachPlugin();
    band.play();
    await band.running();
    await until("MuseScore to report playing", () => band.device()?.status?.playback === "playing");

    band.remove();
    await until("MuseScore to be stopped", () => plugin.of("command").some((command) => command.action === "stop"));
    expect(band.device()).toBeUndefined();
    expect(band.state().transport.status).toBe("running");

    // The band goes on without it.
    band.stop();
    band.select(next);
    band.play();
    await band.running();
    expect(plugin.of("command").map((command) => command.action)).toEqual(["play", "stop"]);
    band.stop();

    band.letBackIn();
    await until("the current song's tempo", () => band.device()?.status?.tempo?.requestedPercent === 60);
    expect(band.device()?.status).toMatchObject({ ready: true, playback: "stopped" });
    band.play();
    await until("MuseScore to play with the band again", () => band.device()?.status?.playback === "playing");
  }, 40_000);

  it("stays out of a song that only uses Songsterr, but still passes a Stop on", async ({ onTestFinished: onFinished }) => {
    const band = await startRehearsal([{
      id: "web", title: "web", sourceType: "songsterr", source: "https://www.songsterr.com/a/wsa/web-tab-s1"
    }], onFinished);
    const plugin = await band.attachPlugin();
    band.play();
    await band.running();
    await wait(300);
    expect(plugin.of("command")).toEqual([]);
    expect(band.device()?.status?.lastCommand).toBeUndefined();

    band.stop();
    await until("the Stop", () => plugin.of("command").length);
    expect(plugin.of("command")).toEqual([expect.objectContaining({ action: "stop" })]);
  }, 40_000);

  it("keeps the plugin when an abandoned connection attempt gets through first, or it reconnects", async ({ onTestFinished: onFinished }) => {
    const band = await startRehearsal([score("first")], onFinished);
    await band.attachNobody();
    const plugin = await band.attachPlugin();
    await until("hello", () => plugin.of("hello").length);
    expect(plugin.of("retire")).toEqual([]);

    // The same plugin on a new connection is not a second copy...
    band.play();
    await band.running();
    const again = await band.attachPlugin({ playing: true });
    await until("hello after the reconnect", () => again.of("hello").length);
    expect(again.of("retire")).toEqual([]);
    // ...but this is, and must not take cues.
    const copy = await band.attachPlugin({ instanceId: "plugin-2" });
    await until("the copy to be retired", () => copy.of("retire").length);
    expect(copy.of("hello")).toEqual([]);
    expect(band.state().transport.status).toBe("running");

    band.stop();
    await until("the Stop", () => again.of("command").length);
    expect(plugin.of("command")).toHaveLength(1);
    expect(copy.of("command")).toEqual([]);
  }, 40_000);

  it("reports a Play that was stopped during its count-in as stopped, not as a failure", async ({ onTestFinished: onFinished }) => {
    const band = await startRehearsal([score("first")], onFinished);
    const plugin = await band.attachPlugin();
    band.play();
    await until("the Play to reach the plugin", () => plugin.of("command").length);
    await wait(300);
    band.stop();
    await until("the Stop to be answered", () => {
      const command = band.device()?.status?.lastCommand;
      return command?.action === "stop" && command.status === "succeeded";
    });
    const stopped = band.state().transport.sequenceId;

    // The false alarm used to come 0.9 s + 5 s after the downbeat.
    const seen = new Set<string>();
    for (const until = Date.now() + 7500; Date.now() < until;) {
      const command = band.device()?.status?.lastCommand;
      seen.add(`${command?.action} #${command?.sequenceId} ${command?.status}`);
      await wait(50);
    }
    expect([...seen]).toEqual([`stop #${stopped} succeeded`]);
  }, 40_000);
});
