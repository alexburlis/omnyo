import { saveQuestionNoteImage } from "@/lib/question-note-image";
import { useMemo, useRef, useState } from "react";
import { MarkdownPreview } from "./markdown-preview";
import { buildMarkdownMessageLinkRouting } from "./markdown-link-routing";
import { highlightMarkdownCode } from "./markdown-code-highlight";
import "./markdown-code-highlight.css";
import {
  DecisionDiffViewer,
  detectCodeOrDiffLanguage,
} from "@/components/thread/decision-view/DecisionCodeAndDiff";
import { highlightCommand } from "@/components/thread/timeline/TimelineCodeBlock";
import { flushSync } from "react-dom";
import {
  QuestionForm as SharedQuestionForm,
  useQuestionFormController,
  type QuestionFormController,
  type QuestionFormControllerOptions,
  type QuestionFormProps,
} from "@omnyo/shared-ui/question-form";
import { Icon } from "@omnyo/shared-ui/icon";
import { shellHaptic } from "@/lib/native-shell/native-shell";
import { useBottomAnchoredScrollActions } from "./bottom-anchored-scroll-body.js";

type QuestionPendingAction = "submit" | "cancel";

type AppQuestionFormOptions = QuestionFormControllerOptions & {
  threadId?: string;
  submissionPending?: boolean;
};

const RICH_PREVIEW_PATTERN =
  /!\[[^\]]*\]\(|^\s*<[a-z][\w-]*(?:\s|\/?>)|^\s*(?:```|~~~)/iu;

function isRichPreview(preview: string): boolean {
  return RICH_PREVIEW_PATTERN.test(preview);
}

function useAppQuestionFormOptions({
  threadId,
  submissionPending = false,
  disabled,
  cancelDisabled,
  onSelectionChange,
  onSubmit,
  onCancel,
  ...options
}: AppQuestionFormOptions): {
  options: QuestionFormControllerOptions;
  pendingAction: QuestionPendingAction | null;
} {
  const [pendingAction, setPendingAction] =
    useState<QuestionPendingAction | null>(null);

  const bottomAnchor = useBottomAnchoredScrollActions();
  const inFlight = useRef<Promise<void> | null>(null);
  const pending = submissionPending || pendingAction !== null;

  const run = (
    action: QuestionPendingAction,
    command: () => void | Promise<void>,
  ) => {
    if (inFlight.current) return inFlight.current;
    flushSync(() => setPendingAction(action));
    bottomAnchor?.scrollToBottom();

    const task = (async () => {
      await command();
    })();

    inFlight.current = task;

    return task.finally(() => {
      if (inFlight.current === task) {
        inFlight.current = null;
        setPendingAction(null);
      }
    });
  };

  return {
    options: {
      ...options,
      saveNoteImage: threadId
        ? (file) => saveQuestionNoteImage(threadId, file)
        : undefined,
      disabled: disabled || pending,
      cancelDisabled: cancelDisabled || pending,
      onSelectionChange: () => {
        shellHaptic("selection");
        onSelectionChange?.();
      },
      onSubmit: (answers) => run("submit", () => onSubmit(answers)),
      onCancel: onCancel ? () => run("cancel", onCancel) : undefined,
    },
    pendingAction: pendingAction ?? (submissionPending ? "submit" : null),
  };
}

/** The controller with the app's send lifecycle: one request at a time, a selection haptic and a return to the latest message. */
export function useAppQuestionFormController(options: AppQuestionFormOptions): {
  controller: QuestionFormController | null;
  pendingAction: QuestionPendingAction | null;
} {
  const { options: controllerOptions, pendingAction } =
    useAppQuestionFormOptions(options);

  return {
    controller: useQuestionFormController(controllerOptions),
    pendingAction,
  };
}

/** The status shown in `QuestionFormActions` while an answer is being sent or cancelled. */
export function QuestionPendingStatus({
  action,
}: {
  action: QuestionPendingAction | "resolving";
}) {
  return (
    <>
      <Icon name="Spinner" className="size-3 shrink-0 animate-spin" />
      {action === "resolving"
        ? "Answer saved. Awaiting confirmation…"
        : action === "cancel"
          ? "Cancelling…"
          : "Sending answer…"}
    </>
  );
}

/** Agent-supplied Markdown or HTML, through the same sanitizer as chat messages. */
export function QuestionMarkdown({
  content,
  threadId,
}: {
  content: string;
  threadId?: string;
}) {
  return (
    <MarkdownPreview
      allowHtml
      content={content}
      linkRouting={buildMarkdownMessageLinkRouting({ threadId })}
    />
  );
}

/** An option preview: images, HTML, and fenced code render as Markdown; diffs and code get syntax highlighting. */
export function QuestionPreview({
  preview,
  threadId,
}: {
  preview: string;
  threadId?: string;
}) {
  const rich = isRichPreview(preview);

  const detectedLanguage = useMemo(
    () => (rich ? null : detectCodeOrDiffLanguage(preview)),
    [preview, rich],
  );

  const highlightedHtml = useMemo(() => {
    if (
      detectedLanguage === null ||
      detectedLanguage === "diff" ||
      preview.length > 128_000
    )
      return null;

    if (detectedLanguage === "shell") {
      return highlightCommand(preview.replace(/^\$\s+/u, ""));
    }

    return highlightMarkdownCode({ code: preview, language: detectedLanguage });
  }, [detectedLanguage, preview]);

  if (rich) return <QuestionMarkdown content={preview} threadId={threadId} />;

  if (detectedLanguage === "diff") {
    return (
      <div className="max-h-80 overflow-auto">
        <DecisionDiffViewer patchText={preview} />
      </div>
    );
  }

  if (highlightedHtml !== null) {
    return (
      <pre
        data-question-preview-language={detectedLanguage ?? undefined}
        className="omnyo-code-highlight max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-(--material-line) bg-surface-raised px-2.5 py-2 font-mono text-xs leading-relaxed text-foreground"
      >
        <code dangerouslySetInnerHTML={{ __html: highlightedHtml }} />
      </pre>
    );
  }

  return (
    <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-(--material-line) bg-surface-raised px-2.5 py-2 font-mono text-xs leading-relaxed text-foreground">
      {preview}
    </pre>
  );
}

export function QuestionForm({
  threadId,
  resolving,
  submissionPending,
  onSubmit,
  onCancel,
  disabled,
  cancelDisabled,
  ...props
}: Omit<QuestionFormProps, "onSelectionChange" | "status"> & {
  threadId?: string;
  submissionPending?: boolean;
  resolving?: boolean;
}) {
  const { options, pendingAction } = useAppQuestionFormOptions({
    draftKey: props.draftKey,
    questions: props.questions,
    threadId,
    submissionPending,
    disabled,
    cancelDisabled,
    onSubmit,
    onCancel,
  });

  return (
    <div data-compact-questions="" className="@container">
      <SharedQuestionForm
        {...props}
        {...options}
        renderRichPreview={(preview) =>
          isRichPreview(preview) ||
          detectCodeOrDiffLanguage(preview) !== null ? (
            <QuestionPreview preview={preview} threadId={threadId} />
          ) : null
        }
        renderRichContext={(context) => (
          <QuestionMarkdown content={context} threadId={threadId} />
        )}
        status={
          resolving ? (
            <QuestionPendingStatus action="resolving" />
          ) : pendingAction ? (
            <QuestionPendingStatus action={pendingAction} />
          ) : null
        }
      />
    </div>
  );
}
