import type {
  Question,
  QuestionOption,
  QuestionAnswer,
} from "./question-form-state";
import {
  useQuestionFormHost,
  type QuestionShortcut,
} from "./question-form-host";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { Button } from "./button";
import { Icon } from "./icon";
import { Kbd } from "./kbd";
import { COARSE_POINTER_TEXT_BASE_CLASS } from "./coarse-pointer-sizing";
import { VoiceInputTextarea } from "./voice-input-textarea";
import { cn } from "../../lib/utils";
import { CONTROL_HOVER_TRANSITION } from "./motion";
import {
  FIELD_FOCUS_RING_CLASS,
  FOCUS_RING_CLASS,
  INSET_FOCUS_RING_CLASS,
} from "./focus-ring";
import {
  answerStateFor,
  buildQuestionAnswers,
  isQuestionAnswered,
  resolveQuestionShortcutChoice,
  type QuestionAnswerState,
} from "./question-form-state";
import { useQuestionFormDraft } from "./question-form-draft";

/** `compact` is the inline card and the drawer; `comfortable` is the Decision view. */
export type QuestionFormSize = "compact" | "comfortable";

export interface QuestionFormControllerOptions {
  saveNoteImage?: (file: File) => Promise<string>;
  draftKey?: string;
  /** All questions sharing this draft when displaying only a subset. */
  draftQuestions?: readonly Question[];
  /** Minimize locally without settling the form or clearing its draft. */
  onLater?: () => void;
  questions: readonly Question[];
  disabled: boolean;
  cancelDisabled: boolean;
  onSelectionChange?: () => void;
  onSubmit: (answers: Record<string, QuestionAnswer>) => void | Promise<void>;
  onCancel?: () => void | Promise<void>;
}

export interface QuestionFormController {
  questions: readonly Question[];
  currentIndex: number;
  currentQuestion: Question;
  currentState: QuestionAnswerState;
  /** The answer state of every question, in `questions` order. */
  answerStates: readonly QuestionAnswerState[];
  answered: readonly boolean[];
  answerCount: number;
  canSubmit: boolean;
  isFirst: boolean;
  isLast: boolean;
  /** Input is disabled, or the form already settled. */
  disabled: boolean;
  cancelDisabled: boolean;
  voiceBusy: boolean;
  /** "Submit answer" or "Submit N answers". */
  submitLabel: string;
  formRef: RefObject<HTMLDivElement | null>;
  goToQuestion(index: number): void;
  toggleOption(value: string, advance?: boolean): void;
  setNote(text: string): void;
  savingImage: boolean;
  attachNoteImages?: (files: File[]) => Promise<void>;
  focusNote(): void;
  setVoiceBusy(active: boolean): void;
  /** Next, or Submit on the last question. */
  advance(): void;
  cancel(): Promise<void>;
  onFormKeyDown(event: KeyboardEvent<HTMLElement>): void;
}

const ADVANCE_DELAY_MS = 180;

const PREVIEW_MAX_HEIGHT = 220;

const NOTE_HEIGHTS: Readonly<
  Record<QuestionFormSize, { rest: number; grown: number; max: number }>
> = {
  compact: { rest: 36, grown: 72, max: 158 },
  comfortable: { rest: 38, grown: 76, max: 180 },
};

const NOTE_PLACEHOLDER = "Add a note or your own answer…";

const ANSWER_PLACEHOLDER = "Your answer…";

const OWN_ANSWER_PLACEHOLDER = "Or type your own answer…";

const RADIO_ARROW_DIRECTION: Readonly<Record<string, number>> = {
  ArrowRight: 1,
  ArrowDown: 1,
  ArrowLeft: -1,
  ArrowUp: -1,
};

/** Note fields register here, keyed by their controller's stable `formRef`, so `focusNote` reaches them wherever they render. */
const noteFields = new WeakMap<object, { focus(): void }>();

/** A note is additive when it never replaces the chosen options. */
function hasAdditiveNote(question: Question): boolean {
  return Boolean(question.additiveNotes) || question.multiSelect;
}

function showsNoteField(question: Question): boolean {
  return question.allowFreeText || question.options.length === 0;
}

export function hasOptionPreviews(question: Question): boolean {
  return question.options.some((option) => Boolean(option.preview));
}

function answerSummary(question: Question, state: QuestionAnswerState) {
  const selected = question.options.filter((option) =>
    state.selected.includes(option.value),
  );

  return selected.length > 1
    ? `${selected.length} selected`
    : (selected[0]?.label ?? state.otherText.trim());
}

function useAutoGrow(
  ref: RefObject<HTMLTextAreaElement | null>,
  { minHeight, maxHeight }: { minHeight: number; maxHeight: number },
) {
  return useCallback(() => {
    const element = ref.current;

    if (!element) return;
    const parent = element.parentElement;
    const parentMinHeight = parent?.style.minHeight ?? "";

    if (parent) parent.style.minHeight = `${parent.offsetHeight}px`;
    element.style.height = "auto";
    element.style.height = `${Math.min(
      Math.max(element.scrollHeight, minHeight),
      maxHeight,
    )}px`;

    if (parent) parent.style.minHeight = parentMinHeight;
  }, [maxHeight, minHeight, ref]);
}

