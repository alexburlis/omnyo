#!/usr/bin/env node
/**
 * Fills the generated inventory of every migration page in
 * docs/design-system/migration from the `inventory` block on that page.
 *
 * node scripts/design-system-inventory.mjs           rewrite the inventories
 * node scripts/design-system-inventory.mjs --check   exit 1 when one is stale,
 *   a catalog entry has no page, modules.md leaves out an excluded module,
 *   no foundation page names a theme.css token, no page names a shared-ui
 *   export, a relative link or anchor is broken, a raw element in the census
 *   has no family or conflicting claims, or the playbook's Order leaves out a family
 * node scripts/design-system-inventory.mjs --json    print the counts
 * node scripts/design-system-inventory.mjs --census   print every raw element
 *   the census counts that no family owns yet (no writes)
 * node scripts/design-system-inventory.mjs --claims <file>   print which family
 *   rules and hand-listed sites claim lines in one source file (no writes)
 * node scripts/design-system-inventory.mjs --page spinners.md --json
 *   only that page: --json prints each rule's matches, --preview prints the
 *   generated section, neither writes; without them the page is rewritten
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

export const MIGRATION_DIR = "docs/design-system/migration";

const START = "<!-- inventory:start -->";

const END = "<!-- inventory:end -->";

const STATUS_START = "<!-- inventory-status:start -->";

const STATUS_END = "<!-- inventory-status:end -->";

const INDEX_START = "<!-- catalog-index:start -->";

const INDEX_END = "<!-- catalog-index:end -->";

const QUESTIONS_START = "<!-- open-questions:start -->";

const QUESTIONS_END = "<!-- open-questions:end -->";

const CENSUS_START = "<!-- census:start -->";

const CENSUS_END = "<!-- census:end -->";

const PACKAGES_START = "<!-- packages:start -->";

const PACKAGES_END = "<!-- packages:end -->";

const FORKABLE = "scripts/forkable-plugins.json";

const MANIFEST = "apps/app/.ladle/catalog/manifest.ts";

const DOCS_DIR = "docs/design-system";

export const THEME = "apps/app/src/components/ui/theme.css";

const SHARED_UI = "packages/shared-ui/src/";

const DEFAULT_PATHS = [
  "apps/app/src",
  "packages",
  "plugins",
  "standalone-plugins",
];

const DEFAULT_FILE_TYPES = ["ts", "tsx", "css"];

const SKIPPED_SEGMENTS = [
  "/node_modules/",
  "/dist/",
  "/build/",
  "/coverage/",
  "/.turbo/",
  "/.tmp/",
  "/__snapshots__/",
];

export const TEST_FILE =
  /(\.test\.|\.spec\.|\.stories\.|\/tests?\/|\/e2e\/|\/fixtures\/)/u;

const AREAS = [
  ["apps/app/", "app"],
  ["packages/shared-ui/", "shared-ui"],
  ["packages/", "other packages"],
  ["plugins/", "plugins"],
  ["standalone-plugins/", "standalone plugins"],
  ["apps/mobile/", "mobile"],
];

/** Every `inventory` fenced block on a page, parsed. */
export function parseInventoryBlocks(markdown, source = "page") {
  const blocks = [];
  const fence = /^```inventory[^\n]*\n([\s\S]*?)^```/gmu;

  for (const match of markdown.matchAll(fence)) {
    let parsed;

    try {
      parsed = JSON.parse(match[1]);
    } catch (error) {
      throw new Error(
        `${source}: inventory block is not JSON: ${error.message}`,
        {
          cause: error,
        },
      );
    }

    blocks.push({
      rules: Array.isArray(parsed.rules) ? parsed.rules : [],
      sites: Array.isArray(parsed.sites) ? parsed.sites : [],
    });
  }

  return blocks;
}

export function areaOf(file) {
  return AREAS.find(([prefix]) => file.startsWith(prefix))?.[1] ?? "other";
}

function compileRule(rule, source) {
  if (typeof rule.id !== "string" || typeof rule.pattern !== "string")
    throw new Error(`${source}: every rule needs a string id and pattern`);

  const flags = (rule.flags ?? "").replace(/g/gu, "");

  if (rule.tag !== undefined && !/^[a-z][a-z0-9|]*$|^\*$/u.test(rule.tag))
    throw new Error(
      `${source}: rule ${rule.id} has a tag that is not lower-case element names joined by |, or *`,
    );

  return {
    id: rule.id,
    note: rule.note ?? "",
    pattern: new RegExp(rule.pattern, flags),
    unless:
      typeof rule.unless === "string" ? new RegExp(rule.unless, flags) : null,
    tag: rule.tag ?? null,
    census: rule.census,
    leave: rule.leave === true,
    paths: rule.paths ?? DEFAULT_PATHS,
    exclude: rule.exclude ?? [],
    fileTypes:
      rule.fileTypes ?? (rule.tag ? ["tsx", "jsx"] : DEFAULT_FILE_TYPES),
    includeTests: rule.includeTests === true,
  };
}

/**
 * JSX opening tags of `names` (element names joined by `|`, or `*`) in a
 * source file: their first and last line and their text. Attribute strings,
 * braces, template literals and comments inside braces are skipped, so a `>`
 * inside `onClick={() => a > b}` does not end the tag.
 */
