import { hostDaemonServerWsMessageSchema } from "@omnyo/host-daemon-contract";
import {
  dispatchCommand,
  dispatchOnlineRpcCommand,
} from "../../src/command-dispatch.js";
import { createClaudeProfileFixture } from "./claude-profile-fixture.js";
import {
  cleanupTempDirs,
  createThreadStartCommand,
} from "./dispatch-helpers.js";

process.once("disconnect", () => {
  void cleanupTempDirs().then(() => process.exit(0));
});

async function run(): Promise<void> {
  const native = await createClaudeProfileFixture();
  await native.signIn(
    native.existingConfig,
    "person@example.com",
    "example-org",
  );
  const profile = await native.add("Original", true);
  const other = await native.add("Other");

  const start = createThreadStartCommand({
    providerId: "claude-code",
    claudeProfileBinding: { profileId: profile.id },
    workspaceContext: { workspacePath: native.options.dataDir },
  });

  await dispatchCommand(start, native.options);

  process.on("message", (input: unknown) => {
    void (async () => {
      const message = hostDaemonServerWsMessageSchema.parse(input);

      if (
        message.type !== "host-rpc.request" ||
        message.command.type !== "claude-profile/manage"
      )
        throw new Error("Unexpected fixture request");

      const result = await dispatchOnlineRpcCommand(
        message.command,
        native.options,
      );

      process.send?.({
        response: {
          type: "host-rpc.response",
          requestId: message.requestId,
          commandType: message.command.type,
          ok: true,
          result,
        },
        hasThread: native.runtime.hasThread(start.threadId),
      });
    })().catch((error: unknown) => {
      process.send?.({
        error: error instanceof Error ? error.message : "Fixture failed",
      });
    });
  });

  process.send?.({
    dataDir: native.options.dataDir,
    profileId: profile.id,
    otherProfileId: other.id,
    hasThread: native.runtime.hasThread(start.threadId),
  });
}

try {
  await run();
} catch (error) {
  await cleanupTempDirs();
  throw error;
}
