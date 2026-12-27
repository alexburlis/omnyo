import { fork } from "node:child_process";
import { register } from "tsx/esm/api";

register();

const { createBotOwnerDialog, relayBotOwnerDialog } =
  await import("@omnyo/config/bot-owner-dialog");

if (process.argv[2] === "coordinator") {
  const request = createBotOwnerDialog();

  if (request === null) throw new Error("Missing desktop owner channel");

  for (const id of ["abcdef12", "3467abcd", "cancelled", "retry123"]) {
    const controller = new AbortController();

    const result = request(
      {
        device: "Local browser",
        ...(id === "retry123" ? { scriptAction: "approve" } : {}),
        installationId: "This Mac",
        account: "Alex",
        id,
        expiresAt: Date.now() + 10_000,
      },
      controller.signal,
    );

    if (id === "cancelled") controller.abort();
    const allowed = await result;
    process.stdout.write(allowed ? "allowed\n" : "denied\n");
  }
} else {
  const child = fork(new URL(import.meta.url), ["coordinator"]);
  relayBotOwnerDialog(child);
  child.once("exit", (code) => {
    process.exitCode = code ?? 1;
  });
}
