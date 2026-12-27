import { describe, expect, it } from "vitest";
import {
  chatNoticeReducer,
  EMPTY_CHAT_NOTICE_STACK,
  isDrawnChatNotice,
  SENT_MS,
  shownChatNotices,
  stackQuickAnswers,
  type ChatNoticeAction,
  type ChatNoticeContext,
  type ChatNoticeStack,
  type LiveChatNotice,
  type NativeQuestionOption,
} from "./chat-notice-model.js";

function context(
  live: LiveChatNotice,
  openThreadId: string | null = null,
): ChatNoticeContext {
  return {
    live: new Map([["thr_a", live]]),
    openThreadId,
    mode: "docked",
  };
}

function run(
  steps: readonly [ChatNoticeAction, number][],
  stack: ChatNoticeStack = EMPTY_CHAT_NOTICE_STACK,
): ChatNoticeStack {
  return steps.reduce(
    (current, [action, now]) => chatNoticeReducer(current, { action, now }),
    stack,
  );
}

const receive: ChatNoticeAction = {
  type: "receive",
  notice: { id: "n1", threadId: "thr_a", title: "A", body: "Approve" },
};

function shown(stack: ChatNoticeStack) {
  return shownChatNotices(stack).map(({ notice, phase }) => [
    notice.threadId,
    phase.kind,
  ]);
}

function drawn(stack: ChatNoticeStack) {
  return shownChatNotices(stack).map((entry) => [
    entry.notice.threadId,
    isDrawnChatNotice(entry),
  ]);
}

function draw(noticeId: string): ChatNoticeAction {
  return { type: "hold", noticeId, source: "loading", held: false };
}

