import { describe, expect, it } from "vitest";
import {
  advance,
  inboxChats,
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
    expect(working[0]?.flow?.messages).toEqual([{ from: "user", text: "Yes" }]);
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
});
