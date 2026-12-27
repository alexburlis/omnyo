import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { traceCodexNotification, traceCodexOutput } from "./handoff-trace.js";

it("matches native command, dynamic reply and raw output without logging their contents", () => {
  const write = vi.spyOn(process.stderr, "write").mockReturnValue(true);

  try {
    const threadId = "synthetic-thread";
    const id = "unique-call";

    const tag = (value: string) =>
      createHash("sha256").update(value).digest("hex").slice(0, 24);

    traceCodexNotification("item/completed", {
      threadId,
      item: { type: "commandExecution", id, command: "private command" },
    });
    traceCodexOutput("dynamic", threadId, id);
    traceCodexNotification("rawResponseItem/completed", {
      threadId,
      item: {
        type: "function_call_output",
        call_id: id,
        output: "private output",
      },
    });
    traceCodexNotification("rawResponseItem/completed", {
      threadId,
      item: { type: "message", id, content: "private answer" },
    });
    expect(write.mock.calls.map(([line]) => line)).toEqual(
      ["command", "dynamic", "output"].map((stage) =>
        expect.stringMatching(
          new RegExp(
            `^omnyo-handoff ${stage} [0-9]{13} ${tag(threadId)} ${tag(id)}\\n$`,
          ),
        ),
      ),
    );
  } finally {
    write.mockRestore();
  }
});
