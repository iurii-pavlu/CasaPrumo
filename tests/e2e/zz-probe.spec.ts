// TEMPORARY probe for the stall of /orders?order=… at phone width (C-29). Removed before review.
import { execSync } from "node:child_process";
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

/** The wait of tests/e2e/fixtures.ts, word for word. */
const lazyReady = (page: Page, timeout: number) =>
  page.waitForFunction(() => !document.querySelector('[data-lazy-hydrated="false"]'), null, { timeout });

const why = (page: Page) =>
  race(
    page.evaluate(() => ({
      href: location.href,
      hydrated: document.documentElement.dataset.hydrated ?? null,
      lazy: [...document.querySelectorAll('[data-lazy-hydrated="false"]')].map((e) =>
        e.innerHTML.slice(0, 160),
      ),
      screen: !!document.querySelector("[data-testid=orders-screen]"),
      panel: !!document.querySelector("[data-testid=client-panel]"),
      vis: document.visibilityState,
    })),
    5000,
  );

for (let part = 1; part <= 8; part++)
  test.only(`probe ${part}`, async ({ browser, baseURL }, info) => {
    test.skip(info.project.name !== "mobile-390");
    test.setTimeout(240_000);
    const until = Date.now() + 115_000;
    let loads = 0;
    let stalls = 0;
    const one = async (lane: number) => {
      while (Date.now() < until && stalls < 3) {
        const context = await browser.newContext({
          viewport: { width: 390, height: 844 },
          hasTouch: true,
          baseURL,
        });
        const page = await context.newPage();
        const cdp = await context.newCDPSession(page);
        await cdp.send("Debugger.enable");
        await cdp.send("Performance.enable");
        const log: string[] = [];
        page.on("console", (m) => log.push(`${m.type()}: ${m.text().slice(0, 300)}`));
        page.on("pageerror", (e) => log.push(`pageerror: ${e.message.slice(0, 300)}`));
        page.on("framenavigated", (f) => log.push(`nav ${f.url()}`));
        page.on("crash", () => log.push("CRASH"));
        const id = `${part}.${lane}.${loads++}`;
        try {
          // Half of the rounds as the failing test, half as the sign-in one (the link alone).
          if (lane > 0) {
            await page.goto("/orders");
            await page.locator("html[data-hydrated]").waitFor({ state: "attached", timeout: 15_000 });
            await lazyReady(page, 15_000);
            await page.getByTestId("orders-screen").waitFor();
          }
          await page.goto("/orders?order=0142");
          await page.locator("html[data-hydrated]").waitFor({ state: "attached", timeout: 15_000 });
          await lazyReady(page, 10_000);
        } catch (error) {
          stalls++;
          say(`${id} ${(error as Error).message.split("\n")[0]} why=${JSON.stringify(await why(page))}`);
          const top = execSync(
            "ps -eo pcpu,time,args --sort=-pcpu | grep type=renderer | grep -v grep | cut -c1-60 | head -4",
          ).toString();
          say(`${id} busiest renderers: ${top.replace(/\s+/g, " ")}`);
          await diagnose(page, cdp, log, id);
          // Ends a script that runs for ever; layout or style work does not stop for it.
          say(`${id} terminate: ${JSON.stringify(await race(cdp.send("Runtime.terminateExecution"), 3000))}`);
          say(
            `${id} the same wait again: ${await race(
              lazyReady(page, 4000).then(() => "passes"),
              5000,
            )}`,
          );
        }
        await race(context.close(), 3000);
      }
    };
    await Promise.all([1, 2, 3].map(one));
    say(`part ${part}: ${loads} loads, ${stalls} stalls`);
  });
