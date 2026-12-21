import {
  checkoutRemoteIdentity,
  type CheckoutInspection,
  type CheckoutInspectionCommand,
} from "@omnyo/host-daemon-contract";
import { execPortableFile } from "@omnyo/process-utils";
import { createHash } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";

type Reason = Extract<CheckoutInspection, { state: "blocked" }>["reason"];

class Blocked extends Error {
  constructor(readonly reason: Reason) {
    super(reason);
  }
}

export function inspectionFailure(error: unknown): Reason {
  if (error instanceof Blocked) return error.reason;

  if (error instanceof Error && "code" in error) {
    if (error.code === "EPERM" || error.code === "EACCES")
      return "access_denied";

    if (error.code === "workspace_read_timeout" || error.code === "ETIMEDOUT")
      return "timeout";

    if (error.code === "ENOENT") return "incomplete";
  }

  return "io_error";
}

export function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function directoryIdentity(info: BigIntStats) {
  return info.dev + ":" + info.ino;
}

async function metadata(target: string) {
  try {
    return await fs.lstat(target, { bigint: true });
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return null;
    throw error;
  }
}

export async function requireEmptyOrMissingTarget(target: string) {
  const info = await metadata(target);

  if (!info) return;

  if (!info.isDirectory()) throw new Blocked("occupied");
  const directory = await fs.opendir(target, { bufferSize: 1 });

  try {
    if (await directory.read()) throw new Blocked("occupied");
  } finally {
    await directory.close();
  }
}

