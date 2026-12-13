import { createHash } from "node:crypto";
import {
  constants,
  lstatSync,
  openSync,
  fstatSync,
  readSync,
  closeSync,
  opendirSync,
  realpathSync,
} from "node:fs";
import path from "node:path";
import ignore from "ignore";
import {
  CONTENT_SEARCH_MAX_MATCHES,
  CONTENT_SEARCH_PAGE_SIZE,
  type ContentSearchOptions,
  type ContentSearchMatch,
  type ContentSearchPage,
  type ContentSearchResult,
  type ContentSearchOperation,
} from "@omnyo/host-daemon-contract";
import { detectGitRepo, runGit } from "../workspace/git.js";

const MAX_FILE = 1024 * 1024;

const MAX_BYTES = 32 * MAX_FILE;

const MAX_ENTRIES = 10_000;

const DECODER = new TextDecoder("utf-8", { fatal: true });

function emptyPage(reason: ContentSearchPage["reason"]): ContentSearchPage {
  return {
    kind: "page",
    reason,
    scanned: 0,
    total: 0,
    matches: [],
    skipped: {
      binary: 0,
      encoding: 0,
      symlink: 0,
      unreadable: 0,
      oversized: 0,
    },
  };
}

type Skip = keyof ContentSearchPage["skipped"];

type Hit = { match: ContentSearchMatch; identity: string };

function read(
  root: string,
  file: string,
  remaining: number,
): Skip | "bytes" | { bytes: Buffer; identity: string } {
  const full = path.join(root, file);
  const before = lstatSync(full);

  if (before.isSymbolicLink() || realpathSync(full) !== full) return "symlink";

  if (!before.isFile()) return "unreadable";

  const fd = openSync(
    full,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );

  try {
    const stat = fstatSync(fd);

    if (
      !stat.isFile() ||
      stat.dev !== before.dev ||
      stat.ino !== before.ino ||
      realpathSync(full) !== full
    )
      return "unreadable";

    if (stat.size > MAX_FILE) return "oversized";

    if (stat.size > remaining) return "bytes";
    const bytes = Buffer.alloc(stat.size);
    let pos = 0;

    while (pos < bytes.length) {
      const n = readSync(fd, bytes, pos, bytes.length - pos, null);

      if (!n) return "unreadable";
      pos += n;
    }

    const after = fstatSync(fd);

    if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs)
      return "unreadable";

    return {
      bytes,
      identity: [
        stat.dev,
        stat.ino,
        stat.mtimeMs,
        createHash("sha256").update(bytes).digest("hex"),
      ].join("/"),
    };
  } finally {
    closeSync(fd);
  }
}

function excerptAt(line: string, index: number, length: number) {
  const left =
    length === 240
      ? ""
      : Array.from(line.slice(Math.max(0, index - 240), index))
          .slice(-Math.min(60, 240 - length))
          .join("");

  const part = Array.from(line.slice(index, index + 480))
    .slice(0, 240 - Array.from(left).length)
    .join("");

  return { excerpt: left + part, matchOffset: left.length };
}

interface FolderRules {
  folder: string;
  rules: ignore.Ignore;
}

function ignoredBy(filters: FolderRules[], file: string) {
  for (let i = filters.length - 1; i >= 0; i--) {
    const { folder, rules } = filters[i]!;
    const tested = rules.test(file.slice(folder.length));

    if (tested.ignored || tested.unignored) return tested.ignored;
  }

  return false;
}

function selected(relative: string, options: ContentSearchOptions) {
  return (
    (!options.folder || relative.startsWith(options.folder + "/")) &&
    (!options.include || path.posix.matchesGlob(relative, options.include)) &&
    (!options.exclude || !path.posix.matchesGlob(relative, options.exclude))
  );
}

