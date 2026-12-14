import { spawn } from "node:child_process";
import {
  captureInvestigationPatch,
  prepareInvestigationHead,
  assertSafeChangedFiles,
  assertSafeDiffContent,
} from "./git-auto-solve.js";
import { lstat, realpath } from "node:fs/promises";
import { dirname, isAbsolute, resolve, sep } from "node:path";

type CommandPolicy = {
  operationId: string;
  root: string;
  identity: string;
  deadline: number;
  reads: string[];
  command: [string, ...string[]];
  executionConfinement: { kind: "read-only" } | { kind: "approved-edit"; files: string[] };
};

async function checkedPath(root: string, file: string, writable: boolean) {
  const path = resolve(root, file);

  if (
    !path.startsWith(root + sep) ||
    isAbsolute(file) ||
    file
      .split(sep)
      .some((part) => !part || part === "." || part === ".." || part.toLowerCase() === ".git") ||
    (await realpath(dirname(path))) !== dirname(path)
  )
    throw new Error("Review the selected file.");

  const stat = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });

  if (!stat && writable) return path;

  if (!stat?.isFile() || stat.nlink !== 1 || (await realpath(path)) !== path)
    throw new Error("Only ordinary files in the selected checkout are available.");

  return path;
}

// Run only the reviewed argv. Provider sessions and general-purpose shell tools never inherit this scope.
export async function launchInvestigationCommand(
  policy: CommandPolicy,
  authorize: (policy: CommandPolicy) => Promise<boolean>,
  signal: AbortSignal,
  stdin?: string,
) {
  const snapshot = structuredClone(policy);
  const { root, identity, deadline, reads, command, executionConfinement: scope } = snapshot;
  const [program, ...args] = command;

  if (
    process.platform !== "darwin" ||
    !isAbsolute(program) ||
    !isAbsolute(root) ||
    (await realpath(root)) !== root ||
    (await realpath(program)) !== program ||
    !["read-only", "approved-edit"].includes(scope.kind)
  )
    throw new Error("This host cannot confine the command.");
  const entry = await lstat(root, { bigint: true });

  if (
    !entry.isDirectory() ||
    entry.uid !== BigInt(process.getuid!()) ||
    [entry.dev, entry.ino, entry.birthtimeNs].join("-") !== identity
  )
    throw new Error("Checkout identity changed.");

  const [readable, writable] = await Promise.all([
    Promise.all(reads.map((file) => checkedPath(root, file, false))),
    Promise.all(
      scope.kind === "approved-edit"
        ? scope.files.map((file) => checkedPath(root, file, true))
        : [],
    ),
  ]);

  const params = ["-D", "PROGRAM=" + program, "-D", "ROOT=" + root];

  function literal(file: string) {
    const key = "FILE" + params.length;
    params.push("-D", key + "=" + file);

    return '(literal (param "' + key + '"))';
  }

  const profile = `(version 1)
    (deny default)
    (import "dyld-support.sb")
    (allow process-exec (literal (param "PROGRAM")))
    (allow file-read* file-map-executable (literal (param "PROGRAM")) (subpath "/usr/lib") (subpath "/System/Library") (subpath "/System/Volumes/Preboot/Cryptexes/OS/usr/lib"))
    (allow file-read* (literal "/dev/null") ${readable.map(literal).join(" ")})
    (allow file-read-metadata (literal "/") (literal (param "ROOT")))
    (allow sysctl-read (sysctl-name-regex #"^hw\\.") (sysctl-name "kern.osrelease" "kern.ostype" "kern.osversion" "kern.version" "kern.maxfilesperproc"))
    ${writable.map((file) => "(allow file-write-data file-write-create " + literal(file) + ")").join("\n")}`;

  if ((await authorize(structuredClone(snapshot))) !== true)
    throw new Error("The approved scope changed.");
  const remaining = deadline - Date.now();

  if (!Number.isSafeInteger(remaining) || remaining < 1 || remaining > 600000)
    throw new Error("Check the investigation deadline.");
  signal.throwIfAborted();

  const child = spawn("/usr/bin/sandbox-exec", [...params, "-p", profile, program, ...args], {
    env: {},
    cwd: root,
    shell: false,
    signal,
    timeout: remaining,
    killSignal: "SIGKILL",
    stdio: ["pipe", "pipe", "pipe"],
  });

  child.stdin.on("error", (error) => child.emit("error", error));
  child.stdin.end(stdin);

  return child;
}

type EditRequest = Omit<CommandPolicy, "executionConfinement" | "command"> & {
  sourcePath: string;
  repository: string;
  placementId: string;
  head: string;
  files: string[];
  tests: [string, ...string[]][];
  privateDirectory: string;
  retain: string;
};

export async function applyInvestigationEdit(
  input: EditRequest,
  changes: { file: string; content: string }[],
  authorize: (policy: CommandPolicy) => Promise<boolean>,
  signal: AbortSignal,
) {
  const request = structuredClone(input);
  const { root, head, files, privateDirectory, operationId, deadline, identity, reads } = request;
  const edits = structuredClone(changes);
  const names = edits.map((edit) => edit.file);

  if (
    !edits.length ||
    new Set(names).size !== names.length ||
    names.some((file) => !files.includes(file))
  )
    throw new Error("Review the proposed files.");
  assertSafeChangedFiles(names);

  for (const edit of edits) assertSafeDiffContent(edit.content);
  await prepareInvestigationHead(
    {
      path: root,
      head,
      identity,
      placementId: request.placementId,
      repository: request.repository,
      sourcePath: request.sourcePath,
      setup: [],
    },
    signal,
  );

  const policy = { root, operationId, identity, deadline };

  async function run(command: CommandPolicy, content?: string) {
    const child = await launchInvestigationCommand(command, authorize, signal, content);
    child.stdout.resume();
    child.stderr.resume();

    return new Promise<boolean>((resolve, reject) => {
      let failure: Error | undefined;
      child.once("error", (error) => {
        failure = error;
      });
      child.once("close", (code) => {
        if (failure) reject(failure);
        else resolve(code === 0);
      });
    });
  }

  for (const { file, content } of edits) {
    const ok = await run(
      {
        ...policy,
        reads: [],
        command: ["/usr/bin/tee", "./" + file],
        executionConfinement: { kind: "approved-edit", files: [file] },
      },
      content,
    );

    if (!ok) throw new Error("The edit was interrupted. Keep the checkout for review.");
  }

  const capture = () => captureInvestigationPatch({ path: root, head, files, privateDirectory });
  const patch = await capture();
  const tests = [];

  for (const argv of request.tests) {
    let outcome: "passed" | "failed" | "unavailable" | "cancelled";

    try {
      outcome = (await run({
        ...policy,
        reads,
        command: argv,
        executionConfinement: { kind: "read-only" },
      }))
        ? "passed"
        : "failed";
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      outcome = signal.aborted ? "cancelled" : "unavailable";
    }

    tests.push({ argv, tree: patch.tree, outcome });
  }

  if ((await capture()).tree !== patch.tree)
    throw new Error("Tested checkout changed. Keep both patches for review.");

  const outcome = signal.aborted
    ? ("stopped" as const)
    : tests.every((test) => test.outcome === "passed")
      ? ("completed" as const)
      : ("failed" as const);

  return { outcome, result: { ...patch, retained: request.retain, tests } };
}
