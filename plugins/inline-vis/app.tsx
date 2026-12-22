import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { Skeleton } from "@/components/ui/skeleton";
import {
  definePluginApp,
  Markdown,
  experimental_useAppNavigate,
  useRpc,
  useSettings,
  type ExperimentalCodeFenceRendererProps,
  type PluginMessageDirectiveProps,
  type MarkdownProps,
} from "@omnyo/plugin-sdk/app";
import {
  resolveDirectiveAttributes,
  type DirectiveAttributes,
} from "./directive-attributes";
import {
  FRAME_HEIGHT_BEFORE_FIRST_REPORT,
  FRAME_MAX_HEIGHT,
  FRAME_MIN_HEIGHT,
  MAX_FENCE_CHARACTERS,
  frameDocument,
  frameHeight,
  frameResult,
  frameThemeMessage,
  readFrameContentHeight,
  readFrameContentWidth,
  readFrameLinkRequest,
  readFrameScrollInput,
} from "./frame";
import {
  listenToFrame,
  rememberFrameHeight,
  rememberedFrameHeight,
  useFrameLive,
} from "./frame-runtime";
import type { inlineVisRpcContract } from "./server.js";
import { useFrameTheme } from "./theme";
import { InteractiveReply } from "./interactive-reply";
import { REPLY_LANGUAGE } from "./reply-spec";

type PreviewSource = "workspace" | "thread-storage";

type PreviewTarget = NonNullable<
  MarkdownProps["experimental_document"]
>["target"];

type LoadState =
  | { status: "missing-file" }
  | { status: "invalid-height"; message: string }
  | { status: "loading"; file: string }
  | {
      status: "ready";
      kind: "html";
      file: string;
      source: PreviewSource;
      target: PreviewTarget;
      url: string;
      content: string;
      sha256: string;
    }
  | {
      status: "ready";
      kind: "markdown";
      file: string;
      source: PreviewSource;
      target: PreviewTarget;
      rootPath: string;
      content: string;
    }
  | { status: "error"; file: string; message: string };

type ReadyPreview = Extract<LoadState, { status: "ready" }>;

type PreviewCache = Map<string, ReadyPreview>;

const MAX_CACHED_PREVIEWS = 8;

const INLINE_VIS_REVALIDATE_MS = 5 * 60_000;

const previewFetchedAt = new WeakMap<object, number>();

const MAX_REMEMBERED_EXPANDED_DOCUMENTS = 200;

