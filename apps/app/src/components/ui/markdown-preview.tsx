import { ReferenceContext } from "./message-reference-menu";
import {
  REFERENCE_CLASS,
  ReferenceLabel,
  ReferenceList,
  referenceDetail,
} from "./message-reference-label";
import {
  githubReference,
  githubHref,
  rehypeMessageReferences,
  requiresRepositoryName,
  type Reference,
} from "./message-references";
import { VideoPreview } from "@omnyo/shared-ui/video-preview";
import { ManagedPreviewLink } from "./managed-preview-link.js";
import { parseLoopbackPreviewUrl } from "@omnyo/client-core";
import {
  Children,
  Fragment,
  cloneElement,
  createContext,
  isValidElement,
  memo,
  useEffect,
  useLayoutEffect,
  useContext,
  useMemo,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type CSSProperties,
  type Dispatch,
  type MouseEvent as ReactMouseEvent,
  type ReactElement,
  type ReactNode,
  type SetStateAction,
} from "react";
import { preload } from "react-dom";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
  isContainerContextMenuTarget,
} from "@omnyo/shared-ui/context-menu";
import { truncateMenuLabel } from "@omnyo/shared-ui/menu-styles";
import { copyToClipboardWithToast } from "@/lib/clipboard";
import { isHttpOrHttpsUrl } from "@/lib/in-app-browser-link-preference";
import type {
  Components,
  ExtraProps,
  Options as ReactMarkdownOptions,
  UrlTransform,
} from "react-markdown";
import { LazyMarkdownHtml } from "./lazy-markdown-html";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import {
  readMarkdownAlertKind,
  remarkMarkdownAlerts,
  type MarkdownAlertKind,
} from "./markdown-alerts.js";
import remarkMath from "remark-math";
import { ImageLightbox, getWrappedImageIndex } from "./image-lightbox.js";
import { InlineImageGalleryContext } from "./inline-image-gallery-context.js";
import { TimelineImagePriorityContext } from "@/components/thread/timeline/timeline-image-priority";
import {
  buildFastInlineImageSources,
  buildFastLightboxImageUrl,
} from "@/lib/file-content-urls";
import { prefetchImageUrl } from "@/lib/image-prefetch";
import {
  recallMarkdownImageBox,
  rememberMarkdownImageBox,
} from "./markdown-image-box-memory.js";
import { normalizeMathFences } from "./markdown-math-fences.js";
import { repairMessageDirectiveLines } from "./markdown-message-directive-repair.js";
import {
  markdownMayContainMath,
  useRehypeKatex,
  type RehypeKatex,
} from "./markdown-katex-loader.js";
import { CopyButton } from "./copy-button.js";
import { Icon } from "@omnyo/shared-ui/icon";
import { WorkspaceOpenTargetIcon } from "@/components/workspace-open-target/WorkspaceOpenTargetIcon";
import { useThreadPanelLink } from "@/components/plugin/plugin-thread-panel-navigation";
import { classifyOpenIntent, RouteAnchor } from "./app-route-anchor.js";
import {
  getMarkdownCodeLanguage,
  isMarkdownCodeBlock,
} from "./markdown-code-block.js";
import { highlightMarkdownCode } from "./markdown-code-highlight.js";
import "./markdown-code-highlight.css";
import "./markdown-image-group.css";
import { normalizeLocalFileMarkdownLinks } from "./markdown-local-file-link-normalize.js";
import {
  buildLocalFileAnchorHref,
  parseLocalFileHref,
  resolveMarkdownDirectoryLink,
  resolveMarkdownLocalFileTarget,
  type MarkdownAbsoluteLocalFileLinkRouting,
  type MarkdownRelativeLocalFileLinkRouting,
} from "./markdown-local-file-link.js";
import {
  MarkdownLocalFileContextMenuContext,
  MarkdownLocalFileOpenTargetsContext,
  type MarkdownLinkRouting,
  type MarkdownLocalFileContextMenuItem,
  type MarkdownLocalFileLinkRouting,
  type MarkdownLocalImageRouting,
} from "./markdown-link-routing.js";
import {
  buildThreadMentionComponent,
  remarkThreadMentions,
  splitRawThreadIdsInText,
} from "./markdown-thread-mentions.js";
import {
  buildPromptMentionComponent,
  remarkPromptMentions,
  substitutePromptMentions,
  type IndexedPromptMention,
  type MarkdownPromptMentions,
} from "./markdown-prompt-mentions.js";
import {
  MessageDirectiveElement,
  EMPTY_MOUNTED_MESSAGE_DIRECTIVES,
  MESSAGE_DIRECTIVE_MOUNT_LIMIT,
  MessageDirectiveMountsContext,
  remarkMessageDirectives,
  type MarkdownMessageDirectives,
  type MountedMessageDirective,
} from "./markdown-message-directives.js";
import {
  CodeFencePlaceholder,
  remarkCodeFenceRenderers,
  useCodeFenceLanguages,
  type CodeFenceElementProps,
  type CodeFenceLanguageLookup,
} from "./markdown-code-fence-renderers.js";
import {
  clearMarkdownPieceCache,
  createMarkdownPieceCache,
  findMarkdownPieceCandidates,
  resolveMarkdownPieces,
  resolveMarkdownPiecesUnlessHtml,
  type MarkdownPieceRenderConfig,
  type ResolvedMarkdownPieces,
} from "./markdown-incremental-pieces.js";
import { wrapStreamingTailWords } from "./markdown-streaming-words.js";
import {
  remarkPreparedMarkdown,
  usePreparedMarkdownParse,
} from "./markdown-parse-client.js";
import { normalizePromptBlockquoteBoundaries } from "./markdown-prompt-blockquote-boundaries.js";
import { MarkdownMermaidDiagram } from "./markdown-mermaid-diagram.js";
import {
  hasSettledFirstMarkdownBlock,
  MARKDOWN_BLOCK_CONTROLS_CLASS,
  MARKDOWN_BLOCK_SURFACE_CLASS,
  rehypeMarkdownImageGroups,
  rehypeMarkdownLeadParagraph,
  rehypeMarkdownNumericColumns,
} from "./markdown-typeset.js";
import { ConversationMessageOverflowToggle } from "@/components/thread/timeline/conversation-message-overflow.js";
import { HOVER_REVEAL_NO_HOVER_VISIBLE_CLASS } from "@omnyo/shared-ui/hover-reveal";
import type { PromptTextMention } from "@omnyo/domain";
import type { PromptMentionLinkResolver } from "@/components/promptbox/editor/prompt-mention-link";
import { usePreferredTheme, type Theme } from "@/hooks/useTheme";
import { useRewriteLocalhostLinksPreference } from "@/lib/localhost-link-rewrite-preference";
import { useAppRouteHref } from "@/lib/app-route-href";
import { cn } from "@omnyo/shared-ui/lib/utils";
import remarkDirective from "remark-directive";
import { PromptMentionPill } from "@/components/thread/timeline/ConversationMessageMentions.js";
import {
  RawThreadMentionBatchProvider,
  useRawThreadMentionResources,
} from "@/components/thread/ThreadTitleMentions.js";

interface MarkdownPreviewProps {
  allowHtml?: boolean;
  className?: string;
  content: string;
  disableGlobalCache?: boolean;
  sourcePrefix?: string;
  imagePolicy?: MarkdownImagePolicy;
  incrementalBlocks?: boolean;
  streamingTail?: boolean;
  streamingTailOwner?: string;
  streamingWords?: boolean;
  linkRouting?: MarkdownLinkRouting;
  threadMentions?: MarkdownThreadMentions;
  promptMentions?: MarkdownPromptMentions;
  messageDirectives?: MarkdownMessageDirectives;
  urlTransform?: UrlTransform;
}

interface CommittedMarkdownRender {
  config: object;
  content: string;
  owner: string | undefined;
  prepared: ReturnType<typeof usePreparedMarkdownParse>;
  source: string;
  sourcePrefix: string;
  children: ReactNode;
}

type MarkdownImagePolicy = "alt-text" | "render";

export interface MarkdownThreadMentions {
  mentions: readonly PromptTextMention[];
  preserveSoftBreaks: boolean;
}

interface MarkdownAnchorProps
  extends ComponentPropsWithoutRef<"a">, ExtraProps {
  "data-folder"?: string;
  reference?: Reference;
  linkRouting?: MarkdownLinkRouting;
  rewriteLocalhostLinks?: boolean;
}

interface ResolvedPromptMentions {
  mentions: readonly IndexedPromptMention[];
  resolveMentionLink?: PromptMentionLinkResolver;
}

interface MarkdownImageRendererArgs {
  alt: ComponentPropsWithoutRef<"img">["alt"];
  sourceOffset: number | undefined;
  imageAttributes: MarkdownImageRenderAttributes;
  setExpandedImage: ExpandedMarkdownImageSetter;
  src: ComponentPropsWithoutRef<"img">["src"];
}

interface ExpandedMarkdownImage {
  imagePlaceholders?: readonly string[];
  imageSources: readonly string[];
  index: number;
  placeholderUrl?: string;
  url: string;
}

type ExpandedMarkdownImageSetter = Dispatch<
  SetStateAction<ExpandedMarkdownImage | null>
>;

type MarkdownPreviewPropsEqual = (
  previous: MarkdownPreviewProps,
  next: MarkdownPreviewProps,
) => boolean;

type MarkdownAnchorEvent = ReactMouseEvent<HTMLAnchorElement>;

type MarkdownBlockquoteProps = ComponentPropsWithoutRef<"blockquote"> &
  ExtraProps & {
    "data-markdown-alert"?: string;
  };

type MarkdownCodeProps = ComponentPropsWithoutRef<"code"> &
  ExtraProps &
  CodeFenceElementProps;

type MarkdownCodeCollapse = "off" | "expanded" | "collapsed";

interface MarkdownCodeRendererProps extends MarkdownCodeProps {
  codeCollapse: MarkdownCodeCollapse;
  codeFenceSourceOffset: number;
  imagePolicy: MarkdownImagePolicy;
  linkRouting?: MarkdownLinkRouting;
  preferredTheme: Theme;
  rewriteLocalhostLinks: boolean;
  streaming?: boolean;
}

type MarkdownHeadingProps = ComponentPropsWithoutRef<"h1"> & ExtraProps;

type MarkdownDivProps = ComponentPropsWithoutRef<"div"> &
  ExtraProps & {
    "data-markdown-image-count"?: string;
    "data-markdown-image-group"?: string;
  };

type MarkdownHrProps = ComponentPropsWithoutRef<"hr"> & ExtraProps;

type MarkdownImageProps = ComponentPropsWithoutRef<"img"> &
  ExtraProps & {
    "data-markdown-image-offset"?: number;
  };

type MarkdownImageRenderAttributes = Omit<
  MarkdownImageProps,
  "alt" | "children" | "className" | "node" | "src"
>;

type MarkdownListItemProps = ComponentPropsWithoutRef<"li"> & ExtraProps;

type MarkdownOrderedListProps = ComponentPropsWithoutRef<"ol"> & ExtraProps;

type MarkdownParagraphProps = ComponentPropsWithoutRef<"p"> &
  ExtraProps & {
    "data-markdown-lead"?: string;
  };

type MarkdownPreProps = ComponentPropsWithoutRef<"pre"> & ExtraProps;

type MarkdownSourceMedia = ComponentPropsWithoutRef<"source">["media"];

type MarkdownSourceProps = ComponentPropsWithoutRef<"source"> & ExtraProps;

type MarkdownTableProps = ComponentPropsWithoutRef<"table"> & ExtraProps;

type MarkdownTableCellProps = ComponentPropsWithoutRef<"td"> &
  ExtraProps & {
    "data-markdown-numeric"?: string;
  };

type MarkdownTableHeadProps = ComponentPropsWithoutRef<"thead"> & ExtraProps;

type MarkdownTableHeaderProps = ComponentPropsWithoutRef<"th"> &
  ExtraProps & {
    "data-markdown-numeric"?: string;
  };

type MarkdownUnorderedListProps = ComponentPropsWithoutRef<"ul"> & ExtraProps;

type MarkdownRehypePlugins = NonNullable<ReactMarkdownOptions["rehypePlugins"]>;

type MarkdownRemarkPlugins = NonNullable<ReactMarkdownOptions["remarkPlugins"]>;

const MARKDOWN_TABLE_BREAKOUT_LIMIT_VARIABLE = "--md-table-breakout-max";

const MARKDOWN_TABLE_BREAKOUT_WIDTH = `max(100%, min(1100px, 100cqw - 2rem, var(${MARKDOWN_TABLE_BREAKOUT_LIMIT_VARIABLE}, 100cqw)))`;

const MARKDOWN_CONTENT_WIDTH_VARIABLE = "--md-content-w";

export const MarkdownTablesContainedContext = createContext(false);

const MarkdownLeadParagraphContext = createContext(false);

const MarkdownImageGroupContext = createContext(false);

const MARKDOWN_SOURCE_COLOR_SCHEME_MEDIA_PATTERN =
  /^\(\s*prefers-color-scheme\s*:\s*(dark|light)\s*\)$/iu;

const MARKDOWN_PLAIN_REHYPE_PLUGINS: MarkdownRehypePlugins = [
  rehypeMarkdownNumericColumns,
  rehypeMarkdownImageGroups,
];

const MARKDOWN_LEADING_REHYPE_PLUGINS: MarkdownRehypePlugins = [
  rehypeMarkdownLeadParagraph,
];

