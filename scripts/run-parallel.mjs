#!/usr/bin/env node
import { spawn } from "node:child_process";

const commands = process.argv.slice(2).filter((arg) => arg.length > 0);

if (commands.length === 0) {
  console.error("Usage: node scripts/run-parallel.mjs <cmd1> [cmd2 ...]");
  process.exit(1);
}

const children = commands.map((command) =>
  spawn(command, {
    stdio: "inherit",
    shell: true,
  }),
);

const codes = await Promise.all(
  children.map(
    (child) =>
      new Promise((resolveExit) => {
        child.once("error", () => resolveExit(1));
        child.once("exit", (code, signal) =>
          resolveExit(code ?? (signal ? 1 : 0)),
        );
      }),
  ),
);

process.exitCode = codes.find((code) => code !== 0) ?? 0;
