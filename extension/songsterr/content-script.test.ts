import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";

const contentScriptSource = readFileSync(
  fileURLToPath(new URL("./content-script.js", import.meta.url)),
  "utf8"
);

class FakeElement {
  listeners: Record<string, Array<() => void>> = {};

  constructor(
    public textContent = "",
    private readonly attributes: Record<string, string> = {}
  ) {}

  getAttribute(name: string) {
    return this.attributes[name] ?? null;
  }

  setAttribute(name: string, value: string) {
    this.attributes[name] = value;
  }

  removeAttribute(name: string) {
    delete this.attributes[name];
  }

  focus() {}

  blur() {}

  getBoundingClientRect() {
    return { width: 100, height: 20, top: 10 };
  }

  getClientRects() {
    return [this.getBoundingClientRect()];
  }

  addEventListener(type: string, listener: () => void) {
    (this.listeners[type] ??= []).push(listener);
  }

  dispatched: string[] = [];

  dispatchEvent(event: { type?: string }) {
    this.dispatched.push(event?.type ?? "");
    this.emit(event?.type ?? "");
    return true;
  }

  emit(type: string) {
    for (const listener of this.listeners[type] ?? []) {
      listener();
    }
  }

  // Set by a test that needs a gesture target to resolve to a control.
  closestTarget: FakeElement | null = null;

  closest() {
    return this.closestTarget;
  }

  clicks = 0;

  click() {
    this.clicks += 1;
  }

  // Elements handed out by querySelectorAll stand for nodes already in the
  // document; createElement below hands back detached ones.
  isConnected = true;

  children: FakeElement[] = [];
  parentElement: FakeElement | null = null;