const MARKDOWN_CODE_COLLAPSE_LINE_LIMIT = 24;

const STREAMED_MARKDOWN_OWNER_LIMIT = 200;

const streamedMarkdownOwners = new Set<string>();

function rememberStreamedMarkdownOwner(owner: string): void {
  streamedMarkdownOwners.delete(owner);
  streamedMarkdownOwners.add(owner);

  if (streamedMarkdownOwners.size > STREAMED_MARKDOWN_OWNER_LIMIT) {
    const oldest = streamedMarkdownOwners.values().next();

    if (!oldest.done) streamedMarkdownOwners.delete(oldest.value);
  }
}

function resolveMarkdownCodeCollapse(
  owner: string | undefined,
  streamingTail: boolean,
  timeline: boolean,
): MarkdownCodeCollapse {
  if (!timeline || streamingTail || owner === undefined) return "off";

  return streamedMarkdownOwners.has(owner) ? "expanded" : "collapsed";
}

function countMarkdownCodeLines(code: string): number {
  let lines = 1;
  let index = code.indexOf("\n");

  while (index !== -1) {
    lines += 1;
    index = code.indexOf("\n", index + 1);
  }

  return lines;
}

function resolveRehypePlugins(
  rehypeKatex: RehypeKatex | null,
): MarkdownRehypePlugins {
  return rehypeKatex === null
    ? MARKDOWN_PLAIN_REHYPE_PLUGINS
    : [...MARKDOWN_PLAIN_REHYPE_PLUGINS, rehypeKatex];
}

function areAbsoluteLocalFileRoutingsEqual(
  previous: MarkdownAbsoluteLocalFileLinkRouting | undefined,
  next: MarkdownAbsoluteLocalFileLinkRouting | undefined,
): boolean {
  if (previous === next) return true;

  if (previous === undefined || next === undefined) return false;

  if (previous.kind !== next.kind) return false;

  return (
    previous.kind === "trusted-host" ||
    next.kind === "trusted-host" ||
    previous.rootPath === next.rootPath
  );
}

function areRelativeLocalFileRoutingsEqual(
  previous: MarkdownRelativeLocalFileLinkRouting | undefined,
  next: MarkdownRelativeLocalFileLinkRouting | undefined,
): boolean {
  if (previous === next) return true;

  if (previous === undefined || next === undefined) return false;

  return (
    previous.baseDir === next.baseDir && previous.rootPath === next.rootPath
  );
}

function areMarkdownLocalFileLinkRoutingsEqual(
  previous: MarkdownLocalFileLinkRouting | undefined,
  next: MarkdownLocalFileLinkRouting | undefined,
): boolean {
  if (previous === next) return true;

  if (previous === undefined || next === undefined) return false;

  return (
    previous.onOpenLink === next.onOpenLink &&
    areAbsoluteLocalFileRoutingsEqual(
      previous.absoluteLinks,
      next.absoluteLinks,
    ) &&
    areRelativeLocalFileRoutingsEqual(
      previous.relativeLinks,
      next.relativeLinks,
    )
  );
}

function areMarkdownLocalImageRoutingsEqual(
  previous: MarkdownLocalImageRouting | undefined,
  next: MarkdownLocalImageRouting | undefined,
): boolean {
  if (previous === next) return true;

  if (previous === undefined || next === undefined) return false;

  return (
    previous.resolveSrc === next.resolveSrc &&
    areAbsoluteLocalFileRoutingsEqual(
      previous.absolutePaths,
      next.absolutePaths,
    ) &&
    areRelativeLocalFileRoutingsEqual(
      previous.relativePaths,
      next.relativePaths,
    )
  );
}

function areMarkdownLinkRoutingsEqual(
  previous: MarkdownLinkRouting | undefined,
  next: MarkdownLinkRouting | undefined,
): boolean {
  if (previous === next) return true;

  if (previous === undefined || next === undefined) return false;

  return (
    previous.onOpenLink === next.onOpenLink &&
    previous.previewThreadId === next.previewThreadId &&
    areMarkdownLocalFileLinkRoutingsEqual(previous.localFile, next.localFile) &&
    areMarkdownLocalImageRoutingsEqual(previous.localImage, next.localImage)
  );
}

function areMarkdownThreadMentionsEqual(
  previous: MarkdownThreadMentions | undefined,
  next: MarkdownThreadMentions | undefined,
): boolean {
  if (previous === next) return true;

  if (previous === undefined || next === undefined) return false;

  return (
    previous.mentions === next.mentions &&
    previous.preserveSoftBreaks === next.preserveSoftBreaks
  );
}

function areMarkdownPromptMentionsEqual(
  previous: MarkdownPromptMentions | undefined,
  next: MarkdownPromptMentions | undefined,
): boolean {
  if (previous === next) return true;

  if (previous === undefined || next === undefined) return false;

  return (
    previous.mentions === next.mentions &&
    previous.resolveMentionLink === next.resolveMentionLink
  );
}

function areMarkdownMessageDirectivesEqual(
  previous: MarkdownMessageDirectives | undefined,
  next: MarkdownMessageDirectives | undefined,
): boolean {
  if (previous === next) return true;

  if (previous === undefined || next === undefined) return false;

  return (
    previous.registry === next.registry &&
    previous.openWorkspaceFile === next.openWorkspaceFile &&
    previous.openThreadPanel === next.openThreadPanel &&
    previous.message.id === next.message.id &&
    previous.message.threadId === next.message.threadId &&
    previous.message.turnId === next.message.turnId &&
    previous.message.projectId === next.message.projectId
  );
}

const areMarkdownPreviewPropsEqual: MarkdownPreviewPropsEqual = (
  previous,
  next,
) =>
  (previous.allowHtml ?? false) === (next.allowHtml ?? false) &&
  previous.className === next.className &&
  previous.content === next.content &&
  (previous.disableGlobalCache ?? false) ===
    (next.disableGlobalCache ?? false) &&
  (previous.sourcePrefix ?? "") === (next.sourcePrefix ?? "") &&
  (previous.imagePolicy ?? "render") === (next.imagePolicy ?? "render") &&
  (previous.incrementalBlocks ?? false) === (next.incrementalBlocks ?? false) &&
  (previous.streamingTail ?? false) === (next.streamingTail ?? false) &&
  previous.streamingTailOwner === next.streamingTailOwner &&
  (previous.streamingWords ?? false) === (next.streamingWords ?? false) &&
  previous.urlTransform === next.urlTransform &&
  areMarkdownThreadMentionsEqual(
    previous.threadMentions,
    next.threadMentions,
  ) &&
  areMarkdownPromptMentionsEqual(
    previous.promptMentions,
    next.promptMentions,
  ) &&
  areMarkdownMessageDirectivesEqual(
    previous.messageDirectives,
    next.messageDirectives,
  ) &&
  areMarkdownLinkRoutingsEqual(previous.linkRouting, next.linkRouting);

function buildLocalAwareUrlTransform(
  fallbackUrlTransform: UrlTransform | undefined,
  localFileRouting: MarkdownLocalFileLinkRouting | undefined,
  localImageRouting: MarkdownLocalImageRouting | undefined,
): UrlTransform {
  return (value, key, node) => {
    if (key === "href" && localFileRouting !== undefined) {
      if (value.endsWith("/")) {
        return resolveMarkdownDirectoryLink(
          value,
          localFileRouting.absoluteLinks,
          localFileRouting.relativeLinks,
        )
          ? value
          : (fallbackUrlTransform ?? defaultUrlTransform)(value, key, node);
      }

      const localFile = resolveMarkdownLocalFileTarget(
        value,
        localFileRouting.absoluteLinks,
        localFileRouting.relativeLinks,
      );

      if (localFile !== null) {
        return localFile.href;
      }
    }

    if (
      (key === "src" || (key === "poster" && node.tagName === "video")) &&
      localImageRouting !== undefined
    ) {
      const localImage = resolveMarkdownLocalFileTarget(
        value,
        localImageRouting.absolutePaths,
        localImageRouting.relativePaths,
      );

      if (localImage !== null) {
        return localImageRouting.resolveSrc(
          localImage.link,
          localImage.sourceKind,
        );
      }
    }

    return (fallbackUrlTransform ?? defaultUrlTransform)(value, key, node);
  };
}

function hasMarkdownFileExtension(path: string): boolean {
  return /\.(?:md|markdown)$/iu.test(path);
}

function resolveInlineCodeMarkdownFileHref(
  codeText: string,
  localFileRouting: MarkdownLocalFileLinkRouting | undefined,
): string | null {
  if (
    localFileRouting === undefined ||
    codeText.length === 0 ||
    /\s/u.test(codeText)
  ) {
    return null;
  }

  const target = resolveMarkdownLocalFileTarget(
    codeText,
    localFileRouting.absoluteLinks,
    localFileRouting.relativeLinks,
  );

  return target !== null && hasMarkdownFileExtension(target.link.path)
    ? target.href
    : null;
}

const markdownLinkGraphemes = new Intl.Segmenter(undefined, {
  granularity: "grapheme",
});

const MARKDOWN_LOCAL_FILE_LINK_ICON = (
  <Icon
    name="ExternalLink"
    aria-hidden
    className="ml-1 inline size-3 align-[-0.125em] text-subtle-foreground"
  />
);

function appendMarkdownLinkIcon(
  children: ReactNode,
  icon: ReactNode,
): ReactNode {
  let appended = false;

  const append = (node: ReactNode): ReactNode => {
    if (typeof node === "string" || typeof node === "number") {
      const text = String(node);

      const last = markdownLinkGraphemes
        .segment(text)
        .containing(text.trimEnd().length - 1);

      if (!last) return node;
      appended = true;

      return (
        <>
          {text.slice(0, last.index)}
          <span className="whitespace-nowrap">
            {text.slice(last.index)}
            {icon}
          </span>
        </>
      );
    }

    if (isValidElement<{ children?: ReactNode }>(node)) {
      const content = append(node.props.children);

      return appended ? cloneElement(node, undefined, content) : node;
    }

    const nodes: ReactNode[] = Children.toArray(node);

    for (let index = nodes.length - 1; index >= 0 && !appended; index--) {
      nodes[index] = append(nodes[index]);
    }

    return nodes;
  };

  const content = append(children);

  return appended ? (
    content
  ) : (
    <span className="whitespace-nowrap">
      {children}
      {icon}
    </span>
  );
}

function MarkdownAnchor({
  children,
  href,
  linkRouting,
  rewriteLocalhostLinks,
  ...anchorProps
}: MarkdownAnchorProps) {
  const route = useAppRouteHref(href);

  const openPanel = useThreadPanelLink(
    linkRouting?.previewThreadId,
    anchorProps.download === undefined ? (route?.path ?? href) : undefined,
  );

  if (
    route === null &&
    !openPanel &&
    linkRouting?.previewThreadId !== undefined &&
    parseLoopbackPreviewUrl(href) !== null &&
    href !== undefined
  ) {
    return (
      <ManagedPreviewLink
        {...anchorProps}
        href={href}
        threadId={linkRouting.previewThreadId}
        enabled={rewriteLocalhostLinks ?? false}
        onOpenLink={linkRouting.onOpenLink}
      >
        {children}
      </ManagedPreviewLink>
    );
  }

  return (
    <MarkdownPlainAnchor
      {...anchorProps}
      openPanel={openPanel}
      href={href}
      linkRouting={linkRouting}
      isAppRouteHref={route !== null}
    >
      {children}
    </MarkdownPlainAnchor>
  );
}

