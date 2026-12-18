import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ANSWER_TEXT_MAX,
  answerModel,
  answerText,
  attentionSignature,
  openQuestions,
  resolveAnswer,
  skipCommands,
  type AnswerModel,
  type ThreadQuestion,
} from "../lib/questions.ts";

type Asked = ThreadQuestion["question"];

function ask(
  id: string,
  threadId: string,
  change: Partial<Asked> = {},
  createdAt = 1,
): ThreadQuestion {
  return {
    id,
    threadId,
    revision: 3,
    question: {
      key: null,
      prompt: `Prompt ${id}`,
      context: null,
      shortLabel: "Question",
      mode: "required",
      multiSelect: false,
      allowFreeText: true,
      additiveNotes: true,
      options: [],
      delegable: false,
      ...change,
    },
    state: "open",
    answer: null,
    queuedMessageId: null,
    answeredBy: null,
    createdAt,
    updatedAt: createdAt,
  };
}

const OPTIONS: Asked["options"] = [
  { value: "a", label: "Alpha", description: "First", preview: null, recommended: true },
  { value: "b", label: "Beta", description: null, preview: null, recommended: false },
];

function quick(question: ThreadQuestion): Extract<AnswerModel, { kind: "quick" }> {
  const model = answerModel({ questionIds: [question.id] }, question.threadId, [question]);

  assert.equal(model?.kind, "quick");

  if (model?.kind !== "quick") throw new Error("Expected a quick answer model");

  return model;
}

describe("answer cards", () => {
  it("changes the attention signature only when a chat's question counts change", () => {
    const quiet = { id: "t1", experimental_attention: { requiredCount: 0, optionalCount: 0 } };
    const asking = { id: "t2", experimental_attention: { requiredCount: 1, optionalCount: 0 } };

    assert.equal(attentionSignature([quiet, { id: "t3" }]), "");
    assert.equal(attentionSignature([asking, quiet]), "t2:1:0");
    assert.equal(
      attentionSignature([
        asking,
        { id: "t0", experimental_attention: { requiredCount: 0, optionalCount: 2 } },
      ]),
      "t0:0:2,t2:1:0",
    );
  });

  it("prefers the questions a card names and falls back to the chat's open ones", () => {
    const first = ask("q1", "t1", {}, 2);
    const second = ask("q2", "t1", {}, 1);
    const other = ask("q3", "t2");
    const closed: ThreadQuestion = { ...ask("q4", "t1"), state: "answered" };
    const all = [first, second, other, closed];

    assert.deepEqual(
      openQuestions({ questionIds: ["q3"] }, "t1", all).map((question) => question.id),
      ["q3"],
    );
    assert.deepEqual(
      openQuestions({ questionIds: ["q4"] }, "t1", all).map((question) => question.id),
      ["q2", "q1"],
    );
    assert.deepEqual(openQuestions({ questionIds: [] }, "t9", all), []);
  });

  it("answers one single-choice question in the list and sends the rest to the chat", () => {
    const one = ask("q1", "t1", { options: OPTIONS });
    const model = quick(one);

    assert.deepEqual(
      model.options.map((option) => [option.digit, option.value, option.recommended]),
      [
        [1, "a", true],
        [2, "b", false],
      ],
    );
    assert.equal(answerModel({ questionIds: [] }, "t9", [one]), null);
    const two = ask("q2", "t1");
    assert.deepEqual(answerModel({ questionIds: [] }, "t1", [one, two]), {
      kind: "open",
      prompt: "Prompt q1",
      questions: [one, two],
    });
    const multi = ask("q5", "t1", { multiSelect: true, options: OPTIONS });
    assert.deepEqual(answerModel({ questionIds: ["q5"] }, "t1", [multi]), {
      kind: "open",
      prompt: "Prompt q5",
      questions: [multi],
    });
  });

  it("skips every open question in the chat that asked it, without an answer", () => {
    const skipped = (id: string) => ({ id, revision: 3, answer: null });
    assert.deepEqual(skipCommands(quick(ask("q1", "t1", { options: OPTIONS }))), [
      { threadId: "t1", answers: [skipped("q1")] },
    ]);
    const questions = [ask("q1", "t1"), ask("q2", "t2"), ask("q3", "t1")];
    assert.deepEqual(skipCommands({ kind: "open", prompt: "", questions }), [
      { threadId: "t1", answers: [skipped("q1"), skipped("q3")] },
      { threadId: "t2", answers: [skipped("q2")] },
    ]);
  });

  it("trims and caps reply text", () => {
    assert.equal(answerText("   "), null);
    assert.equal(answerText("  yes  "), "yes");
    assert.equal(answerText("x".repeat(ANSWER_TEXT_MAX + 10))?.length, ANSWER_TEXT_MAX);
  });

  it("resolves an option, an option with a note, and a text-only reply", () => {
    const model = quick(ask("q1", "t1", { options: OPTIONS }));

    assert.deepEqual(resolveAnswer(model, "a", ""), {
      id: "q1",
      revision: 3,
      answer: { selected: ["a"] },
    });
    assert.deepEqual(resolveAnswer(model, "b", " ship it "), {
      id: "q1",
      revision: 3,
      answer: { selected: ["b"], freeText: "ship it" },
    });
    assert.deepEqual(resolveAnswer(model, null, "neither"), {
      id: "q1",
      revision: 3,
      answer: { selected: [], freeText: "neither" },
    });
    assert.equal(resolveAnswer(model, null, "  "), null);
    assert.equal(resolveAnswer(model, "missing", "note"), null);
  });

  it("honours questions that refuse notes or free text", () => {
    const noNotes = quick(ask("q1", "t1", { options: OPTIONS, additiveNotes: false }));
    const choicesOnly = quick(ask("q2", "t1", { options: OPTIONS, allowFreeText: false }));

    assert.deepEqual(resolveAnswer(noNotes, "a", "ignored")?.answer, { selected: ["a"] });
    assert.deepEqual(resolveAnswer(noNotes, null, "typed")?.answer, {
      selected: [],
      freeText: "typed",
    });
    assert.deepEqual(resolveAnswer(choicesOnly, "a", "ignored")?.answer, { selected: ["a"] });
    assert.equal(resolveAnswer(choicesOnly, null, "typed"), null);
  });
});