export function useQuestionFormController({
  draftKey,
  draftQuestions,
  onLater,
  saveNoteImage: suppliedSaveImage,
  questions,
  disabled: inputDisabled,
  cancelDisabled: inputCancelDisabled,
  onSelectionChange,
  onSubmit,
  onCancel,
}: QuestionFormControllerOptions): QuestionFormController | null {
  const {
    formState,
    setFormState,
    currentIndex,
    setCurrentIndex,
    clearDraft,
    savingImage,
    setSavingImage,
  } = useQuestionFormDraft(draftKey, questions, draftQuestions);

  const [settledAction, setSettledAction] = useState<
    "submit" | "cancel" | null
  >(null);

  const disabled = inputDisabled || savingImage || settledAction !== null;

  const cancelDisabled =
    inputCancelDisabled ||
    (!onCancel && !onLater) ||
    savingImage ||
    settledAction !== null;

  const [voiceBusy, setVoiceBusy] = useState(false);
  const formRef = useRef<HTMLDivElement>(null);
  const advanceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { registerChoiceHandler, note } = useQuestionFormHost();
  const saveNoteImage = suppliedSaveImage ?? note?.saveImage;
  const totalQuestions = questions.length;
  const currentQuestion = questions[currentIndex] ?? null;
  const isFirst = currentIndex === 0;
  const isLast = currentIndex === totalQuestions - 1;

  const answerStates = useMemo(
    () => questions.map((question) => answerStateFor(formState, question)),
    [formState, questions],
  );

  const answered = useMemo(
    () =>
      questions.map((question, index) =>
        isQuestionAnswered(question, answerStates[index]!),
      ),
    [answerStates, questions],
  );

  const answerCount = answered.filter(Boolean).length;

  const canSubmit =
    answerCount > 0 &&
    questions.every((question, index) => question.optional || answered[index]);

  const submitLabel =
    totalQuestions === 1
      ? "Submit answer"
      : `Submit ${answerCount} ${answerCount === 1 ? "answer" : "answers"}`;

  const cancelAdvance = useCallback(() => {
    if (advanceTimer.current === null) return;
    clearTimeout(advanceTimer.current);
    advanceTimer.current = null;
  }, []);

  useEffect(
    () => cancelAdvance,
    [cancelAdvance, currentQuestion?.id, disabled, voiceBusy],
  );

  const goToQuestion = useCallback(
    (index: number) => {
      cancelAdvance();

      if (index !== currentIndex) onSelectionChange?.();
      setCurrentIndex(index);
      formRef.current?.focus({ preventScroll: true });
    },
    [cancelAdvance, currentIndex, onSelectionChange, setCurrentIndex],
  );

  const updateQuestionState = useCallback(
    (
      question: Question,
      update: (state: QuestionAnswerState) => QuestionAnswerState,
    ): void => {
      setFormState((current) => ({
        ...current,
        [question.id]: update(answerStateFor(current, question)),
      }));
    },
    [setFormState],
  );

  const handleToggleOption = useCallback(
    (question: Question, optionValue: string, advance = true): void => {
      const state = answerStateFor(formState, question);

      if (!question.multiSelect && state.selected.includes(optionValue)) return;
      onSelectionChange?.();
      cancelAdvance();
      updateQuestionState(question, (state) => {
        if (question.multiSelect) {
          const selected = state.selected.includes(optionValue)
            ? state.selected.filter((value) => value !== optionValue)
            : [...state.selected, optionValue];

          return { ...state, selected };
        }

        return {
          ...state,
          selected: [optionValue],
          otherSelected: question.additiveNotes ? state.otherSelected : false,
          otherText: question.additiveNotes ? state.otherText : "",
        };
      });

      if (
        !advance ||
        question.multiSelect ||
        voiceBusy ||
        (question.additiveNotes && state.otherSelected)
      )
        return;

      const next = answered.findIndex(
        (hasAnswer, index) => index > currentIndex && !hasAnswer,
      );

      const earlierRequired = questions.findIndex(
        (entry, index) =>
          index < currentIndex && !entry.optional && !answered[index],
      );

      const destination = next >= 0 ? next : earlierRequired;

      if (destination < 0) return;

      advanceTimer.current = setTimeout(() => {
        if (
          !formRef.current?.contains(document.activeElement) &&
          document.activeElement !== document.body
        )
          return;
        goToQuestion(destination);
      }, ADVANCE_DELAY_MS);
    },
    [
      answered,
      cancelAdvance,
      currentIndex,
      formState,
      goToQuestion,
      onSelectionChange,
      questions,
      updateQuestionState,
      voiceBusy,
    ],
  );

  const handleSetNote = useCallback(
    (
      question: Question,
      value: string | ((previous: string) => string),
    ): void => {
      cancelAdvance();
      updateQuestionState(question, (state) => {
        const text = typeof value === "string" ? value : value(state.otherText);

        if (question.options.length === 0)
          return { ...state, otherText: text, otherSelected: true };

        const hasText = text.trim() !== "";

        if (hasAdditiveNote(question) || !hasText)
          return { ...state, otherText: text, otherSelected: hasText };

        return { selected: [], otherSelected: true, otherText: text };
      });
    },
    [cancelAdvance, updateQuestionState],
  );

  const focusNote = useCallback(() => {
    cancelAdvance();
    noteFields.get(formRef)?.focus();
  }, [cancelAdvance]);

  const submitAnswer = async (): Promise<void> => {
    if (disabled || voiceBusy || !canSubmit) return;

    try {
      await onSubmit(buildQuestionAnswers(questions, formState));
      setSettledAction("submit");
      clearDraft();
    } catch {}
  };

  const advance = (): void => {
    if (disabled || voiceBusy) return;
    cancelAdvance();

    if (isLast) {
      void submitAnswer();

      return;
    }

    goToQuestion(currentIndex + 1);
  };

  const cancel = async (): Promise<void> => {
    if (cancelDisabled) return;
    cancelAdvance();

    if (onLater) return onLater();

    if (!onCancel) return;

    try {
      await onCancel();
      setSettledAction("cancel");
      clearDraft();
    } catch {}
  };

  useEffect(() => {
    if (disabled || voiceBusy || currentQuestion === null) return;

    return registerChoiceHandler((index) => {
      if (formRef.current?.closest("[inert]")) return false;

      const choice = resolveQuestionShortcutChoice(currentQuestion, index);

      if (!choice) return false;

      if (choice.kind === "option") {
        handleToggleOption(currentQuestion, choice.value);
        formRef.current?.focus({ preventScroll: true });
      } else focusNote();

      return true;
    });
  }, [
    disabled,
    voiceBusy,
    currentQuestion,
    registerChoiceHandler,
    handleToggleOption,
    focusNote,
  ]);

  if (!currentQuestion) return null;

  return {
    questions,
    currentIndex,
    currentQuestion,
    currentState: answerStates[currentIndex]!,
    answerStates,
    answered,
    answerCount,
    canSubmit,
    isFirst,
    isLast,
    disabled,
    cancelDisabled,
    voiceBusy,
    submitLabel,
    formRef,
    goToQuestion,
    toggleOption: (value, advanceAfter) =>
      handleToggleOption(currentQuestion, value, advanceAfter),
    setNote: (text) => handleSetNote(currentQuestion, text),
    savingImage,
    attachNoteImages:
      saveNoteImage &&
      (async (files) => {
        cancelAdvance();
        setSavingImage(true);

        try {
          for (const file of files) {
            const reference = await saveNoteImage(file);
            handleSetNote(currentQuestion, (previous) =>
              previous ? `${previous}\n${reference}` : reference,
            );
          }
        } finally {
          setSavingImage(false);
        }
      }),
    focusNote,
    setVoiceBusy,
    advance,
    cancel,
    onFormKeyDown: (event) => {
      if (
        (event.target !== event.currentTarget &&
          !(
            isLast &&
            event.target instanceof HTMLElement &&
            event.target.matches('[data-question-option][aria-checked="true"]')
          )) ||
        event.defaultPrevented ||
        event.nativeEvent.isComposing ||
        event.key !== "Enter" ||
        event.shiftKey ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        disabled
      )
        return;
      event.preventDefault();
      advance();
    },
  };
}