function MarkdownPlainAnchor({
  "data-folder": folder,
  reference,
  openPanel,
  children,
  href,
  linkRouting,
  isAppRouteHref,
  ...anchorProps
}: MarkdownAnchorProps & {
  isAppRouteHref: boolean;
  openPanel?: (() => boolean) | null;
}) {
  const scope = useContext(ReferenceContext);
  const localFileRouting = linkRouting?.localFile;
  const onOpenLocalFileLink = localFileRouting?.onOpenLink;

  const localFileLink =
    !isAppRouteHref && localFileRouting
      ? (resolveMarkdownDirectoryLink(
          folder && href && !href.endsWith("/") ? href + "/" : href,
          localFileRouting.absoluteLinks,
          localFileRouting.relativeLinks,
        ) ??
        parseLocalFileHref({
          absoluteLinks: localFileRouting.absoluteLinks,
          href,
        }))
      : null;

  const anchorHref = buildLocalFileAnchorHref(localFileLink, href);
  const getContextMenuItems = useContext(MarkdownLocalFileContextMenuContext);
  const openTargets = useContext(MarkdownLocalFileOpenTargetsContext);

  if (!anchorHref) {
    return <span>{children}</span>;
  }

  if (
    scope &&
    folder &&
    localFileLink &&
    localFileLink.kind !== "directory" &&
    anchorProps.download === undefined
  ) {
    const value = localFileLink.path;

    return (
      <button
        type="button"
        className={REFERENCE_CLASS}
        {...scope.trigger({
          kind: "folder",
          value,
          detail: "Folder outside this workspace",
        })}
      >
        <ReferenceLabel reference={{ kind: "folder", value }}>
          {children}
        </ReferenceLabel>
      </button>
    );
  }

  const contextMenuItems =
    localFileLink !== null && getContextMenuItems !== null
      ? getContextMenuItems(localFileLink)
      : null;

  const openTarget =
    localFileLink === null || localFileLink.openTargetId === null
      ? undefined
      : openTargets.find((target) => target.id === localFileLink.openTargetId);

  const handleAnchorClick = (event: MarkdownAnchorEvent) => {
    if (event.defaultPrevented) return;

    if (openPanel) {
      if (classifyOpenIntent(event) === "here" && openPanel()) {
        event.preventDefault();
      }

      return;
    }

    if (localFileLink && onOpenLocalFileLink) {
      if (onOpenLocalFileLink(localFileLink)) {
        event.preventDefault();
      }

      return;
    }

    if (isAppRouteHref) {
      return;
    }

    if (linkRouting?.onOpenLink && href && linkRouting.onOpenLink({ href })) {
      event.preventDefault();

      return;
    }
  };

  const ref =
    scope && !openPanel && !isAppRouteHref && anchorProps.download === undefined
      ? (reference ??
        (localFileLink
          ? {
              kind:
                localFileLink.kind === "directory"
                  ? ("folder" as const)
                  : ("file" as const),
              value: localFileLink.path,
            }
          : githubReference(anchorHref)))
      : null;

  const range = localFileLink?.lineRange;

  const location = range
    ? "#L" +
      range.startLineNumber +
      (range.endLineNumber !== range.startLineNumber
        ? "-L" + range.endLineNumber
        : "")
    : "";

  const fullValue = localFileLink ? localFileLink.path + location : ref?.value;

  const beside =
    localFileLink && onOpenLocalFileLink
      ? () =>
          onOpenLocalFileLink(
            { ...localFileLink, openTargetId: null },
            { viewer: "builtin" },
          )
      : scope?.browser && ref
        ? () => {
            scope.browser?.(anchorHref);

            return true;
          }
        : undefined;

  const attrs =
    ref && scope && fullValue
      ? scope.trigger({
          kind: ref.kind,
          value: fullValue,
          detail: localFileLink ? undefined : (ref.repo ?? anchorHref),
          beside,
        })
      : undefined;

  const authored =
    children !== href &&
    children !== anchorHref &&
    children !== ref?.value &&
    children !== fullValue
      ? children
      : undefined;

  const anchor = (
    <RouteAnchor
      {...anchorProps}
      {...attrs}
      title={
        anchorProps.title ??
        (openTarget === undefined ? undefined : `Open in ${openTarget.label}`)
      }
      href={anchorHref}
      className={
        ref
          ? REFERENCE_CLASS
          : "break-words [overflow-wrap:anywhere] underline underline-offset-2"
      }
      target="_blank"
      rel="noopener noreferrer"
      onClick={handleAnchorClick}
    >
      {ref ? (
        <>
          <ReferenceLabel reference={ref}>{authored}</ReferenceLabel>
          {openTarget ? (
            <WorkspaceOpenTargetIcon
              target={openTarget}
              className="ml-1 inline-block size-3.5 align-[-0.2em]"
            />
          ) : null}
        </>
      ) : localFileLink ? (
        appendMarkdownLinkIcon(
          children,
          openTarget === undefined ? (
            MARKDOWN_LOCAL_FILE_LINK_ICON
          ) : (
            <WorkspaceOpenTargetIcon
              target={openTarget}
              className="ml-1 inline-block size-3.5 align-[-0.2em]"
            />
          ),
        )
      ) : (
        children
      )}
    </RouteAnchor>
  );

  if (contextMenuItems === null || contextMenuItems.length === 0) {
    return anchor;
  }

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{anchor}</ContextMenuTrigger>
      <ContextMenuContent aria-label="File link actions" size="default">
        {contextMenuItems.map(renderMarkdownLocalFileContextMenuItem)}
      </ContextMenuContent>
    </ContextMenu>
  );
}

function renderMarkdownLocalFileContextMenuItem(
  item: MarkdownLocalFileContextMenuItem,
) {
  if (item.type === "separator") {
    return <ContextMenuSeparator key={item.id} />;
  }

  if (item.type === "submenu") {
    return (
      <ContextMenuSub key={item.id}>
        <ContextMenuSubTrigger>
          {item.icon}
          {item.label}
        </ContextMenuSubTrigger>
        <ContextMenuSubContent size="default">
          {item.items.map(renderMarkdownLocalFileContextMenuItem)}
        </ContextMenuSubContent>
      </ContextMenuSub>
    );
  }

  return (
    <ContextMenuItem key={item.id} onSelect={item.onSelect}>
      {item.icon}
      {item.label}
    </ContextMenuItem>
  );
}

function MarkdownCodeBlock({
  codeCollapse,
  codeProps,
  codeText,
  imagePolicy,
  language,
  preferredTheme,
  streaming = false,
}: {
  codeCollapse: MarkdownCodeCollapse;
  codeProps: ComponentPropsWithoutRef<"code">;
  codeText: string;
  imagePolicy: MarkdownImagePolicy;
  language: string | null;
  preferredTheme: Theme;
  streaming?: boolean;
}) {
  const [softWrap, setSoftWrap] = useState(false);
  const [expanded, setExpanded] = useState(codeCollapse !== "collapsed");

  const highlightedHtml = useMemo(
    () =>
      streaming || language === "mermaid"
        ? null
        : highlightMarkdownCode({ code: codeText, language }),
    [language, codeText, streaming],
  );

  const highlightedMarkup = useMemo(
    () => (highlightedHtml === null ? null : { __html: highlightedHtml }),
    [highlightedHtml],
  );

  const lineCount = useMemo(() => countMarkdownCodeLines(codeText), [codeText]);

  if (language === "mermaid" && imagePolicy === "render") {
    return (
      <MarkdownMermaidDiagram
        preferredTheme={preferredTheme}
        source={codeText}
      />
    );
  }

  const collapsible =
    codeCollapse !== "off" && lineCount > MARKDOWN_CODE_COLLAPSE_LINE_LIMIT;

  const collapsed = collapsible && !expanded;

  return (
    <ContextMenu>
      <ContextMenuTrigger
        asChild
        shouldOpen={(event) =>
          isContainerContextMenuTarget(event.target, "button")
        }
      >
        <div className={MARKDOWN_BLOCK_SURFACE_CLASS}>
          <div className="flex items-center justify-between pl-4 pr-2 pt-2.5">
            <span className="font-mono text-xs lowercase text-muted-foreground">
              {language ?? ""}
            </span>
            <div
              className={cn(
                MARKDOWN_BLOCK_CONTROLS_CLASS,
                HOVER_REVEAL_NO_HOVER_VISIBLE_CLASS,
              )}
            >
              <button
                type="button"
                aria-pressed={softWrap}
                aria-label={softWrap ? "Disable line wrap" : "Wrap long lines"}
                onClick={() => {
                  setSoftWrap((value) => !value);
                }}
                className="inline-flex size-5 cursor-pointer items-center justify-center text-muted-foreground transition-colors hover:text-foreground aria-pressed:text-foreground"
              >
                <Icon name="TextWrap" className="size-3" />
              </button>
              <CopyButton text={codeText} label="Copy code" />
            </div>
          </div>
          <pre
            data-markdown-code-collapsed={collapsed ? "" : undefined}
            className={cn(
              "omnyo-code-highlight px-4 pb-3.5 pt-1",
              softWrap
                ? "whitespace-pre-wrap [overflow-wrap:anywhere]"
                : "overflow-x-auto",
              collapsed &&
                "max-h-80 overflow-y-hidden [mask-image:linear-gradient(to_bottom,black_60%,transparent)]",
            )}
          >
            {highlightedMarkup === null ? (
              <code className="font-mono text-sm leading-5" {...codeProps}>
                {codeText}
              </code>
            ) : (
              <code
                className={cn(
                  "font-mono text-sm leading-5",
                  language ? `language-${language}` : "",
                )}
                dangerouslySetInnerHTML={highlightedMarkup}
                {...codeProps}
              />
            )}
          </pre>
          {collapsible ? (
            <div className="-mt-2 px-4 pb-2.5">
              <ConversationMessageOverflowToggle
                collapsedLabel={`Show all ${lineCount} lines`}
                expanded={expanded}
                onToggle={() => {
                  setExpanded((value) => !value);
                }}
              />
            </div>
          ) : null}
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent
        size="compact"
        aria-label={truncateMenuLabel(
          language ? `${language} code actions` : "Code actions",
        )}
      >
        <ContextMenuItem
          onSelect={() => {
            void copyToClipboardWithToast(codeText, {
              successMessage: "Copied code",
            });
          }}
        >
          <Icon name="Copy" aria-hidden="true" />
          Copy code
        </ContextMenuItem>
        <ContextMenuItem
          onSelect={() => {
            const fence = `\`\`\`${language ?? ""}\n${codeText}\n\`\`\``;
            void copyToClipboardWithToast(fence, {
              successMessage: "Copied Markdown block",
            });
          }}
        >
          <Icon name="Code" aria-hidden="true" />
          Copy as Markdown
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={() => setSoftWrap((value) => !value)}>
          <Icon name="TextWrap" aria-hidden="true" />
          {softWrap ? "Disable line wrap" : "Wrap long lines"}
        </ContextMenuItem>
        {collapsible ? (
          <ContextMenuItem onSelect={() => setExpanded((value) => !value)}>
            <Icon
              name={expanded ? "ChevronUp" : "ChevronDown"}
              aria-hidden="true"
            />
            {expanded ? "Collapse" : `Show all ${lineCount} lines`}
          </ContextMenuItem>
        ) : null}
      </ContextMenuContent>
    </ContextMenu>
  );
}

function MarkdownCode({
  className: codeClassName,
  children,
  codeCollapse,
  codeFenceSourceOffset,
  imagePolicy,
  linkRouting,
  node: _node,
  preferredTheme,
  rewriteLocalhostLinks,
  streaming,
  "data-code-fence-offset": codeFenceOffset,
  "data-code-fence-closed": codeFenceClosed,
  ...props
}: MarkdownCodeRendererProps) {
  const codeText =
    typeof children === "string" ? children.replace(/\n$/, "") : "";

  const language = getMarkdownCodeLanguage({ className: codeClassName });

  const isBlock = isMarkdownCodeBlock({
    className: codeClassName,
    codeText,
    language,
  });

  if (isBlock) {
    const original = (
      <MarkdownCodeBlock
        codeCollapse={codeCollapse}
        codeProps={props}
        codeText={codeText}
        imagePolicy={imagePolicy}
        language={language}
        preferredTheme={preferredTheme}
        streaming={streaming}
      />
    );

    return codeFenceOffset === undefined || language === null ? (
      original
    ) : (
      <CodeFencePlaceholder
        closed={codeFenceClosed === "true"}
        code={codeText}
        language={language}
        offset={codeFenceSourceOffset + Number(codeFenceOffset)}
        original={original}
      />
    );
  }

  const markdownFileHref = resolveInlineCodeMarkdownFileHref(
    codeText,
    _node?.properties.dataLinkLabel ? undefined : linkRouting?.localFile,
  );

  if (markdownFileHref !== null) {
    return (
      <MarkdownAnchor
        href={markdownFileHref}
        linkRouting={linkRouting}
        rewriteLocalhostLinks={rewriteLocalhostLinks}
      >
        {codeText}
      </MarkdownAnchor>
    );
  }

  return (
    <code
      className="rounded bg-(--material-code) px-1.5 py-0.5 font-mono text-xs"
      {...props}
    >
      {children}
    </code>
  );
}

function MarkdownPre({ children }: MarkdownPreProps) {
  return <>{children}</>;
}

function createMarkdownHeading(
  Tag: "h1" | "h2" | "h3" | "h4" | "h5" | "h6",
  className: string,
) {
  return function MarkdownHeading({ children }: MarkdownHeadingProps) {
    return <Tag className={className}>{children}</Tag>;
  };
}

const MarkdownH1 = createMarkdownHeading(
  "h1",
  "mb-2 mt-4 text-lg font-semibold text-foreground first:mt-0",
);

const MarkdownH2 = createMarkdownHeading(
  "h2",
  "mb-2 mt-4 text-base font-semibold text-foreground first:mt-0",
);

const MarkdownH3 = createMarkdownHeading(
  "h3",
  "mb-2 mt-3 text-sm font-semibold text-foreground first:mt-0",
);

const MarkdownH4 = createMarkdownHeading(
  "h4",
  "mb-1 mt-3 text-sm font-medium text-foreground first:mt-0",
);

const MarkdownH5 = createMarkdownHeading(
  "h5",
  "mb-1 mt-2 text-sm font-semibold uppercase text-muted-foreground first:mt-0",
);

const MarkdownH6 = createMarkdownHeading(
  "h6",
  "mb-1 mt-2 text-xs font-semibold uppercase text-muted-foreground first:mt-0",
);

function MarkdownParagraph({
  children,
  className: _className,
  node: _node,
  "data-markdown-lead": leadCandidate,
  ...paragraphProps
}: MarkdownParagraphProps) {
  const leadEnabled = useContext(MarkdownLeadParagraphContext);
  const lead = leadEnabled && leadCandidate !== undefined;

  return (
    <p
      {...paragraphProps}
      data-markdown-lead={lead ? "" : undefined}
      className={
        lead
          ? "mb-3 text-lead font-semibold tracking-[-0.01em] text-foreground last:mb-0 [&>strong]:font-semibold"
          : "mb-2 text-foreground last:mb-0"
      }
    >
      {children}
    </p>
  );
}

