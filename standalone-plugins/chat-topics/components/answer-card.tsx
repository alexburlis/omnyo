import { useState } from "react";
import { experimental_Icon as Icon, experimental_useQuestionFormHost } from "@omnyo/plugin-sdk/app";
import { ANSWER_TEXT_MAX, answerText, type AnswerModel } from "../lib/questions.ts";
import type { AnswerFlight, AnswerOutcome } from "../lib/ui-machines.ts";

interface AnswerCardProps {
  model: AnswerModel;
  flight: AnswerFlight | null;
  keys: boolean;
  onAnswer: (value: string | null, text: string) => void;
  onSkip: () => void;
  onOpen: () => void;
}

const MAX_ANSWER_DRAFTS = 32;

const drafts = new Map<string, string>();

function setDraft(questionId: string, value: string): void {
  if (value === "") {
    drafts.delete(questionId);

    return;
  }

  drafts.delete(questionId);
  drafts.set(questionId, value);

  while (drafts.size > MAX_ANSWER_DRAFTS) {
    const oldest = drafts.keys().next().value;

    if (oldest === undefined) break;
    drafts.delete(oldest);
  }
}

export function AnswerSent({ outcome }: { outcome: AnswerOutcome }) {
  return (
    <p className="ctf-answer-note" role="status" data-answer-sent="">
      <Icon name="Check" aria-hidden className="ctf-answer-note-icon" />
      {outcome === "skipped" ? "Skipped." : "Answer sent. The chat is picking it up."}
    </p>
  );
}

interface AnswerHeadProps {
  prompt: string;
  count: number;
  sending: boolean;
  onSkip: () => void;
}

function AnswerHead({ prompt, count, sending, onSkip }: AnswerHeadProps) {
  const label = count > 1 ? `Skip all ${count} questions` : "Skip question";

  return (
    <div className="ctf-answer-head">
      <p className="ctf-answer-prompt">{prompt}</p>
      <button
        type="button"
        className="ctf-answer-skip"
        aria-label={label}
        title={label}
        disabled={sending}
        onClick={onSkip}
      >
        <Icon name="X" aria-hidden className="size-3.5" />
      </button>
    </div>
  );
}

function AnswerError({ flight }: { flight: AnswerFlight | null }) {
  if (flight?.kind !== "failed") return null;

  return (
    <p className="ctf-answer-note" role="alert" data-tone="error">
      {flight.message}
    </p>
  );
}

export function AnswerCard({ model, flight, keys, onAnswer, onSkip, onOpen }: AnswerCardProps) {
  const questionId = model.kind === "quick" ? model.question.id : null;
  const [text, setText] = useState(() => drafts.get(questionId ?? "") ?? "");
  const { AnswerEditor } = experimental_useQuestionFormHost();
  const [editing, setEditing] = useState(false);
  const sending = flight?.kind === "sending";
  const blocked = sending || editing || text.length > ANSWER_TEXT_MAX;

  const skip = () => {
    if (questionId !== null) drafts.delete(questionId);
    onSkip();
  };

  if (model.kind === "open")
    return (
      <div
        className="ctf-card-body ctf-answer"
        data-answer-card="open"
        aria-busy={sending || undefined}
      >
        <AnswerHead
          prompt={model.prompt}
          count={model.questions.length}
          sending={sending}
          onSkip={skip}
        />
        <div className="ctf-answer-options">
          <button
            type="button"
            className="ctf-button"
            data-primary=""
            data-sidebar-thread-tap=""
            onClick={onOpen}
          >
            {model.questions.length > 1
              ? `Answer ${model.questions.length} questions`
              : "Choose in the chat"}
          </button>
        </div>
        <AnswerError flight={flight} />
      </div>
    );

  const typed = answerText(text) !== null;

  const send = (value: string | null) => {
    if (blocked) return;
    drafts.delete(model.question.id);
    onAnswer(value, text);
  };

  return (
    <div
      className="ctf-card-body ctf-answer"
      data-answer-card="quick"
      aria-busy={sending || undefined}
    >
      <AnswerHead prompt={model.prompt} count={1} sending={sending || editing} onSkip={skip} />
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
              disabled={blocked}
              onClick={() => send(option.value)}
            >
              {keys ? <kbd>{option.digit}</kbd> : null}
              <span className="ctf-answer-option-label">{option.label}</span>
            </button>
          ))}
        </div>
      )}
      {model.freeText ? (
        <div className="ctf-answer-reply">
          {AnswerEditor ? (
            <div className="min-w-0 flex-1">
              <AnswerEditor
                threadId={model.threadId}
                label="Type an answer"
                placeholder={
                  model.options.length === 0 ? "Type your answer…" : "Or type an answer…"
                }
                value={text}
                onChange={(next) => {
                  setText(next);
                  setDraft(model.question.id, next);
                }}
                disabled={sending}
                onBusyChange={setEditing}
                onSubmit={() => {
                  if (typed) send(null);
                }}
              />
              {text.length > ANSWER_TEXT_MAX && (
                <p role="alert">Limit your answer to {ANSWER_TEXT_MAX} characters.</p>
              )}
            </div>
          ) : (
            <input
              type="text"
              className="ctf-input"
              aria-label="Type an answer"
              placeholder={model.options.length === 0 ? "Type your answer…" : "Or type an answer…"}
              value={text}
              maxLength={ANSWER_TEXT_MAX}
              disabled={sending}
              enterKeyHint="send"
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing && typed) send(null);
              }}
              onChange={(event) => {
                setText(event.target.value);
                setDraft(model.question.id, event.target.value);
              }}
            />
          )}
          <button
            type="button"
            onClick={() => send(null)}
            className="ctf-answer-send"
            aria-label="Send answer"
            title="Send answer"
            disabled={!typed || blocked}
          >
            <Icon name="ArrowUp" aria-hidden className="size-3.5" />
          </button>
        </div>
      ) : null}
      <AnswerError flight={flight} />
    </div>
  );
}
