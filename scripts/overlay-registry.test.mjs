import assert from "node:assert/strict";
import { test } from "node:test";
import {
  nativeOverlayRuns,
  observeOverlay,
  overlayMarkers,
  overlayRegistry,
  overlayRuns,
  requireSiteHits,
} from "../apps/app/tests/overlay-registry.mjs";
import { traceSites } from "../apps/desktop/test/overlay-trace.mjs";
import {
  checkCoverage,
  fixtureExports,
  sourceSites,
} from "./lib/overlay-coverage.mjs";

const file = "plugins/example/app.tsx";

const source = (second = "") => `
  import { PopoverContent as Panel } from "@omnyo/shared-ui/popover";
  function Settings(){return <><Panel/>${second}</>}
`;

const site = file + "#Settings PopoverContent";

const fixture = {
  id: "Preferences",
  kind: "surface",
  selector: "[aria-label=Preferences]",
  text: "Account",
  sites: [site],
};

function check(options = {}) {
  checkCoverage({
    sites: sourceSites(source(), file).sites,
    legacy: [],
    registry: [fixture],
    fixtures: fixtureExports(
      "export function Preferences(){return <Settings/>}",
      "cases.jsx",
    ),
    ...options,
  });
}

test("unregistered shared overlay fails even if the global layer inventory is unchanged", () => {
  assert.equal(sourceSites(source(), file).layers, "");
  assert.throws(
    () => check({ registry: [], fixtures: new Map() }),
    /Unregistered overlay plugins\/example\/app.tsx#Settings PopoverContent/u,
  );
  check();
});

test("registration and legacy exceptions cover one use only", () => {
  const { sites } = sourceSites(source("<Panel/>"), file);

  for (const options of [
    { sites },
    { sites, legacy: [site], registry: [], fixtures: new Map() },
  ])
    assert.throws(
      () => check(options),
      /Unregistered overlay .*Settings PopoverContent #2/u,
    );
  assert.throws(() => check({ legacy: [site] }), /Duplicate overlay coverage/u);
  assert.throws(
    () =>
      check({
        sites,
        legacy: [site],
        registry: [{ ...fixture, sites: [sites[1]] }],
      }),
    /Register all siblings/u,
  );
  check({ sites, registry: [{ ...fixture, sites }] });
  assert.throws(() => check({ sites: [] }), /Stale Preferences site/u);
  assert.throws(
    () => check({ legacy: [file + "#Other DialogContent"] }),
    /Stale legacy site/u,
  );
  assert.throws(
    () => check({ registry: [fixture, fixture] }),
    /Duplicate fixture/u,
  );
});

test("a missing, unused or incompatible fixture and an empty matrix all fail", () => {
  const fixtures = fixtureExports(
    `
    // export function Preferences(){return <Settings/>}
    export function Empty(){}
    export async function Nested(){return runChecks()}
    function Preferences(){return <Settings/>}
  `,
    "cases.jsx",
  );

  assert.deepEqual([...fixtures], [["Nested", "flow"]]);
  assert.throws(
    () => check({ fixtures }),
    /Missing or incompatible surface fixture Preferences/u,
  );
  assert.throws(
    () => check({ registry: [] }),
    /Unregistered fixture Preferences/u,
  );

  for (const override of [
    { kind: "flow" },
    { selector: "" },
    { sites: [] },
    { viewports: [] },
    { viewports: [[390, 380, 0]] },
    { placements: [] },
    { minActions: 0 },
    { activateLast: "invalid", minActions: 1 },
    { activateLast: "click" },
    { viewports: [[800, 600, 1]] },
  ])
    assert.throws(() => check({ registry: [{ ...fixture, ...override }] }));
});

