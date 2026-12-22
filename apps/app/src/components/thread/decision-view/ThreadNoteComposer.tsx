import type { ExperimentalQuestionFormHost } from "@omnyo/plugin-sdk";
import { saveQuestionNoteImage } from "@/lib/question-note-image";
import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { QuestionNoteEditorProps } from "@omnyo/shared-ui/question-form-host";
import type {
  PromptDraftAttachment,
  PromptDraftState,
} from "@omnyo/client-core";
import type { PromptTextMention } from "@omnyo/domain";
import { useThread } from "@/hooks/queries/thread-queries";
import { useLatestRef } from "@/hooks/useLatestRef";
import { buildThreadHostFileContentUrl } from "@/lib/file-content-urls";
import { useDraftAttachmentUploads } from "../embedded-chat/useComposerAttachmentUploads";
import { ScopedPromptBox } from "@/components/promptbox/ScopedPromptBox";
import type {
  AttachmentsConfig,
  PromptBoxHandle,
} from "@/components/promptbox/PromptBoxInternal";
import { usePromptVoice } from "@/components/promptbox/usePromptVoice";
import { appendPromptText } from "@/lib/composer-attachment-submission";
import { capturePendingVoiceTranscriptions } from "@/lib/voice-transcription-store";

type BaseProps = Pick<
  QuestionNoteEditorProps,
  "threadId" | "label" | "placeholder" | "disabled" | "onSubmit" | "onVoiceBusy"
>;

export type MessageFieldProps = BaseProps & {
  draftKey: string;
  draft: PromptDraftState;
  onChange(draft: PromptDraftState): void;
};

function ReplyField({
  threadId,
  label,
  disabled,
  placeholder,
  onSubmit,
  onVoiceBusy,
  registerFocus,
  draft,
  onChange,
  attachments,
}: BaseProps & {
  registerFocus?: QuestionNoteEditorProps["registerFocus"];
  draft: PromptDraftState;
  onChange(text: string, mentions: PromptTextMention[]): void;
  attachments: AttachmentsConfig;
}) {
  const editorRef = useRef<PromptBoxHandle>(null);
  const voiceKey = `reply-field:${useId()}`;
  const latestRef = useLatestRef({ draft, onChange, onSubmit });

  const voiceTarget = useMemo(
    () => ({
      textEffectKey: voiceKey,
      getCurrent: () => latestRef.current.draft,
      setDraft: (next: PromptDraftState) => {
        latestRef.current.draft = next;
        latestRef.current.onChange(next.text, next.mentions);
      },
      submit: async () => {
        latestRef.current.onSubmit();
      },
    }),
    [latestRef, voiceKey],
  );

  const voice = usePromptVoice(editorRef, voiceTarget);
  const capturing = voice.state === "starting" || voice.state === "recording";

  const handleSubmit = () => {
    const captured = capturePendingVoiceTranscriptions(voiceKey);

    if (!captured) {
      latestRef.current.onSubmit();

      return;
    }

    void captured.wait().then(
      (text) => {
        const next = appendPromptText(latestRef.current.draft, text);
        latestRef.current.draft = next;
        latestRef.current.onChange(next.text, next.mentions);
        latestRef.current.onSubmit();
      },
      () => {
        captured.restore();
      },
    );
  };

  useLayoutEffect(
    () => registerFocus?.(() => editorRef.current?.focusEnd()),
    [registerFocus],
  );
  useLayoutEffect(() => {
    onVoiceBusy(capturing);

    return () => onVoiceBusy(false);
  }, [capturing, onVoiceBusy]);

  return (
    <div className="min-w-0 rounded-2xl border border-(--material-line) bg-surface-recessed focus-within:ring-2 focus-within:ring-ring">
      <ScopedPromptBox
        target={{ threadId }}
        editorRef={editorRef}
        replyField={{ label, disabled }}
        draft={draft}
        onChange={onChange}
        onSubmit={handleSubmit}
        submission={{
          isSubmitting: disabled,
          disabled,
          onModifierSubmit: handleSubmit,
        }}
        placeholder={placeholder}
        attachments={attachments}
        voice={voice.isSupported ? voice : undefined}
      />
    </div>
  );
}

/** String answers keep the saved Markdown across remounts and display atomic image pills. */
function noteDraft(
  value: string,
  previous: Pick<PromptDraftState, "text" | "mentions">,
) {
  const mentions =
    previous.text === value || value.startsWith(previous.text + "\n")
      ? previous.mentions.filter((m) => m.resource.kind !== "attachment")
      : [];

  const attachments: PromptDraftAttachment[] = [];

  for (const match of value.matchAll(
    /!\[([\w.-]+)\]\(<((?:[A-Za-z]:)?\/[^<>\n]*\/answer-images\/[0-9a-f-]{36}-\1)>\)/gu,
  )) {
    const [reference, name, path] = match;

    if (!name || !path) continue;
    const label = "Img" + (attachments.length + 1);
    attachments.push({ type: "localImage", name, path, alias: label });
    mentions.push({
      start: match.index,
      end: match.index + reference.length,
      resource: { kind: "attachment", path, label },
    });
  }

  return {
    text: value,
    mentions: mentions.sort((a, b) => a.start - b.start),
    attachments,
  };
}