export function QuestionFormFrame({
  controller,
  className,
  children,
}: {
  controller: QuestionFormController;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      ref={controller.formRef}
      tabIndex={-1}
      aria-label={controller.currentQuestion.prompt}
      onKeyDown={controller.onFormKeyDown}
      data-question-form=""
      className={cn(
        "flex min-h-0 flex-col rounded-md text-xs text-muted-foreground",
        INSET_FOCUS_RING_CLASS,
        className,
      )}
    >
      {children}
    </div>
  );
}

function RecommendedPill() {
  return (
    <span className="whitespace-nowrap rounded-full bg-timeline-accent/14 px-1.5 text-caption font-medium leading-4 text-timeline-accent">
      Recommended
    </span>
  );
}

function OptionMark({
  checked,
  multiSelect,
}: {
  checked: boolean;
  multiSelect: boolean;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "mt-0.5 flex size-4 shrink-0 items-center justify-center border-[1.5px]",
        multiSelect ? "rounded-sm" : "rounded-full",
        checked ? "border-primary text-primary" : "border-input",
      )}
    >
      {checked ? (
        multiSelect ? (
          <Icon name="Check" className="size-2.5" />
        ) : (
          <span className="size-1.5 rounded-full bg-primary" />
        )
      ) : null}
    </span>
  );
}

function stepLabels(questions: readonly Question[]): string[] {
  const totals = new Map<string, number>();
  const occurrences = new Map<string, number>();

  for (const { shortLabel } of questions) {
    totals.set(shortLabel, (totals.get(shortLabel) ?? 0) + 1);
  }

  return questions.map(({ shortLabel }) => {
    const occurrence = (occurrences.get(shortLabel) ?? 0) + 1;
    occurrences.set(shortLabel, occurrence);

    return totals.get(shortLabel) === 1
      ? shortLabel
      : `${shortLabel} ${occurrence}`;
  });
}

