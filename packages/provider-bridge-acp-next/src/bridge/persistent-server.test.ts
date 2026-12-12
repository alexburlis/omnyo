import { expect, it } from "vitest";
import {
  consumeServerUpdate,
  isPersistentServer,
} from "./persistent-server.js";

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
  "python3 -m http.server 8800",
  "vite --host localhost",
])("recognizes a persistent launch in %s", (command) => {
  expect(isPersistentServer({ ...execution, rawInput: { command } })).toBe(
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
])("keeps %s in the foreground even with a server-like title", (command) => {
  expect(isPersistentServer({ ...execution, rawInput: { command } })).toBe(
    false,
  );
});

it("requires a running execution", () => {
  expect(isPersistentServer(execution)).toBe(true);
  expect(isPersistentServer({ ...execution, status: "pending" })).toBe(false);
  expect(isPersistentServer({ ...execution, status: "pending" }, true)).toBe(
    true,
  );
  expect(
    isPersistentServer(
      { ...execution, status: "pending", title: "pnpm build" },
      true,
    ),
  ).toBe(false);
  expect(isPersistentServer({ ...execution, kind: "read" })).toBe(false);
});

it("lets a new call reuse a detached id without hiding its completion", () => {
  const ids = new Set(["tool"]);
  expect(
    consumeServerUpdate(ids, {
      sessionUpdate: "tool_call",
      toolCallId: "tool",
    }),
  ).toBe("foreground");
  expect(
    consumeServerUpdate(ids, {
      sessionUpdate: "tool_call_update",
      toolCallId: "tool",
      status: "completed",
    }),
  ).toBe("foreground");
});
