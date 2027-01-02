import { createHash } from "node:crypto";
import { readFile, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  hostDaemonDaemonWsMessageSchema,
  type HostDaemonDaemonWsMessage,
} from "@omnyo/host-daemon-contract";
import { writeAtomicJson } from "../lib/atomic-json.js";
import type { HostDaemonLogger } from "../logger.js";

export type TerminalExit = Extract<
  HostDaemonDaemonWsMessage,
  { type: "terminal.exited" }
>;

function fileKey(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

export class ManagedCommandReceipts {
  private readonly directory: string;
  constructor(
    dataDir: string,
    hostId: string,
    readonly instanceId: string,
    private readonly logger: HostDaemonLogger,
  ) {
    this.directory = join(dataDir, "managed-command-exits", fileKey(hostId));
  }

  private path(terminalId: string): string {
    return join(this.directory, fileKey(terminalId) + ".json");
  }

  async save(message: TerminalExit): Promise<void> {
    try {
      await writeAtomicJson(this.path(message.terminalId), message, {
        mkdirMode: 0o700,
        sync: process.platform !== "win32",
      });
    } catch (error) {
      this.logger.error(
        { err: error },
        "Could not persist managed command exit. Retrying delivery in memory.",
      );
    }
  }

  async replay(emit: (exit: TerminalExit) => void): Promise<void> {
    let names: string[];

    try {
      names = await readdir(this.directory);
    } catch (error) {
      if (!(
        error instanceof Error &&
        "code" in error &&
        error.code === "ENOENT"
      ))
        this.logger.error(
          { err: error },
          "Could not load managed command exits",
        );

      return;
    }

    for (const name of names) {
      if (!/^[a-f0-9]{64}\.json$/u.test(name)) continue;

      try {
        const path = join(this.directory, name);

        const message = hostDaemonDaemonWsMessageSchema.parse(
          JSON.parse(await readFile(path, "utf8")),
        );

        if (
          message.type !== "terminal.exited" ||
          message.daemonInstanceId === undefined ||
          message.treeTermination === undefined ||
          message.timedOut === undefined ||
          message.exitedAt === undefined ||
          this.path(message.terminalId) !== path
        )
          throw new Error("Invalid managed command exit");
        emit(message);
      } catch {
        this.logger.error({ name }, "Could not recover managed command exit");
      }
    }
  }

  async acknowledge(terminalId: string): Promise<void> {
    try {
      await rm(this.path(terminalId), { force: true });
    } catch (error) {
      this.logger.warn(
        { err: error },
        "Could not retire acknowledged managed command exit",
      );
    }
  }
}
