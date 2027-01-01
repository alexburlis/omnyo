import { describe, expect, it } from "vitest";
import {
  advance,
  inboxChats,
  initialWorkspaceChat,
  workspaceChats,
  startConversation,
  inboxGroups,
  visibleRows,
  type Chat,
} from "../../../.ladle/playground/inbox";

function placement(rows: Chat[], id: number) {
  return inboxGroups(visibleRows(rows, "Inbox", false))
    .filter((group) => group.rows.some((row) => row.id === id))
    .map((group) => group.label);
}

describe("Inbox playground", () => {
  it("keeps optional input distinct from blocked work", () => {
    const rows = workspaceChats("optional");
    const optional = initialWorkspaceChat(rows, "optional")!;
    expect(optional.flow?.phase).toBe("Working");
    expect(placement(rows, optional.id)).toEqual(["Needs you"]);

    const next = advance(
      rows,
      optional.id,
      { send: "Skip dark mode.", quickReply: true },
      optional.id,
      12,
    );

    expect(placement(next, optional.id)).toEqual(["Working"]);
    expect(next[0]?.flow?.request).toBeUndefined();
    expect(next[0]?.flow?.finishAt).toBe(8012);
    expect(
      advance(rows, optional.id, "stop", optional.id, 11).find(
        (row) => row.id === optional.id,
      )!.flow?.request,
    ).toBeUndefined();
  });

  it("keeps chat input separate from explicit command approval", () => {
    const rows = workspaceChats("permission");
    const chat = initialWorkspaceChat(rows, "permission")!;
    chat.draft = "Why do you need this?";
    const pending = advance(rows, chat.id, { send: chat.draft }, chat.id, 10);
    const current = pending.find((r) => r.id === chat.id)!;
    expect(current.draft).toBe("");
    expect(current.flow?.messages.at(-2)?.text).toBe(chat.draft);
    expect(current.flow).toMatchObject({
      phase: "Needs you",
      request: "permission",
    });
    expect(current.flow?.finishAt).toBeUndefined();

    const denied = advance(
      pending,
      chat.id,
      { send: "Deny.", quickReply: true, decline: true },
      chat.id,
      12,
    );

    expect(denied[0]?.flow?.phase).toBe("Results");
    expect(denied[0]?.flow?.request).toBeUndefined();
    expect(denied[0]?.flow?.finishAt).toBeUndefined();
  });

  it("does not reorder rows or resolve questions on minimize", () => {
    const rows = workspaceChats("plan");
    const plan = initialWorkspaceChat(rows, "plan")!;
    const folded = advance(rows, plan.id, "fold", plan.id, 10);
    expect(folded.map((row) => row.id)).toEqual(rows.map((row) => row.id));
    expect(initialWorkspaceChat(folded, "plan")?.flow).toMatchObject({
      folded: true,
      phase: "Needs you",
    });
    expect(
      advance(
        folded,
        plan.id,
        { send: "Please adjust the last step." },
        plan.id,
        11,
      )[0]?.flow?.folded,
    ).toBeUndefined();
  });

  it("routes each request once and returns its answer to the same bot", () => {
    const rows = inboxChats();
    expect(
      inboxGroups(rows.filter((row) => !row.archived)).map(
        (group) => group.label,
      ),
    ).toEqual(["Needs you", "Bots", "Results", "Working", "Waiting", "Shelf"]);
    const bot = rows[0]!;
    expect(placement(rows, bot.id)).toEqual(["Needs you"]);
    expect(advance(rows, bot.id, { send: "  " }, bot.id, 0)).toBe(rows);
    const working = advance(rows, bot.id, { send: "Yes" }, bot.id, 0);
    expect(working[0]?.flow?.messages).toEqual([
      {
        from: "assistant",
        text: "Should I add a regression test and prepare a fix?",
      },
      { from: "user", text: "Yes" },
    ]);
    expect(working[0]?.flow?.finishAt).toBe(8000);
    expect(placement(working, bot.id)).toEqual(["Bots"]);

    for (const event of ["ask", "fail"] as const) {
      const blocked = advance(working, bot.id, event, bot.id, 1);
      expect(placement(blocked, bot.id)).toEqual(["Needs you"]);
      expect(blocked[0]?.flow?.finishAt).toBeUndefined();
    }

    expect(
      advance(working, bot.id, "finish", bot.id, 10)[0]?.flow?.unread,
    ).toBe(false);
    expect(advance(working, bot.id, "finish", 2, 10)[0]?.flow?.unread).toBe(
      true,
    );

    const declined = advance(
      rows,
      bot.id,
      { send: "No", decline: true },
      bot.id,
      0,
    );

    expect(declined[0]?.flow?.phase).toBe("Results");
    expect(declined[0]?.flow?.finishAt).toBeUndefined();
  });
  it("keeps a matching draft and files when answering with a button", () => {
    const chat = inboxChats()[0]!;
    chat.draft = "Yes, go ahead.";
    chat.setup = {
      project: chat.project,
      machine: "Mac Pro",
      branch: "main",
      model: "Sample",
      mode: "Chat",
      fast: false,
      permissions: "Ask",
      files: ["frame.png"],
    };

    const answered = advance(
      [chat],
      chat.id,
      { send: chat.draft, quickReply: true },
      chat.id,
      0,
    )[0]!;

    expect(answered.draft).toBe(chat.draft);
    expect(answered.setup?.files).toEqual(["frame.png"]);

    const typed = advance(
      [chat],
      chat.id,
      { send: chat.draft },
      chat.id,
      0,
    )[0]!;

    expect(typed.draft).toBe("");
    expect(typed.setup?.files).toEqual([]);
  });
  it("preserves chronology through reading, shelving and restoring", () => {
    const rows = inboxChats();
    const chats = visibleRows(rows, "Chats", false);
    expect(chats.map((row) => row.time)).toEqual([
      "1m",
      "2m",
      "5m",
      "9m",
      "18m",
      "26m",
      "42m",
      "1h",
    ]);
    expect(chats.every((row) => !row.flow?.bot)).toBe(true);
    const id = chats[3]!.id;
    const read = advance(rows, id, "read", id, 10);
    const shelved = advance(read, id, "shelf", id, 12);
    expect(placement(shelved, id)).toEqual(["Shelf"]);
    const archived = advance(shelved, id, "archive", id, 13);
    expect(placement(archived, id)).toEqual([]);
    expect(visibleRows(archived, "Chats", true).map((row) => row.id)).toContain(
      id,
    );
    const restored = advance(archived, id, "archive", id, 14);
    expect(visibleRows(restored, "Chats", false).map((row) => row.id)).toEqual(
      chats.map((row) => row.id),
    );
    const sent = advance(restored, id, { send: "Follow up" }, id, 15);
    expect(visibleRows(sent, "Chats", false)[0]?.id).toBe(id);
    expect(placement(sent, id)).toEqual(["Working"]);
    expect(placement(advance(sent, id, "wait", id, 16), id)).toEqual([
      "Waiting",
    ]);
  });
  it("only restores children archived with their parent and keeps draft context", () => {
    const initial = workspaceChats("pilot");
    const child = initial.find((row) => row.id === 17)!;
    child.draft = "Unsaved notes";
    const removed = advance(initial, 18, "archive", 2, 1);
    const archived = advance(removed, 3, "archive", 2, 2);
    expect(
      archived.filter((row) => row.archivedWith === 3).map((row) => row.id),
    ).toEqual([17]);
    const restored = advance(archived, 3, "archive", 2, 3);
    expect(restored.find((row) => row.id === 17)).toMatchObject({
      draft: "Unsaved notes",
      archived: false,
    });
    expect(restored.find((row) => row.id === 18)?.archived).toBe(true);
    expect(restored.map((row) => row.id)).toEqual(initial.map((row) => row.id));
  });
  it("advances exactly one queued reply and returns remaining text on interruption", () => {
    const initial = workspaceChats("working");
    const pilot = initial[1]!;
    pilot.queue = ["A", "B", "C"];
    pilot.draft = "typed";
    const [next] = advance(initial, pilot.id, "finish", pilot.id, 10);
    expect(next).toMatchObject({
      draft: "typed",
      queue: ["B", "C"],
      flow: {
        phase: "Working",
        finishAt: 8010,
        messages: [{ from: "user", text: "A" }],
      },
    });

    const [paused] = advance([next!], pilot.id, "ask", pilot.id, 11);
    expect(paused).toMatchObject({
      draft: "typed",
      queue: ["B", "C"],
      flow: { phase: "Needs you" },
    });
    expect(paused?.flow?.finishAt).toBeUndefined();

    const [resumed] = advance(
      [paused!],
      pilot.id,
      { send: "Yes", quickReply: true },
      pilot.id,
      12,
    );

    expect(resumed).toMatchObject({
      draft: "typed",
      queue: ["B", "C"],
      flow: { phase: "Working" },
    });
    expect(resumed?.flow?.messages.at(-1)?.text).toBe("Yes");

    for (const action of ["wait", "fail", "stop"] as const) {
      const [stopped] = advance([next!], pilot.id, action, pilot.id, 11);
      expect(stopped).toMatchObject({ draft: "B\n\nC\n\ntyped", queue: [] });
      expect(stopped?.flow?.finishAt).toBeUndefined();
    }
  });
  it("starts a fresh conversation with settings and moves the file out of the editor", () => {
    const setup = {
      project: "Studio",
      branch: "main",
      machine: "Mac Pro",
      mode: "Chat",
      fast: true,
      permissions: "Ask",
      model: "Sample",
      files: ["frame.png"],
    };

    const rows = startConversation([], "First draft", setup, 0);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      project: "Studio",
      prompt: "First draft",
      setup: { ...setup, files: [] },
      attachments: setup.files,
      flow: { phase: "Working", finishAt: 8000 },
    });
    expect(visibleRows(rows, "Bots", false)).toHaveLength(0);
  });
});
