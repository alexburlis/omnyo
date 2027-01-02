import type { ExtraProps } from "react-markdown";
import { githubRepositoryIdentity } from "@omnyo/host-daemon-contract";
import { collectTableRows, hastText, rowCells } from "./markdown-typeset";

type Element = NonNullable<ExtraProps["node"]>;

type Child = Element["children"][number];

type Parent = Pick<Element, "children">;

export type ReferenceKind =
  | "pr"
  | "commit"
  | "branch"
  | "repo"
  | "date"
  | "file"
  | "folder"
  | "thread";

export interface Reference {
  kind: ReferenceKind;
  value: string;
  repo?: string;
}

const DATE =
  /^(?:(\d{4})-(\d{2})-(\d{2})|([A-Za-z]{3}) (\d{1,2})(?:,? (\d{4}))?)$/u;

const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");

const SHA = /^(?:[a-f\d]{7,40}|[a-f\d]{64})$/iu;

const BRANCH =
  /^(?:origin|refs\/heads|feature|feat|fix|bugfix|hotfix|release|dev|design|research|codex|chore|docs|refactor|renovate|dependabot|security|sentry|marketing|prototype)\/|^thr_[a-z\d]{10}[-/]/iu;

const VALID_BRANCH = /^[\w-][\w./-]{0,255}$/u;

