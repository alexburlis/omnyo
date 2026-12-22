import { Command } from "commander";
import { parseFileLineRange } from "@omnyo/domain";
import { OmnyoHttpError } from "@omnyo/sdk";
import { action } from "../action.js";
import { createCliOmnyoSdk } from "../client.js";
import { confirmDestructiveAction, outputJson } from "./helpers.js";

interface FileTargetOptions {
  host?: string;
  json?: boolean;
  root?: string;
}

interface FileReadOptions extends FileTargetOptions {
  lines?: string;
  ifChanged?: string;
}

interface FileListOptions extends FileTargetOptions {
  directories?: boolean;
  exclude?: string[];
  files?: boolean;
  hidden?: boolean;
  icons?: boolean;
  limit?: string;
  query?: string;
}

function listFilterArgs(opts: FileListOptions): {
  includeHidden?: boolean;
  excludeNames?: string[];
} {
  return {
    ...(opts.hidden === false ? { includeHidden: false } : {}),
    ...(opts.exclude !== undefined ? { excludeNames: opts.exclude } : {}),
  };
}

interface FileWriteOptions extends FileTargetOptions {
  content?: string;
  createParents?: boolean;
  expectedSha256?: string;
  stdin?: boolean;
}

interface FileRemoveOptions extends FileTargetOptions {
  recursive?: boolean;
  yes?: boolean;
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];

  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }

  return Buffer.concat(chunks).toString("utf8");
}

function parseLimit(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const parsed = Number(value);

  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error("--limit must be a positive integer.");
  }

  return parsed;
}

function reportRange(
  page: { omittedBefore: number; omittedAfter: number; totalLines: number },
  sha256: string,
) {
  console.error(
    "Omitted " +
      page.omittedBefore +
      " earlier and " +
      page.omittedAfter +
      " later lines of " +
      page.totalLines +
      ". SHA-256 " +
      sha256,
  );
}

function commonTarget(opts: FileTargetOptions) {
  return {
    ...(opts.host ? { hostId: opts.host } : {}),
    ...(opts.root ? { rootPath: opts.root } : {}),
  };
}