async function gitExcludes(root: string, files: string[], deadline: number) {
  if (
    !files.length ||
    !(await detectGitRepo(root, {
      timeoutMs: Math.max(1, deadline - Date.now()),
    }))
  )
    return new Set<string>();

  const result = await runGit(["check-ignore", "--no-index", "-z", "--stdin"], {
    cwd: root,
    input: files.join("\0") + "\0",
    allowFailure: true,
    timeoutMs: Math.max(1, deadline - Date.now()),
  });

  if (result.exitCode > 1) throw new Error("Cannot verify ignored files");

  return new Set(result.stdout.split("\0"));
}

function rootIdentity(root: string) {
  const stat = lstatSync(root, { bigint: true });

  if (!stat.isDirectory())
    throw new Error("Search requires a workspace directory");

  return [stat.dev, stat.ino, stat.birthtimeNs].join("/");
}

export class ContentIndex {
  private readonly identity: string;
  private readonly root: string;
  private readonly results = emptyPage("complete");
  private readonly hits: Hit[] = [];
  private entries = 0;
  private bytes = 0;
  private deadline = 0;

  constructor(
    private readonly source: string,
    private readonly excluded: string[],
    private readonly options: ContentSearchOptions,
  ) {
    if (!path.isAbsolute(source))
      throw new Error("Search requires an absolute path");
    this.root = realpathSync(source);
    const requested = path.resolve(source);

    const systemAlias =
      process.platform === "darwin" &&
      /^\/(?:var|tmp|etc)\//u.test(requested) &&
      this.root === "/private" + requested;

    if (!systemAlias && path.relative(requested, this.root) !== "")
      throw new Error("Select the original workspace directory.");
    this.identity = rootIdentity(requested);
  }

  private sameRoot() {
    try {
      return (
        realpathSync(this.source) === this.root &&
        rootIdentity(path.resolve(this.source)) === this.identity
      );
    } catch {
      return false;
    }
  }

  private limit(reason: ContentSearchPage["reason"]) {
    if (this.results.reason === "complete") this.results.reason = reason;
  }
  private stopped() {
    if (Date.now() >= this.deadline) this.limit("time");

    return this.results.reason !== "complete";
  }

  private rules(folder: string) {
    const relative = folder + ".gitignore";

    try {
      const data = read(this.root, relative, MAX_BYTES - this.bytes);

      if (typeof data === "string") {
        if (data === "bytes") this.limit("bytes");
        throw new Error("Cannot read ignore rules");
      }

      this.bytes += data.bytes.length;

      return ignore().add(DECODER.decode(data.bytes));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return ignore();
      throw error;
    }
  }

  private *list(folder: string, filters: FolderRules[]): Generator<string> {
    const full = path.join(this.root, folder);

    if (realpathSync(full) !== path.resolve(full)) {
      this.results.skipped.symlink++;

      return;
    }

    const scoped = [...filters, { folder, rules: this.rules(folder) }];

    const directory = opendirSync(full);
    const subdirs: string[] = [];

    try {
      while (!this.stopped()) {
        const item = directory.readSync();

        if (!item) break;

        if (++this.entries > MAX_ENTRIES) {
          this.limit("entries");
          break;
        }

        const relative = folder + item.name;

        if (relative.length > 4096 || /[\\:\u0000-\u001f]/u.test(relative)) {
          this.results.skipped.unreadable++;
          continue;
        }

        if (
          item.name === ".git" ||
          this.excluded.some(
            (name) =>
              name === item.name ||
              name === relative ||
              relative.endsWith("/" + name),
          )
        )
          continue;

        if (ignoredBy(scoped, relative + (item.isDirectory() ? "/" : "")))
          continue;

        if (item.isSymbolicLink()) {
          this.results.skipped.symlink++;
          continue;
        }

        if (item.isDirectory()) {
          const choice = this.options.folder;

          if (
            !choice ||
            choice === relative ||
            choice.startsWith(relative + "/") ||
            relative.startsWith(choice + "/")
          )
            subdirs.push(relative + "/");
        } else if (item.isFile() && selected(relative, this.options))
          yield relative;
      }
    } finally {
      directory.closeSync();
    }

    for (const dir of subdirs.sort()) {
      if (this.stopped()) break;

      try {
        yield* this.list(dir, scoped);
      } catch {
        this.results.skipped.unreadable++;
      }
    }
  }