function rememberBounded<Value>(
  cache: Map<string, Value>,
  key: string,
  value: Value,
  limit: number,
): void {
  cache.delete(key);
  cache.set(key, value);

  while (cache.size > limit) {
    const oldest = cache.keys().next().value;

    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

const DOCUMENT_PREVIEW_HEIGHT_PX = 256;

const DOCUMENT_PREVIEW_SLACK_PX = 64;

const DOCUMENT_COPIED_MS = 1_500;

function parseRequestedHeight(
  value: string | undefined,
): number | null | "invalid" {
  const normalized = value?.trim() ?? "";

  if (normalized.length === 0) return null;

  if (!/^\d+$/.test(normalized)) return "invalid";
  const height = Number(normalized);

  return height >= FRAME_MIN_HEIGHT && height <= FRAME_MAX_HEIGHT
    ? height
    : "invalid";
}

function isHtmlFile(file: string): boolean {
  return /\.html?$/i.test(file);
}

const DOCUMENT_ACTION_CLASS =
  "inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

function splitDocumentPath(file: string): { name: string; folder: string } {
  const separator = Math.max(file.lastIndexOf("/"), file.lastIndexOf("\\"));

  return separator === -1
    ? { name: file, folder: "" }
    : { name: file.slice(separator + 1), folder: file.slice(0, separator) };
}

function DocumentCard({
  file,
  actions,
  footer,
  children,
}: {
  file: string;
  actions: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const { name, folder } = splitDocumentPath(file);

  return (
    <section
      aria-label={file}
      className="@container/page my-2 min-w-0 max-w-full overflow-hidden rounded-2xl border border-border bg-background"
    >
      <header className="flex items-center gap-2 border-b border-border py-1.5 pl-3 pr-1.5">
        <Icon
          name="FileText"
          aria-hidden
          className="size-3.5 shrink-0 text-subtle-foreground"
        />
        <div className="flex min-w-0 flex-1 items-baseline gap-2 text-xs">
          <span
            title={file}
            className="min-w-0 flex-1 truncate font-medium text-foreground"
          >
            {name}
          </span>
          {folder.length === 0 ? null : (
            <span className="hidden min-w-0 flex-1 truncate text-subtle-foreground @md/page:block">
              {folder}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-0.5">{actions}</div>
      </header>
      {children}
      {footer}
    </section>
  );
}

function CopyDocumentAction({
  file,
  content,
}: {
  file: string;
  content: string;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), DOCUMENT_COPIED_MS);

    return () => window.clearTimeout(timer);
  }, [copied]);

  return (
    <button
      type="button"
      aria-label={`Copy ${file}`}
      title={copied ? "Copied" : "Copy Markdown"}
      className={DOCUMENT_ACTION_CLASS}
      onClick={() => {
        void navigator.clipboard.writeText(content).then(
          () => setCopied(true),
          () => undefined,
        );
      }}
    >
      <Icon name={copied ? "Check" : "Copy"} aria-hidden className="size-3.5" />
    </button>
  );
}

const expandedDocuments = new Map<string, true>();

function MarkdownDocument({
  file,
  content,
  previewHeight,
  rememberKey,
  actions,
  children,
}: {
  file: string;
  content: string;
  previewHeight: number;
  rememberKey: string;
  actions: ReactNode;
  children: ReactNode;
}) {
  const [expanded, setExpanded] = useState(() =>
    expandedDocuments.has(rememberKey),
  );

  const [contentHeight, setContentHeight] = useState<number | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = contentRef.current;

    if (element === null || typeof ResizeObserver === "undefined") return;

    const observer = new ResizeObserver(() => {
      setContentHeight(element.getBoundingClientRect().height);
    });

    observer.observe(element);

    return () => observer.disconnect();
  }, []);

  const collapsible =
    contentHeight !== null &&
    contentHeight > previewHeight + DOCUMENT_PREVIEW_SLACK_PX;

  const clamped = contentHeight === null || (collapsible && !expanded);

  const toggle = () => {
    const next = !expanded;
    setExpanded(next);

    if (next) {
      rememberBounded(
        expandedDocuments,
        rememberKey,
        true,
        MAX_REMEMBERED_EXPANDED_DOCUMENTS,
      );
    } else {
      expandedDocuments.delete(rememberKey);
    }
  };

  return (
    <DocumentCard
      file={file}
      actions={
        <>
          <CopyDocumentAction file={file} content={content} />
          {actions}
        </>
      }
      footer={
        collapsible ? (
          <button
            type="button"
            aria-expanded={expanded}
            className="flex min-h-11 w-full cursor-pointer items-center justify-center gap-1 border-t border-border py-1.5 text-xs text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
            onClick={toggle}
          >
            {expanded ? "Show less" : "Show more"}
            <Icon
              name="ChevronDown"
              aria-hidden
              className={cn(
                "size-3.5 transition-transform duration-(--motion-duration-base) ease-in-out",
                expanded && "rotate-180",
              )}
            />
          </button>
        ) : undefined
      }
    >
      <div
        data-inline-vis-document=""
        role="region"
        aria-label={`Document ${file}`}
        tabIndex={clamped ? undefined : 0}
        className={cn(
          "@container/page relative min-w-0 max-w-full overscroll-contain",
          clamped
            ? "overflow-hidden"
            : "overflow-auto focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring",
        )}
        style={{
          maxHeight: clamped ? `min(${previewHeight}px, 70svh)` : "70svh",
        }}
      >
        <div ref={contentRef} className="px-4 py-3">
          {children}
        </div>
        {collapsible && !expanded ? (
          <span
            aria-hidden
            className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-background to-transparent"
          />
        ) : null}
      </div>
    </DocumentCard>
  );
}

const FRAME_OPEN_ACTION_CLASS =
  "flex size-11 cursor-pointer items-center justify-center rounded-md border border-border bg-background/90 text-muted-foreground shadow-xs transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

function isModifiedClick(event: ReactMouseEvent<HTMLAnchorElement>): boolean {
  return (
    event.button !== 0 ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey
  );
}

