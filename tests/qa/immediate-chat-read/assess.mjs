import { readFile, writeFile } from "node:fs/promises";

const inputs = process.argv.slice(2);

if (inputs.length === 0)
  throw new Error("Usage: node assess.mjs report.json [later-report.json ...]");

const reports = await Promise.all(
  inputs.map(async (path) => JSON.parse(await readFile(path, "utf8"))),
);

if (new Set(reports.map((report) => report.indexSha256)).size !== 1)
  throw new Error("Cannot combine different app builds");

const rows = new Map();

const structural = new Map();

for (const report of reports) {
  for (const row of report.scenarios ?? []) rows.set(row.kind, row);

  for (const row of report.structural ?? []) structural.set(row.kind, row);
}

const report = {
  scenarios: [...rows.values()],
  structural: [...structural.values()],
};

const input = inputs.at(-1);

const fixtureConstraints = [];

function constraint(item) {
  if (item.classification === "deliberately-denied-optional-io")
    return "deliberately denied optional I/O";

  if (
    [403, 405].includes(item.status) &&
    /\/(?:files\/list|threads\/plugin-metadata|plugins\/glance\/rpc\/cards\.index|plugins\/chat-topics\/rpc\/(?:diagnostics\.record|inbox\.statusOrder\.set)|command-catalog|logo)$/.test(
      item.path,
    )
  )
    return "outside fixture read scope";

  if (item.status === 403 && /\/threads\/[^/]+(?:\/timeline)?$/.test(item.path))
    return "secondary fixture prefetch excluded by original ingress";

  if (item.status === 409 && /\/threads\/[^/]+\/tabs$/.test(item.path))
    return "in-memory fixture tab revision conflict";

  if (item.status === 403 && /\/environments\/[^/]+$/.test(item.path))
    return "optional environment metadata outside original ingress";

  if (
    item.status === 502 &&
    /\/environments\/[^/]+\/(?:status|pull-request)$/.test(item.path)
  )
    return "verified inert host fixture_unavailable";

  return null;
}

const failures = [];

const required = ["normal", "plugin-assets", "composer", "sidebar", "long-rtt"];

const surfaces = ["textMs", "thumbnailMs", "composerMs", "sidebarMs"];

const target200 = [];

for (const kind of required) {
  const row = report.scenarios?.find((row) => row.kind === kind);

  if (!row) {
    failures.push(`${kind}: missing scenario`);
    continue;
  }

  for (const phase of ["cold", "revisit"])
    for (const surface of surfaces) {
      const ms = row[phase]?.[surface];
      target200.push({
        kind,
        phase,
        surface,
        ms: ms ?? null,
        within200ms: typeof ms === "number" && ms >= 0 && ms <= 200,
      });

      if (typeof ms !== "number" || ms < 0)
        failures.push(`${kind}/${phase}/${surface}: missing observation`);
    }

  if (
    ["plugin-assets", "composer", "sidebar"].includes(kind) &&
    !row.requests?.length
  )
    failures.push(`${kind}: hold not exercised`);

  if (
    kind === "plugin-assets" &&
    !row.requests?.some(
      (request) =>
        request.path.includes("/plugin-app-assets/") &&
        !request.path.includes("chat-read-proof"),
    )
  )
    failures.push(`${kind}: no actual bundled plugin asset was held`);

  for (const error of row.errors ?? []) failures.push(`${kind}: ${error}`);

  for (const item of row.httpFailures ?? []) {
    const reason = constraint(item);

    if (reason) fixtureConstraints.push({ kind, ...item, reason });
    else
      failures.push(
        `${kind}: unresolved supporting HTTP failure ${item.status} ${item.path}`,
      );
  }

  for (const phase of ["cold", "revisit"])
    if (
      !row[phase]?.realtime?.some(
        (connection) =>
          connection.path === "/ws" &&
          connection.state === "open" &&
          connection.messages > 0,
      )
    )
      failures.push(`${kind}/${phase}: realtime not connected`);
  const image = row.thumbnail;

  if (
    !image ||
    image.width !== 160 ||
    image.height !== 90 ||
    !image.pixels ||
    [
      [53, 121, 166],
      [42, 114, 80],
    ].some((expected, index) =>
      expected.some(
        (channel, c) => Math.abs(channel - image.pixels[index][c]) > 6,
      ),
    )
  )
    failures.push(`${kind}: expected raster thumbnail pixels missing`);
}

for (const kind of ["plugin-assets", "composer", "sidebar"]) {
  const row = report.structural?.find((row) => row.kind === kind);

  if (!row) {
    failures.push(`${kind}: missing structural proof`);
    continue;
  }

  if (!row.heldBeforeRelease?.length)
    failures.push(`${kind}: structural hold not reached before release`);

  if (typeof row.beforeRelease?.completeMs !== "number")
    failures.push(`${kind}: dependency blocked chat paint`);

  if (kind !== "sidebar" && typeof row.beforeRelease?.sidebarMs !== "number")
    failures.push(`${kind}: dependency blocked sidebar paint`);

  if (row.error) failures.push(`${kind}: ${row.error}`);

  if (!row.composerTypingVerified)
    failures.push(`${kind}: interactive recovery missing`);

  if (kind === "plugin-assets" && !row.pluginActivated)
    failures.push(`${kind}: plugin activation missing`);
}

const result = {
  schema: 1,
  sources: inputs,
  indexSha256: reports[0].indexSha256,
  fixtureConstraints,
  passed: failures.length === 0,
  failures,
  target200,
  allSurfacesWithin200ms:
    target200.length === 40 && target200.every((row) => row.within200ms),
};

await writeFile(
  input.replace(/\.json$/u, ".assessment.json"),
  JSON.stringify(result, null, 2) + "\n",
);

console.log(
  JSON.stringify({
    passed: result.passed,
    failures: result.failures,
    target200Passed: target200.filter((row) => row.within200ms).length,
    target200Total: target200.length,
  }),
);

if (!result.passed) process.exitCode = 1;
