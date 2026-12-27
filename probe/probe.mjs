// TEMPORARY probe for the hang of /orders?order=… (removed before review).
import { execSync } from "node:child_process";
import http from "node:http";
import { chromium } from "@playwright/test";

const V = process.env.VARIANT ?? "base";
const MINUTES = Number(process.env.MINUTES ?? 9);
const LANES = Number(process.env.LANES ?? 3);
const BROWSERS = Number(process.env.BROWSERS ?? 2);
const TRACE = process.env.TRACE === "1";
const say = (t) => console.log(`PROBE ${V} ${t}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const race = (p, ms) =>
  Promise.race([p.catch((e) => `ERR ${String(e.message).slice(0, 90)}`), sleep(ms).then(() => "STALL")]);
const sh = (c) => {
  try {
    return execSync(c, { maxBuffer: 1e8 }).toString();
  } catch (e) {
    return `(${String(e.message).slice(0, 80)})`;
  }
};

// Pages beat here without the debugger protocol: is the page dead, or only the protocol?
const beats = new Map();
http
  .createServer((q, r) => {
    const u = new URL(q.url, "http://x");
    beats.set(`${u.searchParams.get("id")}:${u.searchParams.get("k")}`, Date.now());
    r.writeHead(204, { "access-control-allow-origin": "*" }).end();
  })
  .listen(3999);

const init = ({ id, variant }) => {
  const send = (k) => void fetch(`http://localhost:3999/?id=${id}&k=${k}`, { mode: "no-cors" }).catch(() => {});
  setInterval(() => send("timer"), 700);
  const mark = (m) => performance.mark(`P:${m}`);
  const orig = history.replaceState.bind(history);
  history.replaceState = (s, t, u) => {
    if (variant === "keepurl" && location.search.includes("order=") && u && !String(u).includes("order=")) return;
    mark(`replaceState> ${u}`);
    const r = orig(s, t, u);
    mark("replaceState<");
    return r;
  };
  for (const m of ["setItem", "getItem"]) {
    const f = Storage.prototype[m];
    Storage.prototype[m] = function (...a) {
      mark(`${m}> ${a[0]}`);
      const r = f.apply(this, a);
      mark(`${m}<`);
      return r;
    };
  }
};

function threads() {
  const out = [];
  const old = sh("ps -eo pid,etimes,time,args --sort=-etimes | grep -- --type=renderer | grep -v grep | cut -c1-40 | head -3");
  out.push(`oldest renderers: ${old.replace(/\s+/g, " ")}`);
  const pid = old.trim().split(/\s+/)[0];
  if (pid)
    out.push(
      sh(
        `for t in /proc/${pid}/task/*; do echo "$(cat $t/comm) | $(awk '{print $3, $14, $15}' $t/stat) | $(sudo cat $t/wchan) | $(sudo cat $t/syscall | cut -c1-60)"; done`,
      ),
    );
  if (process.env.GDB === "1" && pid)
    out.push(sh(`sudo gdb -p ${pid} -batch -ex 'thread apply all bt 25' 2>&1 | grep -vE '^\\[New|warning|debuginfo' | cut -c1-170 | head -260`));
  return { pid: Number(pid), text: out.join("\n") };
}

async function endTrace(cdp, pid) {
  const done = new Promise((r) => cdp.once("Tracing.tracingComplete", r));
  await race(cdp.send("Tracing.end"), 5000);
  const c = await race(done, 60_000);
  if (typeof c === "string" || !c.stream) return say(`trace: ${JSON.stringify(c)}`);
  let text = "";
  for (;;) {
    const p = await cdp.send("IO.read", { handle: c.stream, size: 1 << 20 });
    text += p.base64Encoded ? Buffer.from(p.data, "base64").toString() : p.data;
    if (p.eof) break;
  }
  const ev = JSON.parse(text).traceEvents.filter((e) => e.pid === pid);
  say(`trace: ${text.length} bytes, ${ev.length} events of ${pid}`);
  const names = new Map(ev.filter((e) => e.name === "thread_name").map((e) => [e.tid, e.args.name]));
  for (const [tid, name] of names) {
    if (!/CrRendererMain|Compositor|ServiceWorker|IOThread|Dedicated/.test(name)) continue;
    const list = ev.filter((e) => e.tid === tid && e.ph !== "M").sort((a, b) => a.ts - b.ts);
    say(`trace thread ${name} (${tid}): ${list.length} events, last ones:`);
    const t0 = list.at(-1)?.ts ?? 0;
    for (const e of list.slice(/Main/.test(name) ? -90 : -12))
      console.log(`  T ${((e.ts - t0) / 1000).toFixed(2)}ms ${e.ph} ${e.dur ?? ""} ${e.cat}:${e.name} ${JSON.stringify(e.args).slice(0, 220)}`);
  }
}

