import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { basename, isAbsolute, join } from "node:path";
import {
  workflowImportReferenceSchema,
  type WorkflowImportReference,
} from "@omnyo/desktop-contract";

export function parseWorkflowImportLink(
  value: string,
): WorkflowImportReference | null {
  if (value.length > 256) return null;

  const match = /^omnyo:\/\/workflows\/import\/([a-f0-9]{32})$/.exec(value);

  if (!match?.[1]) return null;

  return { kind: "share", shareId: match[1] };
}

export async function readWorkflowImportFile(
  path: string,
): Promise<WorkflowImportReference> {
  if (!isAbsolute(path) || !/\.omnyoworkflow$/i.test(path))
    throw new Error("Expected a workflow file.");

  return workflowImportReferenceSchema.parse({
    kind: "file",
    filename: basename(path),
    text: await readPlainData(path),
  });
}

export async function readOrcaRole(directory: string): Promise<string> {
  if (!isAbsolute(directory) || !(await lstat(directory)).isDirectory())
    throw new Error("Choose a local Orca folder.");
  const root = await realpath(directory);
  const role = join(root, "SOUL.md");

  if ((await realpath(role)) !== role)
    throw new Error("Choose a folder with a regular SOUL.md.");
  const text = await readPlainData(role);

  if ((await realpath(directory)) !== root || (await realpath(role)) !== role)
    throw new Error("Folder changed.");

  return text;
}

async function readPlainData(path: string) {
  const source = await lstat(path);

  if (!source.isFile() || source.isSymbolicLink())
    throw new Error("Expected a regular workflow file.");

  const handle = await open(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
  );

  try {
    const stat = await handle.stat();

    if (
      !stat.isFile() ||
      stat.ino !== source.ino ||
      stat.dev !== source.dev ||
      stat.size > 256 * 1024
    )
      throw new Error("Workflow file exceeds the supported size.");

    if (stat.mode & 0o111)
      throw new Error("Workflow files must be plain data.");
    const bytes = Buffer.alloc(256 * 1024 + 1);
    let length = 0;

    while (length < bytes.length) {
      const result = await handle.read(
        bytes,
        length,
        bytes.length - length,
        null,
      );

      if (result.bytesRead === 0) break;
      length += result.bytesRead;
    }

    if (length > 256 * 1024)
      throw new Error("Workflow file exceeds the supported size.");

    return new TextDecoder("utf-8", {
      fatal: true,
      ignoreBOM: basename(path) === "SOUL.md",
    }).decode(bytes.subarray(0, length));
  } finally {
    await handle.close();
  }
}

export class WorkflowImportQueue {
  private readonly entries: WorkflowImportReference[] = [];
  add(entry: WorkflowImportReference): void {
    if (this.entries.length >= 8)
      throw new Error(
        "Review the pending workflow imports before opening more.",
      );
    this.entries.push(workflowImportReferenceSchema.parse(entry));
  }
  take(): WorkflowImportReference | null {
    return this.entries.shift() ?? null;
  }
  get pending(): boolean {
    return this.entries.length > 0;
  }
}

function workflowPanelUrl(serverUrl: string, panel: string): string {
  const url = new URL(serverUrl);

  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password
  )
    throw new Error("Expected a connected coordinator.");
  url.pathname = `${url.pathname.replace(/\/$/, "")}/plugins/${panel}`;
  url.search = "";
  url.hash = "";

  return url.href;
}

export function workflowImportDestination(serverUrl: string): string {
  return workflowPanelUrl(serverUrl, "automations/automations/import");
}

/** A deep link may select a built-in template for review. It cannot create or start a machine. */
export class StateMachineTemplateSelection {
  private pending = false;

  accept(link: string): boolean {
    if (link !== "omnyo://state-machines/new/sentry-auto-solve") return false;
    this.pending = true;

    return true;
  }

  async open(
    serverUrl: string,
    load: (url: string) => Promise<void>,
  ): Promise<boolean> {
    if (!this.pending) return false;
    this.pending = false;

    try {
      await load(
        workflowPanelUrl(
          serverUrl,
          "state-machines/machines/new/sentry-auto-solve",
        ),
      );

      return true;
    } catch (error) {
      this.pending = true;
      throw error;
    }
  }
}
