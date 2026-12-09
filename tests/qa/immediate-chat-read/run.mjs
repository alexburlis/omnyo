import { runChatReadProof } from "./proof.mjs";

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

try {
  const normal = process.argv.includes("--normal");
  const holds = process.argv.includes("--holds");

  const cases = process.argv
    .find((value) => value.startsWith("--cases="))
    ?.slice(8)
    .split(",");

  const report = await runChatReadProof({
    browser,
    origin: required("OMNYO_CHAT_READ_ORIGIN"),
    threadPath: required("OMNYO_CHAT_READ_THREAD_PATH"),
    output: required("OMNYO_CHAT_READ_PROOF"),
    appDist: required("OMNYO_FRONTEND_APP_DIST"),
    ...(cases
      ? { scenarioNames: cases, structural: false }
      : normal
        ? { scenarioNames: ["normal"], structural: false }
        : holds
          ? {
              scenarioNames: [
                "plugin-assets",
                "composer",
                "sidebar",
                "long-rtt",
              ],
              structural: true,
            }
          : {}),
  });

  console.log(
    JSON.stringify({
      scope: normal ? "normal-smoke" : "matrix",
      indexSha256: report.indexSha256,
      scenarios: report.scenarios.map(({ kind, cold, revisit, errors }) => ({
        kind,
        cold: cold && {
          textMs: cold.textMs,
          thumbnailMs: cold.thumbnailMs,
          composerMs: cold.composerMs,
          sidebarMs: cold.sidebarMs,
          realtime: cold.realtime,
        },
        revisit: revisit && {
          textMs: revisit.textMs,
          thumbnailMs: revisit.thumbnailMs,
          composerMs: revisit.composerMs,
          sidebarMs: revisit.sidebarMs,
          realtime: revisit.realtime,
        },
        errors,
      })),
    }),
  );
} finally {
  await browser.close();
}
