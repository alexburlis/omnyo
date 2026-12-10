import { writeFile } from "node:fs/promises";
import { installObserver } from "./proof.mjs";

const required = (name) => {
  const value = process.env[name];

  if (!value) throw new Error("Missing " + name);

  return value;
};

const { chromium } = await import(required("OMNYO_FRONTEND_PLAYWRIGHT_MODULE"));

const browser = await chromium.launch({
  headless: true,
  chromiumSandbox: true,
  executablePath:
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
});

const result = {
  kind: "first-visible-text-cpu-diagnostic",
  limits: [
    "One diagnostic run, not a latency acceptance sample",
    "Renderer CPU counters do not distinguish all causes of non-CPU wall time",
  ],
  complete: false,
};

try {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  });

  const page = await context.newPage();
  await page.addInitScript(installObserver);
  const root = await browser.newBrowserCDPSession();
  const cdp = await context.newCDPSession(page);
  const before = await root.send("SystemInfo.getProcessInfo");
  await cdp.send("Profiler.enable");
  await cdp.send("Profiler.setSamplingInterval", { interval: 1000 });
  await cdp.send("Profiler.start");
  await page.goto(
    required("OMNYO_CHAT_READ_ORIGIN") +
      required("OMNYO_CHAT_READ_THREAD_PATH"),
    { waitUntil: "commit" },
  );
  await page.waitForFunction(
    () => globalThis.__chatReadProof?.textMs != null,
    undefined,
    { timeout: 60000 },
  );

  const observed = await page.evaluate(() => ({
    metrics: { ...globalThis.__chatReadProof },
    wallMs: performance.now(),
    resources: performance.getEntriesByType("resource").map((r) => ({
      path: new URL(r.name).pathname,
      start: r.startTime,
      end: r.responseEnd,
    })),
  }));

  const after = await root.send("SystemInfo.getProcessInfo");
  const { profile } = await cdp.send("Profiler.stop");
  const old = new Map(before.processInfo.map((p) => [p.id, p.cpuTime]));
  result.cpu = after.processInfo.map((p) => ({
    type: p.type,
    id: p.id,
    cpuSeconds: p.cpuTime - (old.get(p.id) ?? 0),
  }));
  const nodes = new Map(profile.nodes.map((n) => [n.id, n]));
  const counts = new Map();

  for (const id of profile.samples ?? [])
    counts.set(id, (counts.get(id) ?? 0) + 1);
  result.topSampledFunctions = [...counts]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 15)
    .map(([id, count]) => ({
      function: nodes.get(id).callFrame.functionName,
      url: nodes.get(id).callFrame.url,
      samples: count,
    }));
  result.observed = observed;
  result.profileSpanMs = (profile.endTime - profile.startTime) / 1000;
  result.complete = true;
  await context.close();
} catch (error) {
  result.error = String(error);
} finally {
  await browser.close();
  await writeFile(
    required("OMNYO_CHAT_READ_TRACE_OUTPUT"),
    JSON.stringify(result, null, 2),
  );
}

console.log(
  JSON.stringify({
    complete: result.complete,
    cpu: result.cpu,
    firstTextMs: result.observed?.metrics.textMs,
    wallMs: result.observed?.wallMs,
    error: result.error,
  }),
);
