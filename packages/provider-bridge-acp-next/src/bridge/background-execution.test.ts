import { expect, it } from "vitest";
import {
  consumeDetachedUpdate,
  type DetachedExecutions,
  shouldDetachExecution,
} from "./background-execution.js";

const execution = {
  toolCallId: "tool",
  kind: "execute",
  title: "expo start",
  status: "in_progress",
  content: [],
  locations: [],
};

it.each([
  "cd mobile && env -u CI MODE=local pnpm exec expo start --port 8081 > dev.log 2>&1",
  "npx next dev",
  "cd mobile && env -u CI MODE=test OMNYO_KEEP_RUNNING=1 pnpm dev",
  'OMNYO_KEEP_RUNNING="1" pnpm dev',
  "export OMNYO_KEEP_RUNNING=1; pnpm dev",
  "python3 -m http.server 8800",
  "vite --host localhost",
])("recognizes a persistent launch in %s", (command) => {
  expect(shouldDetachExecution({ ...execution, rawInput: { command } })).toBe(
    true,
  );
});

it.each([
  "pnpm build",
  "python3 monitor.py",
  "echo expo start",
  "pnpm exec vite build",
  "vite --mode production build",
  "expo start && pnpm test",
  "npx next dev | tee log",
  "sleep 600",
  "expo start --help",
  'echo "text; OMNYO_KEEP_RUNNING=1 pnpm build"',
  "OMNYO_KEEP_RUNNING=0 pnpm build",
  "OMNYO_KEEP_RUNNING=0 vite",
  "OMNYO_KEEP_RUNNING=1 OMNYO_KEEP_RUNNING=0 pnpm build",
  "OMNYO_KEEP_RUNNING=1",
  "echo OMNYO_KEEP_RUNNING=1 pnpm build",
  "OMNYO_KEEP_RUNNING=1 pnpm dev && pnpm build",
])("keeps %s in the foreground even with a server-like title", (command) => {
  expect(shouldDetachExecution({ ...execution, rawInput: { command } })).toBe(
    false,
  );
});

it("only detaches explicit background launches before the first reply", () => {
  const context = { hasReply: false, laterExecutionCompleted: true };
  expect(shouldDetachExecution(execution, context)).toBe(false);

  for (const rawInput of [
    { run_in_background: true },
    { command: "OMNYO_KEEP_RUNNING=1 pnpm dev" },
  ]) {
    expect(shouldDetachExecution({ ...execution, rawInput }, context)).toBe(
      true,
    );
  }
});

it("requires a running execution", () => {
  expect(shouldDetachExecution(execution)).toBe(true);
  expect(shouldDetachExecution({ ...execution, status: "pending" })).toBe(
    false,
  );
  expect(
    shouldDetachExecution(
      { ...execution, status: "pending" },
      { hasReply: true, laterExecutionCompleted: true },
    ),
  ).toBe(true);
  expect(
    shouldDetachExecution(
      { ...execution, status: "pending", title: "pnpm build" },
      { hasReply: true, laterExecutionCompleted: true },
    ),
  ).toBe(false);
  expect(shouldDetachExecution({ ...execution, kind: "read" })).toBe(false);
});

it("lets a new call reuse a detached id without hiding its completion", () => {
  const ids: DetachedExecutions = new Map([["tool", "running"]]);
  expect(
    consumeDetachedUpdate(ids, {
      sessionUpdate: "tool_call",
      toolCallId: "tool",
    }),
  ).toBe("foreground");
  expect(
    consumeDetachedUpdate(ids, {
      sessionUpdate: "tool_call_update",
      toolCallId: "tool",
      status: "completed",
    }),
  ).toBe("foreground");
});

it.each([{ background: true }, { run_in_background: true }])(
  "respects explicit background execution metadata %j",
  (rawInput) => {
    const call = { ...execution, title: "build", rawInput };
    expect(shouldDetachExecution(call)).toBe(true);
    expect(shouldDetachExecution({ ...call, kind: "read" })).toBe(false);
  },
);

it("ignores late output and repeated failures until a new call reuses the ID", () => {
  const ids: DetachedExecutions = new Map([["tool", "running"]]);

  const failure = {
    sessionUpdate: "tool_call_update",
    toolCallId: "tool",
    status: "failed",
  };

  expect(consumeDetachedUpdate(ids, failure)).toBe("failed");
  expect(consumeDetachedUpdate(ids, failure)).toBe("background");
  expect(
    consumeDetachedUpdate(ids, {
      ...failure,
      sessionUpdate: "tool_call_content_chunk",
    }),
  ).toBe("background");
  expect(
    consumeDetachedUpdate(ids, { ...failure, sessionUpdate: "tool_call" }),
  ).toBe("foreground");
  expect(consumeDetachedUpdate(ids, failure)).toBe("foreground");
});
