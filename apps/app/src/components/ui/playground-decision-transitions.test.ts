import { describe, expect, it } from "vitest";
import {
  advance,
  initialWorkspaceChat,
  workspaceChats,
  type Chat,
} from "../../../.ladle/playground/inbox";

function request(example: string) {
  const rows = workspaceChats(example);
  const chat = initialWorkspaceChat(rows, example)!;
  expect(chat.flow).toBeDefined();

  return { rows, chat, id: chat.id };
}

function find(rows: Chat[], id: number) {
  return rows.find((row) => row.id === id)!;
}

const allow = { send: "Allow once", quickReply: true };

describe("Playground decision transitions", () => {
  it("keeps both required questions pending after a typed follow-up", () => {
    const { rows, chat, id } = request("choices");
    const questions = chat.flow!.messages.at(-1)!;
    chat.draft = "Could you explain the second option?";
    const pending = advance(rows, id, { send: chat.draft }, id, 100);
    const current = find(pending, id);

    expect(current.draft).toBe("");
    expect(current.flow).toMatchObject({
      request: "choices",
      phase: "Needs you",
    });
    expect(current.flow?.finishAt).toBeUndefined();
    expect(current.flow?.messages).toContainEqual({
      from: "user",
      text: chat.draft,
    });
    expect(current.flow?.messages).toContainEqual(questions);
  });

  it.each(["permission", "file", "scope", "tool", "proposal"])(
    "requires an explicit %s decision and accepts it only once",
    (kind) => {
      const { rows, chat, id } = request(kind);
      chat.draft = allow.send;
      const pending = advance(rows, id, { send: chat.draft }, id, 100);
      const current = find(pending, id);
      expect(current.draft).toBe("");
      expect(current.flow).toMatchObject({ phase: "Needs you", request: kind });
      expect(current.flow?.finishAt).toBeUndefined();
      expect(current.flow?.messages).toContainEqual({
        from: "user",
        text: allow.send,
      });

      current.draft = "Keep this note for later.";
      const accepted = advance(pending, id, allow, id, 101);
      const resolved = find(accepted, id);
      expect(resolved.draft).toBe(current.draft);
      expect(resolved.flow?.request).toBeUndefined();
      expect(resolved.flow?.phase).toBe(
        kind === "proposal" ? "Waiting" : "Working",
      );
      expect(advance(accepted, id, allow, id, 102)).toEqual(accepted);
    },
  );

  it.each(["changed", "unsent"])(
    "requires review after a %s request before accepting a new decision",
    (example) => {
      const { rows, chat, id } = request(example);
      chat.draft = "Keep the original details.";
      expect(advance(rows, id, allow, id, 100)).toEqual(rows);

      const refreshed = advance(rows, id, "refresh", id, 101);
      const review = find(refreshed, id);
      expect(review.draft).toBe(chat.draft);
      expect(review.flow?.phase).toBe("Needs you");
      expect(review.flow?.finishAt).toBeUndefined();

      const approved = find(advance(refreshed, id, allow, id, 102), id);
      expect(approved.flow?.phase).toBe("Working");
      expect(approved.flow?.request).toBeUndefined();
      expect(approved.draft).toBe(chat.draft);
    },
  );

  it("checks an uncertain receipt without resending the answer", () => {
    const { rows, chat, id } = request("uncertain");
    const previous = chat.flow!.messages.filter((item) => item.from === "user");
    expect(advance(rows, id, allow, id, 100)).toEqual(rows);

    const refreshed = advance(rows, id, "refresh", id, 101);
    const checked = find(refreshed, id);
    expect(checked.flow?.request).toBeUndefined();
    expect(checked.flow?.phase).not.toBe("Needs you");
    expect(
      checked.flow?.messages.filter((item) => item.from === "user"),
    ).toEqual(previous);
    expect(advance(refreshed, id, allow, id, 102)).toEqual(refreshed);
  });

  it("ignores both submission paths on a read-only request", () => {
    const { rows, chat, id } = request("readonly");
    chat.draft = "Private draft";
    expect(advance(rows, id, { send: chat.draft }, id, 100)).toEqual(rows);
    expect(advance(rows, id, allow, id, 101)).toEqual(rows);
  });

  it("resumes the blocked parent when its child receives an answer", () => {
    const { rows, chat, id } = request("blocked");
    const target = chat.flow!.target!;
    expect(target).toEqual(expect.any(Number));
    expect(target).not.toBe(id);
    expect(find(rows, target).flow?.phase).toBe("Needs you");
    chat.draft = "Parent notes";

    const next = advance(rows, target, allow, target, 100);
    const parent = find(next, id);
    expect(find(next, target).flow?.phase).toBe("Working");
    expect(parent.flow?.phase).toBe("Working");
    expect(parent.flow?.request).toBeUndefined();
    expect(parent.draft).toBe(chat.draft);
  });

  it("dismisses a prose prompt without sending or losing the draft", () => {
    const { rows, chat, id } = request("prose");
    chat.draft = "I still need to check this.";
    const dismissed = find(advance(rows, id, "dismiss", id, 100), id);
    expect(dismissed.draft).toBe(chat.draft);
    expect(dismissed.flow?.request).toBeUndefined();
    expect(dismissed.flow?.finishAt).toBeUndefined();
    expect(dismissed.flow?.messages).not.toContainEqual({
      from: "user",
      text: chat.draft,
    });
  });
});