const FILE =
  /(?:^|\/)[\w.@+-]+\.(?:[cm]?[jt]sx?|py|go|rs|swift|java|kt|rb|c|cpp|h|css|scss|html|vue|svelte|sql|md|markdown|json[l5]?|ya?ml|toml|xml|sh|lock|txt|log|csv|pdf|png|jpe?g|gif|webp|svg|mov|mp[34]|wav|zip)(?::\d+(?::\d+)?|#L\d+(?:-L?\d+)?)?$/iu;

const PATH = /^[\w@./+-]+(?::\d+(?::\d+)?|#L\d+(?:-L?\d+)?)?$/u;

const REPO = /^[a-z\d][a-z\d-]{0,38}\/[\w.][\w.-]{0,99}$/iu;

export function repositoryIndex(repositories: ReadonlyMap<string, string>) {
  const names = new Map<string, string | null>();

  for (const repo of repositories.values()) {
    const name = repo.slice(repo.indexOf("/") + 1);
    names.set(name, names.has(name) && names.get(name) !== repo ? null : repo);
  }

  return names;
}

export function repositoryIdentity(name: string) {
  return githubRepositoryIdentity("https://github.com/" + name);
}

export function referenceDate(value: string) {
  const parts = DATE.exec(value);

  if (!parts) return null;
  const year = parts[1] ?? parts[6];

  const month = parts[2]
    ? Number(parts[2]) - 1
    : MONTHS.indexOf(parts[4] ?? "");

  const day = Number(parts[3] ?? parts[5]);

  const date = new Date(Date.UTC(Number(year ?? 2000), month, day));

  return date.getUTCMonth() === month && date.getUTCDate() === day
    ? { date, year }
    : null;
}

export function prettyBranch(value: string) {
  const text = value
    .replace(/^(?:refs\/heads\/|origin\/)/u, "")
    .replace(/^thr_[a-z\d]{10}[-/]+/iu, "")
    .replace(/^(?:codex|feat|feature|fix|chore|refactor)\//u, "")
    .replace(/[-_]+/gu, " ")
    .replaceAll("/", " / ")
    .trim();

  return text.charAt(0).toUpperCase() + text.slice(1) || value;
}

function safeBranch(value: string) {
  return (
    VALID_BRANCH.test(value) &&
    !value.includes("..") &&
    !value.includes("//") &&
    !value.endsWith("/") &&
    !value.endsWith(".") &&
    !value.includes("/.")
  );
}

export function githubReference(href: string): Reference | null {
  const result =
    /^https:\/\/github\.com\/([^/?#]+\/[^/?#]+)(?:\/(pull|tree|commit)\/([^?#]+?))?\/?(?:[?#].*)?$/iu.exec(
      href,
    );

  if (!result?.[1]) return null;
  const repo = repositoryIdentity(result[1]);

  if (!repo) return null;
  const [, , route, id] = result;

  if (!route) return { kind: "repo", value: repo, repo };

  if (!id) return null;

  if (route === "pull" && /^[1-9]\d*$/u.test(id))
    return { kind: "pr", value: "#" + id, repo };

  if (route === "commit" && SHA.test(id))
    return { kind: "commit", value: id, repo };

  if (route === "tree" && safeBranch(id))
    return { kind: "branch", value: id, repo };

  return null;
}

export function githubHref({ kind, value }: Reference, repo: string | null) {
  if (!repo) return null;
  const base = "https://github.com/" + repo;

  if (kind === "repo") return base;

  if (kind === "pr") return base + "/pull/" + value.slice(1);

  if (kind === "commit") return base + "/commit/" + value;

  if (kind === "branch" && safeBranch(value))
    return base + "/tree/" + value.replace(/^(?:refs\/heads\/|origin\/)/u, "");

  return null;
}

const TOKEN =
  /(?<![\w./@#-])(?:(?:[a-z\d-]{1,39}\/[\w.-]{1,100})?#[1-9]\d{0,9}|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{1,2}(?:,? \d{4})?|[\w@./+-]{1,512}(?::\d+(?::\d+)?|#L\d+(?:-L?\d+)?)?)(?![\w/@#-]|\.\w)/giu;

interface Hint {
  column?: string;
  repo?: string;
}

function classify(
  value: string,
  code: boolean,
  hint: Hint,
  prefix: string,
): Reference | null {
  if (!value || value.length > 512) return null;
  const { column, repo } = hint;

  const explicitRepo = /\brepo(?:sitory)?\s+$/iu.test(prefix);

  if (
    (column === "repo" || (explicitRepo && (code || value.includes("/")))) &&
    /^(?:[\w.-]+\/)?[\w.-]+$/u.test(value) &&
    value !== "-"
  )
    return { kind: "repo", value, repo: value };
  const pr = /^(?:([\w.-]+\/[\w.-]+))?(#[1-9]\d{0,9})$/u.exec(value);

  if (pr?.[2]) return { kind: "pr", value: pr[2], repo: pr[1] ?? repo };

  if (
    SHA.test(value) &&
    ((/\d/u.test(value) && /[a-f]/iu.test(value)) ||
      column === "commit" ||
      /\b(?:commit|sha|head)\s*$/iu.test(prefix))
  )
    return { kind: "commit", value, repo };

  if (referenceDate(value)) return { kind: "date", value };

  if (
    (column === "branch" ||
      (code && /\bbranch\s+$/iu.test(prefix)) ||
      (code && /^(?:main|master|develop)$/u.test(value))) &&
    value !== "-" &&
    safeBranch(value)
  )
    return { kind: "branch", value, repo };

  if (PATH.test(value)) {
    if (value.endsWith("/") && value !== "/") return { kind: "folder", value };

    if (FILE.test(value)) return { kind: "file", value };
  }

  if (BRANCH.test(value) && safeBranch(value))
    return { kind: "branch", value, repo };

  if (
    REPO.test(value) &&
    code &&
    !/^(?:src|lib|test|tests|tools|scripts|apps|packages|assets|public|dist|build|bin|components)\//iu.test(
      value,
    ) &&
    repositoryIdentity(value)
  )
    return { kind: "repo", value, repo: value };

  return null;
}

function node(ref: Reference, code: boolean): Element {
  return {
    type: "element",
    tagName: "omnyo-reference",
    properties: {
      dataKind: ref.kind,
      dataValue: ref.value,
      dataRepo: ref.repo,
      dataCode: code ? "true" : undefined,
    },
    children: [],
  };
}

function splitText(value: string, hint: Hint, code: boolean): Child[] | null {
  if (!/[#./\d]/u.test(value) && !hint.column) return null;
  const children: Child[] = [];
  let cursor = 0;

  for (const match of value.matchAll(TOKEN)) {
    if (!hint.column && !/[#./\d]/u.test(match[0])) continue;
    const token = match[0].replace(/[.]+$/u, "");

    const ref = classify(
      token,
      code,
      hint,
      value.slice(Math.max(0, match.index - 15), match.index),
    );

    if (!ref) continue;

    if (match.index > cursor)
      children.push({ type: "text", value: value.slice(cursor, match.index) });
    children.push(node(ref, code));
    cursor = match.index + token.length;
  }

  if (!cursor) return null;

  if (cursor < value.length)
    children.push({ type: "text", value: value.slice(cursor) });

  return children;
}

function foldRuns(children: Child[]) {
  const result: Child[] = [];

  for (let i = 0; i < children.length; i++) {
    const child = children[i]!;
    result.push(child);

    if (child.type !== "element" || child.tagName !== "omnyo-reference")
      continue;
    let end = i;

    while (end + 2 < children.length) {
      const separator = children[end + 1]!;
      const next = children[end + 2]!;

      if (
        separator.type !== "text" ||
        !/^\s*[,/]\s*$/u.test(separator.value) ||
        next.type !== "element" ||
        next.tagName !== child.tagName ||
        next.properties.dataKind !== child.properties.dataKind
      )
        break;
      end += 2;
    }

    if (end - i >= 6) {
      result.push(children[i + 1]!, children[i + 2]!, {
        type: "element",
        tagName: "omnyo-reference-list",
        properties: { dataCount: String((end - i) / 2 - 1) },
        children: children.slice(i + 3, end + 1),
      });
      i = end;
    }
  }

  return result;
}

function repositoryInCell(cell: Element): string {
  const only = cell.children[0];

  if (cell.children.length === 1 && only?.type === "element") {
    if (
      only.tagName === "a" &&
      typeof only.properties.href === "string" &&
      only.properties.href.startsWith("https://")
    ) {
      return githubReference(only.properties.href)?.repo ?? "";
    }

    if (only.tagName === "strong" || only.tagName === "em")
      return repositoryInCell(only);
  }

  return hastText(cell).trim();
}

export function requiresRepositoryName(markdown: string) {
  return /(?:^|\|)[ \t]*repo(?:sitory)?[ \t]*\|[^\n]*\n[ \t]*(?:\|[ \t]*)?:?-+:?[ \t]*\|/imu.test(
    markdown,
  );
}

function headingRepository(heading: Element) {
  const first = heading.children[0];

  if (
    first?.type !== "element" ||
    first.tagName !== "code" ||
    !hastText(heading).includes("origin/")
  )
    return undefined;
  const name = hastText(first);

  if (!/^[\w.-]+$/u.test(name)) return undefined;
  heading.children[0] = node({ kind: "repo", value: name, repo: name }, true);

  return name;
}

function processTable(table: Element, section?: string) {
  const { header, body } = collectTableRows(table);

  const columns = header[0]
    ? rowCells(header[0]).map((cell) => {
        const title = hastText(cell).trim().toLowerCase();

        if (/^repo(?:sitory)?$/u.test(title)) return "repo";

        if (/^(?:branch|base)\b/u.test(title)) return "branch";

        if (/^(?:commit|sha|head)\b/u.test(title)) return "commit";

        if (/^(?:worktree|folder|directory)\b/u.test(title)) return "folder";

        return undefined;
      })
    : [];

  const repoColumn = columns.indexOf("repo");

  for (const row of body) {
    const cells = rowCells(row);
    const repoCell = cells[repoColumn];

    const repo =
      repoColumn < 0 ? section : repoCell ? repositoryInCell(repoCell) : "";

    cells.forEach((cell, index) =>
      walk(cell, { repo, column: columns[index] }),
    );
  }
}

function markLinkCode(parent: Parent) {
  for (const child of parent.children) {
    if (child.type !== "element") continue;

    if (child.tagName === "code") child.properties.dataLinkLabel = "true";
    else markLinkCode(child);
  }
}

function walk(parent: Parent, hint: Hint) {
  let output: Child[] | undefined;
  const children = parent.children;

  for (let i = 0; i < children.length; i++) {
    const child = children[i]!;
    let replacement: Child[] | null = null;

    if (child.type === "text") {
      replacement = splitText(child.value, hint, false);
    } else if (child.type === "element") {
      const tag = child.tagName;

      if (/^h[1-6]$/u.test(tag)) {
        hint = { repo: headingRepository(child) };
        walk(child, hint);
      } else if (tag === "table") processTable(child, hint.repo);
      else if (tag === "a") {
        const href = child.properties.href;

        if (
          (hint.column === "folder" || hint.column === "repo") &&
          typeof href === "string" &&
          href.startsWith("file:///") &&
          !FILE.test(href)
        )
          child.properties.dataFolder = "true";
        markLinkCode(child);
      } else if (
        tag === "code" &&
        !child.properties.className &&
        child.children.length === 1 &&
        child.children[0]?.type === "text"
      ) {
        const value = child.children[0].value;
        const previous = children[i - 1];

        const ref = classify(
          value,
          true,
          hint,
          previous?.type === "text" ? previous.value.slice(-15) : "",
        );

        if (ref) replacement = [node(ref, true)];
        else if (/^#[1-9]\d*(?:,\s*#[1-9]\d*)+$/u.test(value))
          replacement = splitText(value, hint, true);
      } else if (/^(?:p|em|strong|del|li|[ou]l|blockquote)$/u.test(tag))
        walk(child, hint);
    }

    if (replacement) {
      output ??= children.slice(0, i);
      output.push(...replacement);
    } else output?.push(child);
  }

  if (output) parent.children = foldRuns(output);
}

export function rehypeMessageReferences() {
  return (tree: Parent) => walk(tree, {});
}
