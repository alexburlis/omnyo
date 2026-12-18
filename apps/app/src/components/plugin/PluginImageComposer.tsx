import { useLayoutEffect, useState } from "react";
import type {
  ExperimentalImageComposerDraft,
  ExperimentalImageComposerProps,
} from "@omnyo/plugin-sdk";
import {
  EMPTY_ORDERED_MENTION_SUGGESTIONS,
  type PromptDraftAttachment,
} from "@omnyo/client-core";
import {
  INERT_TYPEAHEAD_COMMAND_CONFIG,
  PromptBoxInternal,
  type TypeaheadConfig,
} from "@/components/promptbox/PromptBoxInternal";

const typeahead: TypeaheadConfig = {
  mention: {
    triggers: [],
    results: EMPTY_ORDERED_MENTION_SUGGESTIONS,
    isLoading: false,
    isRefreshing: false,
    isError: false,
    onQueryChange: () => {},
  },
  command: INERT_TYPEAHEAD_COMMAND_CONFIG,
};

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
}: ExperimentalImageComposerProps) {
  const imagePreviews = usePreviews(value.images);

  return (
    <PromptBoxInternal
      value={value.text}
      mentionRanges={value.mentions}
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
      typeahead={typeahead}
      mentionMenuPlacement="top"
      plusMenu="attachments"
      suppressPluginComposerCustomizations
      suppressSuggestion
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