const startTrace = (cdp) =>
  cdp.send("Tracing.start", {
    transferMode: "ReturnAsStream",
    traceConfig: {
      recordMode: "recordContinuously",
      includedCategories: [
        "toplevel", "blink", "blink.user_timing", "cc", "navigation", "ServiceWorker", "ipc", "mojom", "loading",
        "devtools.timeline", "v8.execute", "disabled-by-default-mojom", "toplevel.flow", "sequence_manager",
      ],
    },
  });

let loads = 0;
let stalls = 0;
const until = Date.now() + MINUTES * 60_000;

async function browserLoop(b) {
  while (Date.now() < until && stalls < 4) {
    const browser = await chromium.launch(V === "newheadless" ? { channel: "chromium" } : {});
    const bc = await browser.newBrowserCDPSession();
    if (TRACE) await startTrace(bc);
    let bad = false;
    // A fresh browser every 40 rounds, so a trace stays small.
    let left = 40;
    const lane = async (l) => {
      while (left-- > 0 && !bad && Date.now() < until) {
        const id = `${b}.${l}.${loads++}`;
        const context = await browser.newContext({
          viewport: V === "desktop" ? { width: 1440, height: 900 } : { width: 390, height: 844 },
          hasTouch: V !== "notouch",
          baseURL: "http://localhost:3100",
          serviceWorkers: V === "nosw" ? "block" : "allow",
          reducedMotion: V === "nomotion" ? "reduce" : "no-preference",
        });
        const page = await context.newPage();
        const log = [];
        page.on("console", (m) => m.type() === "error" && log.push(m.text().slice(0, 200)));
        page.on("pageerror", (e) => log.push(`pageerror ${e.message.slice(0, 200)}`));
        page.on("crash", () => log.push("CRASH"));
        await page.addInitScript(init, { id, variant: V });
        const ready = async () => {
          await page.locator("html[data-hydrated]").waitFor({ state: "attached", timeout: 12_000 });
          await page.waitForFunction(() => !document.querySelector('[data-lazy-hydrated="false"]'), null, { timeout: 8000 });
        };
        try {
          await page.goto("/orders");
          await ready();
          await page.getByTestId("orders-screen").waitFor();
          await page.goto("/orders?order=0142");
          await ready();
        } catch (error) {
          if (bad) return;
          const alive = await race(page.evaluate(() => 1), 3000);
          const beat = beats.get(`${id}:timer`);
          if (alive === 1) {
            say(`${id} slow, not hung: ${error.message.split("\n")[0]}`);
          } else {
            bad = true;
            stalls++;
            say(`${id} HANG ${error.message.split("\n")[0]} eval=${alive} last beat ${beat ? Date.now() - beat : "never"} ms ago log=${JSON.stringify(log)}`);
            const t = threads();
            say(t.text);
            if (TRACE) await endTrace(bc, t.pid).catch((e) => say(`trace failed ${e.message}`));
          }
        }
        await race(context.close(), 3000);
      }
    };
    await Promise.all(Array.from({ length: LANES }, (_, l) => lane(l)));
    await race(browser.close(), 5000);
  }
}
await Promise.all(Array.from({ length: BROWSERS }, (_, b) => browserLoop(b)));
say(`RESULT ${loads} rounds, ${stalls} hangs`);
process.exit(0);