  appendChild(child: FakeElement) {
    this.children.push(child);
    child.parentElement = this;
    child.isConnected = true;
    return child;
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  querySelectorAll(selector: string): FakeElement[] {
    const descendants = this.children.flatMap((child) => [child, ...child.querySelectorAll("*")]);
    if (selector === "*") return descendants;
    if (/role=['"]slider['"]/.test(selector)) {
      return descendants.filter((element) =>
        element.getAttribute("role") === "slider" && element.getAttribute("aria-valuenow") !== null
      );
    }
    if (/button/.test(selector)) {
      return descendants.filter((element) => element.getAttribute("data-kind") === "button");
    }
    return [];
  }

  remove() {
    this.isConnected = false;
  }
}

/**
 * A stand-in for Songsterr's rendered tab: one measure-number marker per
 * measure, the play cursor of each staff line, and a staff area that reacts to
 * a click the way the real player does (the cursor jumps to the click).
 */
class FakeTab {
  markers: FakeMeasureMarker[] = [];
  playheads: FakePlayhead[] = [];
  clicks: Array<{ x: number; y: number; types: string[] }> = [];
  scrolledInto: number[] = [];
  // Set to make a click land on a different measure than the one clicked, the
  // way a real player would if our click point were slightly off.
  clickDrift = 0;
  // How far into a measure a click still snaps back to the note before it --
  // what a narrow measure on the real player does.
  snapBackWithin = 0;
  // One node per staff line; markers and the play cursor of a line answer
  // closest("svg") with the same object, exactly like the real per-line <svg>.
  lineNodes: object[] = [];

  constructor(measures: Array<{ measure: number; x: number; line: number }>, lines = 1) {
    for (let line = 0; line < lines; line += 1) {
      this.lineNodes.push({ line });
      this.playheads.push(new FakePlayhead(this, line));
    }
    for (const { measure, x, line } of measures) {
      this.markers.push(new FakeMeasureMarker(this, measure, x, line));
    }
  }

  staffAt(x: number, y: number) {
    const staff = new FakeStaff(this, x, y);
    return staff;
  }

  applyClick(x: number, y: number, types: string[]) {
    this.clicks.push({ x, y, types });
    const line = Math.max(0, Math.round((y - 100) / 100));
    // Where the cursor comes to rest: the real player snaps to the nearest
    // note, which near a barline can be the last note of the measure before.
    const onLine = this.markers.filter((marker) => marker.line === line).sort((a, b) => a.x - b.x);
    const measure = [...onLine].reverse().find((marker) => marker.x <= x);
    const snapsBack = measure && x - measure.x < this.snapBackWithin;
    const previous = snapsBack ? [...onLine].reverse().find((marker) => marker.x < measure.x) : undefined;
    const landedX = previous ? previous.x + 2 : x;
    for (const playhead of this.playheads) {
      playhead.visibility = playhead.line === line ? "visible" : "hidden";
      if (playhead.line === line) {
        playhead.x = landedX + this.clickDrift;
      }
    }
  }
}

class FakeMeasureMarker extends FakeElement {
  constructor(
    private readonly tab: FakeTab,
    public measure: number,
    public x: number,
    public line: number
  ) {
    super(String(measure));
  }

  getBoundingClientRect() {
    const top = 100 + this.line * 100;
    return { left: this.x, top, right: this.x + 10, bottom: top + 14, width: 10, height: 14 };
  }

  closest(selector: string) {
    return selector === "svg" ? (this.tab.lineNodes[this.line] as never) : null;
  }

  scrollIntoView() {
    this.tab.scrolledInto.push(this.measure);
  }
}

class FakePlayhead extends FakeElement {
  x = 0;
  visibility = "hidden";

  constructor(private readonly tab: FakeTab, public line: number) {
    super("");
  }

  getBoundingClientRect() {
    const top = 100 + this.line * 100;
    return { left: this.x, top, right: this.x + 12, bottom: top + 90, width: 12, height: 90 };
  }

  closest(selector: string) {
    return selector === "svg" ? (this.tab.lineNodes[this.line] as never) : null;
  }
}

class FakeStaff extends FakeElement {
  constructor(private readonly tab: FakeTab, private readonly x: number, private readonly y: number) {
    super("");
  }

  dispatchEvent(event: { type?: string }) {
    this.dispatched.push(event?.type ?? "");
    if (event?.type === "click") {
      this.tab.applyClick(this.x, this.y, [...this.dispatched]);
    }
    return true;
  }
}

class FakeSourceControl {
  constructor(private readonly radios: FakeElement[]) {}

  querySelectorAll() {
    return this.radios;
  }
}

class FakeMediaElement extends FakeElement {
  duration = Number.NaN;
}

class FakeKeyboardEvent {
  constructor(public type: string, init: Record<string, unknown> = {}) {
    Object.assign(this, init);
  }
}

// iPadOS reports the *desktop* Safari user agent (Orion included), so the
// content script identifies it by touch points rather than an "iPad" match.
const IPAD_USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15";
// What Orion actually hands its extensions: it hosts *Chrome* extensions, so the
// user agent an extension sees claims Chrome -- on an iPad. Sniffing for
// "AppleWebKit and not Chrome" excluded the one browser this code exists for.
const ORION_EXTENSION_USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

class FakeAudioContext {
  static created = 0;

  state = "suspended";
  sampleRate = 44_100;
  destination = {};
  onstatechange: (() => void) | undefined;
  // Counts silent frames actually sounded -- the step that clears WebKit's
  // per-document gesture restriction.
  sounded = 0;

  constructor() {
    FakeAudioContext.created += 1;
  }

  // Sources still running when the test looks -- the silent keep-alive that
  // stops iPadOS reclaiming an idle session.
  looping = 0;

  createBuffer() {
    return {};
  }

  createGain() {
    return { gain: { value: 1 }, connect: () => {} };
  }

  createBufferSource() {
    const source = {
      buffer: null,
      loop: false,
      connect: () => {},
      start: () => {
        this.sounded += 1;
        if (source.loop) {
          this.looping += 1;
        }
      }
    };
    return source;
  }

  resume() {
    this.state = "running";
    return Promise.resolve();
  }

  suspendFromSystem() {
    this.state = "suspended";
    this.onstatechange?.();
  }
}

function loadContentScript({
  elements = [],
  media = [],
  sourceControl = null,
  ipad = false,
  // Orion's content-script sandbox on iPadOS presents no AudioContext, while the
  // page it is injected into gates audio behind a gesture exactly as assumed.
  webAudio = true,
  // WebKit without touch: the feature is right to stay off, but must say so.
  desktopSafari = false,
  // The Chrome-flavoured user agent Orion hands its extensions on iPadOS.
  orion = false,
  // A touch device that is not Apple: Android Chrome, which has its own adapter
  // and does not gate audio the way WebKit does.
  android = false,
  // "spa" mimics Songsterr's real router: a popstate retitles the document once
  // the new song has loaded. "none" is a router that ignores the route change.
  router = "none",
  tab = null
}: {
  elements?: FakeElement[];
  media?: FakeMediaElement[];
  sourceControl?: FakeSourceControl | FakeElement | null;
  ipad?: boolean;
  webAudio?: boolean;
  desktopSafari?: boolean;
  orion?: boolean;
  android?: boolean;
  router?: "spa" | "none";
  tab?: FakeTab | null;
} = {}) {
  const messages: unknown[] = [];
  // Counts the document-wide element scans, so a test can prove the downbeat
  // does no scanning of its own.
  const scans = { controlQueries: 0 };
  const documentListeners: Record<string, Array<(event: unknown) => void>> = {};
  const document = {
    title: "Song A Tab by Artist",
    documentElement: new FakeElement(),
    body: new FakeElement(),
    activeElement: null,
    visibilityState: "visible",
    addEventListener(type: string, listener: (event: unknown) => void) {
      (documentListeners[type] ??= []).push(listener);
    },
    createElement() {
      const created = new FakeElement();
      created.isConnected = false;
      return created;
    },
    querySelector(selector: string) {
      if (sourceControl && /control-source/.test(selector)) {
        return sourceControl;
      }
      if (selector === "#control-play") {
        return elements.find((element) => element.getAttribute("id") === "control-play") ?? null;
      }
      if (/#c-speed button|#control-speed/.test(selector)) {
        return elements.find((element) => element.getAttribute("data-speed-control") === "true") ?? null;
      }
      if (/role=['"]slider['"]/.test(selector)) {
        return elements.find((element) => element.getAttribute("role") === "slider") ?? null;
      }
      if (/data-tab-control=['"]speed['"]/.test(selector)) {
        return elements.find((element) => element.getAttribute("data-tab-control") === "speed") ?? null;
      }
      return null;
    },
    getElementById() {
      return null;
    },
    querySelectorAll(selector: string) {
      if (selector === "audio, video") {
        return media;
      }
      if (selector === "label[for]") {
        return [];
      }
      if (/data-tab-control='marker'/.test(selector)) {
        return tab?.markers ?? [];
      }
      if (/cursor-playhead/.test(selector)) {
        return tab?.playheads ?? [];
      }
      if (/button/.test(selector)) {
        scans.controlQueries += 1;
      }
      return elements;
    },
    elementFromPoint(x: number, y: number) {
      return tab ? tab.staffAt(x, y) : null;
    }
  };
  const chrome = {
    runtime: {
      // Kept so a test can drive the real handler the background talks to.
      onMessage: {
        listener: undefined as undefined | ((m: any, s: any, r: any) => unknown),
        addListener(fn: (m: any, s: any, r: any) => unknown) {
          chrome.runtime.onMessage.listener = fn;
        }
      },
      sendMessage(message: unknown) {
        messages.push(message);
      }
    }
  };
  let mutationObserver: FakeMutationObserver | undefined;
  class FakeMutationObserver {
    observed = false;
    disconnected = false;

    constructor() {
      mutationObserver = this;
    }

    observe() {
      this.observed = true;
    }

    disconnect() {
      this.disconnected = true;
    }
  }

  const keyEvents: string[] = [];
  // Which keys were actually sent, so a test can tell a Space transport from the
  // Backspace that puts the cursor back at the start.
  const keysPressed: string[] = [];
  const recordKey = (event: { type?: string; key?: unknown }) => {
    if (event?.type === "keydown" && typeof event.key === "string") {
      keysPressed.push(event.key);
    }
  };
  let routedTitles = 0;
  const window = {
    innerHeight: 900,
    dispatchEvent(event: { type?: string; key?: unknown }) {
      keyEvents.push(event?.type ?? "");
      recordKey(event);
      if (event?.type === "popstate" && router === "spa") {
        routedTitles += 1;
        document.title = `Routed Song ${routedTitles} Tab by Artist`;
      }
      return true;
    }
  };
  (document as unknown as { dispatchEvent: (e: { type?: string; key?: unknown }) => boolean }).dispatchEvent = (event) => {
    keyEvents.push(event?.type ?? "");
    recordKey(event);
    return true;
  };

  const toLocation = (href: string) => {
    const url = new URL(href);
    return { href: url.toString(), origin: url.origin, pathname: url.pathname, search: url.search };
  };

  const context: any = {
    chrome,
    document,
    window,
    location: toLocation("https://www.songsterr.com/a/wsa/song-a-tab-s100"),
    // Only what navigateInPage touches; both entry points rewrite the address
    // the same way, which is what lets the failure path put it back.
    history: {
      pushState(_state: unknown, _title: string, url: string) {
        context.location = toLocation(new URL(url, context.location.href).toString());
      },
      replaceState(_state: unknown, _title: string, url: string) {
        context.location = toLocation(new URL(url, context.location.href).toString());
      }
    },
    URL,
    PopStateEvent: class {
      constructor(public type: string, init: Record<string, unknown> = {}) {
        Object.assign(this, init);
      }
    },
    MutationObserver: FakeMutationObserver,
    getComputedStyle: (element?: { visibility?: string }) => ({
      visibility: element?.visibility ?? "visible",
      display: "block"
    }),
    MouseEvent: FakeKeyboardEvent,
    setInterval,
    clearInterval,
    setTimeout,
    clearTimeout,
    KeyboardEvent: FakeKeyboardEvent,
    MouseEvent: FakeMouseEvent,
    HTMLElement: FakeElement,
    Number,
    Date,
    Promise,
    Math,
    RegExp,
    WeakSet
  };
  if (ipad) {
    FakeAudioContext.created = 0;
    context.navigator = {
      userAgent: orion ? ORION_EXTENSION_USER_AGENT : IPAD_USER_AGENT,
      maxTouchPoints: desktopSafari ? 0 : 5
    };
    if (webAudio) {
      context.AudioContext = FakeAudioContext;
    }
  }
  if (android) {
    context.navigator = {
      userAgent:
        "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36",
      maxTouchPoints: 5
    };
    context.AudioContext = FakeAudioContext;
  }

  vm.createContext(context);
  vm.runInContext(contentScriptSource, context);
  // `let` bindings live in the script's lexical scope, not on the context object,
  // so module-level state has to be read by evaluating in the same context.
  const evaluate = (expression: string) => vm.runInContext(expression, context);
  const fireGesture = (type: string, init: Record<string, unknown> = {}) => {
    for (const listener of documentListeners[type] ?? []) {
      listener({ type, isTrusted: true, ...init });
    }
  };
  const overlay = () => document.body.children[0];
  return {
    context,
    messages,
    mutationObserver,
    scans,
    keyEvents,
    evaluate,
    documentListeners,
    fireGesture,
    keysPressed,
    overlay
  };
}

class FakeMouseEvent {
  constructor(public type: string, init: Record<string, unknown> = {}) {
    Object.assign(this, init);
  }
}

describe("Songsterr tempo control", () => {
  it("confirms an exact arbitrary percentage already shown by the player", async () => {
    const speed = new FakeElement("92%", { "aria-label": "Playback speed 92%" });
    const { context } = loadContentScript({ elements: [speed] });
    const result = await new Promise<any>((resolve) => {
      context.chrome.runtime.onMessage.listener(
        { type: "bandcueSetTempo", tempoPercent: 92 },
        {},
        resolve
      );
    });
    expect(result).toMatchObject({ ok: true, requestedPercent: 92, appliedPercent: 92 });
  });

  const setTempo = (context: any, tempoPercent: number) => new Promise<any>((resolve) => {
    context.chrome.runtime.onMessage.listener({ type: "bandcueSetTempo", tempoPercent }, {}, resolve);
  });

  it("reads the speed the player shows, not the range its tooltip describes", async () => {
    // Songsterr's real button: text "100%Tempo", tooltip "…für 15%–175%…".
    // Reading the tooltip made a tab that plays at 100% look like 15%, which on
    // a free account opened the Plus upsell and then blocked every Play.
    const speedButton = new FakeElement("100%Tempo", {
      id: "control-speed",
      title: "Geschwindigkeitspanel öffnen ((S)) | Tempo ändern ((Alt+1–8)) für 15%–175%"
    });
    const { context } = loadContentScript({ elements: [speedButton] });

    const result = await setTempo(context, 100);

    expect(result).toMatchObject({ ok: true, appliedPercent: 100 });
    expect(result.detail).toContain("already selected");
    // Nothing was touched: no upsell to open, nothing to undo.
    expect(speedButton.clicks).toBe(0);
  });

  // Changing speed is a Songsterr Plus feature. A free account has no usable
  // speed control at all, and the play preflight refuses every command until a
  // tempo is applied -- so treating that as a failure kept free accounts from
  // playing a single song.
  it("plays at Songsterr's default when the speed control is Plus-only", async () => {
    const { context } = loadContentScript({ elements: [] });

    const result = await setTempo(context, 100);

    expect(result).toMatchObject({ ok: true, requestedPercent: 100, appliedPercent: 100 });
    expect(result.detail).toContain("Songsterr Plus");
  });

  it("still refuses a non-default tempo it cannot set", async () => {
    const { context } = loadContentScript({ elements: [] });

    const result = await setTempo(context, 80);

    expect(result).toMatchObject({ ok: false, requestedPercent: 80 });
    expect(result.detail).toContain("Songsterr Plus");
  });

  it("treats a speed dialog that never opens as the default tempo, not as broken", async () => {
    // The control is there (Songsterr shows it), but clicking it only offers the
    // upsell, so the dialog with the actual controls never appears.
    const speedButton = new FakeElement("Speed", { "aria-label": "Playback speed" });
    const { context } = loadContentScript({ elements: [speedButton] });

    const result = await setTempo(context, 100);

    expect(speedButton.clicks).toBe(1);
    expect(result).toMatchObject({ ok: true, appliedPercent: 100 });
  });

  it("does not claim the default when the player visibly plays at another speed", async () => {
    // A Plus tab left at 80% with a control we cannot drive must not be reported
    // as playing at 100%.
    const speed = new FakeElement("80%", { "aria-label": "Playback speed 80%" });
    const { context } = loadContentScript({ elements: [speed] });

    const result = await setTempo(context, 100);

    expect(result).toMatchObject({ ok: false, requestedPercent: 100 });
    expect(result.detail).toContain("80%");
  });

  it("sets 92% through Songsterr's custom desktop speed ruler", async () => {
    const speedButton = new FakeElement("100%", { "data-speed-control": "true", "data-kind": "button" });
    const dialog = new FakeElement("", { "data-tab-control": "speed", role: "dialog" });
    const ruler = new FakeElement();
    const slider = new FakeElement("", { role: "slider", "aria-valuenow": "100" });
    ruler.appendChild(slider);
    dialog.appendChild(ruler);
    ruler.addEventListener("mousedown", () => slider.setAttribute("aria-valuenow", "92"));

    const { context } = loadContentScript({ elements: [speedButton, dialog, slider] });
    const result = await new Promise<any>((resolve) => {
      context.chrome.runtime.onMessage.listener(
        { type: "bandcueSetTempo", tempoPercent: 92 },
        {},
        resolve
      );
    });

    expect(speedButton.clicks).toBe(1);
    expect(ruler.dispatched).toContain("mousedown");
    expect(result).toMatchObject({ ok: true, requestedPercent: 92, appliedPercent: 92 });
  });
});

describe("Songsterr content duration discovery", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("uses finite native media duration first", () => {
    const media = new FakeMediaElement();
    media.duration = 184.4;
    const { context } = loadContentScript({ media: [media] });

    expect(context.readSongDurationMs()).toBe(184_400);
  });

  it("falls back to a visible elapsed / total time label", () => {
    const { context } = loadContentScript({
      elements: [new FakeElement("0:00 / 3:04")]
    });

    expect(context.readSongDurationMs()).toBe(184_000);
  });

  it("reads labelled duration text without requiring an elapsed time", () => {
    const { context } = loadContentScript({
      elements: [new FakeElement("Duration 1:02:03")]
    });

    expect(context.readSongDurationMs()).toBe(3_723_000);
  });

  it("ignores a lone unlabeled time because it may be only elapsed position", () => {
    const { context } = loadContentScript({
      elements: [new FakeElement("3:04")]
    });

    expect(context.readSongDurationMs()).toBeUndefined();
  });

  it("reports again when media metadata changes", () => {
    vi.useFakeTimers();
    const media = new FakeMediaElement();
    const { messages } = loadContentScript({ media: [media] });

    media.duration = 211;
    media.emit("durationchange");
    vi.runOnlyPendingTimers();

    expect(messages).toContainEqual(expect.objectContaining({ durationMs: 211_000 }));
  });

  it("does not keep a document-wide observer active after finding a duration", () => {
    const media = new FakeMediaElement();
    media.duration = 184;

    const { mutationObserver } = loadContentScript({ media: [media] });

    expect(mutationObserver).toBeUndefined();
  });
});

describe("Songsterr synth playback mode", () => {
  function radio(value: string, checked: boolean) {
    return new FakeElement("", {
      role: "radio",
      value,
      "aria-checked": checked ? "true" : "false"
    });
  }

  it("switches the source control to Synth when Original is active", () => {
    const original = radio("original", true);
    const synth = radio("synth", false);
    const { context } = loadContentScript({
      sourceControl: new FakeSourceControl([original, synth])
    });

    // The script enforces Synth once on load; reset so we assert the standalone call.
    expect(synth.clicks).toBe(1);
    synth.clicks = 0;

    expect(context.ensureSynthPlaybackMode()).toBe("Forced Songsterr playback source to Synth");
    expect(synth.clicks).toBe(1);
    expect(original.clicks).toBe(0);
  });

  it("leaves the source control untouched when Synth is already active", () => {
    const original = radio("original", false);
    const synth = radio("synth", true);
    const { context } = loadContentScript({
      sourceControl: new FakeSourceControl([original, synth])
    });

    expect(context.ensureSynthPlaybackMode()).toBe("");
    expect(synth.clicks).toBe(0);
  });

  it("does nothing when the source control is absent", () => {
    const { context } = loadContentScript();

    expect(context.ensureSynthPlaybackMode()).toBe("");
  });

  // Songsterr's current player (verified live 2026-10-11): one toggle button,
  // state in data-value, no radios -- and Original is the default for a fresh
  // visitor, i.e. for every iPad after a reload.
  function sourceToggle(value: "original" | "synth") {
    return new FakeElement("Orig.Synth", { id: "control-source", "data-value": value });
  }

  it("clicks Songsterr's source toggle over to Synth when it shows Original", () => {
    const toggle = sourceToggle("original");
    const { context } = loadContentScript({ sourceControl: toggle });

    // Already enforced once on load.
    expect(toggle.clicks).toBe(1);
    toggle.clicks = 0;

    expect(context.ensureSynthPlaybackMode()).toBe("Switched Songsterr playback source to Synth");
    expect(toggle.clicks).toBe(1);
  });

  it("puts Synth back when Songsterr flips its toggle to Original after hydrating", async () => {
    // Server-rendered as "synth"; the real default ("original") only appears
    // once the page has hydrated -- after the content script's first look.
    const toggle = sourceToggle("synth");
    loadContentScript({ sourceControl: toggle });
    expect(toggle.clicks).toBe(0);

    toggle.setAttribute("data-value", "original");
    await new Promise((resolve) => setTimeout(resolve, 600));

    expect(toggle.clicks).toBe(1);
  });

  it("leaves the source toggle alone once it shows Synth, YouTube iframe or not", () => {
    // The YouTube iframe stays in the DOM after switching to Synth; treating it
    // as proof of Original pressed V on every second Play and flipped the
    // source straight back.
    const toggle = sourceToggle("synth");
    const { context, keysPressed } = loadContentScript({ sourceControl: toggle });

    expect(context.ensureSynthPlaybackMode()).toBe("");
    expect(toggle.clicks).toBe(0);
    expect(keysPressed).not.toContain("v");
  });
});

describe("Songsterr transport control resolution", () => {
  // Songsterr's real markup: one player button whose CSS-module class keeps the
  // local name "play" in both states, with a fully localized label.
  function germanPlayButton() {
    return new FakeElement("", {
      "aria-label": "Abspielen ((Leertaste))",
      class: "_8e144G_button _8e144G_play _8e144G_playQuickSourceToggle"
    });
  }

  it("finds the transport toggle by class when the player UI is not in English", () => {
    const play = germanPlayButton();
    const { context } = loadContentScript({ elements: [play] });

    const found = context.findTransportButton("play", "unknown");

    expect(found?.element).toBe(play);
    expect(found?.label).toContain("Abspielen");
  });

  it("prefers an English label match over the class heuristic", () => {
    const labelled = new FakeElement("Play", { "aria-label": "Play" });
    const toggle = germanPlayButton();
    const { context } = loadContentScript({ elements: [toggle, labelled] });

    expect(context.findTransportButton("play", "unknown")?.element).toBe(labelled);
  });

  it("does not mistake a lookalike class for the transport toggle", () => {
    const decoys = [
      new FakeElement("", { "aria-label": "Anzeigemodus", class: "_5Wq5Ea_displayMode" }),
      new FakeElement("", { "aria-label": "Schnellwechsel", class: "_8e144G_playQuickSourceToggle" })
    ];
    const { context } = loadContentScript({ elements: decoys });

    expect(context.findTransportButton("play", "unknown")).toBeUndefined();
  });

  it("never toggles blind when a Stop cannot confirm playback is running", () => {
    const { context } = loadContentScript({ elements: [germanPlayButton()] });

    expect(context.resolveTransportControl("stop", [], "unknown")).toEqual({ kind: "unconfirmed" });
  });

  it("uses the toggle for Stop once playback is confirmed running", () => {
    const play = germanPlayButton();
    const { context } = loadContentScript({ elements: [play] });

    const control = context.resolveTransportControl("stop", [], "playing");

    expect(control.kind).toBe("button");
    expect(control.element).toBe(play);
  });

  it("treats Stop on already-stopped playback as a no-op", () => {
    const { context } = loadContentScript({ elements: [germanPlayButton()] });

    expect(context.resolveTransportControl("stop", [], "stopped")).toEqual({ kind: "no-op" });
  });

  it("resolves the control during prep so the downbeat scans nothing", async () => {
    const play = germanPlayButton();
    const { context, scans } = loadContentScript({ elements: [play] });

    const plan = context.prepareTransport("play", true);
    expect(plan.control.kind).toBe("button");

    const scansAfterPrep = scans.controlQueries;
    const result = await context.controlSongsterr("play", true, plan);

    // The downbeat did the click and nothing else -- no document-wide scan.
    expect(scans.controlQueries).toBe(scansAfterPrep);
    expect(play.clicks).toBe(1);
    expect(result).toMatchObject({ ok: true, controlPath: "player-button" });
  });

  it("re-resolves when Songsterr re-rendered the control away during the count-in", async () => {
    const stale = germanPlayButton();
    const fresh = germanPlayButton();
    const { context } = loadContentScript({ elements: [fresh] });

    // Prep resolved a node that Songsterr's player has since replaced.
    const plan = context.prepareTransport("play", false);
    plan.control = { kind: "button", element: stale, label: "stale" };
    (stale as unknown as { isConnected: boolean }).isConnected = false;

    const result = await context.controlSongsterr("play", false, plan);

    expect(stale.clicks).toBe(0);
    expect(fresh.clicks).toBe(1);
    expect(result).toMatchObject({ ok: true, controlPath: "player-button" });
  });

  // Songsterr's current markup: #control-play with aria-pressed, a title that
  // Songsterr strips once its tooltip has shown, and a "Play current track
  // solo" button right next to it.
  function songsterrPlayControl(pressed: boolean, title: string | null = null) {
    const attributes: Record<string, string> = {
      id: "control-play",
      "aria-pressed": pressed ? "true" : "false",
      class: "_8e144G_button _8e144G_play undefined"
    };
    if (title) attributes.title = title;
    return new FakeElement("", attributes);
  }
  const soloButton = () => new FakeElement("", { title: "Play current track solo ((Opt+M))", class: "_8e144G_button" });

  it("reads playback state from the play toggle, not from the solo button's label", () => {
    const { context } = loadContentScript({ elements: [songsterrPlayControl(true), soloButton()] });

    expect(context.inferPlaybackState([])).toBe("playing");
  });

  it("reads a stopped player from the play toggle too", () => {
    const { context } = loadContentScript({ elements: [songsterrPlayControl(false), soloButton()] });

    expect(context.inferPlaybackState([])).toBe("stopped");
  });

  it("never mistakes the solo button for Play", () => {
    const play = songsterrPlayControl(false);
    const solo = soloButton();
    const { context } = loadContentScript({ elements: [solo, play] });

    expect(context.findTransportButton("play", "stopped")?.element).toBe(play);
  });

  it("stops through the play toggle once its title is gone", () => {
    const play = songsterrPlayControl(true);
    const { context } = loadContentScript({ elements: [soloButton(), play] });

    const control = context.resolveTransportControl("stop", [], context.inferPlaybackState([]));

    expect(control.kind).toBe("button");
    expect(control.element).toBe(play);
  });

  it("never fires a Play that a Stop overruled during its count-in", async () => {
    const play = songsterrPlayControl(false);
    const { context } = loadContentScript({ elements: [play] });
    const send = (message: object) => new Promise<any>((resolve) =>
      context.chrome.runtime.onMessage.listener({ type: "bandcueTransport", ...message }, {}, resolve));

    const pendingPlay = send({ action: "play", resetBeforePlay: true, tempoPercent: 100, dueLocalAt: Date.now() + 300 });
    const stop = await send({ action: "stop", dueLocalAt: Date.now() });
    const playResult = await pendingPlay;

    expect(stop.controlPath).toBe("no-op");
    expect(playResult).toMatchObject({ ok: false, superseded: true });
    expect(play.clicks).toBe(0);
  });

  it("falls back to the Space shortcut when no play control can be identified", async () => {
    const { context } = loadContentScript({ elements: [] });

    const plan = context.prepareTransport("play", false);
    expect(plan.control.kind).toBe("space");

    const result = await context.controlSongsterr("play", false, plan);
    expect(result).toMatchObject({ ok: true, controlPath: "space-shortcut" });
  });
});

// WebKit re-imposes its "audio needs a live user gesture" rule on every new
// document, so switching songs -- which reloads the tab -- silently disarms an
// iPad: the synthetic click still flips Songsterr's button to Pause while its
// AudioContext stays suspended.
// Songsterr is an SPA, so the next song can be routed to inside the same
// document. That keeps iPadOS's unlocked audio session alive, which a full tab
// reload would throw away -- see the arming suite below.
describe("Songsterr start measure", () => {
  // Twelve measures on one staff line, 50 px apart, then a second line.
  const twoLineTab = () => new FakeTab([
    ...Array.from({ length: 8 }, (_, index) => ({ measure: index + 1, x: 100 + index * 50, line: 0 })),
    ...Array.from({ length: 8 }, (_, index) => ({ measure: index + 9, x: 100 + index * 50, line: 1 }))
  ], 2);

  it("clicks the staff under the requested measure and confirms the cursor landed there", async () => {
    const tab = twoLineTab();
    const { context, keyEvents } = loadContentScript({ tab });

    const seek = await context.seekToMeasure(5, Date.now() + 5000);

    // Measure 5 sits at x=300; the click lands just right of its barline.
    expect(tab.clicks).toHaveLength(1);
    expect(tab.clicks[0].x).toBe(308);
    expect(tab.clicks[0].types).toEqual(["pointerdown", "mousedown", "pointerup", "mouseup", "click"]);
    // No Backspace: rewinding to the top would undo the seek.
    expect(keyEvents).toHaveLength(0);
    expect(seek).toMatchObject({ requested: 5, reached: 5 });
    expect(context.playheadMeasure()).toBe(5);
  });

  it("reports the measure before rather than clicking on until the cursor looks right", async () => {
    const tab = twoLineTab();
    // A compressed measure: everything clicked in it snaps back to the measure
    // before, and clicking further in would land a whole measure late instead.
    tab.snapBackWithin = 1000;
    const { context } = loadContentScript({ tab });

    const seek = await context.seekToMeasure(5, Date.now() + 5000);

    expect(tab.clicks).toHaveLength(1);
    expect(seek).toMatchObject({ requested: 5, reached: 4 });
    expect(seek.detail).toContain("landed on measure 4 instead of measure 5");
  });

  it("still rewinds to the top when the song starts at measure 1", () => {
    const tab = twoLineTab();
    const { context, keyEvents } = loadContentScript({ tab });

    const plan = context.prepareTransport("play", true, 0);

    expect(tab.clicks).toHaveLength(0);
    expect(keyEvents.length).toBeGreaterThan(0);
    expect(plan.seek).toBeUndefined();
  });

  it("reports an overshoot into the next measure just as plainly", async () => {
    const tab = twoLineTab();
    tab.clickDrift = 50;
    const { context } = loadContentScript({ tab });

    const seek = await context.seekToMeasure(5, Date.now() + 5000);

    expect(seek.reached).toBe(6);
    expect(seek.detail).toContain("landed on measure 6 instead of measure 5");
    expect(tab.clicks).toHaveLength(1);
  });

  it("falls back to the top of the song when the measure is not rendered", async () => {
    const tab = twoLineTab();
    const { context, keyEvents } = loadContentScript({ tab });

    const seek = await context.seekToMeasure(40, Date.now() + 5000);

    expect(tab.clicks).toHaveLength(0);
    // Scrolled toward the end of the rendered tab first, then gave up.
    expect(tab.scrolledInto.length).toBeGreaterThan(0);
    expect(keyEvents).toContain("keydown");
    expect(seek).toMatchObject({ requested: 40, reached: 1 });
    expect(seek.detail).toContain("started from the top");
    // Says what this tab *can* start at, so the measure can be corrected.
    expect(seek.detail).toContain("This tab can start at 16");
  });

  it("carries the measure it started from out to the background", async () => {
    const tab = twoLineTab();
    const playButton = new FakeElement("", {
      "aria-label": "Abspielen ((Leertaste))",
      class: "_8e144G_button _8e144G_play"
    });
    const { context } = loadContentScript({ tab, elements: [playButton] });

    const seek = await context.seekToMeasure(5, Date.now() + 5000);
    const plan = context.prepareTransport("play", true, 5, seek);
    const result = await context.controlSongsterr("play", true, plan);

    expect(result.startMeasure).toBe(5);
    expect(result.detail).toContain("Moved the Songsterr cursor to measure 5");
  });

  it("gives up reading the cursor back before the downbeat's own approach", async () => {
    const tab = twoLineTab();
    const { context } = loadContentScript({ tab });

    const startedAt = Date.now();
    // A downbeat this close leaves no room to read the cursor back at all.
    const seek = await context.seekToMeasure(5, Date.now() + 60);

    expect(Date.now() - startedAt).toBeLessThan(200);
    expect(seek.requested).toBe(5);
  });

  it("answers the background even when the transport work throws", async () => {
    const { context, evaluate } = loadContentScript();
    const listener = context.chrome.runtime.onMessage.listener;
    // Whatever the failure is, the background must not be left waiting.
    evaluate("runScheduledTransport = () => Promise.reject(new Error('boom'))");

    const response = await new Promise((resolve) => {
      listener({ type: "bandcueTransport", action: "play", resetBeforePlay: true }, {}, resolve);
    });

    expect(response).toMatchObject({ ok: false, controlPath: "content-script" });
    expect((response as { detail: string }).detail).toContain("boom");
  });

  it("clicks once, unverified, when the command arrived with no count-in left", () => {
    const tab = twoLineTab();
    const { context } = loadContentScript({ tab });

    const plan = context.prepareTransport("play", true, 5);

    expect(tab.clicks).toHaveLength(1);
    expect(plan.seek).toMatchObject({ requested: 5, reached: 5 });
    expect(plan.seek.detail).toContain("no count-in left");
  });
});

describe("Songsterr in-page song switching", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const SONG_B = "https://www.songsterr.com/a/wsa/song-b-tab-s200";

  it("routes to the next song and confirms the player actually followed", async () => {
    const { context } = loadContentScript({ router: "spa" });

    const result = await context.navigateInPage(SONG_B);

    expect(result.ok).toBe(true);
    expect(context.location.pathname).toBe("/a/wsa/song-b-tab-s200");
  });

  it("keeps the iPad's armed audio across a song switch", async () => {
    const { context, evaluate, fireGesture } = loadContentScript({
      ipad: true,
      router: "spa"
    });
    fireGesture("pointerdown");
    expect(evaluate("audioArmed")).toBe(true);

    await context.navigateInPage(SONG_B);

    // The whole point: no new document, so the unlocked session survives and the
    // member does not have to tap again before the downbeat.
    expect(evaluate("audioArmed")).toBe(true);
    expect(FakeAudioContext.created).toBe(1);
  });

  it("puts the address back when the router ignores the route change", async () => {
    vi.useFakeTimers();
    const { context } = loadContentScript({ router: "none" });
    const before = context.location.href;

    const pending = context.navigateInPage(SONG_B);
    await vi.advanceTimersByTimeAsync(3000);
    const result = await pending;

    // Leaving a rewritten address behind would make the background think the tab
    // is already on the song and skip the real navigation.
    expect(result.ok).toBe(false);
    expect(context.location.href).toBe(before);
  });

  it("does nothing when the tab is already on that path", async () => {
    const { context, keyEvents } = loadContentScript({ router: "spa" });

    const result = await context.navigateInPage(context.location.href);

    expect(result.ok).toBe(true);
    expect(keyEvents).not.toContain("popstate");
  });

  // The reported bug: a re-route fired at the downbeat on a page that was
  // already showing the right song. Songsterr canonicalizes its address after
  // loading -- it rewrites the whole slug from the song id and appends a track
  // suffix -- so the setlist's URL and the player's own URL almost never match
  // literally, and comparing them re-rendered the score just as playback should
  // have started.
  it("recognises the song it is already on after Songsterr rewrote the address", async () => {
    const { context, keyEvents } = loadContentScript({ router: "spa" });
    // What Songsterr left in the address bar: canonical slug, track suffix.
    context.location = {
      href: "https://www.songsterr.com/a/wsa/limp-bizkit-rollin-tab-s100t2",
      origin: "https://www.songsterr.com",
      pathname: "/a/wsa/limp-bizkit-rollin-tab-s100t2",
      search: ""
    };

    // What the setlist still holds for the same song: the original slug.
    const result = await context.navigateInPage(
      "https://www.songsterr.com/a/wsa/song-a-tab-s100"
    );

    expect(result.ok).toBe(true);
    expect(keyEvents).not.toContain("popstate");
  });

  // Guards the seam the background test cannot see: it fakes the content script,
  // so it cannot catch the real one failing to echo the request id -- which
  // silently killed the fallback answer channel and reloaded the tab instead.
  it("echoes the request id on the answer the background matches on", async () => {
    const { context, messages } = loadContentScript({ router: "spa" });
    const listener = context.chrome.runtime.onMessage.listener;

    await new Promise((resolve) => {
      listener(
        {
          type: "bandcueNavigateInPage",
          url: "https://www.songsterr.com/a/wsa/song-b-tab-s200",
          requestId: 42
        },
        {},
        resolve
      );
    });

    expect(messages).toContainEqual(
      expect.objectContaining({ type: "bandcueNavigateResult", requestId: 42, ok: true })
    );
  });

  it("still routes when the song id genuinely differs", async () => {
    const { context, keyEvents } = loadContentScript({ router: "spa" });

    const result = await context.navigateInPage(
      "https://www.songsterr.com/a/wsa/song-a-tab-s999"
    );

    expect(result.ok).toBe(true);
    expect(keyEvents).toContain("popstate");
  });

  it("refuses to route off Songsterr's own origin", async () => {
    const { context, keyEvents } = loadContentScript({ router: "spa" });

    const result = await context.navigateInPage("https://example.com/a/wsa/x-tab-s1");

    expect(result.ok).toBe(false);
    expect(keyEvents).not.toContain("popstate");
  });
});

describe("Songsterr audio arming on iPadOS", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("asks for a tap and tells the host while audio is unarmed", () => {
    vi.useFakeTimers();
    const { messages, overlay } = loadContentScript({ ipad: true });
    vi.runOnlyPendingTimers();

    expect(overlay()?.textContent).toMatch(/tap to enable/i);
    expect(messages).toContainEqual(
      expect.objectContaining({ detail: expect.stringMatching(/not armed/i) })
    );
  });

  it("arms on a real tap and drops the banner", () => {
    vi.useFakeTimers();
    const { messages, evaluate, fireGesture, overlay } = loadContentScript({ ipad: true });

    fireGesture("pointerdown");
    fireGesture("pointerup");
    vi.advanceTimersByTime(500);

    expect(evaluate("audioArmed")).toBe(true);
    // Sounding a silent frame is what clears the restriction; resume() alone can
    // leave it in place.
    expect(evaluate("audioArmContext").sounded).toBeGreaterThanOrEqual(1);
    expect(overlay()?.isConnected).toBe(false);
    expect(messages).toContainEqual(
      expect.objectContaining({ detail: expect.stringMatching(/audio is armed/i) })
    );
  });

  it("holds a silent looping source so an idle session is not reclaimed", () => {
    vi.useFakeTimers();
    const { evaluate, fireGesture } = loadContentScript({ ipad: true });

    fireGesture("pointerdown");
    fireGesture("pointerdown");
    vi.advanceTimersByTime(500);

    // One keep-alive, however many gestures arrive.
    expect(evaluate("audioArmContext").looping).toBe(1);
  });

  it("keeps the banner up until Songsterr's own engine has been started too", () => {
    vi.useFakeTimers();
    const { messages, evaluate, fireGesture, overlay } = loadContentScript({ ipad: true });

    // pointerdown arms our context, but nothing has reached Songsterr's yet --
    // the state members used to be stuck in, armed and still silent.
    fireGesture("pointerdown");
    vi.runOnlyPendingTimers();

    expect(evaluate("audioArmed")).toBe(true);
    expect(evaluate("songsterrPrimed")).toBe(false);
    expect(overlay()?.isConnected).toBe(true);
    expect(messages).toContainEqual(
      expect.objectContaining({ detail: expect.stringMatching(/engine is not started/i) })
    );
  });

  it("ignores untrusted events, so our own Space shortcut cannot fake a gesture", () => {
    const { evaluate, fireGesture } = loadContentScript({ ipad: true });

    fireGesture("keydown", { isTrusted: false });

    expect(evaluate("audioArmed")).toBe(false);
    expect(FakeAudioContext.created).toBe(0);
  });

  it("re-raises the banner when iOS suspends the context behind our back", () => {
    vi.useFakeTimers();
    const { evaluate, fireGesture, overlay } = loadContentScript({ ipad: true });
    fireGesture("pointerdown");
    vi.runOnlyPendingTimers();

    evaluate("audioArmContext").suspendFromSystem();
    vi.runOnlyPendingTimers();

    expect(evaluate("audioArmed")).toBe(false);
    expect(overlay()?.textContent).toMatch(/tap to enable/i);
  });

  it("warns the host when a play fires while audio is still unarmed", async () => {
    const play = new FakeElement("", {
      "aria-label": "Play",
      class: "_8e144G_button _8e144G_play"
    });
    const { context } = loadContentScript({ elements: [play], ipad: true });

    const result = await context.controlSongsterr("play", false);

    // The click lands and Songsterr's button flips, so this is a "success" that
    // would otherwise be silent -- say so rather than reporting a clean start.
    expect(result).toMatchObject({ ok: true, controlPath: "player-button" });
    expect(result.detail).toMatch(/not armed/i);
  });

  it("keeps the downbeat free of arming work once armed", async () => {
    const play = new FakeElement("", {
      "aria-label": "Play",
      class: "_8e144G_button _8e144G_play"
    });
    const { context, scans, fireGesture } = loadContentScript({ elements: [play], ipad: true });
    fireGesture("pointerdown");

    const plan = context.prepareTransport("play", true);
    const scansAfterPrep = scans.controlQueries;
    const result = await context.controlSongsterr("play", true, plan);

    expect(scans.controlQueries).toBe(scansAfterPrep);
    expect(play.clicks).toBe(1);
    expect(result.detail).not.toMatch(/not armed/i);
  });

  it("stays completely out of the way on desktop Chrome", () => {
    const { documentListeners, overlay } = loadContentScript();

    expect(documentListeners.pointerdown).toBeUndefined();
    expect(overlay()).toBeUndefined();
  });

  // Measured on the real device: Orion's content-script sandbox on iPadOS
  // presents no AudioContext, and requiring one there switched the entire
  // feature off -- no banner, no arming, and no priming -- on the one platform
  // it exists for, while the page went on gating audio behind a gesture.
  it("still runs on a WebKit touch device whose sandbox has no Web Audio", () => {
    vi.useFakeTimers();
    const toggle = transportToggle();
    const { evaluate, fireGesture, messages, overlay } = loadContentScript({
      elements: [toggle],
      ipad: true,
      webAudio: false
    });
    vi.runOnlyPendingTimers();

    // The banner still asks, because Songsterr's own engine still has to be
    // started from a real touch.
    expect(evaluate("audioArmingInstalled")).toBe(true);
    expect(evaluate("audioArmSupported")).toBe(false);
    expect(overlay()?.textContent).toMatch(/tap to enable/i);

    fireGesture("touchend");
    expect(toggle.clicks).toBe(1);
    vi.advanceTimersByTime(200);

    expect(evaluate("songsterrPrimed")).toBe(true);
    expect(overlay()?.isConnected).toBe(false);
    // An arm we can never observe must not keep reporting the device as dead.
    expect(messages).toContainEqual(
      expect.objectContaining({ detail: expect.stringMatching(/priming only/i) })
    );
  });

  // The device this whole feature exists for, as it really reports itself:
  // an iPad, with no AudioContext in the sandbox, claiming to be Chrome.
  it("runs on Orion for iPadOS, which tells extensions it is Chrome", () => {
    vi.useFakeTimers();
    const toggle = transportToggle();
    const { evaluate, fireGesture, overlay } = loadContentScript({
      elements: [toggle],
      ipad: true,
      orion: true,
      webAudio: false
    });
    vi.runOnlyPendingTimers();

    expect(evaluate("audioArmingInstalled")).toBe(true);
    expect(overlay()?.textContent).toMatch(/tap to enable/i);

    fireGesture("touchend");
    vi.advanceTimersByTime(200);

    expect(toggle.clicks).toBe(2);
    expect(evaluate("songsterrPrimed")).toBe(true);
  });

  it("says why the audio handling is off, and what decided it", () => {
    const { messages } = loadContentScript({
      ipad: true,
      webAudio: false,
      // Apple, but no touch: desktop Safari, where the feature is right to stay
      // off -- the reason and the user agent behind it must still be visible.
      desktopSafari: true
    });

    expect(messages).toContainEqual(
      expect.objectContaining({
        detail: expect.stringMatching(/gesture-gated audio handling off \(apple=1 touch=0/i)
      })
    );
    expect(messages).toContainEqual(
      expect.objectContaining({ detail: expect.stringContaining('ua="Mozilla/5.0 (Macintosh') })
    );
  });

  it("leaves a touch device that is not Apple to its own adapter", () => {
    const { documentListeners, overlay } = loadContentScript({ android: true });

    expect(documentListeners.pointerdown).toBeUndefined();
    expect(overlay()).toBeUndefined();
  });
});

// Songsterr's player transport as it really is on a localized UI: a single
// toggle identified by its CSS-module class, with no English label to read.
function transportToggle() {
  return new FakeElement("", { class: "_8e144G_button _8e144G_play" });
}

describe("Songsterr audio priming on iPadOS", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("presses Play and Stop for the member, inside their own tap", () => {
    vi.useFakeTimers();
    const toggle = transportToggle();
    const { evaluate, fireGesture, keysPressed, overlay } = loadContentScript({
      elements: [toggle],
      ipad: true
    });

    fireGesture("touchend");

    // Synchronously, still inside the gesture: the document's live user
    // activation is what lets Songsterr's own context start, and it is gone by
    // the next task.
    expect(toggle.clicks).toBe(1);

    vi.advanceTimersByTime(200);
    expect(toggle.clicks).toBe(2);
    expect(keysPressed).toContain("Backspace");
    expect(evaluate("songsterrPrimed")).toBe(true);
    expect(overlay()?.isConnected).toBe(false);
  });

  it("primes only once, however many events one tap produces", () => {
    vi.useFakeTimers();
    const toggle = transportToggle();
    const { fireGesture } = loadContentScript({ elements: [toggle], ipad: true });

    fireGesture("pointerdown");
    fireGesture("touchend");
    fireGesture("pointerup");
    fireGesture("click");
    vi.advanceTimersByTime(500);

    // One play, one stop -- not a cycle per event.
    expect(toggle.clicks).toBe(2);
  });

  it("leaves the member's own press of the player control alone", () => {
    vi.useFakeTimers();
    const toggle = transportToggle();
    const target = new FakeElement();
    target.closestTarget = toggle;
    const { evaluate, fireGesture } = loadContentScript({ elements: [toggle], ipad: true });

    fireGesture("touchend", { target });
    vi.advanceTimersByTime(500);

    // Their gesture already reaches Songsterr; a click of ours would only undo it.
    expect(toggle.clicks).toBe(0);
    expect(evaluate("songsterrPrimed")).toBe(true);
  });

  it("never touches the transport while a scheduled command is pending", () => {
    vi.useFakeTimers();
    const toggle = transportToggle();
    const { evaluate, fireGesture } = loadContentScript({ elements: [toggle], ipad: true });
    evaluate("transportCommandPending = true");

    fireGesture("touchend");
    vi.advanceTimersByTime(500);

    expect(toggle.clicks).toBe(0);
    expect(evaluate("songsterrPrimed")).toBe(false);
  });

  it("never touches the transport while BandCue playback is running", () => {
    vi.useFakeTimers();
    const toggle = transportToggle();
    const { evaluate, fireGesture } = loadContentScript({ elements: [toggle], ipad: true });
    evaluate("bandcuePlaybackActive = true");

    fireGesture("touchend");
    vi.advanceTimersByTime(500);

    expect(toggle.clicks).toBe(0);
  });

  it("ends a priming cycle at once when a real command arrives", async () => {
    vi.useFakeTimers();
    const toggle = transportToggle();
    const { context, fireGesture } = loadContentScript({ elements: [toggle], ipad: true });
    fireGesture("touchend");
    expect(toggle.clicks).toBe(1);

    const transport = context.chrome.runtime.onMessage.listener(
      { type: "bandcueTransport", action: "play", dueLocalAt: 0 },
      {},
      () => {}
    );

    // The priming stop has already run by the time the command is being
    // prepared, so it can never land inside the real play.
    expect(toggle.clicks).toBe(2);
    vi.advanceTimersByTime(500);
    await Promise.resolve();
    expect(transport).toBe(true);
  });

  it("re-primes after an in-page song switch", async () => {
    vi.useFakeTimers();
    const toggle = transportToggle();
    const { context, evaluate, fireGesture } = loadContentScript({
      elements: [toggle],
      ipad: true,
      router: "spa"
    });
    fireGesture("touchend");
    vi.advanceTimersByTime(200);
    expect(toggle.clicks).toBe(2);

    const switched = context.navigateInPage("https://www.songsterr.com/a/wsa/song-b-tab-s200", {
      allowAudioPrime: true
    });
    await vi.advanceTimersByTimeAsync(100);
    await switched;
    // The document -- and our arm -- survived, but Songsterr rebuilt its player.
    expect(evaluate("songsterrPrimed")).toBe(false);

    await vi.advanceTimersByTimeAsync(1000);
    expect(toggle.clicks).toBe(4);
    expect(evaluate("songsterrPrimed")).toBe(true);
  });

  it("does not re-prime a switch that a downbeat is already following", async () => {
    vi.useFakeTimers();
    const toggle = transportToggle();
    const { context, evaluate, fireGesture } = loadContentScript({
      elements: [toggle],
      ipad: true,
      router: "spa"
    });
    fireGesture("touchend");
    vi.advanceTimersByTime(200);

    const switched = context.navigateInPage("https://www.songsterr.com/a/wsa/song-b-tab-s200", {
      allowAudioPrime: false
    });
    await vi.advanceTimersByTimeAsync(100);
    await switched;
    await vi.advanceTimersByTimeAsync(1000);

    // Still the one play/stop from the tap: nothing of ours goes near the
    // transport once the count-in has started.
    expect(toggle.clicks).toBe(2);
    expect(evaluate("songsterrPrimed")).toBe(true);
  });

  it("tells the host when a start left the player standing still", async () => {
    vi.useFakeTimers();
    const toggle = transportToggle();
    const clock = new FakeElement("0:00 / 3:45", { class: "player-time" });
    const { context, evaluate, fireGesture, messages } = loadContentScript({
      elements: [toggle, clock],
      ipad: true
    });
    fireGesture("touchend");
    vi.advanceTimersByTime(200);
    expect(evaluate("songsterrPrimed")).toBe(true);

    const played = context.runScheduledTransport({ action: "play", dueLocalAt: 0 });
    await vi.advanceTimersByTimeAsync(0);
    await played;
    await vi.advanceTimersByTimeAsync(1000);

    // The click landed and Songsterr flipped its button, but the position never
    // moved: the silent WebKit start that used to be reported as a clean start.
    expect(evaluate("songsterrPrimed")).toBe(false);
    expect(messages).toContainEqual(
      expect.objectContaining({ detail: expect.stringMatching(/never moved/i) })
    );
  });

  it("says nothing when the player is moving", async () => {
    vi.useFakeTimers();
    const toggle = transportToggle();
    const clock = new FakeElement("0:00 / 3:45", { class: "player-time" });
    const { context, messages } = loadContentScript({ elements: [toggle, clock], ipad: true });

    const played = context.runScheduledTransport({ action: "play", dueLocalAt: 0 });
    await vi.advanceTimersByTimeAsync(0);
    await played;
    clock.textContent = "0:01 / 3:45";
    await vi.advanceTimersByTimeAsync(1000);

    expect(messages).not.toContainEqual(
      expect.objectContaining({ detail: expect.stringMatching(/never moved/i) })
    );
  });
});

/**
 * Puts the page on a clock and an event loop the test controls, in a hidden tab
 * as Chrome runs one: message-channel tasks come promptly, timers no sooner than
 * a second later. Time moves only by what the script does, never by how busy this
 * machine is. That matters here: under a full test run Node alone can take 250 ms
 * to deliver a process's first channel message, which browsers do in under 1 ms.
 */
function hiddenTabOnVirtualTime(context: any) {
  const CLOCK_READ_MS = 0.1;
  const CHANNEL_TASK_MS = 1;
  const HIDDEN_TIMER_CLAMP_MS = 1000;
  let now = 1_000_000;
  const tasks: Array<{ at: number; run: () => void }> = [];

  context.document.visibilityState = "hidden";
  // Reading the clock costs a little, or a busy-wait would never end.
  context.Date = { now: () => (now += CLOCK_READ_MS) };
  context.setTimeout = (run: () => void, ms = 0) =>
    tasks.push({ at: now + Math.max(ms, HIDDEN_TIMER_CLAMP_MS), run });
  context.MessageChannel = class {
    port1: { onmessage?: () => void } = {};
    port2 = {
      postMessage: () => {
        tasks.push({ at: now + CHANNEL_TASK_MS, run: () => this.port1.onmessage?.() });
      }
    };
  };

  return {
    now: () => now,
    /** Runs tasks in the order they fall due until the promise settles. */
    async settle<T>(promise: Promise<T>): Promise<T> {
      let settled = false;
      const done = () => {
        settled = true;
      };
      promise.then(done, done);
      for (;;) {
        // Lets every promise callback of the last task run before the next one.
        await new Promise((resolve) => setImmediate(resolve));
        if (settled) {
          return promise;
        }
        const next = tasks.sort((a, b) => a.at - b.at).shift();
        if (!next) {
          throw new Error("The script is waiting for something this tab never delivers");
        }
        now = Math.max(now, next.at);
        next.run();
      }
    }
  };
}

describe("Songsterr downbeat timing", () => {
  it("reports how late the wait actually woke up", async () => {
    const { context } = loadContentScript();

    const latenessMs = await context.waitUntilLocalTime(Date.now() - 200);

    expect(latenessMs).toBeGreaterThanOrEqual(200);
  });

  it("does not rely on throttled timers while the tab is hidden", async () => {
    const { context } = loadContentScript();
    const tab = hiddenTabOnVirtualTime(context);

    const latenessMs = await tab.settle<number>(context.waitUntilLocalTime(tab.now() + 120));

    expect(latenessMs).toBeGreaterThanOrEqual(0);
    expect(latenessMs).toBeLessThan(5);

    // The comparison that gives the limit its meaning: sleeping on a timer, as a
    // visible tab does, misses the same downbeat by most of a second in here.
    context.document.visibilityState = "visible";
    const onTimersMs = await tab.settle<number>(context.waitUntilLocalTime(tab.now() + 120));
    expect(onTimersMs).toBeGreaterThan(800);
  });

  it("answers a Play that a Stop overruled while the tab was hidden", async () => {
    const play = new FakeElement("", { id: "control-play" });
    const { context, evaluate } = loadContentScript({ elements: [play] });
    const tab = hiddenTabOnVirtualTime(context);
    const send = (message: object) => new Promise<any>((resolve) =>
      context.chrome.runtime.onMessage.listener({ type: "bandcueTransport", ...message }, {}, resolve));

    // Both wait at the same time: the Play for its downbeat, the Stop for this
    // device's manual offset (without one, a Stop is due at once).
    const pendingPlay = send({ action: "play", resetBeforePlay: true, tempoPercent: 100, dueLocalAt: tab.now() + 600 });
    const pendingStop = send({ action: "stop", dueLocalAt: tab.now() + 200 });
    const [playResult, stop] = await tab.settle(Promise.all([pendingPlay, pendingStop]));

    expect(stop.superseded).toBeUndefined();
    expect(stop.timing.wakeLatenessMs).toBeLessThan(5);
    expect(playResult).toMatchObject({ ok: false, superseded: true });
    expect(play.clicks).toBe(0);
    // Left standing, this would block audio priming until the page reloads.
    expect(evaluate("transportCommandPending")).toBe(false);
  });

  it("returns immediately when no downbeat was scheduled", async () => {
    const { context } = loadContentScript();

    expect(await context.waitUntilLocalTime(0)).toBe(0);
  });

  it("adapts the action-cost estimate toward measured samples", () => {
    const { context, evaluate } = loadContentScript();

    const seeded = evaluate("actionCostEstimateMs");
    context.recordActionCost(seeded + 20);

    expect(evaluate("actionCostEstimateMs")).toBeGreaterThan(seeded);
    expect(evaluate("actionCostEstimateMs")).toBeLessThan(seeded + 20);
  });

  it("ignores nonsense samples and caps a pathological one", () => {
    const { context, evaluate } = loadContentScript();

    const seeded = evaluate("actionCostEstimateMs");
    context.recordActionCost(-5);
    context.recordActionCost(Number.NaN);
    expect(evaluate("actionCostEstimateMs")).toBe(seeded);

    for (let i = 0; i < 50; i += 1) {
      context.recordActionCost(10_000);
    }
    // Aiming early is bounded, so one bad sample can never pull starts far ahead.
    expect(evaluate("actionCostEstimateMs")).toBeLessThanOrEqual(evaluate("MAX_ACTION_COST_MS"));
  });
});