function MarkdownUnorderedList({ children }: MarkdownUnorderedListProps) {
  return <ul className="mb-2 list-disc pl-5 text-foreground">{children}</ul>;
}

function MarkdownOrderedList({
  children,
  className: _className,
  node,
  ...orderedListProps
}: MarkdownOrderedListProps) {
  const itemCount =
    node?.children.filter(
      (child) => child.type === "element" && child.tagName === "li",
    ).length ?? Children.toArray(children).filter(isValidElement).length;

  const start = orderedListProps.start ?? 1;

  const markerDigits = Math.max(
    String(start).length,
    String(start + Math.max(0, itemCount - 1)).length,
  );

  const style: CSSProperties & { "--markdown-list-marker-digits": number } = {
    "--markdown-list-marker-digits": markerDigits,
    paddingInlineStart:
      "calc(var(--spacing) * 5 + (var(--markdown-list-marker-digits) - 1) * 1ch)",
  };

  return (
    <ol
      {...orderedListProps}
      className="mb-2 list-decimal pl-5 text-foreground"
      style={style}
    >
      {children}
    </ol>
  );
}

function MarkdownListItem({ children }: MarkdownListItemProps) {
  return <li className="mb-1 text-foreground">{children}</li>;
}

const MARKDOWN_ALERT_PRESENTATION: Record<
  MarkdownAlertKind,
  { icon: string; label: string; tone: string }
> = {
  note: { icon: "Info", label: "Note", tone: "border-primary text-primary" },
  tip: {
    icon: "Zap",
    label: "Tip",
    tone: "border-success text-success-foreground",
  },
  important: {
    icon: "MessageSquare",
    label: "Important",
    tone: "border-primary text-primary",
  },
  warning: {
    icon: "AlertTriangle",
    label: "Warning",
    tone: "border-warning text-warning-text",
  },
  caution: {
    icon: "AlertCircle",
    label: "Caution",
    tone: "border-destructive text-destructive-text",
  },
};

function MarkdownBlockquote({
  children,
  "data-markdown-alert": alert,
}: MarkdownBlockquoteProps) {
  const alertKind = readMarkdownAlertKind(alert);

  if (alertKind !== null) {
    const { icon, label, tone } = MARKDOWN_ALERT_PRESENTATION[alertKind];

    return (
      <blockquote
        className={cn(
          "my-2 rounded-r-md border-l-2 bg-surface-recessed py-2 pr-3 pl-3",
          tone,
        )}
        data-markdown-alert={alertKind}
      >
        <p className="mb-1 flex items-center gap-1.5 font-medium">
          <Icon name={icon} className="size-3.5" aria-hidden="true" />
          {label}
        </p>
        <div className="text-foreground [&>:last-child]:mb-0">{children}</div>
      </blockquote>
    );
  }

  return (
    <blockquote className="my-2 border-l-2 border-surface-selected-border pl-3 text-muted-foreground">
      {children}
    </blockquote>
  );
}

function MarkdownTable({ children }: MarkdownTableProps) {
  const timeline = useContext(MarkdownTablesContainedContext);
  const breakoutRef = useMarkdownTableContentWidthVariable(timeline);

  const region = (
    <div
      role="region"
      aria-label="Table (scroll horizontally for more columns)"
      tabIndex={0}
      className="w-max max-w-full overflow-x-auto overscroll-x-contain rounded-2xl border border-border-hairline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      style={
        timeline
          ? undefined
          : {
              minWidth: `min(var(${MARKDOWN_CONTENT_WIDTH_VARIABLE}, 100%), 100%)`,
            }
      }
    >
      <table
        className={cn(
          "min-w-full border-collapse break-normal [overflow-wrap:normal]",
          timeline
            ? "table-auto text-sm leading-relaxed [&_a]:[overflow-wrap:normal] [&_code]:whitespace-nowrap [&_tbody>tr:nth-child(even)]:bg-surface-recessed/50 [&_tbody>tr:hover]:bg-state-hover [&_tbody>tr:last-child>td]:border-b-0"
            : "w-max",
        )}
      >
        {children}
      </table>
    </div>
  );

  return (
    <div
      ref={breakoutRef}
      className="my-2 flex min-w-0 justify-center"
      style={
        timeline
          ? undefined
          : {
              width: MARKDOWN_TABLE_BREAKOUT_WIDTH,
              marginInline: `calc((100% - ${MARKDOWN_TABLE_BREAKOUT_WIDTH}) / 2)`,
            }
      }
    >
      {timeline ? (
        <div
          className="w-max min-w-full shrink-0"
          style={{
            maxWidth: `min(100cqw - 2rem, var(${MARKDOWN_TABLE_BREAKOUT_LIMIT_VARIABLE}, 100%))`,
          }}
        >
          {region}
        </div>
      ) : (
        region
      )}
    </div>
  );
}

function MarkdownTableHead({ children }: MarkdownTableHeadProps) {
  return <thead className="bg-surface-recessed">{children}</thead>;
}

function MarkdownTableHeader({
  children,
  "data-markdown-numeric": numeric,
}: MarkdownTableHeaderProps) {
  const timeline = useContext(MarkdownTablesContainedContext);

  return (
    <th
      className={cn(
        "whitespace-nowrap border-b px-3 py-2 text-left align-top font-medium",
        timeline
          ? "border-border-seam text-xs font-semibold text-foreground"
          : "border-border",
        timeline && numeric !== undefined && "text-right tabular-nums",
      )}
    >
      {children}
    </th>
  );
}

function MarkdownTableCell({
  children,
  "data-markdown-numeric": numeric,
}: MarkdownTableCellProps) {
  const timeline = useContext(MarkdownTablesContainedContext);

  return (
    <td
      className={cn(
        "max-w-[28rem] border-b px-3 py-2 align-top",
        timeline ? "border-border-seam" : "border-border",
        timeline &&
          numeric !== undefined &&
          "whitespace-nowrap text-right tabular-nums",
      )}
    >
      {children}
    </td>
  );
}

function MarkdownRenderedImage({
  alt,
  sourceOffset,
  imageAttributes,
  setExpandedImage,
  src,
}: MarkdownImageRendererArgs) {
  const inImageGroup = useContext(MarkdownImageGroupContext);
  const openGallery = useContext(InlineImageGalleryContext);
  const imagePriority = useContext(TimelineImagePriorityContext);
  const imgRef = useRef<HTMLImageElement>(null);
  const imageUrl = typeof src === "string" ? src : "";

  const fastPreview = buildFastInlineImageSources(imageUrl, "markdown");

  useLayoutEffect(() => {
    if (!imageUrl) return;
    const img = imgRef.current;

    if (img && img.complete && img.naturalWidth > 0 && img.naturalHeight > 0) {
      rememberMarkdownImageBox(imageUrl, img.naturalWidth, img.naturalHeight);
    }
  }, [imageUrl]);

  if (!imageUrl) return null;

  const { srcSet, sizes, loading, fetchPriority, ...restAttributes } =
    imageAttributes;

  const rememberedBox = recallMarkdownImageBox(imageUrl);

  const explicitWidth =
    restAttributes.width !== undefined
      ? restAttributes.width
      : rememberedBox?.width;

  const explicitHeight =
    restAttributes.height !== undefined
      ? restAttributes.height
      : rememberedBox?.height;

  const reservedAspectRatio =
    restAttributes.style?.aspectRatio ??
    (rememberedBox !== null
      ? `${rememberedBox.width} / ${rememberedBox.height}`
      : undefined);

  const numericWidth =
    typeof explicitWidth === "number"
      ? explicitWidth
      : Number(explicitWidth) || 0;

  const numericHeight =
    typeof explicitHeight === "number"
      ? explicitHeight
      : Number(explicitHeight) || 0;

  const hasIntrinsicSize = numericWidth > 0 && numericHeight > 0;

  const maxHeightExpr = inImageGroup ? "min(28rem, 50vh)" : "max(384px, 50vh)";

  const reservedImageStyle =
    reservedAspectRatio === undefined
      ? restAttributes.style
      : {
          ...restAttributes.style,
          aspectRatio: reservedAspectRatio,
          ...(hasIntrinsicSize && restAttributes.style?.width === undefined
            ? {
                width: `min(100%, ${numericWidth}px, calc(${maxHeightExpr} * ${numericWidth} / ${numericHeight}))`,
              }
            : null),
        };

  const eagerPreview =
    fastPreview !== null && (loading ?? imagePriority) === "eager";

  if (eagerPreview) {
    preload(fastPreview.src, {
      as: "image",
      imageSrcSet: fastPreview.srcSet,
      imageSizes: fastPreview.sizes,
      fetchPriority: fetchPriority ?? "high",
      crossOrigin: restAttributes.crossOrigin,
      referrerPolicy: restAttributes.referrerPolicy,
    });
  }

  const altText = typeof alt === "string" && alt.length > 0 ? alt : "Image";

  const openImagePreview = (element: HTMLImageElement | null) => {
    if (!element) {
      setExpandedImage({
        imagePlaceholders: [imageUrl],
        imageSources: [imageUrl],
        index: 0,
        placeholderUrl: imageUrl,
        url: imageUrl,
      });

      return;
    }

    element.focus({ preventScroll: true });

    if (openGallery) {
      openGallery(element);

      return;
    }

    const markdownElement = element.closest("[data-markdown-preview]");
    const images = Array.from(markdownElement?.querySelectorAll("img") ?? []);
    const imageIndex = images.indexOf(element);

    const imageSources = images.map(
      (image) =>
        image.getAttribute("data-markdown-image-original-src") ??
        image.getAttribute("src") ??
        image.src,
    );

    const imagePlaceholders = images.map(
      (image) => image.currentSrc || image.getAttribute("src") || image.src,
    );

    setExpandedImage({
      imagePlaceholders,
      imageSources,
      index: imageIndex,
      placeholderUrl:
        element.currentSrc || element.getAttribute("src") || imageUrl,
      url:
        element.getAttribute("data-markdown-image-original-src") ??
        element.getAttribute("src") ??
        imageUrl,
    });
  };

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <img
          ref={imgRef}
          {...restAttributes}
          width={explicitWidth}
          height={explicitHeight}
          style={reservedImageStyle}
          src={fastPreview?.src ?? imageUrl}
          srcSet={fastPreview?.srcSet ?? srcSet}
          sizes={fastPreview?.sizes ?? sizes}
          alt={typeof alt === "string" ? alt : "Image"}
          className={cn(
            "block h-auto max-w-full cursor-zoom-in object-contain",
            inImageGroup
              ? "max-h-[min(28rem,50vh)]"
              : "my-2 max-h-[max(384px,50vh)]",
          )}
          onLoad={(event) => {
            const img = event.currentTarget;

            if (img.naturalWidth > 0 && img.naturalHeight > 0) {
              rememberMarkdownImageBox(
                imageUrl,
                img.naturalWidth,
                img.naturalHeight,
              );
            }

            restAttributes.onLoad?.(event);
          }}
          loading={loading ?? imagePriority}
          decoding={eagerPreview ? "sync" : "async"}
          fetchPriority={
            fetchPriority ?? (imagePriority === "eager" ? "high" : undefined)
          }
          data-markdown-image=""
          data-markdown-image-offset={sourceOffset}
          data-markdown-image-original-src={fastPreview ? imageUrl : undefined}
          onPointerEnter={
            fastPreview
              ? () => prefetchImageUrl(buildFastLightboxImageUrl(imageUrl))
              : undefined
          }
          onPointerDown={
            fastPreview
              ? () => prefetchImageUrl(buildFastLightboxImageUrl(imageUrl))
              : undefined
          }
          tabIndex={0}
          aria-haspopup="dialog"
          onKeyDown={(event) => {
            if (
              (event.key === "Enter" || event.key === " ") &&
              !event.currentTarget.closest("a[href]")
            ) {
              event.preventDefault();
              openImagePreview(event.currentTarget);
            }
          }}
          onClick={(event) => {
            if (!event.currentTarget.closest("a[href]"))
              openImagePreview(event.currentTarget);
          }}
        />
      </ContextMenuTrigger>
      <ContextMenuContent
        size="compact"
        aria-label={truncateMenuLabel(`${altText} options`)}
      >
        <ContextMenuItem onSelect={() => openImagePreview(imgRef.current)}>
          <Icon name="Maximize2" aria-hidden="true" />
          View image
        </ContextMenuItem>
        <ContextMenuItem
          onSelect={() => {
            void copyToClipboardWithToast("", {
              imageUrl,
              successMessage: "Copied image",
              errorMessage: "Failed to copy image",
            });
          }}
        >
          <Icon name="Copy" aria-hidden="true" />
          Copy image
        </ContextMenuItem>
        <ContextMenuItem
          onSelect={() => {
            void copyToClipboardWithToast(imageUrl, {
              successMessage: "Copied image URL",
            });
          }}
        >
          <Icon name="Link" aria-hidden="true" />
          Copy image URL
        </ContextMenuItem>
        {isHttpOrHttpsUrl(imageUrl) ? (
          <ContextMenuItem
            onSelect={() => {
              window.open(imageUrl, "_blank", "noopener,noreferrer");
            }}
          >
            <Icon name="ExternalLink" aria-hidden="true" />
            Open in browser
          </ContextMenuItem>
        ) : null}
      </ContextMenuContent>
    </ContextMenu>
  );
}

function MarkdownHr(_props: MarkdownHrProps) {
  return <hr className="my-4 border-t border-border" />;
}