export function ThreadNoteComposer({
  value,
  onChange,
  attachImages,
  ...props
}: QuestionNoteEditorProps) {
  const [previous, setPrevious] = useState<{
    text: string;
    mentions: PromptTextMention[];
  }>({ text: value, mentions: [] });

  const [error, setError] = useState<string | null>(null);
  const draft = useMemo(() => noteDraft(value, previous), [previous, value]);

  const previews = useMemo(
    () =>
      new Map(
        draft.attachments.map(({ path }) => [
          path,
          buildThreadHostFileContentUrl(props.threadId, path),
        ]),
      ),
    [draft.attachments, props.threadId],
  );

  const change = (text: string, mentions: PromptTextMention[]) => {
    setPrevious({ text, mentions });
    onChange(text);
  };

  return (
    <ReplyField
      {...props}
      draft={draft}
      onChange={change}
      attachments={{
        items: draft.attachments,
        imagePreviews: previews,
        error,
        onAttachFiles: async (files) => {
          setError(null);

          try {
            await attachImages(files);
          } catch (cause) {
            setError(
              cause instanceof Error
                ? cause.message
                : "Couldn’t attach the image.",
            );
          }

          return [];
        },
        onRemoveReference: props.disabled
          ? undefined
          : ({ path }) => {
              const match = draft.mentions.find(
                (m) =>
                  m.resource.kind === "attachment" && m.resource.path === path,
              );

              if (!match) return;

              const start =
                value[match.start - 1] === "\n" ? match.start - 1 : match.start;

              const length = match.end - start;
              change(
                value.slice(0, start) + value.slice(match.end),
                draft.mentions
                  .filter((m) => m !== match)
                  .map((m) =>
                    m.start < start
                      ? m
                      : { ...m, start: m.start - length, end: m.end - length },
                  ),
              );
            },
      }}
    />
  );
}

export function DecisionMessageComposer({
  draft,
  draftKey,
  onChange,
  onVoiceBusy,
  ...props
}: MessageFieldProps) {
  const projectId = useThread(props.threadId).data?.projectId;
  const latest = useLatestRef({ draft, onChange });

  const update = (patch: Partial<PromptDraftState>) => {
    const next = { ...latest.current.draft, ...patch };
    latest.current.draft = next;
    latest.current.onChange(next);
  };

  const upload = useDraftAttachmentUploads({
    projectId: projectId ?? "",
    target: projectId
      ? {
          key: draftKey,
          addAttachment: (attachment) =>
            update({
              attachments: [...latest.current.draft.attachments, attachment],
            }),
        }
      : null,
  });

  const [listening, setListening] = useState(false);
  const busy = listening || upload.pendingUploads.length > 0;
  useLayoutEffect(() => {
    onVoiceBusy(busy);

    return () => onVoiceBusy(false);
  }, [busy, onVoiceBusy]);

  return (
    <ReplyField
      {...props}
      onVoiceBusy={setListening}
      draft={draft}
      onChange={(text, mentions) => update({ text, mentions })}
      attachments={{
        projectId,
        items: draft.attachments,
        error: upload.attachmentError,
        pendingUploads: upload.pendingUploads,
        isAttaching: upload.isAttachingFiles,
        onAttachFiles: projectId ? upload.handleAttachFiles : undefined,
        onUpdate: (fn) =>
          update({ attachments: fn(latest.current.draft.attachments) }),
      }}
    />
  );
}

export const PluginAnswerEditor: NonNullable<
  ExperimentalQuestionFormHost["AnswerEditor"]
> = ({ onBusyChange, ...props }) => {
  const [saving, setSaving] = useState(false);
  const [listening, setListening] = useState(false);
  const busy = saving || listening;
  const onBusy = useLatestRef(onBusyChange);
  useLayoutEffect(() => {
    const notify = onBusy.current;
    notify(busy);

    return () => notify(false);
  }, [busy, onBusy]);

  return (
    <ThreadNoteComposer
      {...props}
      disabled={props.disabled || saving}
      registerFocus={() => () => {}}
      onVoiceBusy={setListening}
      attachImages={async (files) => {
        if (busy || props.disabled) return;
        setSaving(true);

        try {
          let next = props.value;

          for (const file of files) {
            const image = await saveQuestionNoteImage(props.threadId, file);
            next = next ? next + "\n" + image : image;
            props.onChange(next);
          }
        } finally {
          setSaving(false);
        }
      }}
    />
  );
};
