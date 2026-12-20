import { useLayoutEffect, useState, useMemo, useRef } from "react";
import type {
  ExperimentalImageComposerDraft,
  ExperimentalImageComposerProps,
} from "@omnyo/plugin-sdk";
import type { PromptDraftAttachment } from "@omnyo/client-core";
import { PERSONAL_PROJECT_ID } from "@omnyo/domain";
import { useRouteState } from "@/hooks/useRouteState";
import { ScopedPromptBox } from "@/components/promptbox/ScopedPromptBox";
import type { PromptBoxHandle } from "@/components/promptbox/PromptBoxInternal";

type DraftImage = ExperimentalImageComposerDraft["images"][number];

function isDraftImage(item: PromptDraftAttachment): item is DraftImage {
  return (
    item.type === "localImage" &&
    "source" in item &&
    (typeof item.source === "string" || item.source instanceof File)
  );
}

function usePreviews(images: DraftImage[]) {
  const [previews, setPreviews] = useState<ReadonlyMap<string, string>>(
    new Map(),
  );

  useLayoutEffect(() => {
    const urls = new Map<string, string>();
    const owned: string[] = [];

    for (const { path, source } of images) {
      if (typeof source === "string") {
        urls.set(path, source);
      } else {
        const url = URL.createObjectURL(source);
        owned.push(url);
        urls.set(path, url);
      }
    }

    setPreviews(urls);

    return () => {
      for (const url of owned) URL.revokeObjectURL(url);
    };
  }, [images]);

  return previews;
}

export function PluginImageComposer({
  value,
  onChange,
  onSubmit,
  controls,
  placeholder,
  submitTitle,
  busy,
  submitDisabled,
  target,
}: ExperimentalImageComposerProps) {
  const imagePreviews = usePreviews(value.images);
  const editorRef = useRef<PromptBoxHandle>(null);
  const route = useRouteState();

  const draft = useMemo(
    () => ({
      text: value.text,
      mentions: value.mentions,
      attachments: value.images,
    }),
    [value.images, value.mentions, value.text],
  );

  return (
    <ScopedPromptBox
      draft={draft}
      editorRef={editorRef}
      target={
        target ??
        (route.threadId
          ? { threadId: route.threadId }
          : { projectId: route.projectId ?? PERSONAL_PROJECT_ID })
      }
      onChange={(text, mentions) =>
        onChange((current) => ({ ...current, text, mentions }))
      }
      onSubmit={onSubmit}
      placeholder={placeholder}
      submission={{
        title: submitTitle,
        isSubmitting: busy,
        disabled: submitDisabled,
      }}
      footerStart={controls}
      attachments={{
        items: value.images,
        imagePreviews,
        onUpdate: (update) =>
          onChange((current) => {
            const images = update(current.images);

            if (!images.every(isDraftImage))
              throw new Error("Missing draft image source.");

            return { ...current, images };
          }),
      }}
    />
  );
}