function parseMarkdownSourceColorScheme(media: string): Theme | null {
  const match = MARKDOWN_SOURCE_COLOR_SCHEME_MEDIA_PATTERN.exec(media);
  const colorScheme = match?.[1];

  if (colorScheme === "dark" || colorScheme === "light") {
    return colorScheme;
  }

  return null;
}

function resolveMarkdownSourceMedia(
  media: MarkdownSourceMedia,
  preferredTheme: Theme,
): MarkdownSourceMedia {
  if (!media) return media;

  const colorScheme = parseMarkdownSourceColorScheme(media);

  if (!colorScheme) return media;

  return colorScheme === preferredTheme ? "all" : "not all";
}

const EMPTY_THREAD_IDS: readonly string[] = [];

interface MarkdownMediaConfig {
  codeCollapse: MarkdownCodeCollapse;
  hasThreadMentions: boolean;
  requireRepo: boolean;
  imagePolicy: MarkdownImagePolicy;
  imageSourceOffset: number;
  linkRouting?: MarkdownLinkRouting;
  preferredTheme: Theme;
  rewriteLocalhostLinks: boolean;
  setExpandedImage: ExpandedMarkdownImageSetter;
  streaming: boolean;
}

const MarkdownMediaContext = createContext<MarkdownMediaConfig | null>(null);

function useMarkdownMediaConfig(): MarkdownMediaConfig {
  const config = useContext(MarkdownMediaContext);

  if (config === null) throw new Error("Markdown media requires a preview");

  return config;
}

function MarkdownCodeRenderer(props: MarkdownCodeProps) {
  const {
    codeCollapse,
    imageSourceOffset,
    imagePolicy,
    linkRouting,
    preferredTheme,
    rewriteLocalhostLinks,
    streaming,
  } = useMarkdownMediaConfig();

  return (
    <MarkdownCode
      {...props}
      codeCollapse={codeCollapse}
      codeFenceSourceOffset={imageSourceOffset}
      imagePolicy={imagePolicy}
      linkRouting={linkRouting}
      preferredTheme={preferredTheme}
      rewriteLocalhostLinks={rewriteLocalhostLinks}
      streaming={streaming}
    />
  );
}

function MarkdownImage({
  src,
  alt,
  className: _className,
  node,
  "data-markdown-image-offset": pieceOffset,
  ...imageAttributes
}: MarkdownImageProps) {
  const { imagePolicy, imageSourceOffset, setExpandedImage } =
    useMarkdownMediaConfig();

  if (imagePolicy === "alt-text") {
    return (
      <span data-markdown-image-fallback="">
        [Image: {typeof alt === "string" && alt.length > 0 ? alt : "image"}]
      </span>
    );
  }

  const sourceOffset = pieceOffset ?? node?.position?.start.offset;

  return (
    <MarkdownRenderedImage
      alt={alt}
      sourceOffset={
        sourceOffset === undefined
          ? undefined
          : imageSourceOffset + sourceOffset
      }
      imageAttributes={imageAttributes}
      setExpandedImage={setExpandedImage}
      src={src}
    />
  );
}

interface RawThreadIdLabelCandidate {
  end: number;
  start: number;
  threadId: string;
}

function flattenMarkdownLinkLabel(node: ReactNode): {
  codeRanges: ReadonlyArray<{ end: number; start: number }>;
  text: string;
} {
  const codeRanges: Array<{ end: number; start: number }> = [];
  let text = "";

  const append = (child: ReactNode): void => {
    if (typeof child === "string" || typeof child === "number") {
      text += String(child);

      return;
    }

    if (!isValidElement(child)) {
      Children.forEach(child, append);

      return;
    }

    const element = child as ReactElement<{ children?: ReactNode }>;

    const isCode =
      element.type === "code" || element.type === MarkdownCodeRenderer;

    const start = text.length;
    append(element.props.children);

    if (isCode && text.length > start) {
      codeRanges.push({ start, end: text.length });
    }
  };

  append(node);

  return { codeRanges, text };
}

function rawThreadIdLabelCandidates(
  node: ReactNode,
): RawThreadIdLabelCandidate[] {
  const flattened = flattenMarkdownLinkLabel(node);
  const candidates: RawThreadIdLabelCandidate[] = [];
  let offset = 0;

  for (const segment of splitRawThreadIdsInText(flattened.text)) {
    const start = offset;
    const end = start + segment.text.length;
    offset = end;

    if (
      segment.rawThreadId === null ||
      flattened.codeRanges.some(
        (range) => start < range.end && end > range.start,
      )
    ) {
      continue;
    }

    candidates.push({ start, end, threadId: segment.rawThreadId });
  }

  return candidates;
}

function renderLiftedMarkdownLinkLabel(
  node: ReactNode,
  anchorProps: Omit<
    MarkdownAnchorProps,
    "children" | "linkRouting" | "rewriteLocalhostLinks"
  >,
  candidates: readonly RawThreadIdLabelCandidate[],
  resourceById: ReadonlyMap<string, PromptTextMention["resource"]>,
  cursor: { value: number },
  linkRouting: MarkdownLinkRouting | undefined,
  rewriteLocalhostLinks: boolean,
): ReactNode {
  if (typeof node === "string" || typeof node === "number") {
    const text = String(node);
    const start = cursor.value;
    const end = start + text.length;
    cursor.value = end;

    const containedCandidates = candidates.filter(
      (candidate) => candidate.start >= start && candidate.end <= end,
    );

    if (containedCandidates.length === 0) {
      return (
        <MarkdownAnchor
          {...anchorProps}
          linkRouting={linkRouting}
          rewriteLocalhostLinks={rewriteLocalhostLinks}
        >
          {text}
        </MarkdownAnchor>
      );
    }

    const rendered: ReactNode[] = [];
    let localCursor = 0;

    for (const candidate of containedCandidates) {
      const candidateStart = candidate.start - start;
      const candidateEnd = candidate.end - start;

      if (candidateStart > localCursor) {
        rendered.push(
          <MarkdownAnchor
            key={`text:${localCursor}`}
            {...anchorProps}
            linkRouting={linkRouting}
            rewriteLocalhostLinks={rewriteLocalhostLinks}
          >
            {text.slice(localCursor, candidateStart)}
          </MarkdownAnchor>,
        );
      }

      const resource = resourceById.get(candidate.threadId);

      if (resource !== undefined) {
        rendered.push(
          <PromptMentionPill
            key={`${candidate.threadId}:${candidateStart}`}
            resource={resource}
            serializedText={candidate.threadId}
          />,
        );
      }

      localCursor = candidateEnd;
    }

    if (localCursor < text.length) {
      rendered.push(
        <MarkdownAnchor
          key={`text:${localCursor}`}
          {...anchorProps}
          linkRouting={linkRouting}
          rewriteLocalhostLinks={rewriteLocalhostLinks}
        >
          {text.slice(localCursor)}
        </MarkdownAnchor>,
      );
    }

    return rendered;
  }

  if (!isValidElement(node)) {
    return Children.map(node, (child) =>
      renderLiftedMarkdownLinkLabel(
        child,
        anchorProps,
        candidates,
        resourceById,
        cursor,
        linkRouting,
        rewriteLocalhostLinks,
      ),
    );
  }

  if (node.type === "code" || node.type === MarkdownCodeRenderer) {
    cursor.value += flattenMarkdownLinkLabel(node).text.length;

    return (
      <MarkdownAnchor
        {...anchorProps}
        linkRouting={linkRouting}
        rewriteLocalhostLinks={rewriteLocalhostLinks}
      >
        {node}
      </MarkdownAnchor>
    );
  }

  const element = node as ReactElement<{ children?: ReactNode }>;

  return cloneElement(
    element,
    undefined,
    renderLiftedMarkdownLinkLabel(
      element.props.children,
      anchorProps,
      candidates,
      resourceById,
      cursor,
      linkRouting,
      rewriteLocalhostLinks,
    ),
  );
}

function MarkdownLink(props: MarkdownAnchorProps) {
  const { hasThreadMentions, linkRouting, rewriteLocalhostLinks } =
    useMarkdownMediaConfig();

  const { node: _node, children, ...anchorProps } = props;

  const candidates = useMemo(
    () => (hasThreadMentions ? rawThreadIdLabelCandidates(children) : []),
    [children, hasThreadMentions],
  );

  const candidateThreadIds = useMemo(
    () =>
      candidates.length === 0
        ? EMPTY_THREAD_IDS
        : [...new Set(candidates.map((candidate) => candidate.threadId))],
    [candidates],
  );

  const resourceById = useRawThreadMentionResources(candidateThreadIds);

  const resolvedCandidates = candidates.filter((candidate) =>
    resourceById.has(candidate.threadId),
  );

  if (resolvedCandidates.length > 0) {
    return (
      <>
        {renderLiftedMarkdownLinkLabel(
          children,
          anchorProps,
          resolvedCandidates,
          resourceById,
          { value: 0 },
          linkRouting,
          rewriteLocalhostLinks,
        )}
      </>
    );
  }

  return (
    <MarkdownAnchor
      {...anchorProps}
      linkRouting={linkRouting}
      rewriteLocalhostLinks={rewriteLocalhostLinks}
    >
      {children}
    </MarkdownAnchor>
  );
}

function MarkdownVideo({
  node: _node,
  children,
  src,
  poster,
  controls = true,
  playsInline = true,
  preload = "metadata",
  width,
  height,
  title,
  "aria-label": label,
}: ComponentPropsWithoutRef<"video"> & ExtraProps) {
  const { imagePolicy } = useMarkdownMediaConfig();

  if (imagePolicy === "alt-text") {
    return <span>[Video: {label || title || "video"}]</span>;
  }

  return (
    <VideoPreview
      src={src}
      poster={poster}
      aria-label={label || title || "Video"}
      controls={controls}
      playsInline={playsInline}
      preload={preload}
      width={width}
      height={height}
      className={cn(
        "my-2 max-h-[max(384px,50vh)] max-w-full",
        !(Number(width) > 0 && Number(height) > 0) &&
          "aspect-video w-full object-contain",
      )}
    >
      {children}
    </VideoPreview>
  );
}

function MarkdownSource({
  media,
  node: _node,
  ...sourceProps
}: MarkdownSourceProps) {
  const { imagePolicy, preferredTheme } = useMarkdownMediaConfig();

  if (imagePolicy === "alt-text") {
    return null;
  }

  return (
    <source
      {...sourceProps}
      media={resolveMarkdownSourceMedia(media, preferredTheme)}
    />
  );
}

function MarkdownImageGroup({
  children,
  imageCount,
}: {
  children: ReactNode;
  imageCount: number;
}) {
  const { imagePolicy } = useMarkdownMediaConfig();

  if (imagePolicy === "alt-text") {
    return (
      <p className="mb-2 flex flex-wrap gap-x-2 gap-y-1 text-foreground last:mb-0">
        {children}
      </p>
    );
  }

  return (
    <div
      data-markdown-image-group=""
      data-markdown-image-count={String(imageCount)}
      className="my-2 last:mb-0"
    >
      <MarkdownImageGroupContext.Provider value>
        {children}
      </MarkdownImageGroupContext.Provider>
    </div>
  );
}

function MarkdownDiv({
  children,
  node: _node,
  "data-markdown-image-group": imageGroup,
  "data-markdown-image-count": imageCount,
  ...divProps
}: MarkdownDivProps) {
  if (imageGroup !== undefined) {
    const parsedCount = Number(imageCount);

    return (
      <MarkdownImageGroup imageCount={parsedCount >= 2 ? parsedCount : 2}>
        {children}
      </MarkdownImageGroup>
    );
  }

  return <div {...divProps}>{children}</div>;
}

function MarkdownReference(
  props: React.JSX.IntrinsicElements["omnyo-reference"],
) {
  const scope = useContext(ReferenceContext);
  const { linkRouting, requireRepo } = useMarkdownMediaConfig();
  const kind = props["data-kind"];
  const value = props["data-value"];

  const original = props["data-code"] ? (
    <code className="rounded bg-(--material-code) px-1.5 py-0.5 font-mono text-xs">
      {value}
    </code>
  ) : (
    value
  );

  if (!scope) return original;

  if (kind === "file" || kind === "folder") {
    const local = linkRouting?.localFile;

    if (!local) return original;

    const href =
      kind === "folder"
        ? resolveMarkdownDirectoryLink(
            value,
            local.absoluteLinks,
            local.relativeLinks,
          )
          ? value
          : null
        : resolveMarkdownLocalFileTarget(
            value,
            local.absoluteLinks,
            local.relativeLinks,
          )?.href;

    if (!href) return original;

    return (
      <MarkdownAnchor
        href={href}
        linkRouting={linkRouting}
        reference={{ kind, value }}
      />
    );
  }

  const repo =
    kind === "date" || (requireRepo && props["data-repo"] === undefined)
      ? null
      : scope.repository(props["data-repo"]);

  const reference = { kind, value, repo: repo ?? props["data-repo"] };
  const href = githubHref(reference, repo);

  if (href)
    return (
      <MarkdownPlainAnchor
        href={href}
        isAppRouteHref={false}
        reference={reference}
        linkRouting={linkRouting}
      />
    );

  return (
    <button
      type="button"
      className={REFERENCE_CLASS}
      {...scope.trigger({ kind, value, detail: referenceDetail(reference) })}
    >
      <ReferenceLabel reference={reference} />
    </button>
  );
}

