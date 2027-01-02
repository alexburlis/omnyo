import { useMemo } from "react";
import ReactMarkdown, { type Options } from "react-markdown";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import { EDITOR_FILE_URL_SCHEMES } from "./markdown-local-file-link.js";

type MarkdownRehypePlugins = NonNullable<Options["rehypePlugins"]>;

const MARKDOWN_HTML_REHYPE_PLUGINS: MarkdownRehypePlugins = [
  rehypeRaw,
  [
    rehypeSanitize,
    {
      ...defaultSchema,
      tagNames: [
        ...(defaultSchema.tagNames ?? []),
        "video",
        "omnyo-thread-mention",
        "omnyo-prompt-mention",
        "omnyo-message-directive",
      ],
      protocols: {
        ...defaultSchema.protocols,
        href: [
          ...(defaultSchema.protocols?.href ?? []),
          // SAFETY: The Markdown URL transform validates local targets against the active file routing.
          "file",
          ...EDITOR_FILE_URL_SCHEMES,
        ],
        poster: ["http", "https"],
      },
      attributes: {
        ...defaultSchema.attributes,
        source: [
          ...(defaultSchema.attributes?.source ?? []),
          "src",
          "type",
          "media",
        ],
        video: [
          "src",
          "controls",
          "playsInline",
          "preload",
          "poster",
          "width",
          "height",
          "title",
          "ariaLabel",
        ],
        blockquote: [
          ...(defaultSchema.attributes?.blockquote ?? []),
          "dataMarkdownAlert",
        ],
        code: [
          ...(defaultSchema.attributes?.code ?? []),
          "dataCodeFenceOffset",
          "dataCodeFenceClosed",
        ],
        "omnyo-thread-mention": [
          "dataThreadId",
          "dataRawThreadId",
          "dataRawThreadInlineCode",
          "dataMessageSeq",
        ],
        "omnyo-prompt-mention": ["dataMentionIndex"],
        "omnyo-message-directive": ["dataDirectiveIndex"],
      },
    },
  ],
];

export function MarkdownHtml({ rehypePlugins, ...props }: Options) {
  const plugins = useMemo(
    () => [...MARKDOWN_HTML_REHYPE_PLUGINS, ...(rehypePlugins ?? [])],
    [rehypePlugins],
  );

  return <ReactMarkdown {...props} rehypePlugins={plugins} />;
}