function newPageClickHint(): string {
  const platform = typeof navigator === "undefined" ? "" : navigator.platform;

  return /Mac|iPhone|iPad/.test(platform) ? "⌘-click" : "Ctrl-click";
}

function OpenPreviewAction({
  file,
  pageUrl,
  onOpenPreview,
  icon,
  className,
}: {
  file: string;
  pageUrl: string | null;
  onOpenPreview: () => void;
  icon: "PanelRight" | "Maximize2";
  className: string;
}) {
  const glyph = (
    <Icon
      name={icon}
      aria-hidden
      className={pageUrl === null ? "size-3.5" : "size-3"}
    />
  );

  if (pageUrl === null) {
    return (
      <button
        type="button"
        aria-label={`Open ${file} in sidebar`}
        title="Open in sidebar"
        className={className}
        onClick={onOpenPreview}
      >
        {glyph}
      </button>
    );
  }

  return (
    <a
      href={pageUrl}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={`Open ${file} in sidebar`}
      title={`Open in sidebar\n${newPageClickHint()} to open in the browser`}
      className={className}
      onClick={(event) => {
        if (event.defaultPrevented || isModifiedClick(event)) return;
        event.preventDefault();
        onOpenPreview();
      }}
    >
      {glyph}
    </a>
  );
}

const FRAME_REVEAL_FALLBACK_MS = 400;

