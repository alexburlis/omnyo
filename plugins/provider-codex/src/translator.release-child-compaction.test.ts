import { expect, it } from "vitest";
import { createCodexEventTranslator } from "./translator.js";

it("compacts adjacent child text deltas when releasing a buffered subagent burst", () => {
  const translator = createCodexEventTranslator({
    additionalWorkspaceWriteRoots: [],
  });

  translator.translateEvent({
    jsonrpc: "2.0",
    method: "turn/started",
    params: {
      threadId: "parent",
      turn: { id: "turn-p1", status: "inProgress" },
    },
  });

  translator.observeChildThread("child", "parent");

  expect(
    translator.translateEvent({
      jsonrpc: "2.0",
      method: "turn/started",
      params: {
        threadId: "child",
        turn: { id: "turn-c1", status: "inProgress" },
      },
    }),
  ).toEqual([]);

  for (const chunk of ["Hel", "lo ", "wor", "ld!"]) {
    expect(
      translator.translateEvent({
        jsonrpc: "2.0",
        method: "item/agentMessage/delta",
        params: {
          threadId: "child",
          turnId: "turn-c1",
          itemId: "msg-1",
          delta: chunk,
        },
      }),
    ).toEqual([]);
  }

  for (const chunk of ["out-", "1\n", "out-", "2\n"]) {
    expect(
      translator.translateEvent({
        jsonrpc: "2.0",
        method: "item/commandExecution/outputDelta",
        params: {
          threadId: "child",
          turnId: "turn-c1",
          itemId: "cmd-1",
          delta: chunk,
        },
      }),
    ).toEqual([]);
  }

  const released = translator.translateEvent({
    jsonrpc: "2.0",
    method: "turn/completed",
    params: {
      threadId: "parent",
      turn: { id: "turn-p1", status: "completed" },
    },
  });

  const textDeltas = released.filter(
    (delta) =>
      delta.kind === "item.textDelta" && delta.key.providerItemId === "msg-1",
  );

  const outputDeltas = released.filter(
    (delta) =>
      delta.kind === "item.outputDelta" && delta.key.providerItemId === "cmd-1",
  );

  expect(textDeltas).toHaveLength(1);
  expect(textDeltas[0]).toMatchObject({ text: "Hello world!" });
  expect(outputDeltas).toHaveLength(1);
  expect(outputDeltas[0]).toMatchObject({ text: "out-1\nout-2\n" });
});