export function registerFileCommands(
  program: Command,
  getUrl: () => string,
): void {
  const file = program
    .command("file")
    .description("Read and manage files on Omnyo machines");

  file
    .command("read <paths...>")
    .description(
      "Read a file or up to eight independent UTF-8 excerpts together",
    )
    .option(
      "--lines <start:end>",
      "Inclusive UTF-8 range, shared or comma-separated in path order",
    )
    .option(
      "--if-changed <sha256>",
      "Omit content if the authorized file still has this SHA-256",
    )
    .option("--host <id>", "Machine ID")
    .option("--root <path>", "Confining root path")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (paths: string[], opts: FileReadOptions) => {
        if (paths.length > 8)
          throw new Error("Read at most eight paths together.");

        if (paths.length > 1 && (!opts.lines || opts.ifChanged !== undefined))
          throw new Error(
            "Multiple paths require --lines and do not support --if-changed.",
          );

        const ranges = opts.lines?.split(",").map((value) => {
          const range = parseFileLineRange(value);

          if (!range)
            throw new Error(
              "--lines requires a positive inclusive range such as 10:25",
            );

          return range;
        });

        if (ranges && ranges.length !== 1 && ranges.length !== paths.length)
          throw new Error("Specify one range or one range per path.");

        if (
          opts.ifChanged !== undefined &&
          !/^[a-f0-9]{64}$/iu.test(opts.ifChanged)
        )
          throw new Error("--if-changed requires a SHA-256 digest");

        const { files } = createCliOmnyoSdk(getUrl());

        const read = (path: string, index: number) =>
          files
            .readContext({
              path,
              ...commonTarget(opts),
              lineRange: ranges?.[index] ?? ranges?.[0],
              ifChanged: opts.ifChanged,
            })
            .catch((error: unknown) => {
              if (
                error instanceof OmnyoHttpError &&
                error.code === "file_not_utf8"
              ) {
                throw new Error("--lines requires a UTF-8 file");
              }

              throw error;
            });

        if (paths.length > 1) {
          const start = performance.now();

          const results = await Promise.all(
            paths.map(async (path, index) => {
              const began = performance.now();
              const file = await read(path, index);

              if ("unchanged" in file || !file.linePage)
                throw new Error("Missing file excerpt for " + path);

              return {
                ...file,
                linePage: file.linePage,
                elapsedMs: Math.round(performance.now() - began),
              };
            }),
          );

          const elapsedMs = Math.round(performance.now() - start);

          if (!outputJson(opts, { results, elapsedMs })) {
            for (const { path, content, linePage, sha256 } of results) {
              console.log("==> " + JSON.stringify(path) + " <==");
              console.log(content);
              reportRange(linePage, sha256);
            }

            console.error(results.length + " reads in " + elapsedMs + " ms.");
          }

          return;
        }

        const result = await read(paths[0]!, 0);

        if ("unchanged" in result) {
          if (!outputJson(opts, result)) {
            console.error("Unchanged (SHA-256 " + result.sha256 + ")");
          }

          return;
        }

        const { linePage, ...file } = result;

        if (linePage !== undefined) {
          if (!outputJson(opts, { ...file, ...linePage })) {
            process.stdout.write(file.content);
            reportRange(linePage, result.sha256);
          }

          return;
        }

        if (outputJson(opts, file)) return;

        if (result.contentEncoding === "utf8")
          process.stdout.write(result.content);
        else process.stdout.write(`${result.content}\n`);
      }),
    );

  file
    .command("write <path>")
    .description("Write a UTF-8 file")
    .option("--content <text>", "File content")
    .option("--stdin", "Read file content from stdin")
    .option("--host <id>", "Machine ID")
    .option("--root <path>", "Confining root path")
    .option("--create-parents", "Create missing parent directories")
    .option(
      "--expected-sha256 <hash>",
      "Only write when the current hash matches",
    )
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (path: string, opts: FileWriteOptions) => {
        if ((opts.content === undefined) === (opts.stdin !== true)) {
          throw new Error("Provide exactly one of --content or --stdin.");
        }

        const content = opts.stdin ? await readStdin() : (opts.content ?? "");

        const result = await createCliOmnyoSdk(getUrl()).files.write({
          path,
          content,
          ...commonTarget(opts),
          ...(opts.createParents ? { createParents: true } : {}),
          ...(opts.expectedSha256
            ? { expectedSha256: opts.expectedSha256 }
            : {}),
        });

        if (outputJson(opts, result)) return;
        console.log(
          result.outcome === "written"
            ? `Wrote ${path}`
            : `Write conflict for ${path}`,
        );
      }),
    );

  file
    .command("list <path>")
    .description("Recursively list files")
    .option("--icons", "Discover project icons without crawling build outputs")
    .option("--query <query>", "Fuzzy path query")
    .option("--limit <count>", "Maximum entries")
    .option("--no-hidden", "Skip dot-prefixed files and directories")
    .option(
      "--exclude <names...>",
      "Entry names or root-relative paths (using /) to skip instead of the default set",
    )
    .option("--host <id>", "Machine ID")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (path: string, opts: FileListOptions) => {
        const result = await createCliOmnyoSdk(getUrl()).files.list({
          path,
          ...listFilterArgs(opts),
          ...(opts.icons ? { discovery: "icons" as const } : {}),
          ...(opts.host ? { hostId: opts.host } : {}),
          ...(opts.query ? { query: opts.query } : {}),
          ...(parseLimit(opts.limit) ? { limit: parseLimit(opts.limit) } : {}),
        });

        if (outputJson(opts, result)) return;

        for (const entry of result.files) console.log(entry.path);
      }),
    );

  file
    .command("paths <path>")
    .description("List matching files and directories")
    .option("--query <query>", "Fuzzy path query")
    .option("--limit <count>", "Maximum entries")
    .option("--files", "Include files")
    .option("--directories", "Include directories")
    .option("--no-hidden", "Skip dot-prefixed files and directories")
    .option(
      "--exclude <names...>",
      "Entry names or root-relative paths (using /) to skip instead of the default set",
    )
    .option("--host <id>", "Machine ID")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (path: string, opts: FileListOptions) => {
        const includeFiles = opts.files || !opts.directories;
        const includeDirectories = opts.directories || !opts.files;
        const limit = parseLimit(opts.limit);

        const result = await createCliOmnyoSdk(getUrl()).files.listPaths({
          path,
          includeFiles,
          includeDirectories,
          ...listFilterArgs(opts),
          ...(opts.host ? { hostId: opts.host } : {}),
          ...(opts.query ? { query: opts.query } : {}),
          ...(limit ? { limit } : {}),
        });

        if (outputJson(opts, result)) return;

        for (const entry of result.paths)
          console.log(`${entry.kind}\t${entry.path}`);
      }),
    );

  file
    .command("mkdir <path>")
    .description("Create a directory")
    .option("--recursive", "Create missing parent directories")
    .option("--host <id>", "Machine ID")
    .option("--root <path>", "Confining root path")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(
        async (
          path: string,
          opts: FileTargetOptions & { recursive?: boolean },
        ) => {
          const result = await createCliOmnyoSdk(getUrl()).files.mkdir({
            path,
            ...commonTarget(opts),
            recursive: opts.recursive,
          });

          if (outputJson(opts, result)) return;
          console.log(`Created directory ${path}`);
        },
      ),
    );

  file
    .command("move <source> <destination>")
    .description("Move a file or directory")
    .option("--host <id>", "Machine ID")
    .option("--root <path>", "Confining root path")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(
        async (
          source: string,
          destination: string,
          opts: FileTargetOptions,
        ) => {
          const result = await createCliOmnyoSdk(getUrl()).files.move({
            sourcePath: source,
            destinationPath: destination,
            ...commonTarget(opts),
          });

          if (outputJson(opts, result)) return;
          console.log(`Moved ${source} to ${destination}`);
        },
      ),
    );

  file
    .command("remove <path>")
    .description("Remove a file or directory")
    .option("--recursive", "Remove a directory recursively")
    .option("--yes", "Skip the confirmation prompt")
    .option("--host <id>", "Machine ID")
    .option("--root <path>", "Confining root path")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (path: string, opts: FileRemoveOptions) => {
        if (!opts.yes && !(await confirmDestructiveAction(`Remove ${path}?`)))
          return;

        const result = await createCliOmnyoSdk(getUrl()).files.remove({
          path,
          ...commonTarget(opts),
          recursive: opts.recursive,
        });

        if (outputJson(opts, result)) return;
        console.log(`Removed ${path}`);
      }),
    );
}