describe("chat notice stack", () => {
  const overlay: ChatNoticeContext = {
    ...context("needs-you"),
    mode: "overlay",
  };

  it("drops a chat's card once that chat is the open chat", () => {
    const visible = run([
      [{ type: "sync", context: context("needs-you") }, 0],
      [receive, 0],
    ]);

    expect(shown(visible)).toEqual([["thr_a", "card"]]);
    expect(
      run(
        [[{ type: "sync", context: context("needs-you", "thr_a") }, 10]],
        visible,
      ).entries,
    ).toEqual([]);
  });

  it("keeps a sent confirmation after the chat stops needing you, then removes it", () => {
    const sent = run([
      [{ type: "sync", context: context("needs-you") }, 0],
      [receive, 0],
      [{ type: "send", noticeId: "n1" }, 100],
      [{ type: "sync", context: context("quiet") }, 150],
      [{ type: "sent", noticeId: "n1", detail: "Sent “Yes”" }, 200],
    ]);

    expect(shown(sent)).toEqual([["thr_a", "sent"]]);
    expect(shown(run([[{ type: "tick" }, 200 + SENT_MS - 1]], sent))).toEqual([
      ["thr_a", "sent"],
    ]);
    expect(run([[{ type: "tick" }, 200 + SENT_MS]], sent).entries).toEqual([]);
  });

  it("holds an overlay card's countdown until the card is drawn, then counts the full 8 seconds", () => {
    const loading = run([
      [{ type: "sync", context: overlay }, 0],
      [receive, 0],
      [{ type: "tick" }, 60_000],
    ]);

    expect(drawn(loading)).toEqual([["thr_a", false]]);
    expect(shown(loading)).toEqual([["thr_a", "card"]]);

    const counting = run([[draw("n1"), 60_000]], loading);

    expect(drawn(counting)).toEqual([["thr_a", true]]);
    expect(shown(run([[{ type: "tick" }, 67_999]], counting))).toEqual([
      ["thr_a", "card"],
    ]);
    expect(shown(run([[{ type: "tick" }, 68_000]], counting))).toEqual([
      ["thr_a", "leaving"],
    ]);
  });

  it("keeps the original deadline budget when keyboard focus pauses a card", () => {
    const focus = { type: "hold", source: "focus", noticeId: "n1" } as const;

    const resumed = run([
      [{ type: "sync", context: overlay }, 0],
      [receive, 0],
      [draw("n1"), 0],
      [{ ...focus, held: true }, 3_000],
      [{ type: "tick" }, 30_000],
      [{ ...focus, held: false }, 30_000],
    ]);

    expect(shown(run([[{ type: "tick" }, 34_999]], resumed))).toEqual([
      ["thr_a", "card"],
    ]);
    expect(shown(run([[{ type: "tick" }, 35_000]], resumed))).toEqual([
      ["thr_a", "leaving"],
    ]);
  });

  it.each(["focus", "pointer"] as const)(
    "keeps the countdown paused when %s is released first",
    (first) => {
      const second = first === "focus" ? "pointer" : "focus";
      const hold = { type: "hold", noticeId: "n1" } as const;

      const resumed = run([
        [{ type: "sync", context: overlay }, 0],
        [receive, 0],
        [draw("n1"), 0],
        [{ ...hold, source: "pointer", held: true }, 2_000],
        [{ ...hold, source: "focus", held: true }, 3_000],
        [{ ...hold, source: first, held: false }, 4_000],
        [{ type: "tick" }, 45_000],
        [{ ...hold, source: second, held: false }, 45_000],
      ]);

      expect(shown(run([[{ type: "tick" }, 50_999]], resumed))).toEqual([
        ["thr_a", "card"],
      ]);
      expect(shown(run([[{ type: "tick" }, 51_000]], resumed))).toEqual([
        ["thr_a", "leaving"],
      ]);
    },
  );

  it("makes a card that went off screen load again before it is drawn", () => {
    const twoChats: ChatNoticeContext = {
      live: new Map([
        ["thr_a", "needs-you"],
        ["thr_b", "needs-you"],
      ]),
      openThreadId: null,
      mode: "overlay",
    };

    const first = run([
      [{ type: "sync", context: twoChats }, 0],
      [receive, 0],
      [
        {
          type: "receive",
          notice: { id: "n2", threadId: "thr_b", title: "B", body: "Approve" },
        },
        0,
      ],
      [draw("n1"), 10],
    ]);

    expect(drawn(first)).toEqual([["thr_a", true]]);

    const second = run([[{ type: "cycle" }, 20]], first);

    expect(drawn(second)).toEqual([["thr_b", false]]);
    expect(
      drawn(
        run(
          [
            [draw("n2"), 30],
            [{ type: "cycle" }, 40],
          ],
          second,
        ),
      ),
    ).toEqual([["thr_a", false]]);
  });

  it("keeps a drawn card drawn when a newer notice for its chat arrives", () => {
    const visible = run([
      [{ type: "sync", context: context("needs-you") }, 0],
      [receive, 0],
      [draw("n1"), 10],
      [
        {
          type: "receive",
          notice: { id: "n2", threadId: "thr_a", title: "A", body: "Answer" },
        },
        20,
      ],
    ]);

    expect(drawn(visible)).toEqual([["thr_a", true]]);
    expect(shownChatNotices(visible)[0]?.notice.id).toBe("n2");
  });

  it("ignores late results from a replaced notice while its replacement is sending", () => {
    const sending = run([
      [{ type: "sync", context: context("needs-you") }, 0],
      [receive, 0],
      [draw("n1"), 10],
      [{ type: "send", noticeId: "n1" }, 20],
      [
        {
          type: "receive",
          notice: { id: "n2", threadId: "thr_a", title: "A", body: "Answer" },
        },
        30,
      ],
      [{ type: "send", noticeId: "n2" }, 40],
    ]);

    const result = run(
      [
        [{ type: "sent", noticeId: "n1", detail: "Done" }, 50],
        [{ type: "fail", noticeId: "n1", error: "Failed" }, 60],
      ],
      sending,
    );

    expect(shown(result)).toEqual([["thr_a", "sending"]]);
    expect(shownChatNotices(result)[0]?.notice.id).toBe("n2");
  });

  it("stacks quick answers when any label or total label length exceeds compact chip limits", () => {
    const option = (
      label: string,
      recommended = false,
    ): NativeQuestionOption => ({
      value: label.toLowerCase().replace(/\s+/g, "-"),
      label,
      description: null,
      preview: null,
      recommended,
    });

    expect(
      stackQuickAnswers([option("SQLite", true), option("Keep Postgres")]),
    ).toBe(false);
    expect(stackQuickAnswers([option("Yes"), option("No")])).toBe(false);
    expect(
      stackQuickAnswers([option("Patch"), option("Minor"), option("Major")]),
    ).toBe(false);

    expect(
      stackQuickAnswers([
        option("Yes"),
        option("Keep Debian 13 & Play Store as standard"),
      ]),
    ).toBe(true);

    expect(
      stackQuickAnswers([
        option("Option Alpha One"),
        option("Option Beta Two"),
        option("Option Gamma Three"),
      ]),
    ).toBe(true);

    expect(
      stackQuickAnswers(["A", "B", "C", "D"].map((label) => option(label))),
    ).toBe(false);

    const repeated = (length: number, recommended = false) =>
      option("a".repeat(length), recommended);

    expect(stackQuickAnswers([repeated(20), repeated(1)])).toBe(false);
    expect(stackQuickAnswers([repeated(21), repeated(1)])).toBe(true);
    expect(stackQuickAnswers([repeated(18, true), repeated(1)])).toBe(false);
    expect(stackQuickAnswers([repeated(19, true), repeated(1)])).toBe(true);
    expect(stackQuickAnswers([repeated(16, true), repeated(18)])).toBe(false);
    expect(stackQuickAnswers([repeated(16, true), repeated(19)])).toBe(true);
  });
});
