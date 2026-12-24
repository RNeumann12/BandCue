import { describe, expect, it } from "vitest";
import {
  MAX_WS_MESSAGE_BYTES,
  parseClientHelloPayload,
  parseClientMessagePayload,
  sanitizeClientHello,
  sanitizeClientMessage
} from "./message-guards.js";

describe("server message guards", () => {
  it("sanitizes a valid client hello and caps capabilities", () => {
    const hello = sanitizeClientHello({
      type: "clientHello",
      deviceName: "  Stage Laptop  ",
      role: "desktop-adapter",
      capabilities: [
        { app: "songsterr", canPlay: true, canStop: true },
        { app: "unknown", canPlay: true, canStop: true },
        ...Array.from({ length: 10 }, () => ({ app: "musescore", canPlay: true, canStop: true }))
      ]
    });

    expect(hello).toMatchObject({
      type: "clientHello",
      deviceName: "Stage Laptop",
      role: "desktop-adapter"
    });
    expect(hello?.capabilities).toHaveLength(8);
    expect(hello?.capabilities.every((capability) => capability.app === "songsterr" || capability.app === "musescore"))
      .toBe(true);
  });

  it("passes the Songsterr import messages and capability through, and nothing malformed", () => {
    expect(sanitizeClientHello({
      type: "clientHello", deviceName: "Chrome", role: "desktop-adapter",
      capabilities: [{ app: "songsterr", canPlay: true, canStop: true, canImportScores: true }]
    })?.capabilities[0]).toEqual({ app: "songsterr", canPlay: true, canStop: true, canImportScores: true });
    expect(sanitizeClientMessage({ type: "scoreImportRequest", songId: "zombie" }))
      .toEqual({ type: "scoreImportRequest", songId: "zombie" });
    expect(sanitizeClientMessage({ type: "scoreImportRequest" })).toBeUndefined();
    expect(sanitizeClientMessage({ type: "scoreImportProgress", requestId: 3, state: "done", detail: "ok" }))
      .toEqual({ type: "scoreImportProgress", requestId: 3, state: "done", detail: "ok" });
    expect(sanitizeClientMessage({ type: "scoreImportProgress", requestId: 3, state: "exploded" })).toBeUndefined();
  });

  it("rejects invalid hello roles and oversized payloads", () => {
    expect(sanitizeClientHello({
      type: "clientHello",
      deviceName: "Bad",
      role: "admin",
      capabilities: []
    })).toBeUndefined();

    expect(parseClientHelloPayload("x".repeat(MAX_WS_MESSAGE_BYTES + 1))).toBeUndefined();
  });

  it("accepts valid mutating messages and rejects malformed ones", () => {
    expect(sanitizeClientMessage({
      type: "transportRequest",
      action: "play",
      requestedAt: 1000
    })).toEqual({
      type: "transportRequest",
      action: "play",
      requestedAt: 1000
    });

    expect(sanitizeClientMessage({
      type: "transportRequest",
      action: "launch",
      requestedAt: 1000
    })).toBeUndefined();

    // Arm-and-play is a Play; "arm" means nothing on a Stop or as a non-boolean.
    expect(sanitizeClientMessage({ type: "transportRequest", action: "play", requestedAt: 1, arm: true }))
      .toMatchObject({ action: "play", arm: true });
    expect(sanitizeClientMessage({ type: "transportRequest", action: "stop", requestedAt: 1, arm: true }))
      .not.toHaveProperty("arm");
    expect(sanitizeClientMessage({ type: "transportRequest", action: "play", requestedAt: 1, arm: "yes" }))
      .not.toHaveProperty("arm");

    expect(sanitizeClientMessage({ type: "clientError", message: `  TypeError:\n boom ${"x".repeat(400)}` }))
      .toEqual({ type: "clientError", message: `TypeError: boom ${"x".repeat(284)}` });
    expect(sanitizeClientMessage({ type: "clientError", message: "   " })).toBeUndefined();
    expect(sanitizeClientMessage({ type: "clientError", message: 42 })).toBeUndefined();

    expect(sanitizeClientMessage({
      type: "externalCue",
      action: "next-song",
      cueAtServerTime: 1950,
      source: "ctrl+alt+p on MASTASURFACE"
    })).toEqual({
      type: "externalCue",
      action: "next-song",
      cueAtServerTime: 1950,
      source: "ctrl+alt+p on MASTASURFACE"
    });

    // Play-only adapters from before multi-action hotkeys omitted the action.
    expect(sanitizeClientMessage({
      type: "externalCue",
      cueAtServerTime: 1950
    })).toEqual({
      type: "externalCue",
      cueAtServerTime: 1950,
      source: undefined
    });

    // Without a usable instant there is nothing to anchor a count-in to.
    expect(sanitizeClientMessage({ type: "externalCue" })).toBeUndefined();
    expect(sanitizeClientMessage({
      type: "externalCue",
      cueAtServerTime: "soon"
    })).toBeUndefined();
    expect(sanitizeClientMessage({
      type: "externalCue",
      action: "delete-setlist",
      cueAtServerTime: 1950
    })).toBeUndefined();

    expect(sanitizeClientMessage({
      type: "externalCue",
      cueAtServerTime: 1950,
      source: "x".repeat(400)
    })).toMatchObject({ source: "x".repeat(120) });

    expect(sanitizeClientMessage({
      type: "adapterStatus",
      ready: true,
      app: "songsterr",
      playback: "invalid"
    })).toEqual({
      type: "adapterStatus",
      ready: true,
      app: "songsterr",
      state: undefined,
      playback: undefined,
      playbackDetail: undefined,
      title: undefined,
      source: undefined,
      durationMs: undefined,
      durationSource: undefined,
      catalog: undefined,
      songMatch: undefined,
      detail: undefined,
      requiredLeadMs: undefined,
      lastCommand: undefined
    });
  });

  it("passes through a numeric requiredLeadMs and drops a non-numeric one", () => {
    expect(sanitizeClientMessage({
      type: "adapterStatus",
      ready: true,
      app: "musescore",
      requiredLeadMs: 1927
    })).toMatchObject({ requiredLeadMs: 1927 });

    expect(sanitizeClientMessage({
      type: "adapterStatus",
      ready: true,
      app: "musescore",
      requiredLeadMs: "soon"
    })).toMatchObject({ requiredLeadMs: undefined });
  });

  it("keeps the measure an adapter reports it started from", () => {
    const command = { action: "play", status: "succeeded", at: 5 };
    expect(sanitizeClientMessage({
      type: "adapterStatus",
      ready: true,
      app: "songsterr",
      lastCommand: { ...command, startMeasure: 8 }
    })).toMatchObject({ lastCommand: { startMeasure: 8 } });

    expect(sanitizeClientMessage({
      type: "adapterStatus",
      ready: true,
      app: "songsterr",
      lastCommand: { ...command, startMeasure: "eight" }
    })).toMatchObject({ lastCommand: { startMeasure: undefined } });
  });

  it("accepts removing and readmitting a device only with an id", () => {
    expect(sanitizeClientMessage({ type: "removeDevice", clientId: "abc", extra: 1 })).toEqual({ type: "removeDevice", clientId: "abc" });
    expect(sanitizeClientMessage({ type: "removeDevice", clientId: "" })).toBeUndefined();
    expect(sanitizeClientMessage({ type: "readmitDevice", removedId: "xyz" })).toEqual({ type: "readmitDevice", removedId: "xyz" });
    expect(sanitizeClientMessage({ type: "readmitDevice", removedId: 7 })).toBeUndefined();
  });

  it("parses only known JSON client messages", () => {
    expect(parseClientMessagePayload(JSON.stringify({
      type: "safetyUpdate",
      armed: true,
      controlMode: "host-only",
      updatedAt: 2000
    }))).toEqual({
      type: "safetyUpdate",
      armed: true,
      controlMode: "host-only",
      updatedAt: 2000
    });

    expect(parseClientMessagePayload("{not json")).toBeUndefined();
    expect(parseClientMessagePayload(JSON.stringify({ type: "unknown" }))).toBeUndefined();
  });
});