const BASE_MARKDOWN_COMPONENTS: Components = {
  "omnyo-reference": MarkdownReference,
  "omnyo-reference-list": ReferenceList,
  a: MarkdownLink,
  blockquote: MarkdownBlockquote,
  code: MarkdownCodeRenderer,
  div: MarkdownDiv,
  h1: MarkdownH1,
  h2: MarkdownH2,
  h3: MarkdownH3,
  h4: MarkdownH4,
  h5: MarkdownH5,
  h6: MarkdownH6,
  hr: MarkdownHr,
  img: MarkdownImage,
  li: MarkdownListItem,
  ol: MarkdownOrderedList,
  p: MarkdownParagraph,
  pre: MarkdownPre,
  source: MarkdownSource,
  video: MarkdownVideo,
  table: MarkdownTable,
  td: MarkdownTableCell,
  th: MarkdownTableHeader,
  thead: MarkdownTableHead,
  ul: MarkdownUnorderedList,
};

function buildMarkdownComponents(
  threadMentions: MarkdownThreadMentions | undefined,
  promptMentions: ResolvedPromptMentions | undefined,
  hasMessageDirectives: boolean,
): Components {
  const components: Components = { ...BASE_MARKDOWN_COMPONENTS };

  if (threadMentions !== undefined) {
    components["omnyo-thread-mention"] = buildThreadMentionComponent({
      mentions: threadMentions.mentions,
    });
  }

  if (promptMentions !== undefined) {
    components["omnyo-prompt-mention"] = buildPromptMentionComponent({
      mentions: promptMentions.mentions,
      resolveMentionLink: promptMentions.resolveMentionLink,
    });
  }

  if (hasMessageDirectives) {
    components["omnyo-message-directive"] = MessageDirectiveElement;
  }

  return components;
}

function setMarkdownContentWidthVariable(
  element: HTMLElement,
  width: number,
): void {
  if (width <= 0) {
    return;
  }

  element.style.setProperty(MARKDOWN_CONTENT_WIDTH_VARIABLE, `${width}px`);
}

interface MarkdownTableGeometryRegistration {
  breakout: HTMLElement;
  clip: HTMLElement | null;
  content: HTMLElement;
  lastClipWidth: number;
  lastContentWidth: number;
  cachedParent: HTMLElement | null;
  cachedParentPaddingLeft: number;
  cachedParentPaddingRight: number;
}

type MarkdownTableBreakoutLimitMeasurement =
  | { kind: "remove" }
  | { kind: "set"; value: string }
  | { kind: "unchanged" };

interface MarkdownTableGeometryMeasurement {
  breakout: HTMLElement;
  breakoutLimit: MarkdownTableBreakoutLimitMeasurement;
  contentWidth: number;
}

const markdownTableRegistrationsByElement = new Map<
  HTMLElement,
  Set<MarkdownTableGeometryRegistration>
>();

let sharedMarkdownTableResizeObserver: ResizeObserver | null = null;

function entryInlineWidth(
  entry: ResizeObserverEntry | undefined,
): number | null {
  if (!entry) return null;

  return (
    entry.borderBoxSize?.[0]?.inlineSize ?? entry.contentRect?.width ?? null
  );
}

function measureMarkdownTableGeometry(
  registrations: Iterable<MarkdownTableGeometryRegistration>,
  observedWidths?: ReadonlyMap<HTMLElement, number>,
): void {
  const measurements: MarkdownTableGeometryMeasurement[] = [];

  for (const registration of registrations) {
    const { breakout, clip, content } = registration;

    const contentWidth =
      observedWidths?.get(content) ?? content.getBoundingClientRect().width;

    const clipWidth =
      clip === null ? -1 : (observedWidths?.get(clip) ?? clip.clientWidth);

    if (
      contentWidth === registration.lastContentWidth &&
      clipWidth === registration.lastClipWidth
    ) {
      continue;
    }

    registration.lastContentWidth = contentWidth;
    registration.lastClipWidth = clipWidth;
    measurements.push({
      breakout,
      breakoutLimit: readMarkdownTableBreakoutLimit(
        breakout,
        clip,
        registration,
      ),
      contentWidth,
    });
  }

  for (const { breakout, breakoutLimit, contentWidth } of measurements) {
    setMarkdownContentWidthVariable(breakout, contentWidth);
    applyMarkdownTableBreakoutLimit(breakout, breakoutLimit);
  }
}

function getSharedMarkdownTableResizeObserver(): ResizeObserver {
  sharedMarkdownTableResizeObserver ??= new ResizeObserver((entries) => {
    const registrations = new Set<MarkdownTableGeometryRegistration>();
    const observedWidths = new Map<HTMLElement, number>();

    for (const entry of entries) {
      if (!(entry.target instanceof HTMLElement)) continue;
      const width = entryInlineWidth(entry);

      if (width !== null) observedWidths.set(entry.target, width);

      for (const registration of markdownTableRegistrationsByElement.get(
        entry.target,
      ) ?? []) {
        registrations.add(registration);
      }
    }

    measureMarkdownTableGeometry(registrations, observedWidths);
  });

  return sharedMarkdownTableResizeObserver;
}

function observeMarkdownTableGeometry(
  registration: MarkdownTableGeometryRegistration,
): () => void {
  const elements =
    registration.clip === null || registration.clip === registration.content
      ? [registration.content]
      : [registration.content, registration.clip];

  const observer = getSharedMarkdownTableResizeObserver();

  for (const element of elements) {
    let registrations = markdownTableRegistrationsByElement.get(element);

    if (!registrations) {
      registrations = new Set();
      markdownTableRegistrationsByElement.set(element, registrations);
      observer.observe(element);
    }

    registrations.add(registration);
  }

  return () => {
    for (const element of elements) {
      const registrations = markdownTableRegistrationsByElement.get(element);
      registrations?.delete(registration);

      if (registrations?.size === 0) {
        markdownTableRegistrationsByElement.delete(element);
        sharedMarkdownTableResizeObserver?.unobserve(element);
      }
    }

    if (markdownTableRegistrationsByElement.size === 0) {
      sharedMarkdownTableResizeObserver?.disconnect();
      sharedMarkdownTableResizeObserver = null;
    }
  };
}

function useMarkdownTableContentWidthVariable(timeline: boolean) {
  const breakoutRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const breakout = breakoutRef.current;
    const content = breakout?.closest<HTMLElement>("[data-markdown-preview]");

    if (!breakout || !content) {
      return;
    }

    if (
      timeline &&
      (breakout.parentElement !== content ||
        !content.hasAttribute("data-assistant-markdown"))
    ) {
      return;
    }

    const clip = findHorizontalClipAncestor(content);

    const registration: MarkdownTableGeometryRegistration = {
      breakout,
      clip,
      content,
      lastClipWidth: -1,
      lastContentWidth: -1,
      cachedParent: null,
      cachedParentPaddingLeft: 0,
      cachedParentPaddingRight: 0,
    };

    if (typeof ResizeObserver === "undefined") {
      measureMarkdownTableGeometry([registration]);

      return;
    }

    return observeMarkdownTableGeometry(registration);
  }, [timeline]);

  return breakoutRef;
}

const HORIZONTAL_CLIP_OVERFLOW_VALUES = new Set([
  "hidden",
  "clip",
  "auto",
  "scroll",
]);

const horizontalClipAncestorCache = new WeakMap<
  HTMLElement,
  HTMLElement | null
>();

function findHorizontalClipAncestor(element: HTMLElement): HTMLElement | null {
  const cached = horizontalClipAncestorCache.get(element);

  if (cached !== undefined && (cached === null || cached.isConnected)) {
    return cached;
  }

  const pageViewport = element.closest<HTMLElement>(
    "[data-page-scroll-viewport]",
  );

  if (pageViewport !== null) {
    horizontalClipAncestorCache.set(element, pageViewport);

    return pageViewport;
  }

  let current: HTMLElement | null = element;
  let found: HTMLElement | null = null;

  while (current && current !== document.body) {
    if (
      HORIZONTAL_CLIP_OVERFLOW_VALUES.has(getComputedStyle(current).overflowX)
    ) {
      found = current;
      break;
    }

    current = current.parentElement;
  }

  horizontalClipAncestorCache.set(element, found);

  return found;
}

function readMarkdownTableBreakoutLimit(
  breakout: HTMLElement,
  clip: HTMLElement | null,
  registration?: MarkdownTableGeometryRegistration,
): MarkdownTableBreakoutLimitMeasurement {
  const parent = breakout.parentElement;

  if (!clip || !parent) {
    return { kind: "remove" };
  }

  let padLeft: number;
  let padRight: number;

  if (registration && registration.cachedParent === parent) {
    padLeft = registration.cachedParentPaddingLeft;
    padRight = registration.cachedParentPaddingRight;
  } else {
    const parentStyle = getComputedStyle(parent);
    padLeft = cssPixels(parentStyle.paddingLeft);
    padRight = cssPixels(parentStyle.paddingRight);

    if (registration) {
      registration.cachedParent = parent;
      registration.cachedParentPaddingLeft = padLeft;
      registration.cachedParentPaddingRight = padRight;
    }
  }

  const parentPaddingLeft =
    parent.getBoundingClientRect().left + parent.clientLeft + clip.scrollLeft;

  const parentLeft = parentPaddingLeft + padLeft;

  const parentRight = parentPaddingLeft + parent.clientWidth - padRight;

  const parentWidth = parentRight - parentLeft;

  if (parentWidth <= 0) {
    return { kind: "unchanged" };
  }

  const clipLeft = clip.getBoundingClientRect().left + clip.clientLeft;
  const clipRight = clipLeft + clip.clientWidth;

  const room = Math.max(
    0,
    Math.min(parentLeft - clipLeft, clipRight - parentRight),
  );

  return { kind: "set", value: `${parentWidth + 2 * room}px` };
}

function applyMarkdownTableBreakoutLimit(
  breakout: HTMLElement,
  measurement: MarkdownTableBreakoutLimitMeasurement,
): void {
  if (measurement.kind === "remove") {
    breakout.style.removeProperty(MARKDOWN_TABLE_BREAKOUT_LIMIT_VARIABLE);
  } else if (measurement.kind === "set") {
    breakout.style.setProperty(
      MARKDOWN_TABLE_BREAKOUT_LIMIT_VARIABLE,
      measurement.value,
    );
  }
}

function cssPixels(value: string): number {
  const parsed = Number.parseFloat(value);

  return Number.isFinite(parsed) ? parsed : 0;
}

const FRONTMATTER_PATTERN =
  /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

function splitMarkdownFrontmatter(markdown: string): {
  frontmatter: string | null;
  body: string;
} {
  const match = FRONTMATTER_PATTERN.exec(markdown);

  if (match === null) {
    return { frontmatter: null, body: markdown };
  }

  return { frontmatter: match[1], body: markdown.slice(match[0].length) };
}

const PREPROCESS_CACHE_MAX_ENTRIES = 32;

interface PreprocessMarkdownSourceOptions {
  normalizeLocalFileLinks: boolean;
  normalizePromptBlockquotes: boolean;
  messageDirectiveNames: ReadonlySet<string>;
  skipCache?: boolean;
}

interface PreprocessMarkdownSourceResult {
  frontmatter: string | null;
  body: string;
}

const preprocessMarkdownCache = new Map<
  string,
  PreprocessMarkdownSourceResult
>();

const directiveNamesKeyCache = new WeakMap<ReadonlySet<string>, string>();

function getDirectiveNamesKey(names: ReadonlySet<string>): string {
  const cached = directiveNamesKeyCache.get(names);

  if (cached !== undefined) return cached;
  const key = names.size === 0 ? "" : Array.from(names).sort().join("\u001f");
  directiveNamesKeyCache.set(names, key);

  return key;
}

function preprocessMarkdownSource(
  raw: string,
  {
    normalizeLocalFileLinks,
    normalizePromptBlockquotes,
    messageDirectiveNames,
    skipCache = false,
  }: PreprocessMarkdownSourceOptions,
): PreprocessMarkdownSourceResult {
  const cacheKey = skipCache
    ? null
    : `${normalizeLocalFileLinks ? 1 : 0}${normalizePromptBlockquotes ? 1 : 0}\u0000${getDirectiveNamesKey(messageDirectiveNames)}\u0000${raw}`;

  if (cacheKey !== null) {
    const cached = preprocessMarkdownCache.get(cacheKey);

    if (cached !== undefined) {
      preprocessMarkdownCache.delete(cacheKey);
      preprocessMarkdownCache.set(cacheKey, cached);

      return cached;
    }
  }

  const localNormalized = normalizeLocalFileLinks
    ? normalizeLocalFileMarkdownLinks(raw)
    : raw;

  const blockquoteNormalized = normalizePromptBlockquotes
    ? normalizePromptBlockquoteBoundaries(localNormalized)
    : localNormalized;

  const split = splitMarkdownFrontmatter(blockquoteNormalized);

  const result: PreprocessMarkdownSourceResult = {
    frontmatter: split.frontmatter,
    body: repairMessageDirectiveLines(
      normalizeMathFences(split.body),
      messageDirectiveNames,
    ),
  };

  if (cacheKey !== null) {
    preprocessMarkdownCache.set(cacheKey, result);

    if (preprocessMarkdownCache.size > PREPROCESS_CACHE_MAX_ENTRIES) {
      const oldest = preprocessMarkdownCache.keys().next().value;

      if (oldest !== undefined) preprocessMarkdownCache.delete(oldest);
    }
  }

  return result;
}

