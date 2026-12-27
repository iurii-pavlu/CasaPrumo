// TEMPORARY probe for the stall of /orders?order=… at phone width (C-29). Removed before review.
import { test, type CDPSession, type Page } from "@playwright/test";

const say = (text: string) => process.stdout.write(`PROBE ${text}\n`);
const race = <T>(p: Promise<T>, ms: number) =>
  Promise.race([
    p.catch((e: Error) => `ERR ${e.message.slice(0, 80)}` as const),
    new Promise<"STALL">((r) => setTimeout(() => r("STALL"), ms)),
  ]);

async function diagnose(page: Page, cdp: CDPSession, log: string[], id: string) {
  say(`${id} STALL url=${page.url()} log=${JSON.stringify(log.slice(-12))}`);
  for (let i = 0; i < 6; i++) {
    const paused = new Promise<{
      callFrames: {
        functionName: string;
        location: { scriptId: string; lineNumber: number; columnNumber: number };
      }[];
    }>((resolve) => cdp.once("Debugger.paused", resolve as never));
    await race(cdp.send("Debugger.pause"), 1000);
    const at = await race(paused, 1500);
    if (typeof at === "string") {
      say(`${id} pause ${i}: no script running (${at})`);
      continue;
    }
    for (const f of at.callFrames.slice(0, 14)) {
      const src = await race(cdp.send("Debugger.getScriptSource", { scriptId: f.location.scriptId }), 2000);
      const line = typeof src === "string" ? "" : (src.scriptSource.split("\n")[f.location.lineNumber] ?? "");
      say(
        `${id} pause ${i}: ${f.functionName || "(anon)"} :${f.location.columnNumber} …${line.slice(Math.max(0, f.location.columnNumber - 90), f.location.columnNumber + 90)}…`,
      );
    }
    await race(cdp.send("Debugger.resume"), 1000);
    await new Promise((r) => setTimeout(r, 300));
  }
  const state = await race(
    page.evaluate(() => ({
      vis: document.visibilityState,
      ready: document.readyState,
      lazy: document.querySelectorAll('[data-lazy-hydrated="false"]').length,
      sheet: document.querySelectorAll("[data-slot=sheet-content]").length,
      anims: document.getAnimations().length,
    })),
    4000,
  );
  say(`${id} state ${JSON.stringify(state)}`);
  const m = await race(cdp.send("Performance.getMetrics"), 3000);
  if (typeof m !== "string")
    say(
      `${id} metrics ${JSON.stringify(m.metrics.filter((x) => /Count|Duration|Nodes|Heap/.test(x.name)).map((x) => [x.name, Math.round(x.value * 100) / 100]))}`,
    );
}

for (const path of ["/orders?order=0142", "/orders"])
  for (const part of [1, 2, 3])
    test.only(`probe ${path} ${part}`, async ({ browser, baseURL }, info) => {
      test.skip(info.project.name !== "mobile-390");
      test.setTimeout(200_000);
      let stalls = 0;
      const N = 45;
      for (let i = 0; i < N && stalls < 3; i++) {
        const context = await browser.newContext({
          viewport: { width: 390, height: 844 },
          hasTouch: true,
          baseURL,
        });
        const page = await context.newPage();
        const cdp = await context.newCDPSession(page);
        await cdp.send("Debugger.enable");
        await cdp.send("Performance.enable");
        if (part === 3) await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
        const log: string[] = [];
        page.on("console", (m) => log.push(`${m.type()}: ${m.text().slice(0, 200)}`));
        page.on("pageerror", (e) => log.push(`pageerror: ${e.message.slice(0, 200)}`));
        page.on("framenavigated", (f) => log.push(`nav ${f.url()}`));
        const id = `${path}#${part}.${i}`;
        // Half of the rounds as the failing test did it: a load of /orders right before.
        if (i % 2) await page.goto("/orders");
        await page.goto(path);
        await race(page.locator("html[data-hydrated]").waitFor({ state: "attached" }), 8000);
        const frames = await race(
          page.evaluate(async () => {
            for (let n = 0; n < 60; n++) await new Promise((r) => requestAnimationFrame(r));
            return "fine";
          }),
          9000,
        );
        if (frames !== "fine") {
          stalls++;
          await diagnose(page, cdp, log, `${id} (${frames})`);
        }
        await race(context.close(), 3000);
      }
      say(`${path}#${part}: ${stalls} stalls`);
    });