export function QuestionStepper({
  controller,
  variant,
}: {
  controller: QuestionFormController;
  variant: "pills" | "tabs";
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const activeRef = useRef<HTMLButtonElement>(null);
  const { questions, currentIndex, answerStates, answered } = controller;

  useLayoutEffect(() => {
    const list = listRef.current;
    const active = activeRef.current;

    if (!list || !active) return;

    const strip = list.getBoundingClientRect();
    const tab = active.getBoundingClientRect();

    if (tab.left < strip.left) list.scrollLeft += tab.left - strip.left;

    if (tab.right > strip.right) list.scrollLeft += tab.right - strip.right;
  }, [currentIndex, answerStates]);

  if (questions.length < 2) return null;

  const labels = stepLabels(questions);
  const pills = variant === "pills";

  const steps = questions.map((question, index) => {
    const label = labels[index]!;
    const summary = answerSummary(question, answerStates[index]!);
    const isAnswered = answered[index]!;
    const isActive = index === currentIndex;

    return (
      <button
        key={question.id}
        ref={isActive ? activeRef : undefined}
        type="button"
        disabled={controller.disabled || controller.voiceBusy}
        onClick={() => controller.goToQuestion(index)}
        aria-pressed={isActive}
        aria-label={isAnswered ? `${label} ${summary}` : undefined}
        className={cn(
          "flex shrink-0 items-center",
          INSET_FOCUS_RING_CLASS,
          CONTROL_HOVER_TRANSITION,
          pills
            ? cn(
                "h-[26px] gap-1.5 whitespace-nowrap rounded-full border pl-2.25 pr-2.75 text-xs",
                isActive
                  ? "border-transparent bg-muted text-foreground shadow-control"
                  : "border-(--material-line) text-muted-foreground enabled:hover:bg-state-hover",
              )
            : cn(
                "h-7 gap-1 rounded-md px-2",
                isActive
                  ? "bg-muted text-foreground"
                  : "text-muted-foreground hover:bg-state-hover",
              ),
        )}
      >
        {pills ? (
          <span
            aria-hidden="true"
            className={cn(
              "grid size-4 shrink-0 place-items-center rounded-full text-2xs font-semibold tabular-nums",
              isActive
                ? "bg-foreground text-background"
                : isAnswered
                  ? "bg-success/12 text-success-foreground"
                  : "bg-surface-recessed text-muted-foreground",
            )}
          >
            {isAnswered ? (
              <Icon name="Check" className="size-2.5" />
            ) : (
              index + 1
            )}
          </span>
        ) : isAnswered ? (
          <Icon
            name="Check"
            className="size-3 shrink-0 text-success-foreground"
            aria-hidden
          />
        ) : null}
        <span
          className={cn("truncate", pills ? "max-w-48" : "max-w-40 text-xs")}
          title={question.prompt}
        >
          {label}
        </span>
        {isAnswered ? (
          <span
            className={cn(
              "truncate text-subtle-foreground",
              pills ? "max-w-[150px]" : "max-w-24 text-xs",
            )}
            title={summary}
          >
            {pills ? `· ${summary}` : summary}
          </span>
        ) : null}
      </button>
    );
  });

  if (!pills) {
    return (
      <div
        ref={listRef}
        className="flex min-w-0 shrink-0 items-center gap-0.5 overflow-x-auto"
      >
        {steps}
      </div>
    );
  }

  return (
    <div className="flex min-w-0 items-center">
      <div
        ref={listRef}
        className="flex min-w-0 items-center gap-1 overflow-x-auto"
      >
        {steps}
      </div>
      <span className="ml-1.5 shrink-0 whitespace-nowrap text-xs tabular-nums text-subtle-foreground">
        {currentIndex + 1} of {questions.length}
      </span>
    </div>
  );
}

export function QuestionPromptText({
  question,
  size,
  showOptional = false,
  renderText,
  as: Tag = "div",
}: {
  question: Question;
  size: QuestionFormSize;
  showOptional?: boolean;
  renderText?: (text: string) => ReactNode;
  as?: "div" | "h2";
}) {
  if (!question.prompt) return null;

  return (
    <Tag
      data-question-form-prompt=""
      className={cn(
        "font-semibold text-foreground [overflow-wrap:anywhere]",
        size === "comfortable"
          ? "text-lead tracking-[-0.012em] text-pretty"
          : "text-base",
        Tag === "h2" && "text-xl tracking-tight",
      )}
    >
      {renderText ? renderText(question.prompt) : question.prompt}
      {showOptional && question.optional ? (
        <span className="ml-2 text-xs font-normal tracking-normal text-muted-foreground">
          Optional
        </span>
      ) : null}
    </Tag>
  );
}

function handleRadioArrows(
  event: KeyboardEvent<HTMLElement>,
  controller: QuestionFormController,
) {
  const question = controller.currentQuestion;

  if (question.multiSelect) return;

  const delta = RADIO_ARROW_DIRECTION[event.key];

  if (!delta) return;

  const radios = [
    ...event.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]'),
  ];

  const focusedIndex = radios.findIndex((radio) => radio === event.target);

  if (focusedIndex < 0) return;
  event.preventDefault();
  const nextIndex = (focusedIndex + delta + radios.length) % radios.length;
  radios[nextIndex]?.focus();
  const option = question.options[nextIndex];

  if (option) controller.toggleOption(option.value, false);
}

function rovingTabIndex(
  question: Question,
  state: QuestionAnswerState,
  index: number,
) {
  if (question.multiSelect) return undefined;

  const checkedIndex = question.options.findIndex((option) =>
    state.selected.includes(option.value),
  );

  return index === Math.max(0, checkedIndex) ? 0 : -1;
}

interface OptionPresentation {
  size: QuestionFormSize;
  /** Inline non-interactive content only, since labels and descriptions live inside controls. */
  renderText?: (text: string) => ReactNode;
}

function OptionLabel({
  option,
  size,
  renderText,
}: OptionPresentation & { option: QuestionOption }) {
  return (
    <span
      className={cn(
        "flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 font-medium text-foreground [overflow-wrap:anywhere]",
        size === "comfortable" ? "text-base" : "text-sm leading-5",
      )}
    >
      <span className="min-w-0">
        {renderText ? renderText(option.label) : option.label}
      </span>
      {option.recommended ? <RecommendedPill /> : null}
    </span>
  );
}