function validComponents(parts: string[]) {
  return (
    parts.length <= 256 &&
    parts.every(
      (part) =>
        part !== "" &&
        part !== ".." &&
        part !== "." &&
        part.toLowerCase() !== ".git" &&
        !part.includes("\0") &&
        (process.platform !== "win32" ||
          !(
            /[<>:"|?*]|[. ]$/u.test(part) ||
            /^(?:con|nul|prn|aux|com\d|lpt\d)(?:\.|$)/iu.test(part)
          )),
    )
  );
}

async function checkWritable(target: string) {
  await fs.access(target, constants.W_OK | constants.X_OK);
}

async function hasParentRepository(directory: string) {
  const git = path.join(directory, ".git");
  const entry = await metadata(git);

  if (!entry) return false;

  if (!entry.isDirectory()) return true;

  const indicators = await Promise.all(
    [
      "HEAD",
      "index",
      "config",
      "objects",
      "refs",
      "commondir",
      "gitdir",
      "packed-refs",
      "shallow",
      "index.lock",
    ].map((name) => metadata(path.join(git, name))),
  );

  return indicators.some(Boolean);
}

async function targetState(target: string) {
  const root = path.parse(target).root;
  const parts = target.slice(root.length).split(path.sep);

  if (
    !path.isAbsolute(target) ||
    !validComponents(parts) ||
    target !== path.resolve(target) ||
    /[\x00-\x1f\x7f]/u.test(target) ||
    (process.platform === "win32" && !/^[a-z]:\\/iu.test(root))
  )
    throw new Blocked("invalid_path");
  let current = root;

  for (const part of parts) {
    if (await hasParentRepository(current)) throw new Blocked("unsafe_path");
    const next = path.join(current, part);
    const info = await metadata(next);

    if (!info) {
      await checkWritable(current);
      const parent = await fs.lstat(current, { bigint: true });

      if (!parent.isDirectory() || (await fs.realpath(current)) !== current)
        throw new Blocked("unsafe_path");

      return {
        state: "missing",
        fingerprint: digest([
          target,
          current,
          directoryIdentity(parent),
          parent.birthtimeNs.toString(),
        ]),
      } as const;
    }

    if (info.isSymbolicLink()) throw new Blocked("unsafe_path");

    if (!info.isDirectory()) throw new Blocked("occupied");
    current = next;
  }

  if ((await fs.realpath(target)) !== target) throw new Blocked("unsafe_path");
  const info = await fs.lstat(target, { bigint: true });
  const identity = directoryIdentity(info);
  const fingerprint = digest([target, identity, info.birthtimeNs.toString()]);
  const dotGit = await metadata(path.join(target, ".git"));

  if (dotGit === null) {
    await requireEmptyOrMissingTarget(target);
    await Promise.all([
      checkWritable(target),
      checkWritable(path.dirname(target)),
    ]);

    return { state: "empty", fingerprint } as const;
  }

  if (!dotGit.isDirectory()) throw new Blocked("unsupported_layout");

  return { state: "repo", fingerprint, identity } as const;
}

const markers = new Set([
  "MERGE_HEAD",
  "CHERRY_PICK_HEAD",
  "REVERT_HEAD",
  "REBASE_HEAD",
  "BISECT_LOG",
  "rebase-merge",
  "rebase-apply",
  "sequencer",
  "AUTO_MERGE",
]);

const redirects = new Set([
  "commondir",
  "gitdir",
  "info/sparse-checkout",
  "objects/info/alternates",
  "objects/info/http-alternates",
  "config.worktree",
  "info/grafts",
  "refs/replace",
  "modules",
]);

const maxPaths = 100_000;

const maxBytes = 1024 * 1024 * 1024;

async function verifyMetadata(git: string, signal: AbortSignal) {
  let count = 0;
  const directories = [""];

  for (const relative of directories) {
    signal.throwIfAborted();
    const directory = await fs.opendir(path.join(git, relative));

    for await (const entry of directory) {
      const name = relative ? relative + "/" + entry.name : entry.name;

      if (
        ++count > maxPaths ||
        name.length > 4096 ||
        entry.isSymbolicLink() ||
        (!entry.isFile() && !entry.isDirectory())
      )
        throw new Blocked("unsafe_path");

      if (markers.has(name) || name.endsWith(".lock"))
        throw new Blocked("locked");

      if (redirects.has(name)) throw new Blocked("unsupported_layout");

      if (
        entry.isDirectory() &&
        (relative || ["objects", "refs", "info"].includes(name))
      )
        directories.push(name);
    }
  }

  for (const name of ["config", "index", "HEAD"]) {
    const info = await metadata(path.join(git, name));

    if (
      !info?.isFile() ||
      !info.size ||
      info.size > (name === "index" ? 64 : 1) * 1024 * 1024
    )
      throw new Blocked("incomplete");
  }
}

function gitReader(
  root: string,
  signal: AbortSignal,
  shellPath: string | undefined,
) {
  const env: NodeJS.ProcessEnv = {
    PATH: (shellPath ?? process.env.PATH ?? "")
      .split(path.delimiter)
      .filter((part) => path.isAbsolute(part))
      .join(path.delimiter),
    ...(process.platform === "win32"
      ? { SystemRoot: process.env.SystemRoot, PATHEXT: ".EXE" }
      : {}),
    LC_ALL: "C",
    GIT_TERMINAL_PROMPT: "0",
    GIT_OPTIONAL_LOCKS: "0",
    GIT_ALLOW_PROTOCOL: "",
    GIT_NO_LAZY_FETCH: "1",
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_CONFIG_NOSYSTEM: "1",

    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_SYSTEM: "/dev/null",
    GIT_ATTR_NOSYSTEM: "1",
  };

  return async (args: string[], input?: string) => {
    try {
      const { stdout, stderr } = await execPortableFile(
        "git",
        [
          "-c",
          "core.fsmonitor=false",
          "-c",
          "core.hooksPath=/dev/null",
          "-c",
          "core.attributesFile=/dev/null",
          "-c",
          "core.excludesFile=/dev/null",
          "-c",
          "core.untrackedCache=false",
          "-c",
          "core.splitIndex=false",
          "-c",
          "protocol.allow=never",
          "-c",
          "maintenance.auto=false",
          ...(args[0] === "config" ? [] : ["-C", root]),
          ...args,
        ],
        {
          cwd: path.dirname(process.execPath),
          env,
          signal,
          maxBuffer: 32 * 1024 * 1024,
          timeout: 15_000,
          ...(input === undefined ? {} : { input }),
        },
      );

      if (stdout.includes("\ufffd") || stderr.trim())
        throw new Blocked("incomplete");

      return stdout;
    } catch (error) {
      if (
        signal.aborted ||
        (error instanceof Error && "killed" in error && error.killed)
      )
        throw new Blocked("timeout");
      throw new Blocked("incomplete");
    }
  };
}

function records(output: string) {
  if (!output) return [];

  if (!output.endsWith("\0")) throw new Blocked("incomplete");

  const values = output.slice(0, -1).split("\0");

  if (values.length > maxPaths) throw new Blocked("unsupported_layout");

  return values;
}

function checkConfiguration(raw: string, expectedRemote: string) {
  const origins: string[] = [];
  let fileMode = true;
  let autoCrlf = false;

  for (const item of records(raw)) {
    const [key, value] = item.split("\n");
    const lower = key?.toLowerCase() ?? "";

    if (
      item.split("\n").length > 2 ||
      /^(?:include(?:if)?\.|url\.|filter\.|core\.(?:worktree|sparsecheckout|sparsecheckoutcone)$|extensions\.worktreeconfig$|remote\..*\.(?:vcs|uploadpack)$)/u.test(
        lower,
      ) ||
      (lower === "core.bare" && value !== "false")
    )
      throw new Blocked("unsupported_layout");

    if (lower === "core.autocrlf")
      autoCrlf = /^(?:true|yes|on|1|input)$/iu.test(value ?? "true");

    if (lower === "core.filemode") fileMode = value !== "false";

    if (key === "remote.origin.url" && value) origins.push(value);
  }

  if (
    origins.length !== 1 ||
    checkoutRemoteIdentity(origins[0] ?? null) !== expectedRemote
  )
    throw new Blocked("wrong_remote");

  return { fileMode, autoCrlf };
}

type Tracked = { mode: string; oid: string };

function tracked(output: string, stage: boolean) {
  const result = new Map<string, Tracked>();

  for (const item of records(output)) {
    const match = (
      stage ? /^(\d+) ([a-f\d]+) 0\t(.+)$/su : /^(\d+) blob ([a-f\d]+)\t(.+)$/su
    ).exec(item);

    const [mode, oid, name] = match?.slice(1) ?? [];

    if (!mode || !oid || !name || result.has(name))
      throw new Blocked("incomplete");

    if (mode !== "100644" && mode !== "100755")
      throw new Blocked("unsupported_layout");
    result.set(name, { mode, oid });
  }

  return result;
}

async function verifyAttributes(
  git: ReturnType<typeof gitReader>,
  paths: Iterable<string>,
) {
  const keys = ["filter", "working-tree-encoding", "ident"];
  const batch: string[] = [];
  let bytes = 0;

  async function check() {
    const fields = records(
      await git(
        ["check-attr", "-z", "--stdin", ...keys],
        batch.join("\0") + "\0",
      ),
    );

    if (fields.length !== batch.length * keys.length * 3)
      throw new Blocked("incomplete");

    let offset = 0;

    for (const name of batch) {
      for (const key of keys) {
        if (fields[offset++] !== name || fields[offset++] !== key)
          throw new Blocked("incomplete");
        const value = fields[offset++];

        if (value !== "unspecified" && value !== "unset")
          throw new Blocked("unsupported_layout");
      }
    }

    batch.length = 0;
    bytes = 0;
  }

  const limit = 1024 * 1024;

  for (const name of paths) {
    const size = Buffer.byteLength(name) + 1;

    if (size > limit) throw new Blocked("unsupported_layout");

    if (batch.length >= 2048 || bytes + size > limit) await check();
    batch.push(name);
    bytes += size;
  }

  if (batch.length) await check();
}

async function verifyObjects(
  git: ReturnType<typeof gitReader>,
  tree: Map<string, Tracked>,
  index: Map<string, Tracked>,
) {
  const objects = new Set<string>();
  const sizes = new Map<string, number>();

  for (const { oid } of tree.values()) objects.add(oid);

  for (const { oid } of index.values()) objects.add(oid);

  if (objects.size) {
    const rows = (
      await git(
        ["cat-file", "--batch-check=%(objectname) %(objecttype) %(objectsize)"],
        Array.from(objects).join("\n") + "\n",
      )
    )
      .trimEnd()
      .split("\n");

    for (const row of rows) {
      const match = /^([a-f\d]+) blob (\d+)$/u.exec(row);
      const size = Number(match?.[2]);

      if (
        !match?.[1] ||
        !objects.delete(match[1]) ||
        !Number.isSafeInteger(size)
      )
        throw new Blocked("incomplete");
      sizes.set(match[1], size);
    }

    if (objects.size) throw new Blocked("incomplete");
  }

  await verifyAttributes(git, index.keys());

  return sizes;
}

function normalizedBlob(algorithm: string, size: number) {
  const hash = createHash(algorithm).update("blob " + size + "\0");
  let trailing = "";

  return {
    update(chunk: Buffer) {
      const text = trailing + chunk.toString("latin1");
      trailing = text.endsWith("\r") ? "\r" : "";
      hash.update(
        text.slice(0, text.length - trailing.length).replaceAll("\r\n", "\n"),
        "latin1",
      );
    },
    finish() {
      return hash.update(trailing).digest("hex");
    },
  };
}

async function countNormalized(
  git: ReturnType<typeof gitReader>,
  candidates: Set<string>,
  autoCrlf: boolean,
) {
  if (!candidates.size) return 0;
  let count = 0;

  for (const line of records(await git(["ls-files", "--eol", "-z"]))) {
    const match = /^i\/(\S+)\s+w\/(\S+)\s+attr\/([^\t]*)\t(.+)$/su.exec(line);

    if (!match?.[4]) throw new Blocked("incomplete");

    if (!candidates.delete(match[4])) continue;
    const attr = match[3]?.trim().split(" ")[0];
    const automatic = attr === "text=auto" || (!attr && autoCrlf);

    if (
      attr === "text" ||
      (automatic &&
        match[1] === "lf" &&
        (match[2] === "crlf" || match[2] === "mixed"))
    )
      count++;
  }

  if (candidates.size) throw new Blocked("incomplete");

  return count;
}

async function regularPath(root: string, name: string) {
  const parts = name.split("/");

  if (
    !validComponents(parts) ||
    (process.platform === "win32" && name.includes("\\"))
  )
    throw new Blocked("unsafe_path");
  const file = path.join(root, ...parts);
  const info = await fs.lstat(file, { bigint: true });

  if (info.isSymbolicLink() || (await fs.realpath(file)) !== file)
    throw new Blocked("unsafe_path");

  return { file, info };
}

function fileReader(root: string, signal: AbortSignal) {
  let bytes = 0;

  return async (name: string, algorithm: string, indexSize?: number) => {
    const { file, info } = await regularPath(root, name);

    bytes += Number(info.size);

    if (bytes > maxBytes || !info.isFile())
      throw new Blocked("unsupported_layout");

    const handle = await fs.open(
      file,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
    );

    const hash = createHash(algorithm).update("blob " + info.size + "\0");
    const content = createHash("sha256");

    const normalized =
      indexSize !== undefined && Number(info.size) > indexSize
        ? normalizedBlob(algorithm, indexSize)
        : undefined;

    try {
      const current = await handle.stat({ bigint: true });

      if (directoryIdentity(current) !== directoryIdentity(info))
        throw new Blocked("unsafe_path");

      signal.throwIfAborted();

      for await (const chunk of handle.createReadStream({
        autoClose: false,
        signal,
      })) {
        hash.update(chunk);
        content.update(chunk);
        normalized?.update(chunk);
      }

      const after = await handle.stat({ bigint: true });

      if (after.ctimeNs !== info.ctimeNs || after.size !== info.size)
        throw new Blocked("incomplete");

      return {
        oid: hash.digest("hex"),
        normalized: normalized?.finish(),
        mode: info.mode & 0o100n ? "100755" : "100644",
        sha256: content.digest("hex"),
      };
    } finally {
      await handle.close();
    }
  };
}

async function compareFiles(
  git: ReturnType<typeof gitReader>,
  tree: Map<string, Tracked>,
  index: Map<string, Tracked>,
  untracked: string[],
  read: ReturnType<typeof fileReader>,
  algorithm: string,
  fileMode: boolean,
  autoCrlf: boolean,
) {
  let staged = 0;
  let unstaged = 0;

  for (const name of tree.keys()) {
    if (!index.has(name)) throw new Blocked("incomplete");
  }

  const sizes = await verifyObjects(git, tree, index);
  const candidates = new Set<string>();
  const names = [...index.keys(), ...untracked];
  const fingerprint = createHash("sha256");

  for (let i = 0; i < names.length; i += 16) {
    const files = await Promise.all(
      names.slice(i, i + 16).map(async (name) => {
        const tracked = index.get(name);

        return {
          name,
          ...(await read(name, algorithm, tracked && sizes.get(tracked.oid))),
        };
      }),
    );

    for (const { normalized, ...entry } of files) {
      const recorded = index.get(entry.name);
      fingerprint.update(JSON.stringify(entry));

      if (!recorded) continue;
      const committed = tree.get(entry.name);

      if (committed?.oid !== recorded.oid || committed.mode !== recorded.mode)
        staged++;

      if (fileMode && entry.mode !== recorded.mode) unstaged++;
      else if (entry.oid !== recorded.oid) {
        unstaged++;

        if (normalized === recorded.oid) candidates.add(entry.name);
      }
    }
  }

  return {
    staged,
    unstaged: unstaged - (await countNormalized(git, candidates, autoCrlf)),
    untracked: untracked.length,
    files: fingerprint.digest("hex"),
  };
}

async function checkInputs(
  root: string,
  inputs: NonNullable<CheckoutInspectionCommand["inputs"]>,
  read: ReturnType<typeof fileReader>,
) {
  return Promise.all(
    inputs.map(async (input) => {
      try {
        const name =
          process.platform === "win32"
            ? input.path.replaceAll("\\", "/")
            : input.path;

        const { info } = await regularPath(root, name);

        if (input.entryKind === "directory")
          return (
            info.isDirectory() && input.sizeBytes === undefined && !input.sha256
          );

        if (
          !info.isFile() ||
          (input.sizeBytes !== undefined &&
            info.size !== BigInt(input.sizeBytes))
        )
          return false;

        return (
          !input.sha256 || (await read(name, "sha256")).sha256 === input.sha256
        );
      } catch {
        return false;
      }
    }),
  );
}

export async function inspectCheckoutFiles(
  command: CheckoutInspectionCommand,
  shellPath?: string,
): Promise<CheckoutInspection> {
  const { path: root, generation, expectedRemote } = command;
  const reference = { path: root, generation };
  const signal = AbortSignal.timeout(22_000);

  try {
    const target = await targetState(root);

    if (target.state !== "repo") return { ...reference, ...target };

    const dotGit = path.join(root, ".git");
    await verifyMetadata(dotGit, signal);
    const git = gitReader(root, signal, shellPath);
    const configPath = path.join(dotGit, "config");

    const config = await git([
      "config",
      "--file",
      configPath,
      "--no-includes",
      "--null",
      "--list",
    ]);

    const { fileMode, autoCrlf } = checkConfiguration(config, expectedRemote);

    const [absolute, branchRef, headLine, indexBytes] = await Promise.all([
      git(["rev-parse", "--show-toplevel"]),
      git(["symbolic-ref", "-q", "HEAD"]),
      git(["rev-parse", "--verify", "HEAD^{commit}"]),
      fs.readFile(path.join(dotGit, "index"), { signal }),
    ]);

    const head = headLine.trim();

    const branch = /^refs\/heads\/([^\x00-\x1f\x7f]+)$/u.exec(
      branchRef.trimEnd(),
    )?.[1];

    if (
      path.resolve(absolute.trimEnd()) !== root ||
      !branch ||
      !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(head)
    )
      throw new Blocked("unsupported_layout");

    const [treeOutput, indexOutput, untrackedOutput, ignored] =
      await Promise.all([
        git(["ls-tree", "-rz", "--full-tree", head]),
        git(["ls-files", "-z", "--stage"]),
        git(["ls-files", "-z", "--others", "--exclude-standard"]),
        git([
          "ls-files",
          "-z",
          "--others",
          "--ignored",
          "--exclude-standard",
          "--directory",
        ]),
      ]);

    const tree = tracked(treeOutput, false);
    const index = tracked(indexOutput, true);
    const read = fileReader(root, signal);

    const { files, staged, unstaged, untracked } = await compareFiles(
      git,
      tree,
      index,
      records(untrackedOutput),
      read,
      head.length === 40 ? "sha1" : "sha256",
      fileMode,
      autoCrlf,
    );

    const inputs = command.inputs
      ? await checkInputs(root, command.inputs, read)
      : undefined;

    const [current, commit, configNow, indexNow, branchNow] = await Promise.all(
      [
        targetState(root),
        git(["rev-parse", "--verify", "HEAD^{commit}"]),
        git([
          "config",
          "--file",
          configPath,
          "--no-includes",
          "--null",
          "--list",
        ]),
        fs.readFile(path.join(dotGit, "index"), { signal }),
        git(["symbolic-ref", "-q", "HEAD"]),
      ],
    );

    if (
      branchNow !== branchRef ||
      current.state !== "repo" ||
      current.fingerprint !== target.fingerprint ||
      commit !== headLine ||
      config !== configNow ||
      !indexBytes.equals(indexNow)
    )
      throw new Blocked("incomplete");
    await verifyMetadata(dotGit, signal);

    const fingerprint = digest([
      target.fingerprint,
      config,
      head,
      branch,
      createHash("sha256").update(indexBytes).digest("hex"),
      files,
      ignored,
    ]);

    return {
      ...reference,
      state: "ready",
      head,
      branch,
      directoryIdentity: target.identity,
      fingerprint,
      staged,
      unstaged,
      untracked,
      ...(inputs ? { inputs } : {}),
    };
  } catch (error) {
    return {
      ...reference,
      state: "blocked",
      reason: signal.aborted ? "timeout" : inspectionFailure(error),
    };
  }
}