  async start(deadline: number) {
    this.deadline = deadline;
    const files: string[] = [];

    const literal = this.options.query.replace(
      /[.*+?^\x24{}()|[\]\\]/gu,
      "\\$&",
    );

    const re = new RegExp(literal, this.options.matchCase ? "gu" : "giu");

    for (const file of this.list("", [])) {
      files.push(file);

      if (files.length === 512) {
        await this.scan(files, re);
        files.length = 0;

        if (this.stopped()) break;
      }
    }

    if (files.length && !this.stopped()) await this.scan(files, re);

    if (Object.values(this.results.skipped).some((n) => n > 0))
      this.limit("skipped");

    this.hits.sort(({ match: a }, { match: b }) =>
      a.path === b.path
        ? a.line - b.line || a.column - b.column
        : a.path < b.path
          ? -1
          : 1,
    );

    if (!this.sameRoot()) throw new Error("Search directory changed");

    return this.page(0);
  }

  private async scan(files: string[], re: RegExp) {
    const ignored = await gitExcludes(this.root, files, this.deadline);

    for (const file of files.sort()) {
      if (this.stopped()) break;

      if (ignored.has(file)) continue;

      try {
        const data = read(this.root, file, MAX_BYTES - this.bytes);

        if (typeof data === "string") {
          if (data === "bytes") {
            this.limit("bytes");
            break;
          }

          this.results.skipped[data]++;
          continue;
        }

        this.bytes += data.bytes.length;

        if (data.bytes.includes(0)) {
          this.results.skipped.binary++;
          continue;
        }

        let text: string;

        try {
          text = DECODER.decode(data.bytes);
        } catch {
          this.results.skipped.encoding++;
          continue;
        }

        this.results.scanned++;
        let number = 0;

        for (const line of text.split(/\r\n?|\n/u)) {
          number++;

          if (this.stopped()) break;

          for (const found of line.matchAll(re)) {
            const index = found.index;
            const length = found[0].length;
            this.hits.push({
              identity: data.identity,
              match: {
                path: file,
                line: number,
                column: index + 1,
                length,
                ...excerptAt(line, index, length),
              },
            });

            if (this.hits.length === CONTENT_SEARCH_MAX_MATCHES) {
              this.limit("matches");
              break;
            }
          }
        }
      } catch {
        this.results.skipped.unreadable++;
      }
    }
  }

  private page(offset: number): ContentSearchPage {
    return {
      ...this.results,
      total: this.hits.length,
      matches: this.hits
        .slice(offset, offset + CONTENT_SEARCH_PAGE_SIZE)
        .map((h) => h.match),
    };
  }

  async resolve(
    operation: ContentSearchOperation,
  ): Promise<ContentSearchResult> {
    if (!this.sameRoot()) return { kind: "changed" };

    if (operation.kind === "page") return this.page(operation.offset);

    if (operation.kind !== "open") return { kind: "expired" };
    const hit = this.hits[operation.index];

    if (!hit) return { kind: "expired" };
    const file = hit.match.path;

    try {
      const parts = file.split("/");
      const filters: FolderRules[] = [];
      this.bytes = 0;

      for (let i = 0; i < parts.length; i++) {
        const folder = i === 0 ? "" : parts.slice(0, i).join("/") + "/";

        if (folder && ignoredBy(filters, folder)) return { kind: "changed" };
        filters.push({ folder, rules: this.rules(folder) });

        if (i === parts.length - 1 && ignoredBy(filters, file))
          return { kind: "changed" };
      }

      if ((await gitExcludes(this.root, [file], Date.now() + 4000)).has(file))
        return { kind: "changed" };
      const data = read(this.root, file, MAX_FILE);

      if (
        typeof data !== "string" &&
        data.identity === hit.identity &&
        this.sameRoot()
      )
        return { kind: "match", match: hit.match };
    } catch {
      return { kind: "changed" };
    }

    return { kind: "changed" };
  }
}