function HtmlFrame({
  title,
  content,
  baseHref,
  assetOrigin,
  heightKey,
  requested,
  pending,
  pendingHeight,
  action,
}: {
  title: string;
  content: string;
  baseHref?: string;
  assetOrigin?: string;
  heightKey: string;
  requested: number | null;
  pending?: ReactNode;
  pendingHeight?: number;
  action: ReactNode;
}) {
  const theme = useFrameTheme();
  const boxRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const live = useFrameLive(boxRef);
  const latestTheme = useRef(theme);
  const [remembered] = useState(() => rememberedFrameHeight(heightKey));
  const [revealed, setRevealed] = useState(remembered !== undefined);
  const [measured, setMeasured] = useState(false);
  const [srcDoc, setSrcDoc] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const revealedRef = useRef(revealed);
  const measuredRef = useRef(false);
  const revealTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearRevealTimer = useCallback(() => {
    if (revealTimer.current === null) return;
    clearTimeout(revealTimer.current);
    revealTimer.current = null;
  }, []);

  useEffect(() => clearRevealTimer, [clearRevealTimer]);

  useLayoutEffect(() => {
    latestTheme.current = theme;
  }, [theme]);

  useLayoutEffect(() => {
    const box = boxRef.current;

    if (box === null) return;

    if (remembered !== undefined) {
      box.style.height = `${frameHeight({ requested, contentHeight: undefined, remembered })}px`;
    } else if (pendingHeight !== undefined && !revealedRef.current) {
      box.style.height = `${pendingHeight}px`;
    }
  }, [remembered, requested, pendingHeight]);

  useLayoutEffect(() => {
    clearRevealTimer();
    measuredRef.current = false;
    setMeasured(false);
    setLoaded(false);
    setSrcDoc(
      live
        ? frameDocument(content, {
            theme: latestTheme.current,
            ...(baseHref === undefined ? {} : { baseHref }),
            ...(assetOrigin === undefined ? {} : { assetOrigin }),
          })
        : null,
    );
  }, [live, content, baseHref, assetOrigin, clearRevealTimer]);

  const show = useCallback(
    (contentHeight: number | undefined) => {
      const box = boxRef.current;

      clearRevealTimer();
      measuredRef.current = true;
      setMeasured(true);

      if (box === null) return;

      if (contentHeight !== undefined || !revealedRef.current) {
        const height = frameHeight({
          requested,
          contentHeight,
          remembered: undefined,
        });

        if (box.style.height !== `${height}px`) {
          box.style.height = `${height}px`;
        }
      }

      revealedRef.current = true;
      setRevealed(true);
    },
    [requested, clearRevealTimer],
  );

  useEffect(() => {
    frameRef.current?.contentWindow?.postMessage(frameThemeMessage(theme), "*");
  }, [theme]);

  useLayoutEffect(() => {
    const frame = frameRef.current;
    const contentWindow = frame?.contentWindow;

    if (frame === null || contentWindow === null || contentWindow === undefined)
      return;

    return listenToFrame(contentWindow, (data) => {
      const reported = readFrameContentHeight(data);

      if (reported !== undefined) {
        const measuredWidth = readFrameContentWidth(data);

        if (
          measuredWidth !== undefined &&
          frame.clientWidth > 0 &&
          Math.abs(measuredWidth - frame.clientWidth) > 1
        ) {
          return;
        }

        rememberFrameHeight(heightKey, reported);
        show(reported);

        return;
      }

      const scrollInput = readFrameScrollInput(data);

      if (scrollInput !== undefined) {
        if (scrollInput.kind === "wheel" && !frame.matches(":hover")) return;
        frame.dispatchEvent(
          scrollInput.kind === "wheel"
            ? new WheelEvent("wheel", {
                bubbles: true,
                deltaY: scrollInput.deltaY,
              })
            : new Event("touchmove", { bubbles: true }),
        );

        return;
      }

      const link = readFrameLinkRequest(data);

      if (
        link === undefined ||
        document.activeElement !== frame ||
        navigator.userActivation?.isActive === false
      ) {
        return;
      }

      window.open(link.url, "_blank", "noopener,noreferrer");
      contentWindow.postMessage(frameResult(link.id), "*");
    });
  }, [srcDoc, heightKey, show]);

  return (
    <div
      ref={boxRef}
      data-inline-vis-frame=""
      data-inline-vis-state={revealed ? "shown" : "measuring"}
      className="group/inline-vis relative my-2 max-h-[70svh] min-w-0 max-w-full overflow-hidden"
    >
      {revealed || srcDoc === null ? null : pending}
      {srcDoc === null ? null : (
        <iframe
          ref={frameRef}
          title={title}
          srcDoc={srcDoc}
          sandbox="allow-scripts"
          onLoad={() => {
            setLoaded(true);
            frameRef.current?.contentWindow?.postMessage(
              frameThemeMessage(latestTheme.current),
              "*",
            );

            if (measuredRef.current || revealTimer.current !== null) return;
            revealTimer.current = setTimeout(() => {
              revealTimer.current = null;

              if (!measuredRef.current) show(undefined);
            }, FRAME_REVEAL_FALLBACK_MS);
          }}
          className={cn(
            "absolute inset-x-0 top-0 block w-full border-0",
            measured ? "h-full" : "pointer-events-none opacity-0",
          )}
          style={{
            colorScheme: loaded ? theme.appearance : "light",
            ...(measured ? {} : { height: FRAME_HEIGHT_BEFORE_FIRST_REPORT }),
          }}
        />
      )}
      <div className="absolute right-2 top-2 opacity-0 transition-opacity duration-(--motion-duration-fast) focus-within:opacity-100 group-hover/inline-vis:opacity-100 pointer-coarse:opacity-100">
        {action}
      </div>
    </div>
  );
}