test("all renderer cases expand into runnable scenarios and keep required variants", () => {
  const runs = overlayRuns();
  const ids = new Set(runs.map((run) => run.id));
  assert.deepEqual(
    ids,
    new Set(
      overlayRegistry.filter((c) => c.kind !== "native").map((c) => c.id),
    ),
  );

  for (const id of [
    "Header",
    "Hover",
    "Rename",
    "Selection",
    "Picker",
    "Composer",
  ]) {
    const cases = runs.filter((run) => run.id === id);
    assert.ok(
      cases.some(({ viewport: [width] }) => width <= 390),
      id,
    );
    assert.ok(
      cases.some(({ viewport: [, , zoom] }) => zoom > 1),
      id,
    );
    assert.ok(
      cases.some(({ viewport: [, height] }) => height <= 280),
      id,
    );
  }

  assert.deepEqual(
    runs.filter((r) => r.id === "Composer").map((r) => r.placement),
    ["top", "bottom", "top", "bottom", "top", "bottom"],
  );

  for (const id of ["Canvas", "HeaderInteraction"])
    assert.equal(runs.filter((r) => r.id === id).length, 2);
});

test("Glance keeps its desktop and compact branches and native checks run at both zooms", () => {
  const renderer = overlayRuns();
  const chips = renderer.filter((r) => r.id === "DevServerChips");
  const header = renderer.filter((r) => r.id === "DevServerHeader");
  assert.ok(
    chips.some(({ viewport: [w, h, z] }) => w / z > 767 && h / z <= 280),
  );
  assert.ok(header.some(({ viewport: [w, , z] }) => w / z <= 390));
  assert.ok(header.some(({ viewport: [w, , z] }) => w / z <= 767 && z > 1));

  const native = nativeOverlayRuns();

  for (const id of ["NativeViews", "LocalUnlock"])
    assert.ok(
      native.some(({ entry }) => entry.id === id),
      id,
    );

  for (const id of ["Shortcuts", "ImagePreview"]) {
    const zooms = native
      .filter(({ entry }) => entry.id === id)
      .map(({ viewport }) => viewport[2]);

    assert.ok(zooms.includes(1) && zooms.includes(1.25), id);
  }
});

test("executing the wrong expression cannot satisfy a site, even from the same owner", () => {
  const key = file + "#open showModal #2";
  const entry = { id: "Modal", sites: [key] };

  const code = traceSites(
    "function open(first,d){ if(first)d.showModal(); else d.showModal() }",
    file,
    new Set(entry.sites),
  );

  const hits = new Set();

  const open = Function(
    "globalThis",
    code + ";return open;",
  )({ __overlayHits: hits });

  const modal = { showModal() {} };
  open(true, modal);
  assert.throws(() => requireSiteHits(entry, hits), /never exercised/u);
  open(false, modal);
  requireSiteHits(entry, hits);

  const traced = traceSites(
    source("<Panel/>"),
    file,
    new Set([site, site + " #2"]),
  );

  assert.ok(!traced.includes("__overlayHits"));
  assert.match(traced, /<Panel data-omnyo-overlay-hit-0="" /u);
  assert.match(traced, /<Panel data-omnyo-overlay-hit-1="" /u);
});

test("only measured DOM and applied CSS can cover content, markup and style sites", () => {
  const sources = [
    [file, source()],
    ["index.html", "<!-- <dialog/> --><dialog open>Help</dialog>"],
    ["style.css", "/* .demo */.my-dialog{position:fixed;z-index:60}"],
  ];

  const sites = sources.flatMap(
    ([path, text]) => sourceSites(text, path).sites,
  );

  const keys = new Set(sites);
  const traced = sources.map(([path, text]) => traceSites(text, path, keys));
  assert.equal(sites.length, 3);
  assert.ok(traced[1].includes('<dialog data-omnyo-overlay-hit-1=""  open>'));
  assert.ok(traced[2].endsWith("z-index:60;--omnyo-overlay-hit-2:1;}"));
  const hits = new Set();
  const entry = { id: "Help", sites };
  const observe = observeOverlay(entry, hits, overlayMarkers(keys));
  const style = { getPropertyValue: () => "" };
  observe({ hasAttribute: () => false }, style);
  assert.equal(hits.size, 0);

  for (const html of traced.slice(0, 2)) {
    observe({ hasAttribute: (name) => html.includes(name + '="') }, style);
  }

  assert.throws(() => requireSiteHits(entry, hits), /style.css/u);
  observe(
    { hasAttribute: () => false },
    { getPropertyValue: (key) => (traced[2].includes(key + ":1") ? "1" : "") },
  );
  requireSiteHits(entry, hits);
});
