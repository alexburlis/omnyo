import { Markdown, experimental_useQuestionFormHost } from "@omnyo/plugin-sdk/app";
import { Icon } from "@omnyo/shared-ui/icon";
import { chooseOption, type Draft } from "../lib/decision-inbox.ts";
import { ANSWER_TEXT_MAX, type ThreadQuestion } from "../lib/questions.ts";

export function ProposalChecks({ checks }: { checks: readonly string[] }) {
  if (!checks.length) return null;

  return (
    <div className="ct-proposal-checks">
      {checks.map((check) => (
        <pre key={check}>{check}</pre>
      ))}
    </div>
  );
}

export function ProposalActions({
  disabled,
  onDecide,
}: {
  disabled: boolean;
  onDecide: (choice: "approve" | "deny") => void;
}) {
  return (
    <>
      {(["deny", "approve"] as const).map((choice) => (
        <button
          type="button"
          key={choice}
          className={choice === "approve" ? "ct-decision-primary" : undefined}
          disabled={disabled}
          onKeyDown={(event) => {
            if (event.repeat && (event.key === "Enter" || event.key === " "))
              event.preventDefault();
          }}
          onClick={(event) => {
            event.stopPropagation();

            if (event.detail <= 1) onDecide(choice);
          }}
        >
          {choice === "approve" ? "Approve" : "Deny"}
        </button>
      ))}
    </>
  );
}

interface DecisionFieldProps {
  item: ThreadQuestion;
  draft: Draft;
  showShortcuts?: boolean;
  onChange: (draft: Draft) => void;
  onBusyChange: (busy: boolean) => void;
  busy: boolean;
  onSubmit: () => void;
}

export function DecisionField({
  item,
  draft,
  showShortcuts = false,
  onChange,
  onBusyChange,
  busy,
  onSubmit,
}: DecisionFieldProps) {
  const { AnswerEditor } = experimental_useQuestionFormHost();
  const { question } = item;
  const { options, allowFreeText, additiveNotes, multiSelect } = question;
  const hasSelection = draft.selected.length > 0;
  const canWrite = allowFreeText && (!hasSelection || additiveNotes);
  const inputLabel = hasSelection ? "Note" : options.length ? "Your own answer" : "Your answer";

  return (
    <section className="ct-decision-field">
      {question.mode === "optional" && <small>Optional</small>}
      <h2>{question.prompt}</h2>
      {question.context && (
        <div className="ct-decision-context">
          <Markdown content={question.context} />
        </div>
      )}
      {multiSelect && <small>Choose all that apply</small>}
      {options.length > 0 && (
        <div className="ct-decision-choices">
          {options.map((option, optionIndex) => {
            const chosen = draft.selected.includes(option.value);

            return (
              <div key={option.value} className="ct-decision-option">
                {option.preview && <Markdown content={option.preview} />}
                <button
                  type="button"
                  disabled={busy}
                  aria-pressed={chosen}
                  onClick={() => onChange(chooseOption(item, draft, option.value))}
                >
                  <span>
                    {option.label}
                    {option.recommended && <small>Recommended</small>}
                  </span>
                  <span className="ct-decision-option-tail">
                    {chosen && <Icon name="Check" aria-hidden />}
                    {showShortcuts && !multiSelect && optionIndex < 9 && (
                      <kbd className="ct-decision-kbd">{optionIndex + 1}</kbd>
                    )}
                  </span>
                </button>
                {option.description && <small>{option.description}</small>}
              </div>
            );
          })}
        </div>
      )}
      {canWrite &&
        (AnswerEditor ? (
          <>
            <AnswerEditor
              threadId={item.threadId}
              label={inputLabel}
              placeholder={inputLabel}
              value={draft.text}
              disabled={false}
              onChange={(text) => onChange({ ...draft, text })}
              onSubmit={onSubmit}
              onBusyChange={onBusyChange}
            />
            {draft.text.length > ANSWER_TEXT_MAX && (
              <p role="alert">Limit your answer to {ANSWER_TEXT_MAX} characters.</p>
            )}
          </>
        ) : (
          <textarea
            value={draft.text}
            aria-label={inputLabel}
            placeholder={inputLabel}
            maxLength={ANSWER_TEXT_MAX}
            rows={options.length ? 2 : 4}
            onChange={(event) => onChange({ ...draft, text: event.currentTarget.value })}
          />
        ))}
    </section>
  );
}