function InlineVisDirective({
  attributes,
  source,
  message,
  previewCache,
}: Omit<PluginMessageDirectiveProps, "attributes"> & {
  attributes: DirectiveAttributes;
  previewCache: PreviewCache;
}) {
  const rpc = useRpc<typeof inlineVisRpcContract>();
  const navigate = experimental_useAppNavigate();
  const { values: settingsValues } = useSettings();
  const embedAssets = settingsValues?.embedAssets !== false;
  const fileAttr = attributes.file?.trim() ?? "";
  const sourceAttr = attributes.source;
  const heightAttr = attributes.height;
  const parsedHeight = parseRequestedHeight(heightAttr);
  const requestedHeight = parsedHeight === "invalid" ? null : parsedHeight;

  const heightError =
    parsedHeight === "invalid"
      ? `inline-vis height must be a whole number from ${FRAME_MIN_HEIGHT} to ${FRAME_MAX_HEIGHT} pixels.`
      : null;

  const cacheKey = JSON.stringify([
    message.threadId,
    message.id,
    sourceAttr ?? "workspace",
    fileAttr,
  ]);

  const previewKey = JSON.stringify([cacheKey, embedAssets]);

  const [state, setState] = useState<LoadState>(() =>
    heightError
      ? { status: "invalid-height", message: heightError }
      : fileAttr
        ? (previewCache.get(previewKey) ?? {
            status: "loading",
            file: fileAttr,
          })
        : { status: "missing-file" },
  );

  useEffect(() => {
    if (heightError) {
      setState({ status: "invalid-height", message: heightError });

      return;
    }

    if (!fileAttr) {
      setState({ status: "missing-file" });

      return;
    }

    let cancelled = false;
    const cachedPreview = previewCache.get(previewKey);
    setState(cachedPreview ?? { status: "loading", file: fileAttr });

    const cachedAt =
      cachedPreview !== undefined
        ? previewFetchedAt.get(cachedPreview)
        : undefined;

    if (
      cachedPreview !== undefined &&
      cachedAt !== undefined &&
      Date.now() - cachedAt < INLINE_VIS_REVALIDATE_MS
    ) {
      return () => {
        cancelled = true;
      };
    }

    void (async () => {
      try {
        const result = await rpc.call("preparePreview", {
          threadId: message.threadId,
          file: fileAttr,
          ...(sourceAttr === undefined ? {} : { source: sourceAttr }),
          embedAssets,
        });

        if (cancelled) return;

        if (result.kind === "not-found") {
          previewCache.delete(previewKey);
          setState({
            status: "error",
            file: result.file,
            message: `Preview file not found: ${result.file}`,
          });

          return;
        }

        const preview: ReadyPreview = { status: "ready", ...result };
        previewFetchedAt.set(preview, Date.now());
        rememberBounded(previewCache, previewKey, preview, MAX_CACHED_PREVIEWS);
        setState(preview);
      } catch (error) {
        if (cancelled || cachedPreview) return;
        setState({
          status: "error",
          file: fileAttr,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    embedAssets,
    previewKey,
    fileAttr,
    heightError,
    message.threadId,
    previewCache,
    rpc,
    sourceAttr,
  ]);

  if (state.status === "missing-file") {
    return (
      <Alert variant="warning" className="my-2" title={source}>
        <Icon name="AlertCircle" />
        <AlertTitle>This preview has no file to show</AlertTitle>
        <AlertDescription>
          inline-vis requires a file attribute, e.g.{" "}
          <code className="rounded bg-state-hover px-1 font-mono text-xs text-foreground">
            ::inline-vis{'{file="demo.html"}'}
          </code>
        </AlertDescription>
      </Alert>
    );
  }

  if (state.status === "invalid-height") {
    return (
      <Alert variant="warning" className="my-2" title={source}>
        <Icon name="AlertCircle" />
        <AlertTitle>This preview’s height can’t be used</AlertTitle>
        <AlertDescription>{state.message}</AlertDescription>
      </Alert>
    );
  }

  if (state.status === "loading") {
    if (isHtmlFile(state.file)) {
      return (
        <div
          role="status"
          aria-busy="true"
          aria-label={`Loading visualization ${state.file}`}
          style={{
            height: requestedHeight ?? FRAME_HEIGHT_BEFORE_FIRST_REPORT,
          }}
          className="my-2 max-h-[70svh] min-w-0 max-w-full"
        />
      );
    }

    return (
      <DocumentCard
        file={state.file}
        actions={<span aria-hidden className="size-11 shrink-0" />}
      >
        <div
          role="status"
          aria-busy="true"
          aria-label={`Loading document ${state.file}`}
          className="flex flex-col gap-2.5 px-4 py-4"
        >
          <Skeleton className="h-4 w-2/5" />
          <Skeleton className="h-3 w-full" />
          <Skeleton className="h-3 w-11/12" />
          <Skeleton className="h-3 w-3/5" />
        </div>
      </DocumentCard>
    );
  }

  if (state.status === "error") {
    return (
      <Alert
        variant="destructive"
        className="my-2 min-w-0 break-words"
        title={source}
      >
        <Icon name="AlertCircle" />
        <AlertTitle>Couldn’t show {state.file}</AlertTitle>
        <AlertDescription className="text-destructive-text [overflow-wrap:anywhere]">
          {state.message}
        </AlertDescription>
      </Alert>
    );
  }

  const openPreview = () => {
    navigate.experimental_openFilePreview({
      target: state.target,
      location: null,
    });
  };

  if (state.kind === "html") {
    const pageUrl = new URL(state.url, window.location.href);

    return (
      <HtmlFrame
        key={state.sha256}
        title={`inline-vis: ${state.file}`}
        content={state.content}
        baseHref={pageUrl.href}
        assetOrigin={pageUrl.origin}
        heightKey={state.sha256}
        requested={requestedHeight}
        pendingHeight={requestedHeight ?? FRAME_HEIGHT_BEFORE_FIRST_REPORT}
        action={
          <OpenPreviewAction
            file={state.file}
            pageUrl={state.url}
            onOpenPreview={openPreview}
            icon="Maximize2"
            className={FRAME_OPEN_ACTION_CLASS}
          />
        }
      />
    );
  }

  return (
    <MarkdownDocument
      file={state.file}
      content={state.content}
      previewHeight={requestedHeight ?? DOCUMENT_PREVIEW_HEIGHT_PX}
      rememberKey={cacheKey}
      actions={
        <OpenPreviewAction
          file={state.file}
          pageUrl={null}
          onOpenPreview={openPreview}
          icon="PanelRight"
          className={DOCUMENT_ACTION_CLASS}
        />
      }
    >
      <Markdown
        content={state.content}
        experimental_document={{
          threadId: message.threadId,
          rootPath: state.rootPath,
          target: state.target,
        }}
      />
    </MarkdownDocument>
  );
}

const FENCE_STATUS_CLASS = "text-xs leading-5 text-muted-foreground";

function InlineVisFence({
  code,
  status,
  index,
  message,
  Original,
}: ExperimentalCodeFenceRendererProps) {
  const [sourceShown, setSourceShown] = useState(false);
  const [sawStreaming, setSawStreaming] = useState(status === "streaming");

  if (status === "streaming" && !sawStreaming) setSawStreaming(true);

  if (status === "streaming") {
    return (
      <div role="status" className={cn("my-2", FENCE_STATUS_CLASS)}>
        Writing visualization…
      </div>
    );
  }

  if (status === "unclosed" || code.trim().length === 0) {
    return <Original />;
  }

  if (code.length > MAX_FENCE_CHARACTERS) {
    return (
      <>
        <Original />
        <p className={cn("my-1", FENCE_STATUS_CLASS)}>
          Not shown as a visualization: the page is{" "}
          {code.length.toLocaleString()} characters, over the{" "}
          {MAX_FENCE_CHARACTERS.toLocaleString()}-character limit.
        </p>
      </>
    );
  }

  const sourceLabel = sourceShown ? "Hide source" : "Show source";

  return (
    <>
      <HtmlFrame
        title="inline-vis"
        content={code}
        heightKey={`fence:${message.id}:${index}`}
        requested={null}
        {...(sawStreaming
          ? {
              pending: (
                <div role="status" className={FENCE_STATUS_CLASS}>
                  Writing visualization…
                </div>
              ),
            }
          : { pendingHeight: FRAME_HEIGHT_BEFORE_FIRST_REPORT })}
        action={
          <button
            type="button"
            aria-pressed={sourceShown}
            aria-label={sourceLabel}
            title={sourceLabel}
            className={FRAME_OPEN_ACTION_CLASS}
            onClick={() => setSourceShown(!sourceShown)}
          >
            <Icon name="Code" aria-hidden className="size-3" />
          </button>
        }
      />
      {sourceShown ? <Original /> : null}
    </>
  );
}

export default definePluginApp((app) => {
  const previewCache: PreviewCache = new Map();
  app.slots.messageDirective({
    id: "inline-vis",
    component: (props) => {
      const attributes = resolveDirectiveAttributes(
        "inline-vis",
        props.attributes,
        props.source,
      );

      return (
        <InlineVisDirective
          key={JSON.stringify([
            props.message.threadId,
            props.message.id,
            attributes.source ?? "workspace",
            attributes.file?.trim() ?? "",
          ])}
          {...props}
          attributes={attributes}
          previewCache={previewCache}
        />
      );
    },
  });
  app.slots.experimental_codeFenceRenderer({
    id: "inline-vis",
    languages: ["inline-vis"],
    component: InlineVisFence,
  });
  app.slots.experimental_codeFenceRenderer({
    id: REPLY_LANGUAGE,
    languages: [REPLY_LANGUAGE],
    component: InteractiveReply,
  });
});