function OptionDescription({
  id,
  option,
  size,
  renderText,
  compare = false,
}: OptionPresentation & {
  id: string;
  option: QuestionOption;
  compare?: boolean;
}) {
  if (!option.description) return null;

  return (
    <span
      id={id}
      className={cn(
        "min-w-0 text-muted-foreground [overflow-wrap:anywhere]",
        compare ? "px-0.5" : "col-start-2",
        size === "comfortable" ? "text-sm leading-5" : "text-xs leading-[17px]",
        compare && size === "compact" && "line-clamp-2",
      )}
    >
      {renderText ? renderText(option.description) : option.description}
    </span>
  );
}

interface QuestionOptionCardProps extends OptionPresentation {
  option: QuestionOption;
  checked: boolean;
  disabled: boolean;
  multiSelect: boolean;
  shortcut?: QuestionShortcut;
  tabIndex?: number;
  onSelect: () => void;
}

function QuestionOptionCard({
  option,
  checked,
  disabled,
  multiSelect,
  size,
  renderText,
  shortcut,
  tabIndex,
  onSelect,
}: QuestionOptionCardProps) {
  const descriptionId = useId();

  return (
    <button
      type="button"
      role={multiSelect ? undefined : "radio"}
      aria-label={
        option.recommended ? `${option.label}, recommended` : option.label
      }
      aria-describedby={option.description ? descriptionId : undefined}
      aria-checked={multiSelect ? undefined : checked}
      aria-pressed={multiSelect ? checked : undefined}
      aria-keyshortcuts={shortcut?.ariaKeyshortcuts}
      tabIndex={tabIndex}
      disabled={disabled}
      data-question-option=""
      onClick={onSelect}
      className={cn(
        "@container grid w-full grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-2.5 gap-y-0.5 rounded-xl border py-2 pl-3 pr-2.5 text-left disabled:cursor-default",
        CONTROL_HOVER_TRANSITION,
        FOCUS_RING_CLASS,
        checked
          ? "border-surface-selected-border bg-surface-selected shadow-[inset_0_0_0_0.5px_var(--surface-selected-border)]"
          : "border-(--material-line) bg-surface-raised enabled:hover:bg-surface-recessed",
      )}
    >
      <OptionMark checked={checked} multiSelect={multiSelect} />
      <OptionLabel option={option} size={size} renderText={renderText} />
      {shortcut ? (
        <Kbd className="mt-px @max-[11rem]:hidden">{shortcut.label}</Kbd>
      ) : null}
      <OptionDescription
        id={descriptionId}
        option={option}
        size={size}
        renderText={renderText}
      />
    </button>
  );
}

export function QuestionOptionCards({
  controller,
  size,
  showShortcuts = true,
  renderText,
  renderPreview,
}: OptionPresentation & {
  controller: QuestionFormController;
  showShortcuts?: boolean;
  /** Shows the selected option's preview below its card. The Decision view leaves this out and uses `QuestionOptionCompare`. */
  renderPreview?: (preview: string) => ReactNode;
}) {
  const { shortcuts } = useQuestionFormHost();
  const question = controller.currentQuestion;
  const state = controller.currentState;

  if (question.options.length === 0) return null;

  return (
    <div
      role={question.multiSelect ? "group" : "radiogroup"}
      aria-label={question.prompt}
      onKeyDown={(event) => handleRadioArrows(event, controller)}
      className="flex flex-col gap-1.5"
    >
      {question.options.map((option, index) => {
        const checked = state.selected.includes(option.value);

        return (
          <div key={option.value} className="flex flex-col gap-1.5">
            <QuestionOptionCard
              option={option}
              checked={checked}
              disabled={controller.disabled}
              multiSelect={question.multiSelect}
              size={size}
              renderText={renderText}
              shortcut={
                showShortcuts ? shortcuts.get(String(index)) : undefined
              }
              tabIndex={rovingTabIndex(question, state, index)}
              onSelect={() => controller.toggleOption(option.value)}
            />
            {checked && option.preview && renderPreview
              ? renderPreview(option.preview)
              : null}
          </div>
        );
      })}
    </div>
  );
}

