import { experimental_privateAskHostContract as privateContract } from "@omnyo/plugin-sdk/host";
import { spawn } from "node:child_process";
import { realpath, stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { z } from "zod";
import {
  buildCodexConfig,
  toCodexPermissionSettings,
  toCodexThreadPermissionSettings,
  type CodexSandboxControl,
  type CodexSessionOptions,
  type OmnyoThreadStartParams,
} from "../session-params.js";

const confinement = z.strictObject({
  kind: z.literal("private-ask"),
  operationId: z.uuid(),
  investigation:
    privateContract.preparePrivateTurn.input.shape.intent.shape
      .executionConfinement,
  manifestDigest: z.string().regex(/^[a-f0-9]{64}$/),
  hostId: z.string().min(1),
  identity: z.string().min(1),
});

export type ExecutionConfinement = z.infer<typeof confinement>;

const unsupported =
  "This host cannot enforce private Ask. Select an isolated route.";

export function rejectAmbientConfinement(
  options: Record<string, unknown> | undefined,
) {
  if (options && "executionConfinement" in options)
    throw new Error(unsupported);
}

export async function launchIsolatedAsk(
  executable: string,
  cwd: string,
  policy: ExecutionConfinement,
  argv: readonly string[] = [],
) {
  confinement.parse(policy);

  if (
    process.platform !== "darwin" ||
    !isAbsolute(executable) ||
    !isAbsolute(cwd) ||
    (await realpath(executable)) !== executable ||
    (await realpath(cwd)) !== cwd
  )
    throw new Error(unsupported);
  const entry = await stat(cwd, { bigint: true });

  if (
    !entry.isDirectory() ||
    (entry.mode & 0o077n) !== 0n ||
    entry.uid !== BigInt(process.getuid!()) ||
    [entry.dev, entry.ino, entry.birthtimeNs].join("-") !== policy.identity
  )
    throw new Error("Private directory changed.");

  const rules = `(version 1)
 (deny default)
 (import "dyld-support.sb")
 (allow process-exec (literal (param "PROGRAM")))
 (allow file-read* file-map-executable (literal (param "PROGRAM")) (subpath "/usr/lib") (subpath "/System/Library") (subpath "/System/Volumes/Preboot/Cryptexes/OS/usr/lib"))
 (allow file-read* (literal "/dev/null"))
 (allow file-read-metadata (literal (param "CWD")) (literal "/"))
 (allow sysctl-read (sysctl-name-regex #"^hw\\.") (sysctl-name "kern.osrelease" "kern.ostype" "kern.osversion" "kern.version" "kern.maxfilesperproc"))`;

  return spawn(
    "/usr/bin/sandbox-exec",
    [
      "-D",
      "PROGRAM=" + executable,
      "-D",
      "CWD=" + cwd,
      "-p",
      rules,
      executable,
      ...argv,
    ],
    {
      cwd,
      env: {},
      stdio: ["pipe", "pipe", "pipe"],
      shell: false,
    },
  );
}

export interface AskTransport {
  verify(scope: ExecutionConfinement): true;
  start(params: OmnyoThreadStartParams): Promise<{ threadId: string }>;
  turn(
    params: ReturnType<typeof toCodexPermissionSettings> & {
      threadId: string;
      input: { type: "text"; text: string }[];
    },
  ): Promise<string>;
}

export async function runConfinedAsk(
  transport: AskTransport,
  request: {
    executionConfinement: ExecutionConfinement;
    role: string;
    question: string;
    sources: readonly { id: string; revision: string; text: string }[];
    model: string;
    control: CodexSandboxControl;
  },
) {
  const scope = Object.freeze(confinement.parse(request.executionConfinement));

  if (
    scope.investigation &&
    (scope.investigation.intentDigest !== scope.manifestDigest ||
      request.sources.length)
  )
    throw new Error(unsupported);

  const options: CodexSessionOptions = {
    executionConfinement: scope,
    permissionScope: "workspace",
    permissionMode: "accept-edits",
    permissionEscalation: "deny",
    approvalReviewer: "user",
  };

  const args = {
    options,
    sandboxControl: request.control,
    additionalWorkspaceWriteRoots: [],
    gitWritableRoots: [],
  };

  const params: OmnyoThreadStartParams = {
    ...toCodexThreadPermissionSettings(options, request.control),
    config: buildCodexConfig({
      ...args,
      supportsAgentsEnabled: true,
      threadId: scope.operationId,
    }),
    model: request.model,
    ephemeral: true,
    dynamicTools: [],
    developerInstructions: request.role,
  };

  const permissions = toCodexPermissionSettings(args);

  const text = JSON.stringify({
    question: request.question,
    evidence: request.sources.map(({ id, revision, text }) => ({
      id,
      revision,
      text,
    })),
  });

  function verify() {
    if (transport.verify(scope) !== true) throw new Error(unsupported);
  }

  verify();
  const { threadId } = await transport.start(params);

  if (!threadId) throw new Error(unsupported);
  verify();

  const result = await transport.turn({
    ...permissions,
    threadId,
    input: [{ type: "text", text }],
  });

  verify();

  return result;
}