function MarkdownFrontmatter({ source }: { source: string }) {
  const lines = source.split("\n").filter((line) => line.trim().length > 0);

  if (lines.length === 0) {
    return null;
  }

  return (
    <div className="mb-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 border-l-2 border-border pl-3 text-xs leading-relaxed text-muted-foreground">
      {lines.map((line, index) => {
        const separator = line.indexOf(":");

        if (separator > 0 && !/^[\s-]/.test(line)) {
          const key = line.slice(0, separator).trim();
          const value = line.slice(separator + 1).trim();

          return (
            <div key={index} className="contents">
              <span className="font-medium text-muted-foreground">{key}</span>
              <span className="min-w-0 break-words">{value}</span>
            </div>
          );
        }

        return (
          <div
            key={index}
            className="col-span-2 whitespace-pre-wrap break-words text-muted-foreground"
          >
            {line}
          </div>
        );
      })}
    </div>
  );
}

const MARKDOWN_PIECE_LRU_MAX = 16;

const MARKDOWN_PIECE_LRU_MAX_CHARS = 150_000;

interface MarkdownPieceLruEntry {
  charLength: number;
  result: ResolvedMarkdownPieces | null;
}

const markdownPieceLru = new Map<string, MarkdownPieceLruEntry>();

let markdownPieceLruChars = 0;

const markdownConfigObjectIds = new WeakMap<object, number>();

let nextMarkdownConfigObjectId = 1;

function getMarkdownConfigObjectId(value: object | null | undefined): number {
  if (value === null || value === undefined) return 0;

  let id = markdownConfigObjectIds.get(value);

  if (id === undefined) {
    id = nextMarkdownConfigObjectId++;
    markdownConfigObjectIds.set(value, id);
  }

  return id;
}

function getCodeFenceLookupKey(lookup: CodeFenceLanguageLookup | null): string {
  if (lookup === null || lookup.size === 0) return "";

  if (lookup instanceof Set || lookup instanceof Map) {
    return Array.from(lookup.keys(), String).sort().join("\u001f");
  }

  return `#${getMarkdownConfigObjectId(lookup)}`;
}

function getAbsoluteLocalFileKey(
  routing: MarkdownAbsoluteLocalFileLinkRouting | undefined,
): string {
  if (routing === undefined) return "";

  return routing.kind === "trusted-host"
    ? "trusted-host"
    : `contained:${routing.rootPath}`;
}

function getRelativeLocalFileKey(
  routing: MarkdownRelativeLocalFileLinkRouting | undefined,
): string {
  if (routing === undefined) return "";

  return `${routing.baseDir}\u001f${routing.rootPath}`;
}

function getLocalImageRoutingKey(
  routing: MarkdownLocalImageRouting | undefined,
  body: string,
): string {
  if (routing === undefined) return "";

  const mayInvokeResolveSrc =
    body.includes("![") ||
    (body.includes("<") && /<(?:img|video)\b/iu.test(body));

  return [
    getAbsoluteLocalFileKey(routing.absolutePaths),
    getRelativeLocalFileKey(routing.relativePaths),
    mayInvokeResolveSrc
      ? `#${getMarkdownConfigObjectId(routing.resolveSrc)}`
      : "",
  ].join("\u001e");
}

function getLinkRoutingKey(
  routing: MarkdownLinkRouting | undefined,
  body: string,
): string {
  if (routing === undefined) return "";

  return [
    getAbsoluteLocalFileKey(routing.localFile?.absoluteLinks),
    getRelativeLocalFileKey(routing.localFile?.relativeLinks),
    getLocalImageRoutingKey(routing.localImage, body),
  ].join("\u001d");
}

function getMarkdownPieceLruKey({
  body,
  codeFenceRegistry,
  hasMessageDirectives,
  imagePolicy,
  linkRouting,
  mayRenderHtml,
  messageDirectiveNames,
  preferredTheme,
  rehypeKatexLoaded,
  references,
  rewriteLocalhostLinks,
  sourcePrefix,
  threadMentions,
  urlTransform,
}: {
  body: string;
  codeFenceRegistry: CodeFenceLanguageLookup | null;
  hasMessageDirectives: boolean;
  imagePolicy: MarkdownImagePolicy;
  linkRouting: MarkdownLinkRouting | undefined;
  mayRenderHtml: boolean;
  messageDirectiveNames: ReadonlySet<string>;
  preferredTheme: Theme;
  rehypeKatexLoaded: boolean;
  references: boolean;
  rewriteLocalhostLinks: boolean;
  sourcePrefix: string;
  threadMentions: MarkdownThreadMentions | undefined;
  urlTransform: UrlTransform | undefined;
}): string {
  const threadMentionsKey =
    threadMentions === undefined
      ? ""
      : threadMentions.mentions.length === 0
        ? threadMentions.preserveSoftBreaks
          ? "1"
          : "0"
        : `${threadMentions.preserveSoftBreaks ? "1" : "0"}:#${getMarkdownConfigObjectId(threadMentions.mentions)}`;

  return [
    preferredTheme,
    imagePolicy,
    rewriteLocalhostLinks ? "1" : "0",
    mayRenderHtml ? "1" : "0",
    hasMessageDirectives ? "1" : "0",
    threadMentionsKey,
    references ? "1" : "0",
    rehypeKatexLoaded ? "1" : "0",
    sourcePrefix,
    getLinkRoutingKey(linkRouting, body),
    getDirectiveNamesKey(messageDirectiveNames),
    getCodeFenceLookupKey(codeFenceRegistry),
    urlTransform === undefined
      ? ""
      : `#${getMarkdownConfigObjectId(urlTransform)}`,
    body,
  ].join("\0");
}

function getMarkdownPieceLruEntry(
  key: string,
): MarkdownPieceLruEntry | undefined {
  const existing = markdownPieceLru.get(key);

  if (existing === undefined) return undefined;
  markdownPieceLru.delete(key);
  markdownPieceLru.set(key, existing);

  return existing;
}

function setMarkdownPieceLruEntry(
  key: string,
  charLength: number,
  result: ResolvedMarkdownPieces | null,
): void {
  const previous = markdownPieceLru.get(key);

  if (previous !== undefined) {
    markdownPieceLruChars -= previous.charLength;
    markdownPieceLru.delete(key);
  }

  if (charLength > MARKDOWN_PIECE_LRU_MAX_CHARS) return;

  markdownPieceLru.set(key, { charLength, result });
  markdownPieceLruChars += charLength;

  while (
    markdownPieceLru.size > MARKDOWN_PIECE_LRU_MAX ||
    markdownPieceLruChars > MARKDOWN_PIECE_LRU_MAX_CHARS
  ) {
    const oldest = markdownPieceLru.entries().next().value;

    if (oldest === undefined) break;
    markdownPieceLruChars -= oldest[1].charLength;
    markdownPieceLru.delete(oldest[0]);
  }
}