function QuestionNoteInput({
  controller,
  size,
}: {
  controller: QuestionFormController;
  size: QuestionFormSize;
}) {
  const { shortcuts, note } = useQuestionFormHost();
  const { formRef, currentQuestion: question } = controller;
  const value = controller.currentState.otherText;
  const answerField = question.options.length === 0;
  const comfortable = size === "comfortable";
  const heights = NOTE_HEIGHTS[size];
  const [focused, setFocused] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const resize = useAutoGrow(textareaRef, {
    minHeight:
      answerField || focused || value !== "" ? heights.grown : heights.rest,
    maxHeight: heights.max,
  });

  useLayoutEffect(() => {
    resize();
  }, [resize, value]);

  const registerField = useCallback(
    (element: HTMLTextAreaElement | null) => {
      const previous = textareaRef.current;
      textareaRef.current = element;

      if (element) noteFields.set(formRef, element);
      else if (previous && noteFields.get(formRef) === previous)
        noteFields.delete(formRef);
    },
    [formRef],
  );

  const picker = useRef<HTMLInputElement>(null);
  const [imageError, setImageError] = useState<string | null>(null);

  const attachImages = async (files: File[]) => {
    if (!controller.attachNoteImages || controller.disabled) return;
    setImageError(null);

    try {
      await controller.attachNoteImages(files);
    } catch (error) {
      setImageError(
        error instanceof Error ? error.message : "Couldn’t attach the image.",
      );
    }
  };

  const shortcut = answerField
    ? undefined
    : shortcuts.get(String(question.options.length));

  const hasImageAttach = controller.attachNoteImages !== undefined;

  const placeholder = answerField
    ? ANSWER_PLACEHOLDER
    : question.multiSelect || question.additiveNotes
      ? NOTE_PLACEHOLDER
      : OWN_ANSWER_PLACEHOLDER;

  const registerFocus = useCallback(
    (focus: () => void) => {
      const field = { focus };
      noteFields.set(formRef, field);

      return () => {
        if (noteFields.get(formRef) === field) noteFields.delete(formRef);
      };
    },
    [formRef],
  );

  if (note && controller.attachNoteImages) {
    return (
      <div data-question-note="" className="relative group">
        <note.Editor
          key={question.id}
          threadId={note.threadId}
          label={question.shortLabel + " answer"}
          placeholder={placeholder}
          value={value}
          onChange={controller.setNote}
          disabled={controller.disabled}
          onVoiceBusy={controller.setVoiceBusy}
          onSubmit={controller.advance}
          attachImages={controller.attachNoteImages}
          registerFocus={registerFocus}
        />
        {shortcut && value === "" && (
          <Kbd className="pointer-events-none absolute top-2 right-3 group-focus-within:hidden">
            {shortcut.label}
          </Kbd>
        )}
        {controller.savingImage && (
          <span role="status" className="text-xs text-muted-foreground">
            Adding image…
          </span>
        )}
      </div>
    );
  }

  return (
    <div data-question-note="">
      <div
        className={cn(
          "group/note relative",
          comfortable
            ? "[&_[data-voice-input-idle]>textarea]:pb-2"
            : "[&_[data-voice-input-idle]>textarea]:pb-1.75",
        )}
      >
        <VoiceInputTextarea
          ref={registerField}
          aria-label={`${question.shortLabel} answer`}
          aria-keyshortcuts={shortcut?.ariaKeyshortcuts}
          value={value}
          rows={1}
          autoComplete="off"
          disabled={controller.disabled}
          placeholder={placeholder}
          onPaste={(event) => {
            const images = Array.from(event.clipboardData.files).filter(
              (file) => file.type.startsWith("image/"),
            );

            if (!controller.attachNoteImages || images.length === 0) return;
            event.preventDefault();
            void attachImages(images);
          }}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onValueChange={controller.setNote}
          onVoiceInputActiveChange={controller.setVoiceBusy}
          onKeyDown={(event) => {
            if (
              event.nativeEvent.isComposing ||
              event.key !== "Enter" ||
              (!event.metaKey && !event.ctrlKey)
            )
              return;
            event.preventDefault();
            controller.advance();
          }}
          className={cn(
            "block w-full resize-none overflow-y-auto rounded-xl border border-(--material-line) bg-surface-recessed leading-5 text-foreground placeholder:text-muted-foreground focus-visible:bg-background disabled:cursor-default",
            FIELD_FOCUS_RING_CLASS,
            CONTROL_HOVER_TRANSITION,
            comfortable
              ? hasImageAttach
                ? "py-2 pl-3 pr-22 text-sm"
                : "py-2 pl-3 pr-16 text-sm"
              : hasImageAttach
                ? "py-1.75 pl-3 pr-21 text-sm"
                : "py-1.75 pl-3 pr-15 text-sm",
            COARSE_POINTER_TEXT_BASE_CLASS,
          )}
          style={{
            minHeight: `${heights.rest}px`,
            maxHeight: `${heights.max}px`,
          }}
        />
        {hasImageAttach ? (
          <>
            <input
              ref={picker}
              type="file"
              accept="image/*"
              multiple
              hidden
              aria-label="Choose note images"
              onChange={(event) => {
                const files = Array.from(event.currentTarget.files ?? []);
                event.currentTarget.value = "";
                void attachImages(files);
              }}
            />
            {!controller.voiceBusy ? (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                disabled={controller.disabled || controller.voiceBusy}
                onClick={() => picker.current?.click()}
                className="absolute bottom-1.5 right-1.5 text-muted-foreground hover:text-foreground note-voice-idle:right-9"
              >
                <Icon
                  name={controller.savingImage ? "Spinner" : "Paperclip"}
                  className={cn(
                    "size-3.5",
                    controller.savingImage && "animate-spin",
                  )}
                />
                <span className="sr-only">
                  {controller.savingImage ? "Adding image…" : "Add image"}
                </span>
              </Button>
            ) : null}
          </>
        ) : null}
        {shortcut && !focused && value === "" ? (
          <Kbd
            className={cn(
              "absolute top-2.25",
              hasImageAttach
                ? "right-9 note-voice-idle:right-17"
                : "right-2.5 note-voice-idle:right-10",
            )}
          >
            {shortcut.label}
          </Kbd>
        ) : null}
      </div>
      {hasImageAttach && imageError ? (
        <p role="alert" className="mt-1 text-xs text-destructive-text">
          {imageError}
        </p>
      ) : null}
    </div>
  );
}

export function QuestionNoteField({
  controller,
  size,
}: {
  controller: QuestionFormController;
  size: QuestionFormSize;
}) {
  const question = controller.currentQuestion;

  if (!showsNoteField(question)) return null;

  return (
    <QuestionNoteInput key={question.id} controller={controller} size={size} />
  );
}