export function openingTags(text, names) {
  const alternatives = names === "*" ? "[a-z][a-zA-Z0-9-]*" : names;

  const opener = new RegExp(`<(${alternatives})(?=[\\s>/])`, "gu");

  const lineStarts = [0];

  for (
    let index = text.indexOf("\n");
    index !== -1;
    index = text.indexOf("\n", index + 1)
  )
    lineStarts.push(index + 1);

  const lineOf = (offset) => {
    let low = 0;
    let high = lineStarts.length - 1;

    while (low < high) {
      const middle = (low + high + 1) >> 1;

      if (lineStarts[middle] <= offset) low = middle;
      else high = middle - 1;
    }

    return low + 1;
  };

  const tags = [];

  for (const match of text.matchAll(opener)) {
    const from = match.index;

    let depth = 0;
    let quote = null;
    let end = -1;

    for (
      let at = from + match[0].length;
      at < text.length && at - from < 8000;
      at++
    ) {
      const char = text[at];

      if (quote !== null) {
        if (char === "\\") at++;
        else if (char === quote) quote = null;

        continue;
      }

      if (depth > 0 && char === "/" && text[at + 1] === "/") {
        const newline = text.indexOf("\n", at);

        at = newline === -1 ? text.length : newline;
        continue;
      }

      if (depth > 0 && char === "/" && text[at + 1] === "*") {
        const close = text.indexOf("*/", at + 2);

        at = close === -1 ? text.length : close + 1;
        continue;
      }

      if (char === '"' || char === "'" || char === "`") quote = char;
      else if (char === "{") depth++;
      else if (char === "}") depth--;
      else if (char === ">" && depth === 0) {
        end = at;
        break;
      }
    }

    if (end === -1) continue;

    tags.push({
      name: match[1],
      offset: from,
      start: lineOf(from),
      end: lineOf(end),
      text: text.slice(from, end + 1).replace(/\s+/gu, " "),
    });
  }

  return tags;
}

function ruleCoversFile(rule, file) {
  if (
    !rule.paths.some(
      (path) =>
        file === path || file.startsWith(`${path.replace(/\/$/u, "")}/`),
    )
  )
    return false;

  if (!rule.fileTypes.some((type) => file.endsWith(`.${type}`))) return false;

  if (!rule.includeTests && TEST_FILE.test(`/${file}`)) return false;

  return !rule.exclude.some((entry) =>
    entry.startsWith("re:")
      ? new RegExp(entry.slice(3), "u").test(file)
      : file === entry || file.startsWith(entry),
  );
}

function matchingTags(rule, text) {
  return openingTags(text, rule.tag).filter(
    (tag) =>
      rule.pattern.test(tag.text) && !(rule.unless?.test(tag.text) ?? false),
  );
}

/** Lines (1-based) in `text` that a rule matches. */
export function matchingLines(rule, text, split = null) {
  if (rule.tag) return matchingTags(rule, text).map((tag) => tag.start);

  const lines = [];

  (split ?? text.split("\n")).forEach((line, index) => {
    if (rule.pattern.test(line) && !(rule.unless?.test(line) ?? false))
      lines.push(index + 1);
  });

  return lines;
}

export function trackedFiles(root, { includeUntracked = false } = {}) {
  const options = includeUntracked
    ? ["--cached", "--others", "--exclude-standard"]
    : [];

  return execFileSync("git", ["ls-files", "-z", ...options], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  })
    .split("\0")
    .filter(
      (file) =>
        file !== "" &&
        !SKIPPED_SEGMENTS.some((segment) => `/${file}`.includes(segment)),
    );
}

/** Matches of every rule in a block, grouped by rule then file. */
export function scan(rules, files, readText) {
  const cache = new Map();

  const read = (file) => {
    if (!cache.has(file)) cache.set(file, readText(file));

    return cache.get(file);
  };

  const splits = new Map();

  const linesOf = (file, text) => {
    if (!splits.has(file)) splits.set(file, text.split("\n"));

    return splits.get(file);
  };

  return rules.map((rule) => {
    const hits = [];

    for (const file of files) {
      if (!ruleCoversFile(rule, file)) continue;
      const text = read(file);

      if (text === null) continue;

      if (rule.tag) {
        const tags = matchingTags(rule, text);

        if (tags.length > 0)
          hits.push({
            file,
            lines: tags.map((tag) => tag.start),
            offsets: tags.map((tag) => tag.offset),
          });
        continue;
      }

      const lines = matchingLines(rule, text, linesOf(file, text));

      if (lines.length > 0) hits.push({ file, lines });
    }

    return { rule, hits };
  });
}

function link(file, depth) {
  return `[${file}](${"../".repeat(depth)}${file})`;
}

function summary(hits) {
  const files = new Set(hits.map((hit) => hit.file));
  const sites = hits.reduce((total, hit) => total + hit.lines.length, 0);
  const byArea = new Map();

  for (const hit of hits)
    byArea.set(
      areaOf(hit.file),
      (byArea.get(areaOf(hit.file)) ?? 0) + hit.lines.length,
    );

  return { sites, files: files.size, byArea };
}