function MarkdownPreviewComponent({
  allowHtml = false,
  className,
  content,
  disableGlobalCache = false,
  sourcePrefix = "",
  imagePolicy = "render",
  incrementalBlocks = false,
  streamingTail = false,
  streamingTailOwner,
  streamingWords = false,
  linkRouting,
  threadMentions,
  promptMentions,
  messageDirectives,
  urlTransform,
}: MarkdownPreviewProps) {
  const preferredTheme = usePreferredTheme();
  const [rewriteLocalhostLinks] = useRewriteLocalhostLinksPreference();
  const timeline = useContext(MarkdownTablesContainedContext);

  useLayoutEffect(() => {
    if (streamingTail && streamingTailOwner !== undefined) {
      rememberStreamedMarkdownOwner(streamingTailOwner);
    }
  }, [streamingTail, streamingTailOwner]);

  const [expandedImage, setExpandedImage] =
    useState<ExpandedMarkdownImage | null>(null);

  const [markdownPieceCache] = useState(createMarkdownPieceCache);

  useEffect(() => {
    return () => {
      clearMarkdownPieceCache(markdownPieceCache);
    };
  }, [markdownPieceCache]);
  const mayRenderHtml = allowHtml && content.includes("<");

  const usesIncrementalBlocks =
    incrementalBlocks && promptMentions === undefined;

  const localFileRouting = linkRouting?.localFile;
  const localImageRouting = linkRouting?.localImage;

  const normalizeLocalFileLinks =
    localFileRouting !== undefined || localImageRouting !== undefined;

  const messageDirectiveRegistry = messageDirectives?.registry;

  const messageDirectiveNames = useMemo(() => {
    const names = new Set<string>();

    for (const [name, entry] of messageDirectiveRegistry ?? []) {
      if (entry.status === "ok") names.add(name);
    }

    return names;
  }, [messageDirectiveRegistry]);

  const imageSourceOffset = useMemo(
    () =>
      sourcePrefix.length === 0
        ? 0
        : preprocessMarkdownSource(sourcePrefix, {
            normalizeLocalFileLinks,
            normalizePromptBlockquotes: false,
            messageDirectiveNames,
          }).body.length,
    [sourcePrefix, normalizeLocalFileLinks, messageDirectiveNames],
  );

  const promptMentionSubstitution = useMemo(
    () =>
      promptMentions
        ? substitutePromptMentions(content, promptMentions.mentions)
        : null,
    [content, promptMentions],
  );

  const resolvedPromptMentions = useMemo<ResolvedPromptMentions | undefined>(
    () =>
      promptMentions && promptMentionSubstitution
        ? {
            mentions: promptMentionSubstitution.mentions,
            resolveMentionLink: promptMentions.resolveMentionLink,
          }
        : undefined,
    [promptMentions, promptMentionSubstitution],
  );

  const substitutedContent = promptMentionSubstitution?.content ?? content;

  const { frontmatter, body } = useMemo(
    () =>
      preprocessMarkdownSource(substitutedContent, {
        normalizeLocalFileLinks,
        normalizePromptBlockquotes: promptMentions !== undefined,
        messageDirectiveNames,
        skipCache: streamingTail,
      }),
    [
      substitutedContent,
      normalizeLocalFileLinks,
      promptMentions,
      messageDirectiveNames,
      streamingTail,
    ],
  );

  const messageDirectiveMounts = useMemo(() => {
    if (messageDirectives === undefined) {
      return null;
    }

    const mounts: MountedMessageDirective[] = [];

    return {
      mounts,
      message: messageDirectives.message,
      openWorkspaceFile: messageDirectives.openWorkspaceFile,
      openThreadPanel: messageDirectives.openThreadPanel,
      registry: messageDirectives.registry,
    };
  }, [messageDirectives]);

  const markdownComponents = useMemo(
    () =>
      buildMarkdownComponents(
        threadMentions,
        resolvedPromptMentions,
        messageDirectiveMounts !== null,
      ),
    [threadMentions, resolvedPromptMentions, messageDirectiveMounts],
  );

  const hasMessageDirectives = messageDirectiveMounts !== null;

  const baseRemarkPlugins = useMemo((): MarkdownRemarkPlugins => {
    const plugins: MarkdownRemarkPlugins = [
      remarkGfm,
      [remarkMath, { singleDollarTextMath: false }],
    ];

    if (
      threadMentions?.preserveSoftBreaks === true ||
      promptMentions !== undefined
    ) {
      plugins.push(remarkBreaks);
    }

    plugins.push(remarkMarkdownAlerts);

    if (threadMentions !== undefined) {
      plugins.push(remarkThreadMentions);
    }

    if (promptMentions !== undefined) {
      plugins.push(remarkPromptMentions);
    }

    if (hasMessageDirectives) {
      plugins.push(remarkDirective);
    }

    return plugins;
  }, [threadMentions, promptMentions, hasMessageDirectives]);

  const codeFenceRegistry = useCodeFenceLanguages();

  const remarkPlugins = useMemo((): MarkdownRemarkPlugins => {
    const plugins: MarkdownRemarkPlugins = [...baseRemarkPlugins];

    if (messageDirectiveMounts !== null) {
      plugins.push([
        remarkMessageDirectives,
        {
          indexBase: 0,
          limit: MESSAGE_DIRECTIVE_MOUNT_LIMIT,
          mounts: messageDirectiveMounts.mounts,
          registry: messageDirectiveMounts.registry,
        },
      ]);
    }

    if (codeFenceRegistry !== null) {
      plugins.push([
        remarkCodeFenceRenderers,
        { registry: codeFenceRegistry, sourceOffset: 0 },
      ]);
    }

    return plugins;
  }, [baseRemarkPlugins, messageDirectiveMounts, codeFenceRegistry]);

  const resolvedUrlTransform = useMemo(
    () =>
      localFileRouting || localImageRouting
        ? buildLocalAwareUrlTransform(
            urlTransform,
            localFileRouting,
            localImageRouting,
          )
        : urlTransform,
    [localFileRouting, localImageRouting, urlTransform],
  );

  const rehypeKatex = useRehypeKatex(markdownMayContainMath(body));

  const references =
    useContext(ReferenceContext) !== null && threadMentions !== undefined;

  const rehypePlugins = useMemo((): MarkdownRehypePlugins => {
    const plugins = resolveRehypePlugins(rehypeKatex);

    return references ? [...plugins, rehypeMessageReferences] : plugins;
  }, [rehypeKatex, references]);

  const documentRehypePlugins = useMemo(
    () => [...rehypePlugins, ...MARKDOWN_LEADING_REHYPE_PLUGINS],
    [rehypePlugins],
  );

  const mediaRenderConfig = useMemo(
    () => ({
      imagePolicy,
      linkRouting,
      preferredTheme,
      rewriteLocalhostLinks,
    }),
    [imagePolicy, linkRouting, preferredTheme, rewriteLocalhostLinks],
  );

  const markdownPieceRenderConfig = useMemo(
    (): MarkdownPieceRenderConfig => ({
      codeFenceRendererRegistry: codeFenceRegistry,
      components: markdownComponents,
      leadingRehypePlugins: MARKDOWN_LEADING_REHYPE_PLUGINS,
      mediaConfig: mediaRenderConfig,
      messageDirectiveRegistry: messageDirectiveMounts?.registry ?? null,
      rehypePlugins,
      remarkPlugins: baseRemarkPlugins,
      urlTransform: resolvedUrlTransform,
    }),
    [
      codeFenceRegistry,
      markdownComponents,
      mediaRenderConfig,
      messageDirectiveMounts,
      rehypePlugins,
      baseRemarkPlugins,
      resolvedUrlTransform,
    ],
  );

  const workerRenderConfig = useMemo(
    () => ({
      render: markdownPieceRenderConfig,
      mediaConfig: mediaRenderConfig,
      sourcePrefix,
      owner: streamingTailOwner,
    }),
    [
      markdownPieceRenderConfig,
      mediaRenderConfig,
      sourcePrefix,
      streamingTailOwner,
    ],
  );

  const usesWorker =
    body.length > (streamingTail ? 100_000 : 20_000) &&
    !content.includes("<") &&
    !body.includes("::") &&
    (streamingTail
      ? usesIncrementalBlocks && findMarkdownPieceCandidates(body).length === 0
      : promptMentions === undefined);

  // INVARIANT: Remark transforms mutate the parsed tree. Link handlers and display settings do not.
  const workerParseConfig = useMemo(
    () => ({
      baseRemarkPlugins,
      codeFenceRegistry,
      messageDirectiveRegistry,
      sourcePrefix,
      streamingTailOwner,
    }),
    [
      baseRemarkPlugins,
      codeFenceRegistry,
      messageDirectiveRegistry,
      sourcePrefix,
      streamingTailOwner,
    ],
  );

  const prepared = usePreparedMarkdownParse({
    config: workerParseConfig,
    directives: hasMessageDirectives,
    enabled: usesWorker,
    source: body,
  });

  const [committedRender, setCommittedRender] =
    useState<CommittedMarkdownRender | null>(null);

  const prior = committedRender;

  const appendsPrior =
    prior !== null &&
    (streamingTail || prior.content === content) &&
    prior.owner === streamingTailOwner &&
    prior.sourcePrefix === sourcePrefix &&
    content.startsWith(prior.content) &&
    body.startsWith(prior.source);

  const preparedForRender =
    prepared ??
    (usesWorker &&
    appendsPrior &&
    prior.config !== workerRenderConfig &&
    prior.prepared?.directives === hasMessageDirectives
      ? prior.prepared
      : null);

  const preparedChildren = useMemo(() => {
    if (preparedForRender === null) return null;
    const source = preparedForRender.source;

    const element = ReactMarkdown({
      children: source,
      components: markdownComponents,
      rehypePlugins: documentRehypePlugins,
      remarkPlugins: [
        ...remarkPlugins,
        [
          remarkPreparedMarkdown,
          {
            source,
            directives: hasMessageDirectives,
            prepared: preparedForRender,
          },
        ],
      ],
      urlTransform: resolvedUrlTransform,
    });

    if (
      element.type !== Fragment ||
      !isValidElement<{ children?: ReactNode }>(element)
    ) {
      return [element];
    }

    const children = element.props.children;

    return Array.isArray(children) ? children : [children];
  }, [
    documentRehypePlugins,
    hasMessageDirectives,
    markdownComponents,
    preparedForRender,
    remarkPlugins,
    resolvedUrlTransform,
  ]);

  const markdownPieceLruKey = useMemo(() => {
    if (
      !usesIncrementalBlocks ||
      usesWorker ||
      streamingTail ||
      disableGlobalCache
    )
      return null;

    return getMarkdownPieceLruKey({
      body,
      codeFenceRegistry,
      hasMessageDirectives,
      imagePolicy,
      linkRouting,
      mayRenderHtml,
      messageDirectiveNames,
      preferredTheme,
      rehypeKatexLoaded: rehypeKatex !== null,
      references,
      rewriteLocalhostLinks,
      sourcePrefix,
      threadMentions,
      urlTransform,
    });
  }, [
    body,
    codeFenceRegistry,
    disableGlobalCache,
    hasMessageDirectives,
    imagePolicy,
    linkRouting,
    mayRenderHtml,
    messageDirectiveNames,
    preferredTheme,
    rehypeKatex,
    rewriteLocalhostLinks,
    references,
    sourcePrefix,
    streamingTail,
    threadMentions,
    urlTransform,
    usesIncrementalBlocks,
    usesWorker,
  ]);

  const markdownPieces = useMemo(() => {
    if (!usesIncrementalBlocks || usesWorker) return null;

    if (markdownPieceLruKey !== null) {
      const cached = getMarkdownPieceLruEntry(markdownPieceLruKey);

      if (cached !== undefined) {
        return cached.result;
      }

      const result = mayRenderHtml
        ? resolveMarkdownPiecesUnlessHtml(
            markdownPieceCache,
            markdownPieceRenderConfig,
            body,
          )
        : resolveMarkdownPieces(
            markdownPieceCache,
            markdownPieceRenderConfig,
            body,
          );

      setMarkdownPieceLruEntry(markdownPieceLruKey, body.length, result);

      return result;
    }

    return mayRenderHtml
      ? resolveMarkdownPiecesUnlessHtml(
          markdownPieceCache,
          markdownPieceRenderConfig,
          body,
        )
      : resolveMarkdownPieces(
          markdownPieceCache,
          markdownPieceRenderConfig,
          body,
        );
  }, [
    body,
    markdownPieceCache,
    markdownPieceLruKey,
    markdownPieceRenderConfig,
    mayRenderHtml,
    usesIncrementalBlocks,
    usesWorker,
  ]);

  const rendersHtml = mayRenderHtml && markdownPieces === null;

  const retainedChildren =
    appendsPrior && prior.config === workerRenderConfig ? prior.children : null;

  const Markdown = rendersHtml ? LazyMarkdownHtml : ReactMarkdown;

  const currentMarkdown = useMemo(() => {
    if (usesWorker) return preparedChildren;

    if (markdownPieces !== null) return markdownPieces.children;

    return (
      <Markdown
        rehypePlugins={documentRehypePlugins}
        remarkPlugins={remarkPlugins}
        components={markdownComponents}
        urlTransform={resolvedUrlTransform}
      >
        {body}
      </Markdown>
    );
  }, [
    body,
    documentRehypePlugins,
    Markdown,
    markdownComponents,
    markdownPieces,
    preparedChildren,
    remarkPlugins,
    resolvedUrlTransform,
    usesWorker,
  ]);

  const markdownChildren = currentMarkdown ?? retainedChildren;
  const fadesStreamingWords = streamingTail && streamingWords;

  const visibleMarkdown = useMemo(
    () =>
      fadesStreamingWords && markdownChildren !== null
        ? wrapStreamingTailWords(markdownChildren)
        : markdownChildren,
    [fadesStreamingWords, markdownChildren],
  );

  const renderedMarkdown = visibleMarkdown ?? (
    <span role="status">Rendering message…</span>
  );

  if (
    streamingTail &&
    (usesWorker || body.length >= 80_000) &&
    currentMarkdown !== null &&
    (!usesWorker || prepared !== null) &&
    (committedRender?.config !== workerRenderConfig ||
      committedRender.content !== content ||
      committedRender.source !== body ||
      committedRender.children !== currentMarkdown)
  ) {
    setCommittedRender({
      config: workerRenderConfig,
      content,
      owner: streamingTailOwner,
      prepared,
      source: body,
      sourcePrefix,
      children: currentMarkdown,
    });
  }

  useEffect(() => {
    if (!streamingTail && !usesWorker && committedRender !== null) {
      setCommittedRender(null);
    }
  }, [committedRender, streamingTail, usesWorker]);

  const leadParagraph =
    timeline &&
    streamingTailOwner !== undefined &&
    sourcePrefix === "" &&
    (!streamingTail || hasSettledFirstMarkdownBlock(body));

  const codeCollapse = resolveMarkdownCodeCollapse(
    streamingTailOwner,
    streamingTail,
    timeline,
  );

  const imageSources = expandedImage?.imageSources;
  const expandedImageIndex = expandedImage?.index ?? -1;

  const hasImageNavigation =
    expandedImageIndex !== -1 && (imageSources?.length ?? 0) > 1;

  useEffect(() => {
    if (
      expandedImageIndex === -1 ||
      imageSources === undefined ||
      imageSources.length <= 1
    )
      return;

    const prevIndex = getWrappedImageIndex({
      currentIndex: expandedImageIndex,
      direction: "previous",
      itemCount: imageSources.length,
    });

    const nextIndex = getWrappedImageIndex({
      currentIndex: expandedImageIndex,
      direction: "next",
      itemCount: imageSources.length,
    });

    const prevSource = imageSources[prevIndex];
    const nextSource = imageSources[nextIndex];
    prefetchImageUrl(
      prevSource === undefined
        ? undefined
        : buildFastLightboxImageUrl(prevSource),
    );
    prefetchImageUrl(
      nextSource === undefined
        ? undefined
        : buildFastLightboxImageUrl(nextSource),
    );
  }, [expandedImageIndex, imageSources]);

  const stepExpandedImage = (direction: "previous" | "next") => {
    if (expandedImageIndex === -1 || imageSources === undefined) return;

    const nextIndex = getWrappedImageIndex({
      currentIndex: expandedImageIndex,
      direction,
      itemCount: imageSources.length,
    });

    const nextImageSource = imageSources[nextIndex];
    const nextPlaceholderUrl = expandedImage?.imagePlaceholders?.[nextIndex];
    setExpandedImage(
      nextImageSource === undefined
        ? null
        : {
            imagePlaceholders: expandedImage?.imagePlaceholders,
            imageSources,
            index: nextIndex,
            placeholderUrl: nextPlaceholderUrl,
            url: nextImageSource,
          },
    );
  };

  const directiveMountsValue = useMemo(
    () => ({
      mounts:
        markdownPieces?.mounts ??
        messageDirectiveMounts?.mounts ??
        EMPTY_MOUNTED_MESSAGE_DIRECTIVES,
      render: messageDirectiveMounts,
      streamingTail,
    }),
    [markdownPieces?.mounts, messageDirectiveMounts, streamingTail],
  );

  const hasThreadMentions = threadMentions !== undefined;

  const prefixRequiresRepo = useMemo(
    () => references && requiresRepositoryName(sourcePrefix),
    [references, sourcePrefix],
  );

  const requireRepo = useMemo(
    () => prefixRequiresRepo || (references && requiresRepositoryName(body)),
    [prefixRequiresRepo, references, body],
  );

  const mediaConfigValue = useMemo<MarkdownMediaConfig>(
    () => ({
      codeCollapse,
      hasThreadMentions,
      requireRepo,
      imagePolicy,
      imageSourceOffset,
      linkRouting,
      preferredTheme,
      rewriteLocalhostLinks,
      setExpandedImage,
      streaming: streamingTail,
    }),
    [
      codeCollapse,
      hasThreadMentions,
      requireRepo,
      imagePolicy,
      imageSourceOffset,
      linkRouting,
      preferredTheme,
      rewriteLocalhostLinks,
      setExpandedImage,
      streamingTail,
    ],
  );

  return (
    <>
      <div
        data-markdown-preview=""
        data-assistant-markdown={
          timeline && streamingTailOwner !== undefined ? "" : undefined
        }
        className={cn(
          "max-w-none break-words text-sm leading-relaxed text-foreground",
          className,
        )}
      >
        {frontmatter !== null ? (
          <MarkdownFrontmatter source={frontmatter} />
        ) : null}
        <MessageDirectiveMountsContext.Provider value={directiveMountsValue}>
          <MarkdownMediaContext.Provider value={mediaConfigValue}>
            <MarkdownLeadParagraphContext.Provider value={leadParagraph}>
              {threadMentions === undefined ? (
                renderedMarkdown
              ) : (
                <RawThreadMentionBatchProvider>
                  {renderedMarkdown}
                </RawThreadMentionBatchProvider>
              )}
            </MarkdownLeadParagraphContext.Provider>
          </MarkdownMediaContext.Provider>
        </MessageDirectiveMountsContext.Provider>
      </div>

      <ImageLightbox
        imageSrc={
          expandedImage ? buildFastLightboxImageUrl(expandedImage.url) : null
        }
        fullResolutionSrc={expandedImage?.url ?? null}
        placeholderSrc={expandedImage?.placeholderUrl ?? null}
        imageAlt="Expanded image"
        title="Expanded image preview"
        hasMultipleImages={hasImageNavigation}
        onPrevious={() => stepExpandedImage("previous")}
        onNext={() => stepExpandedImage("next")}
        onClose={() => setExpandedImage(null)}
      />
    </>
  );
}

export const MarkdownPreview = memo(
  MarkdownPreviewComponent,
  areMarkdownPreviewPropsEqual,
);

MarkdownPreview.displayName = "MarkdownPreview";