export function QuestionFormActions({
  controller,
  size: _size,
  cancelLabel,
  status,
}: {
  controller: QuestionFormController;
  size: QuestionFormSize;
  cancelLabel: string;
  /** Replaces the submit hint while an answer is being sent. */
  status?: ReactNode;
}) {
  const { submitHint } = useQuestionFormHost();
  const buttonSize = "default";
  const hint = controller.isLast ? submitHint : submitHint ? "↩" : null;
  const busy = controller.disabled || controller.voiceBusy;

  return (
    <div
      data-question-form-actions=""
      className="@container flex shrink-0 flex-wrap items-center gap-2 @max-[20rem]:[&_button]:px-4 @max-[13rem]:[&_button]:px-2.5"
    >
      <Button
        type="button"
        size={buttonSize}
        variant="ghost"
        disabled={controller.cancelDisabled}
        onClick={() => void controller.cancel()}
      >
        {cancelLabel}
      </Button>
      <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-2">
        {!controller.isFirst ? (
          <Button
            type="button"
            size={buttonSize}
            variant="outline"
            disabled={busy}
            onClick={() => controller.goToQuestion(controller.currentIndex - 1)}
          >
            Back
          </Button>
        ) : null}
        {status ? (
          <span
            role="status"
            className="flex min-w-0 items-center gap-1.5 truncate text-xs text-muted-foreground"
          >
            {status}
          </span>
        ) : hint ? (
          <span
            data-question-submit-hint=""
            aria-hidden="true"
            className="shrink-0 text-xs text-subtle-foreground pointer-coarse:hidden @max-[16rem]:hidden"
          >
            {hint}
          </span>
        ) : null}
        <Button
          type="button"
          size={buttonSize}
          disabled={busy || (controller.isLast && !controller.canSubmit)}
          onClick={controller.advance}
        >
          {controller.isLast ? controller.submitLabel : "Next"}
        </Button>
      </div>
    </div>
  );
}

interface ComparePresentation {
  /** An answer replaces the regular options. A preview supplements them without advancing. */
  variant: "preview" | "answer";
  renderText?: (text: string) => ReactNode;
}

function QuestionCompareCard({
  option,
  index,
  controller,
  shortcut,
  variant,
  renderText,
  renderPreview,
}: ComparePresentation & {
  option: QuestionOption;
  index: number;
  controller: QuestionFormController;
  shortcut?: QuestionShortcut;
  renderPreview: (preview: string) => ReactNode;
}) {
  const descriptionId = useId();
  const question = controller.currentQuestion;
  const state = controller.currentState;
  const checked = state.selected.includes(option.value);
  const multiSelect = question.multiSelect;
  const answer = variant === "answer";
  const size = answer ? "comfortable" : "compact";

  const select = () => {
    if (!controller.disabled) controller.toggleOption(option.value, answer);
  };

  return (
    <div
      role={multiSelect ? "checkbox" : "radio"}
      aria-checked={checked}
      aria-disabled={controller.disabled || undefined}
      aria-label={
        option.recommended ? `${option.label}, recommended` : option.label
      }
      aria-describedby={option.description ? descriptionId : undefined}
      aria-keyshortcuts={shortcut?.ariaKeyshortcuts}
      tabIndex={rovingTabIndex(question, state, index) ?? 0}
      data-question-compare-option=""
      data-question-option={answer ? "" : undefined}
      onClick={(event) => {
        if (
          event.target instanceof Element &&
          event.target.closest(
            "a, button, input, textarea, select, [role=button]",
          )
        )
          return;
        select();
      }}
      onKeyDown={(event) => {
        if (
          event.target !== event.currentTarget ||
          event.nativeEvent.isComposing ||
          event.defaultPrevented
        )
          return;

        if (event.key === "Enter" && answer) {
          if (
            event.altKey ||
            event.metaKey ||
            event.ctrlKey ||
            event.shiftKey ||
            (!multiSelect && checked && controller.isLast)
          )
            return;
        } else if (event.key !== " ") return;
        event.preventDefault();
        select();
      }}
      className={cn(
        "flex min-w-0 cursor-pointer flex-col gap-2.5 rounded-xl border px-2.5 pb-3 pt-2.5 text-left aria-disabled:cursor-default",
        CONTROL_HOVER_TRANSITION,
        FOCUS_RING_CLASS,
        checked
          ? "border-surface-selected-border bg-surface-selected shadow-[inset_0_0_0_0.5px_var(--surface-selected-border)]"
          : "border-(--material-line) bg-surface-raised hover:bg-surface-recessed aria-disabled:hover:bg-surface-raised",
      )}
    >
      <span className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-2.5 px-0.5 pt-0.5">
        <OptionMark checked={checked} multiSelect={multiSelect} />
        <OptionLabel option={option} size={size} renderText={renderText} />
        {shortcut ? <Kbd>{shortcut.label}</Kbd> : null}
      </span>
      {option.preview ? (
        <div className="min-w-0 overflow-hidden rounded-lg">
          {renderPreview(option.preview)}
        </div>
      ) : !answer ? (
        <div className="grid aspect-[16/10] place-items-center rounded-lg border border-dashed border-(--material-line) text-xs text-subtle-foreground">
          No preview
        </div>
      ) : null}
      <OptionDescription
        compare
        id={descriptionId}
        option={option}
        size={size}
        renderText={renderText}
      />
    </div>
  );
}

