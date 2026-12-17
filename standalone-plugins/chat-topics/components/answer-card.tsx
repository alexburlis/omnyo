import { useState } from "react";
import { experimental_Icon as Icon } from "@omnyo/plugin-sdk/app";
import { ANSWER_TEXT_MAX, answerText, type AnswerModel } from "../lib/questions.ts";
import type { AnswerFlight } from "../lib/ui-machines.ts";

interface AnswerCardProps {
  model: AnswerModel;
  flight: AnswerFlight | null;
  keys: boolean;
  onAnswer: (value: string | null, text: string) => void;
  onOpen: () => void;
}

const drafts = new Map<string, string>();

export function AnswerSent() {
  return (
    <p className="ctf-answer-note" role="status" data-answer-sent="">
      <Icon name="Check" aria-hidden className="ctf-answer-note-icon" />
      Answer sent. The chat is picking it up.
    </p>
  );
}

export function AnswerCard({ model, flight, keys, onAnswer, onOpen }: AnswerCardProps) {
  const questionId = model.kind === "quick" ? model.question.id : null;
  const [text, setText] = useState(() => drafts.get(questionId ?? "") ?? "");
  const sending = flight?.kind === "sending";

  if (model.kind === "open")
    return (
      <div className="ctf-card-body ctf-answer" data-answer-card="open">
        <p className="ctf-answer-prompt">{model.prompt}</p>
        <div className="ctf-answer-options">
          <button type="button" className="ctf-button" data-primary="" onClick={onOpen}>
            {model.count > 1 ? `Answer ${model.count} questions` : "Choose in the chat"}
          </button>
        </div>
      </div>
    );

  const typed = answerText(text) !== null;

  const send = (value: string | null) => {
    drafts.delete(model.question.id);
    onAnswer(value, text);
  };

  return (
    <div
      className="ctf-card-body ctf-answer"
      data-answer-card="quick"
      aria-busy={sending || undefined}
    >
      <p className="ctf-answer-prompt">{model.prompt}</p>
      {model.options.length === 0 ? null : (
        <div className="ctf-answer-options" role="group" aria-label="Answers">
          {model.options.map((option) => (
            <button
              key={option.value}
              type="button"
              className="ctf-choice ctf-answer-option"
              data-answer-option={option.value}
              data-recommended={option.recommended ? "" : undefined}
              aria-keyshortcuts={keys ? String(option.digit) : undefined}
              title={option.description ?? option.label}
              disabled={sending}
              onClick={() => send(option.value)}
            >
              {keys ? <kbd>{option.digit}</kbd> : null}
              <span className="ctf-answer-option-label">{option.label}</span>
            </button>
          ))}
        </div>
      )}
      {model.freeText ? (
        <form
          className="ctf-answer-reply"
          onSubmit={(event) => {
            event.preventDefault();

            if (typed && !sending) send(null);
          }}
        >
          <input
            type="text"
            className="ctf-input"
            aria-label="Type an answer"
            placeholder={model.options.length === 0 ? "Type your answer…" : "Or type an answer…"}
            value={text}
            maxLength={ANSWER_TEXT_MAX}
            disabled={sending}
            enterKeyHint="send"
            onChange={(event) => {
              setText(event.target.value);
              drafts.set(model.question.id, event.target.value);
            }}
          />
          <button
            type="submit"
            className="ctf-answer-send"
            aria-label="Send answer"
            title="Send answer"
            disabled={!typed || sending}
          >
            <Icon name="ArrowUp" aria-hidden className="size-3.5" />
          </button>
        </form>
      ) : null}
      {flight?.kind === "failed" ? (
        <p className="ctf-answer-note" role="alert" data-tone="error">
          {flight.message}
        </p>
      ) : null}
    </div>
  );
}