function siteWhere(site) {
  const symbol = site.symbol ? `\`${site.symbol}\`` : "";

  const lines = Array.isArray(site.lines) ? site.lines.join(", ") : "";

  return [symbol, lines === "" ? "" : `lines ${lines}`]
    .filter(Boolean)
    .join(", ");
}

function renderRules(out, results, depth) {
  for (const { rule, hits } of results) {
    const counts = summary(hits);

    out.push(
      `### \`${rule.id}\` — ${counts.sites} ${rule.tag ? "elements" : "lines"} in ${counts.files} files`,
      "",
    );

    if (rule.note !== "") out.push(rule.note, "");

    if (hits.length === 0) {
      out.push(rule.leave ? "None." : "None left.", "");
      continue;
    }

    out.push("| File | Lines |", "| --- | --- |");

    for (const hit of [...hits].sort((left, right) =>
      left.file.localeCompare(right.file),
    ))
      out.push(`| ${link(hit.file, depth)} | ${hit.lines.join(", ")} |`);

    out.push("");
  }
}

function renderSites(out, heading, sites, depth) {
  if (sites.length === 0) return;

  out.push(heading, "", "| File | Where | Change |", "| --- | --- | --- |");

  for (const site of sites)
    out.push(
      `| ${link(site.file, depth)} | ${siteWhere(site)} | ${site.note ?? ""} |`,
    );

  out.push("");
}

/** The generated section for one page, without its markers. */
export function renderInventory(results, sites, depth = 3) {
  const out = [
    "",
    "_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._",
    "",
  ];

  const move = results.filter((result) => !result.rule.leave);
  const keep = results.filter((result) => result.rule.leave);
  const moveSites = sites.filter((site) => site.leave !== true);
  const keepSites = sites.filter((site) => site.leave === true);
  const total = summary(move.flatMap((result) => result.hits));

  const areas = [...total.byArea.entries()]
    .map(([area, count]) => `${area} ${count}`)
    .join(" · ");

  out.push(
    `**${total.sites} matching lines in ${total.files} files**${areas === "" ? "" : ` (${areas})`}${moveSites.length > 0 ? `, plus ${moveSites.length} listed by hand` : ""}.`,
    "",
  );

  renderRules(out, move, depth);
  renderSites(out, "### Listed by hand", moveSites, depth);

  const kept = summary(keep.flatMap((result) => result.hits));

  if (keep.length > 0 || keepSites.length > 0) {
    out.push(
      "## Left alone on purpose",
      "",
      `${kept.sites} more sites match this family but stay as they are, for the reason in each rule${keepSites.length > 0 ? `, plus ${keepSites.length} listed by hand` : ""}. They are listed so that every raw element in the [census](README.md#census) has an owner.`,
      "",
    );

    renderRules(out, keep, depth);
    renderSites(out, "### Left alone, listed by hand", keepSites, depth);
  }

  return out.join("\n");
}

function replaceBetween(text, start, end, body, source) {
  const from = text.indexOf(start);
  const to = text.indexOf(end);

  if (from === -1 || to === -1 || to < from)
    throw new Error(`${source}: missing ${start} … ${end} markers`);

  return `${text.slice(0, from + start.length)}\n${body}\n${text.slice(to)}`;
}