export function QuestionOptionCompare({
  controller,
  variant = "preview",
  renderText,
  renderPreview,
}: {
  controller: QuestionFormController;
  variant?: ComparePresentation["variant"];
  renderText?: (text: string) => ReactNode;
  renderPreview: (preview: string) => ReactNode;
}) {
  const { shortcuts } = useQuestionFormHost();
  const question = controller.currentQuestion;

  if (!hasOptionPreviews(question)) return null;

  return (
    <div className="@container/compare">
      <div
        role={question.multiSelect ? "group" : "radiogroup"}
        aria-label={variant === "answer" ? question.prompt : "Option previews"}
        onKeyDown={(event) => handleRadioArrows(event, controller)}
        className={cn(
          "grid grid-cols-1 gap-3.5",
          question.options.length > 1 && "@[520px]/compare:grid-cols-2",
        )}
      >
        {question.options.map((option, index) => (
          <QuestionCompareCard
            key={option.value}
            option={option}
            index={index}
            controller={controller}
            variant={variant}
            renderText={renderText}
            shortcut={shortcuts.get(String(index))}
            renderPreview={renderPreview}
          />
        ))}
      </div>
    </div>
  );
}

function QuestionOptionPreview({
  preview,
  renderRichPreview,
}: {
  preview: string;
  renderRichPreview?: QuestionFormProps["renderRichPreview"];
}) {
  const rich = renderRichPreview?.(preview);

  if (rich) {
    return (
      <div className="max-h-80 overflow-auto rounded-lg border border-(--material-line) bg-surface-raised px-2.5 py-2">
        {rich}
      </div>
    );
  }

  return (
    <pre
      className="overflow-auto whitespace-pre-wrap break-words rounded-lg border border-(--material-line) bg-surface-raised px-2.5 py-2 font-mono text-xs leading-relaxed text-foreground"
      style={{ maxHeight: `${PREVIEW_MAX_HEIGHT}px` }}
    >
      {preview}
    </pre>
  );
}

function QuestionContext({
  context,
  renderRichContext,
}: {
  context: string;
  renderRichContext?: QuestionFormProps["renderRichContext"];
}) {
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  const rich = renderRichContext?.(context);

  return (
    <div className="mt-1.5 flex items-end gap-2 text-sm leading-[19px] text-muted-foreground">
      {rich ? (
        <div
          id={id}
          className={cn(
            "min-w-0 flex-1 [overflow-wrap:anywhere]",
            !expanded && "max-h-[38px] overflow-hidden",
          )}
        >
          {rich}
        </div>
      ) : (
        <p
          id={id}
          className={cn(
            "min-w-0 flex-1 whitespace-pre-wrap [overflow-wrap:anywhere]",
            !expanded && "line-clamp-2",
          )}
        >
          {context}
        </p>
      )}
      <button
        type="button"
        aria-controls={id}
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
        className={`shrink-0 rounded-sm text-foreground hover:underline ${FOCUS_RING_CLASS}`}
      >
        {expanded ? "Less" : "More"}
      </button>
    </div>
  );
}

export interface QuestionFormProps {
  renderRichPreview?: (preview: string) => ReactNode;
  /** Renders `question.context` as rich content. Without it the context is plain text. */
  renderRichContext?: (context: string) => ReactNode;
  saveNoteImage?: (file: File) => Promise<string>;
  draftKey?: string;
  draftQuestions?: readonly Question[];
  onLater?: () => void;
  progressTarget?: HTMLElement | null;
  questions: readonly Question[];
  disabled: boolean;
  cancelDisabled: boolean;
  cancelLabel?: string;
  /** Replaces the submit hint while an answer is being sent. */
  status?: ReactNode;
  onSelectionChange?: () => void;
  onSubmit: (answers: Record<string, QuestionAnswer>) => void | Promise<void>;
  onCancel?: () => void | Promise<void>;
}

export function QuestionForm({
  progressTarget,
  renderRichPreview,
  renderRichContext,
  cancelLabel = "Cancel",
  status,
  ...options
}: QuestionFormProps) {
  const controller = useQuestionFormController(options);

  if (!controller) return null;

  const question = controller.currentQuestion;
  const totalQuestions = controller.questions.length;

  const progress = (
    <span className="shrink-0 whitespace-nowrap text-xs tabular-nums text-muted-foreground">
      {controller.currentIndex + 1} of {totalQuestions}
    </span>
  );

  return (
    <QuestionFormFrame controller={controller} className="-m-1 p-1">
      {progressTarget ? (
        createPortal(progress, progressTarget)
      ) : totalQuestions > 1 ? (
        <div className="mb-1 self-end">{progress}</div>
      ) : null}
      {totalQuestions > 1 ? (
        <div className="mb-2">
          <QuestionStepper controller={controller} variant="tabs" />
        </div>
      ) : null}
      <div key={question.id} className="flex min-w-0 flex-col">
        <QuestionPromptText
          question={question}
          size="compact"
          showOptional={progressTarget === undefined}
        />
        {question.context ? (
          <QuestionContext
            context={question.context}
            renderRichContext={renderRichContext}
          />
        ) : null}
        {question.options.length > 0 ? (
          <div className={question.prompt ? "mt-3" : undefined}>
            <QuestionOptionCards
              controller={controller}
              size="compact"
              renderPreview={(preview) => (
                <QuestionOptionPreview
                  preview={preview}
                  renderRichPreview={renderRichPreview}
                />
              )}
            />
          </div>
        ) : null}
        {showsNoteField(question) ? (
          <div
            className={
              question.options.length > 0
                ? "mt-2"
                : question.prompt
                  ? "mt-2.5"
                  : undefined
            }
          >
            <QuestionNoteField controller={controller} size="compact" />
          </div>
        ) : null}
      </div>
      <div className="mt-3">
        <QuestionFormActions
          controller={controller}
          size="compact"
          cancelLabel={cancelLabel}
          status={status}
        />
      </div>
    </QuestionFormFrame>
  );
}
