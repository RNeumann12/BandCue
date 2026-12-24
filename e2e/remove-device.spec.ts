import { expect, test } from "@playwright/test";
import WebSocket from "ws";

// Matches playwright.config.ts webServer env.
const PORT = 4599;
const TOKEN = "e2e-room-token";
const HOST_TOKEN = "e2e-host-token";

/**
 * A Songsterr browser that joined by itself and never gets ready: the device
 * that used to hold the whole band's Play up.
 */
async function joinStuckBrowser(name: string) {
  const socket = new WebSocket(`ws://127.0.0.1:${PORT}/ws?token=${TOKEN}`);
  const received: { type: string; action?: string }[] = [];
  socket.on("message", (raw) => received.push(JSON.parse(raw.toString())));
  await new Promise<void>((resolve, reject) => {
    socket.once("open", () => resolve());
    socket.once("error", reject);
  });
  socket.send(JSON.stringify({
    type: "clientHello",
    deviceName: name,
    role: "desktop-adapter",
    capabilities: [{ app: "songsterr", canPlay: true, canStop: true, canSetTempo: true }]
  }));
  socket.send(JSON.stringify({ type: "adapterStatus", ready: false, app: "songsterr", detail: "No Songsterr tab detected" }));
  return { socket, received };
}

/** Makes a slowed-down Songsterr song the room's current one. */
async function selectSongsterrSong() {
  const host = new WebSocket(`ws://127.0.0.1:${PORT}/ws?token=${HOST_TOKEN}`);
  await new Promise<void>((resolve, reject) => {
    host.once("open", () => resolve());
    host.once("error", reject);
  });
  const song = {
    id: "removal", title: "Removal test", sourceType: "songsterr", tempoPercent: 80,
    source: "https://www.songsterr.com/a/wsa/x-s1"
  };
  const updatedAt = Date.now();
  host.send(JSON.stringify({ type: "clientHello", deviceName: "Setup", role: "host", capabilities: [] }));
  host.send(JSON.stringify({ type: "setlistUpdate", songs: [song], updatedAt }));
  host.send(JSON.stringify({ type: "currentSongUpdate", song, index: 1, total: 1, updatedAt }));
  await new Promise<void>((resolve) => {
    host.once("close", () => resolve());
    host.close();
  });
}

test("the host takes a stuck device out, plays without it, and lets it back in", async ({ page }) => {
  await selectSongsterrSong();
  await page.goto(`/host?token=${HOST_TOKEN}`);
  await expect(page.locator("#currentSongTitle")).toHaveText("Removal test");
  const first = await joinStuckBrowser("Old PC");
  let second: Awaited<ReturnType<typeof joinStuckBrowser>> | undefined;
  try {
    const card = page.locator("#devices .device", { hasText: "Old PC" });
    await expect(card).toBeVisible();
    // The host page itself has no such button.
    await expect(page.locator("#devices .device", { hasText: "this page" }).getByRole("button")).toHaveCount(0);

    await page.click("#armButton");
    await expect(page.locator("#hostWarning")).toContainText("Old PC");
    await expect(page.locator("#playButton")).toBeDisabled();

    // Right under the reason: take it out and carry on.
    await page.getByRole("button", { name: "Remove Old PC from the room" }).first().click();
    await expect(card).toHaveCount(0);
    await expect(page.locator("#removeBlockerButton")).toBeHidden();
    await expect(page.locator("#removedDevices")).toContainText("Old PC");
    await expect(page.locator("#playButton")).toBeEnabled();

    // It reconnects by itself, like the real extension, and still stays out.
    first.socket.close();
    await expect(page.locator("#removedDevices")).toContainText("not connected");
    second = await joinStuckBrowser("Old PC");
    await expect(page.locator("#removedDevices")).toContainText("connected, kept out");
    await expect(page.locator("#playButton")).toBeEnabled();
    await page.click("#playButton");
    await expect(page.locator("#stopButton")).toBeEnabled();
    await page.click("#stopButton");
    await expect(page.locator("#transportBadge")).toHaveText(/stopped/i);
    expect(second.received.map((message) => message.type)).not.toContain("transportCommand");

    await page.getByRole("button", { name: "Let Old PC back in" }).click();
    await expect(card).toBeVisible();
    await expect(page.locator("#removedDevices")).toBeHidden();
    await expect.poll(() => second!.received.map((message) => message.type)).toContain("roomState");
  } finally {
    first.socket.close();
    second?.socket.close();
  }
});

test("a removed tablet says so, and comes back by itself when it is let in", async ({ page, browser }) => {
  await page.goto(`/host?token=${HOST_TOKEN}`);
  const context = await browser.newContext();
  const tablet = await context.newPage();
  try {
    await tablet.addInitScript(() => localStorage.setItem("bandcue:name", "Drums tablet"));
    await tablet.goto(`http://127.0.0.1:${PORT}/?token=${TOKEN}`);
    const card = page.locator("#devices .device", { hasText: "Drums tablet" });
    await card.getByRole("button", { name: "Remove Drums tablet from the room" }).click();
    await expect(tablet.locator("#connectionBanner")).toContainText("The host removed this device");
    // A bandmate's page never offers the host's buttons.
    await expect(tablet.locator("[data-device-remove]:visible")).toHaveCount(0);

    await tablet.reload();
    await expect(tablet.locator("#connectionBanner")).toContainText("The host removed this device");

    await page.getByRole("button", { name: "Let Drums tablet back in" }).click();
    await expect(tablet.locator("#connectionBanner")).toBeHidden();
    await expect(card).toBeVisible();
  } finally {
    await context.close();
  }
});