function titleOf(markdown, fallback) {
  return markdown.match(/^# (.+)$/mu)?.[1]?.trim() ?? fallback;
}

/** The page's "Target: …" sentence, with in-page anchors pointed at the page. */
export function targetOf(markdown, page = "") {
  return (
    markdown.match(/Target: (.+?)(?:\.\s|\.$|$)/mu)?.[1]?.trim() ?? ""
  ).replaceAll("](#", `](${page}#`);
}

/**
 * How UI code in one package reaches shared-ui and how its checks run.
 * `pkg` is the parsed package.json, `paths` its tsconfig `paths` (or null),
 * `usage` how many of its files import each way today.
 */
export function packageRoute(
  dir,
  pkg,
  paths,
  forkable,
  usage = { shared: 0, alias: 0 },
) {
  const depends = Boolean(
    pkg.dependencies?.["@omnyo/shared-ui"] ??
    pkg.devDependencies?.["@omnyo/shared-ui"] ??
    pkg.peerDependencies?.["@omnyo/shared-ui"],
  );

  const aliasToShared = Boolean(
    paths?.["@/*"]?.some((target) => target.includes("packages/shared-ui")),
  );

  const isForkable = forkable.includes(dir);

  const SHARED = "`@omnyo/shared-ui/<module>`";

  const ALIAS = "`@/components/ui/<module>`";

  const pluginRoute = () => {
    if (isForkable) return aliasToShared ? ALIAS : "Set up `@/` first";

    if (aliasToShared && usage.alias > usage.shared)
      return usage.shared > 0
        ? `${ALIAS} (${usage.shared} files use ${SHARED})`
        : ALIAS;

    if (depends || usage.shared > 0)
      return aliasToShared && usage.alias > 0
        ? `${SHARED} (${usage.alias} files use ${ALIAS})`
        : SHARED;

    return aliasToShared ? ALIAS : "Set up `@/` first";
  };

  const route = dir.startsWith("plugins/")
    ? pluginRoute()
    : dir === "packages/shared-ui"
      ? "Relative imports"
      : depends
        ? SHARED
        : "Add `@omnyo/shared-ui` first";

  const test = pkg.scripts?.test ?? "";

  return {
    dir,
    name: pkg.name ?? dir,
    route,
    forkable: isForkable,
    test:
      test === "" ? "none" : /\bvitest\b/.test(test) ? "Vitest" : "own runner",
    typecheck: Boolean(pkg.scripts?.typecheck),
  };
}

/** The package table in the migration playbook. */
export function renderPackages(routes) {
  return [
    `_Generated by \`node scripts/design-system-inventory.mjs\` from each package's \`package.json\`, \`tsconfig.json\` and \`${FORKABLE}\`._`,
    "",
    "| Directory | Package | Import from | Forkable | Tests | Typecheck |",
    "| --- | --- | --- | --- | --- | --- |",
    ...routes.map(
      (row) =>
        `| \`${row.dir}\` | \`${row.name}\` | ${row.route} | ${row.forkable ? "yes" : "no"} | ${row.test} | ${row.typecheck ? "yes" : "no"} |`,
    ),
  ].join("\n");
}

/** Every package with `.tsx` files that UI migration can touch. */
function packageRoutes(root) {
  const files = trackedFiles(root);

  const forkable = JSON.parse(
    readFileSync(join(root, FORKABLE), "utf8"),
  ).plugins;

  const dirs = [
    ...new Set(
      files
        .filter(
          (file) =>
            file.endsWith(".tsx") &&
            !TEST_FILE.test(file) &&
            !file.includes("/testing/"),
        )
        .map((file) => {
          const [top, name] = file.split("/");

          return top === "apps" ? `apps/${name}` : `${top}/${name}`;
        })
        .filter((dir) =>
          /^(apps\/app|packages\/[^/]+|plugins\/[^/]+|standalone-plugins\/[^/]+)$/.test(
            dir,
          ),
        )
        .filter((dir) => existsSync(join(root, dir, "package.json"))),
    ),
  ].sort();

  return dirs.map((dir) => {
    const tsconfig = join(root, dir, "tsconfig.json");

    let paths = null;

    if (existsSync(tsconfig)) {
      try {
        paths =
          JSON.parse(
            readFileSync(tsconfig, "utf8").replace(/^\s*\/\/.*$/gm, ""),
          ).compilerOptions?.paths ?? null;
      } catch {
        paths = null;
      }
    }

    const sources = files.filter(
      (file) =>
        file.startsWith(`${dir}/`) &&
        /\.tsx?$/.test(file) &&
        !TEST_FILE.test(file),
    );

    const count = (pattern) =>
      sources.filter((file) =>
        pattern.test(readFileSync(join(root, file), "utf8")),
      ).length;

    return packageRoute(
      dir,
      JSON.parse(readFileSync(join(root, dir, "package.json"), "utf8")),
      paths,
      forkable,
      {
        shared: count(/["']@omnyo\/shared-ui\//),
        alias: count(/["']@\/components\/ui\//),
      },
    );
  });
}

/** Family pages the playbook's "## Order" section does not link. */
export function missingFromOrder(readme, slugs) {
  const order = /^## Order\s*$([\s\S]*?)(?=^## |(?![\s\S]))/mu.exec(readme);

  if (!order) return slugs;

  const linked = new Set(
    [...order[1].matchAll(/\]\(([\w-]+)\.md[#)]/gu)].map((match) => match[1]),
  );

  return slugs.filter((slug) => !linked.has(slug));
}

/** The ```census block of the migration playbook. */
export function parseCensus(markdown) {
  const match = /^```census[^\n]*\n([\s\S]*?)^```/mu.exec(markdown);

  if (!match) return null;

  const parsed = JSON.parse(match[1]);

  return {
    items: (parsed.items ?? []).map((item) => ({
      ...compileRule({ pattern: "", ...parsed.defaults, ...item }, "census"),
      label: item.label ?? item.id,
    })),
    tokenFamilies: parsed.tokenFamilies ?? [],
  };
}

/**
 * Every raw element the census counts, and the family that owns it. Tag rules
 * claim the exact opener. Line rules and hand-listed lines claim by range. Token
 * families cannot claim one, because they change a class, not the element.
 * An item with no `tag` counts matching lines instead (an element made with
 * `document.createElement`, a role set with `setAttribute`).
 */
export function takeCensus(census, pages, files, readText) {
  const claims = new Map();

  const claim = (file, line, owner) => {
    if (!claims.has(file)) claims.set(file, []);
    claims.get(file).push({ line, ...owner });
  };

  for (const page of pages) {
    if (census.tokenFamilies.includes(page.name.replace(/\.md$/u, "")))
      continue;

    for (const { rule, hits } of page.results)
      for (const hit of hits)
        for (const [index, line] of hit.lines.entries())
          claim(hit.file, line, {
            offset: hit.offsets?.[index],
            census: rule.census,
            page: page.name,
            rule: rule.id,
            leave: rule.leave,
          });

    for (const site of page.sites)
      for (const line of Array.isArray(site.lines) ? site.lines : [])
        claim(site.file, line, {
          page: page.name,
          rule: "listed by hand",
          leave: site.leave === true,
        });
  }

  const counted = new Map();

  return census.items.map((item) => {
    const rows = { moved: 0, left: 0, unclaimed: [], contested: [] };

    for (const file of files) {
      if (!ruleCoversFile(item, file)) continue;
      const text = readText(file);

      if (text === null) continue;

      const elements = item.tag
        ? matchingTags(item, text)
        : matchingLines(item, text).map((line) => ({
            start: line,
            end: line,
          }));

      for (const tag of elements) {
        if (item.tag) {
          if (!counted.has(file)) counted.set(file, new Set());
          const seen = counted.get(file);

          if (seen.has(tag.offset)) continue;
          seen.add(tag.offset);
        }

        const owners = (claims.get(file) ?? []).filter((owner) => {
          if (owner.census && owner.census !== item.id) return false;

          return owner.offset === undefined
            ? owner.line >= tag.start && owner.line <= tag.end
            : owner.offset === tag.offset;
        });

        const families = [...new Set(owners.map((owner) => owner.page))].sort();

        if (families.length > 1)
          rows.contested.push({ file, line: tag.start, pages: families });

        if (owners.some((owner) => !owner.leave)) rows.moved++;
        else if (owners.length > 0) rows.left++;
        else rows.unclaimed.push({ file, line: tag.start });
      }
    }

    return { id: item.id, label: item.label, note: item.note, ...rows };
  });
}

export function renderCensus(results, depth = 3) {
  const out = [
    "",
    "_Generated by `node scripts/design-system-inventory.mjs`. `--check` requires exactly one family per match, including exceptions._",
    "",
    "| Element | Total | To move | Left alone | No family |",
    "| --- | --- | --- | --- | --- |",
    ...results.map(
      (row) =>
        `| ${row.label} | ${row.moved + row.left + row.unclaimed.length} | ${row.moved} | ${row.left} | ${row.unclaimed.length} |`,
    ),
    "",
  ];

  for (const row of results.filter((result) => result.unclaimed.length > 0)) {
    out.push(
      `### ${row.label} with no family`,
      "",
      "| File | Line |",
      "| --- | --- |",
    );

    for (const { file, line } of row.unclaimed)
      out.push(`| ${link(file, depth)} | ${line} |`);

    out.push("");
  }

  for (const row of results.filter(
    (result) => (result.contested ?? []).length > 0,
  )) {
    out.push(
      `### ${row.label} claimed by more than one family`,
      "",
      "| File | Line | Families |",
      "| --- | --- | --- |",
    );

    for (const { file, line, pages } of row.contested)
      out.push(
        `| ${link(file, depth)} | ${line} | ${pages.map((page) => `[${page.replace(/\.md$/u, "")}](${page})`).join(", ")} |`,
      );

    out.push("");
  }

  return out.join("\n");
}

/** Recomputes every page, or only `only`; returns [{ path, before, after, counts }]. */
export function buildInventories(root = REPO_ROOT, only = []) {
  const directory = join(root, MIGRATION_DIR);

  const pages = readdirSync(directory)
    .filter((name) => name.endsWith(".md") && name !== "README.md")
    .filter((name) => only.length === 0 || only.includes(name))
    .sort();

  const files = trackedFiles(root);

  const texts = new Map();

  const readText = (file) => {
    if (!texts.has(file)) {
      let text = null;

      try {
        text = readFileSync(join(root, file), "utf8");
      } catch {
        text = null;
      }

      texts.set(file, text);
    }

    return texts.get(file);
  };

  const outputs = [];
  const status = [];
  let census = [];

  for (const name of pages) {
    const path = join(directory, name);
    const before = readFileSync(path, "utf8");
    const blocks = parseInventoryBlocks(before, name);

    if (blocks.length === 0)
      throw new Error(`${name}: missing inventory block`);

    const rules = blocks
      .flatMap((block) => block.rules)
      .map((rule) => compileRule(rule, name));

    const sites = blocks.flatMap((block) => block.sites);
    const results = scan(rules, files, readText);

    const after = replaceBetween(
      before,
      START,
      END,
      renderInventory(results, sites),
      name,
    );

    const counts = summary(
      results
        .filter((result) => !result.rule.leave)
        .flatMap((result) => result.hits),
    );

    const left =
      summary(
        results
          .filter((result) => result.rule.leave)
          .flatMap((result) => result.hits),
      ).sites + sites.filter((site) => site.leave === true).length;

    outputs.push({ path, name, before, after, counts, results, sites });
    status.push({
      name,
      title: titleOf(before, name),
      target: targetOf(before, name),
      lines: counts.sites,
      files: counts.files,
      listed: sites.filter((site) => site.leave !== true).length,
      left,
    });
  }

  const readmePath = join(directory, "README.md");
  const readme = readFileSync(readmePath, "utf8");

  if (only.length === 0) {
    const rows = [
      "",
      "_Generated by `node scripts/design-system-inventory.mjs`._",
      "",
      "| Family | Target | Matching lines | Files | Listed by hand | Left alone |",
      "| --- | --- | --- | --- | --- | --- |",
      ...status.map(
        (row) =>
          `| [${row.title}](${row.name}) | ${row.target} | ${row.lines} | ${row.files} | ${row.listed} | ${row.left} |`,
      ),
      "",
    ].join("\n");

    const parsedCensus = parseCensus(readme);

    if (!parsedCensus?.items.length)
      throw new Error("Migration README needs a non-empty census block");
    census = takeCensus(parsedCensus, outputs, files, readText);

    const sections = [
      [STATUS_START, STATUS_END, rows],
      [PACKAGES_START, PACKAGES_END, renderPackages(packageRoutes(root))],
      [CENSUS_START, CENSUS_END, renderCensus(census)],
    ];

    outputs.push({
      path: readmePath,
      before: readme,
      after: sections.reduce(
        (text, [start, end, body]) =>
          replaceBetween(text, start, end, body, "README.md"),
        readme,
      ),
      counts: null,
    });
  }

  return {
    outputs,
    status,
    census,
    unordered:
      only.length === 0
        ? missingFromOrder(
            readme,
            pages.map((name) => name.replace(/\.md$/u, "")),
          )
        : [],
  };
}

/** The page a catalog entry is documented on, relative to the docs folder. */
export function pageFor(entry) {
  if (entry.family === "Foundation") return `foundations/${entry.id}.md`;

  if (entry.family === "Pattern") return `patterns/${entry.id}.md`;

  return `components/${entry.id}.md`;
}

/** The README index of every catalog entry, grouped like the catalog. */
export function renderCatalogIndex(catalog, families) {
  const order = ["Foundation", ...families, "Pattern"];

  const out = [
    "",
    "_Generated by `node scripts/design-system-inventory.mjs` from the catalog manifest._",
    "",
  ];

  for (const family of order) {
    const entries = catalog.filter((entry) => entry.family === family);

    if (entries.length === 0) continue;

    out.push(
      `### ${family === "Foundation" ? "Foundations" : family === "Pattern" ? "Patterns" : family}`,
      "",
      "| Page | Use it to | Modules |",
      "| --- | --- | --- |",
    );

    for (const entry of entries)
      out.push(
        `| [${entry.title}](${pageFor(entry)}) | ${entry.need} | ${entry.modules.map((module) => `\`${module}\``).join(", ")} |`,
      );

    out.push("");
  }

  return out.join("\n");
}

/** Catalog entries without a page and excluded modules missing from modules.md. */
export function findGaps(catalog, exclusions, exists, modulesPage) {
  const missingPages = catalog
    .map((entry) => pageFor(entry))
    .filter((page) => !exists(page));

  const missingModules = Object.keys(exclusions).filter(
    (module) => !modulesPage.includes(`\`${module}\``),
  );

  return { missingPages, missingModules };
}

/**
 * Custom properties declared in `theme.css` that no foundation page names.
 * A page covers a token by naming it, by the `--text-*--line-height` convention,
 * by a numbered range (`--ansi-0…15`), or, for a `--color-<name>` Tailwind
 * mapping, by naming `--<name>`.
 */
export function undocumentedTokens(css, pages) {
  const declared = [
    ...new Set(
      [...css.matchAll(/(?:^|[{;\s])(--[\w-]+)\s*:/g)].map((match) => match[1]),
    ),
  ];

  const named = new Set(pages.match(/--[\w*-]+(?:…\d+)?/g) ?? []);

  const ranges = [...named]
    .map((name) => /^(--[\w-]*?)(\d+)…(\d+)$/u.exec(name))
    .filter(Boolean);

  const covered = (token) => {
    if (named.has(token)) return true;

    if (token.startsWith("--color-")) return named.has(`--${token.slice(8)}`);

    if (/^--text-[\w-]+--line-height$/u.test(token))
      return named.has("--text-*--line-height");

    return ranges.some(([, prefix, first, last]) => {
      if (!token.startsWith(prefix)) return false;
      const suffix = token.slice(prefix.length);

      return (
        /^\d+$/u.test(suffix) &&
        Number(suffix) >= Number(first) &&
        Number(suffix) <= Number(last)
      );
    });
  };

  return declared.filter((token) => !covered(token)).sort();
}

/** Names a shared-ui source file exports. */
export function exportedNames(source) {
  const declared = [
    ...source.matchAll(
      /^export\s+(?:declare\s+)?(?:async\s+)?(?:function\*?|const|let|class|type|interface|enum)\s+([A-Za-z_$][\w$]*)/gm,
    ),
  ].map((match) => match[1]);

  const listed = [...source.matchAll(/^export\s+(?:type\s+)?\{([^}]*)\}/gm)]
    .flatMap((match) => match[1].split(","))
    .map((part) =>
      part
        .trim()
        .split(/\s+as\s+/)
        .at(-1)
        .replace(/^type\s+/, "")
        .trim(),
    )
    .filter(Boolean);

  return [...new Set([...declared, ...listed])];
}

/** Shared-ui exports that no page under `docs/design-system` names. */
export function undocumentedExports(files, readText, pages) {
  return files.flatMap((file) =>
    exportedNames(readText(file))
      .filter(
        (name) =>
          !new RegExp(`(?<![\\w$])${escapeRegExp(name)}(?![\\w$])`).test(pages),
      )
      .map((name) => `${file}: ${name}`),
  );
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** GitHub's heading anchors for a Markdown file, duplicates numbered. */
export function anchorsOf(markdown) {
  const seen = new Map();

  return new Set(
    markdown
      .replace(/^```[\s\S]*?^```/gm, "")
      .split("\n")
      .filter((line) => /^#{1,6} /.test(line))
      .map((line) => {
        const slug = line
          .replace(/^#{1,6} /, "")
          .trim()
          .toLowerCase()
          .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
          .replace(/[^\p{L}\p{N}\p{M} _-]/gu, "")
          .replace(/ /g, "-");

        const count = seen.get(slug) ?? 0;

        seen.set(slug, count + 1);

        return count === 0 ? slug : `${slug}-${count}`;
      }),
  );
}

/**
 * Relative Markdown links under `docs/design-system` whose file is missing, or
 * whose `#anchor` names no heading in a Markdown target.
 */
export function brokenLinks(files, readText, exists) {
  return files.flatMap((file) =>
    [
      ...readText(file)
        .replace(/^```[\s\S]*?^```/gm, "")
        .replace(/`[^`\n]*`/g, "")
        .matchAll(/\]\(([^)\s]+)\)/g),
    ]
      .map((match) => match[1])
      .filter((target) => !/^[a-z]+:/i.test(target))
      .filter((target) => {
        const [path, anchor] = target.split("#");

        const resolved =
          path === "" ? file : join(dirname(file), decodeURI(path));

        if (path !== "" && !exists(resolved)) return true;

        return (
          anchor !== undefined &&
          resolved.endsWith(".md") &&
          !/^L\d+/.test(anchor) &&
          !anchorsOf(readText(resolved)).has(decodeURIComponent(anchor))
        );
      })
      .map((target) => ({ file, target })),
  );
}

function sharedUiSources(root) {
  return trackedFiles(root).filter(
    (file) =>
      file.startsWith(SHARED_UI) &&
      /\.tsx?$/.test(file) &&
      !file.endsWith(".d.ts") &&
      !TEST_FILE.test(file),
  );
}

function markdownFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? markdownFiles(join(dir, entry.name))
      : entry.name.endsWith(".md")
        ? [join(dir, entry.name)]
        : [],
  );
}

/** Top-level bullets under a page's `## Open questions` heading. */
export function openQuestions(markdown) {
  const section = /^## Open questions\s*$([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(
    markdown,
  );

  return section ? (section[1].match(/^- /gm) ?? []).length : 0;
}

/** A table of every page with open questions, most first. */
export function renderOpenQuestions(pages) {
  const rows = pages
    .map(({ path, markdown }) => ({
      path,
      title: titleOf(markdown, path),
      count: openQuestions(markdown),
    }))
    .filter((row) => row.count > 0)
    .sort((a, b) => b.count - a.count || a.path.localeCompare(b.path));

  const total = rows.reduce((sum, row) => sum + row.count, 0);

  return [
    `${total} questions on ${rows.length} pages.`,
    "",
    "| Page | Open questions |",
    "| --- | --- |",
    ...rows.map(
      (row) =>
        `| [${row.title}](${row.path}#open-questions) (\`${row.path}\`) | ${row.count} |`,
    ),
  ].join("\n");
}

async function buildIndex(root = REPO_ROOT) {
  const { CATALOG, CATALOG_EXCLUSIONS, CATALOG_FAMILIES } = await import(
    pathToFileURL(join(root, MANIFEST)).href
  );

  const docs = join(root, DOCS_DIR);
  const readmePath = join(docs, "README.md");
  const before = readFileSync(readmePath, "utf8");

  const modulesPage = existsSync(join(docs, "modules.md"))
    ? readFileSync(join(docs, "modules.md"), "utf8")
    : "";

  return {
    output: {
      path: readmePath,
      before,
      after: [
        [INDEX_START, INDEX_END, renderCatalogIndex(CATALOG, CATALOG_FAMILIES)],
        [
          QUESTIONS_START,
          QUESTIONS_END,
          renderOpenQuestions(
            markdownFiles(docs)
              .filter((file) => file !== readmePath)
              .map((file) => ({
                path: relative(docs, file),
                markdown: readFileSync(file, "utf8"),
              })),
          ),
        ],
      ].reduce(
        (text, [start, end, body]) =>
          replaceBetween(text, start, end, body, "README.md"),
        before,
      ),
    },
    gaps: {
      ...findGaps(
        CATALOG,
        CATALOG_EXCLUSIONS,
        (page) => existsSync(join(docs, page)),
        modulesPage,
      ),
      tokens: undocumentedTokens(
        readFileSync(join(root, THEME), "utf8"),
        existsSync(join(docs, "foundations"))
          ? markdownFiles(join(docs, "foundations"))
              .map((file) => readFileSync(file, "utf8"))
              .join("\n")
          : "",
      ),
      exports: undocumentedExports(
        sharedUiSources(root),
        (file) => readFileSync(join(root, file), "utf8"),
        markdownFiles(docs)
          .map((file) => readFileSync(file, "utf8"))
          .join("\n"),
      ),
      links: brokenLinks(
        markdownFiles(docs),
        (file) => readFileSync(file, "utf8"),
        existsSync,
      ).map(({ file, target }) => `${relative(root, file)} → ${target}`),
    },
  };
}

function valueOf(argv, flag) {
  const index = argv.indexOf(flag);

  return index === -1 || argv[index + 1] === undefined ? null : argv[index + 1];
}

/** `--page a.md --page b.md` limits a run to those migration pages. */
export function pagesFrom(argv) {
  return argv.flatMap((arg, index) =>
    arg === "--page" && argv[index + 1] !== undefined ? [argv[index + 1]] : [],
  );
}

async function main(argv) {
  const only = pagesFrom(argv);

  if (only.length > 0) {
    const { outputs } = buildInventories(REPO_ROOT, only);

    for (const output of outputs) {
      if (argv.includes("--preview"))
        process.stdout.write(
          `${renderInventory(output.results, output.sites)}\n`,
        );
      else if (argv.includes("--json"))
        process.stdout.write(
          `${JSON.stringify(
            output.results.map(({ rule, hits }) => ({
              id: rule.id,
              lines: hits.reduce((total, hit) => total + hit.lines.length, 0),
              files: hits.length,
              first: hits
                .slice(0, 15)
                .map((hit) => `${hit.file}:${hit.lines.slice(0, 5).join(",")}`),
            })),
            null,
            2,
          )}\n`,
        );
      else if (output.before !== output.after)
        writeFileSync(output.path, output.after);
    }

    return 0;
  }

  const claimsFor = valueOf(argv, "--claims");

  if (claimsFor !== null || argv.includes("--census")) {
    const { outputs: pages, census } = buildInventories();

    if (claimsFor !== null) {
      const file = relative(REPO_ROOT, resolve(claimsFor));

      const rows = pages.flatMap((page) => [
        ...(page.results ?? []).flatMap(({ rule, hits }) =>
          hits
            .filter((hit) => hit.file === file)
            .flatMap((hit) =>
              hit.lines.map((line) => ({
                line,
                family: page.name,
                rule: rule.id,
                leave: rule.leave,
              })),
            ),
        ),
        ...(page.sites ?? [])
          .filter((site) => site.file === file)
          .map((site) => ({
            line: Array.isArray(site.lines) ? site.lines.join(",") : null,
            family: page.name,
            rule: `listed by hand: ${site.symbol ?? ""}`,
            leave: site.leave === true,
          })),
      ]);

      const unclaimed = census.flatMap((item) =>
        item.unclaimed
          .filter((hit) => hit.file === file)
          .map((hit) => ({ line: hit.line, element: item.id })),
      );

      process.stdout.write(
        `${JSON.stringify({ file, claims: rows, unclaimed }, null, 2)}\n`,
      );
    } else
      process.stdout.write(
        `${JSON.stringify(
          census.map((item) => ({
            id: item.id,
            moved: item.moved,
            left: item.left,
            unclaimed: item.unclaimed.map((hit) => `${hit.file}:${hit.line}`),
            contested: item.contested.map(
              (hit) => `${hit.file}:${hit.line} (${hit.pages.join(", ")})`,
            ),
          })),
          null,
          2,
        )}\n`,
      );

    return 0;
  }

  const {
    outputs: inventories,
    status,
    census,
    unordered,
  } = buildInventories();

  const index = await buildIndex();
  const outputs = [...inventories, index.output];
  const stale = outputs.filter((output) => output.before !== output.after);
  const { missingPages, missingModules, tokens, exports, links } = index.gaps;

  if (argv.includes("--json")) {
    process.stdout.write(`${JSON.stringify(status, null, 2)}\n`);

    return 0;
  }

  for (const page of missingPages)
    process.stderr.write(`missing page: ${DOCS_DIR}/${page}\n`);

  for (const module of missingModules)
    process.stderr.write(`modules.md does not mention \`${module}\`\n`);

  for (const token of tokens)
    process.stderr.write(`no foundation page names ${token}\n`);

  for (const line of exports)
    process.stderr.write(`no page names the export ${line}\n`);

  for (const line of links) process.stderr.write(`broken link: ${line}\n`);

  const unclaimed = census.reduce(
    (total, item) => total + item.unclaimed.length,
    0,
  );

  for (const slug of unordered)
    process.stderr.write(
      `${MIGRATION_DIR}/README.md: the Order section does not link ${slug}.md\n`,
    );

  if (unclaimed > 0)
    process.stderr.write(
      `${unclaimed} raw elements have no family; see the census in ${MIGRATION_DIR}/README.md\n`,
    );

  const contested = census.flatMap((item) => item.contested);

  for (const { file, line, pages } of contested)
    process.stderr.write(
      `${file}:${line} is claimed by more than one family: ${pages.join(", ")}\n`,
    );

  if (argv.includes("--check")) {
    for (const output of stale)
      process.stderr.write(`stale: ${relative(REPO_ROOT, output.path)}\n`);

    if (stale.length > 0)
      process.stderr.write(
        "Run node scripts/design-system-inventory.mjs and commit the result.\n",
      );

    return stale.length > 0 ||
      missingPages.length > 0 ||
      missingModules.length > 0 ||
      tokens.length > 0 ||
      exports.length > 0 ||
      links.length > 0 ||
      unclaimed > 0 ||
      contested.length > 0 ||
      unordered.length > 0
      ? 1
      : 0;
  }

  for (const output of stale) writeFileSync(output.path, output.after);

  const total = status.reduce((sum, row) => sum + row.lines, 0);

  process.stdout.write(
    `${status.length} families, ${total} matching lines; updated ${stale.length} pages.\n`,
  );

  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  process.exitCode = await main(process.argv.slice(2));
