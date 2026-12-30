import { VideoPreview } from "@omnyo/shared-ui/video-preview";
import {
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  experimental_copyToClipboard,
  experimental_FileLink,
  experimental_usePluginId,
  Markdown,
  UrlLink,
  type ExperimentalLiveFileTarget,
} from "@omnyo/plugin-sdk/app";
import { isContainerContextMenuTarget } from "@omnyo/shared-ui/context-menu";
import { ResourceContextMenu, type ResourceOverflowMenuItem } from "@omnyo/shared-ui/resource-list";
import type { CanvasNode, FlowLeaf, IslandAccent } from "../contract";
import type { NodeChange, Slack } from "../lib/layout";
import { useNodeMeasurement } from "./node-measurement";
import { ResponsiveMedia } from "./media";
import { CanvasConversation } from "./conversation";
import { HtmlFrame } from "./html-frame";
import { frameData, interactiveTarget } from "../lib/frame-document";
import { FrameSelectionBoard } from "../lib/frame-selection";
import { SemanticHtmlDetail, SemanticLayers } from "./semantic";
import { useSemanticDetail } from "./semantic-detail";
import { showsTitleTile, type SemanticDetail } from "../lib/semantic";
import { BoundModule } from "./bound-module";
import { ItemShareButton } from "./item-share";
import { PublishedValue } from "./published-value";
import type { SourceState } from "../source-contract";

const FileLink = experimental_FileLink;

export const kindLabels: Record<CanvasNode["kind"], string> = {
  note: "Note",
  image: "Image",
  video: "Video",
  file: "Deliverable",
  decision: "Decision",
  status: "Status",
  code: "Code",
  html: "Visual",
  link: "Link",
};

const toneLabels: Record<CanvasNode["tone"], string> = {
  neutral: "Neutral",
  positive: "Positive",
  warning: "Warning",
  negative: "Negative",
  info: "Info",
};

const stateLabels: Record<NonNullable<CanvasNode["state"]>, string> = {
  running: "Running",
  done: "Done",
  failed: "Failed",
  blocked: "Blocked",
  waiting: "Waiting",
};

export interface NodeWorkspace {
  environmentId: string | null;
  hostId: string | null;
}

export interface NodeActions {
  reference?(id: string): void;
  choose(node: CanvasNode, option: string): Promise<void>;
}

interface NodeCardProps {
  threadId?: string;
  node: CanvasNode;
  change: NodeChange;
  selected: boolean;
  workspace: NodeWorkspace;
  actions: NodeActions;
  style?: React.CSSProperties;
  left?: number;
  top?: number;
  width?: number;
  emphasis?: FlowLeaf["emphasis"];
  accent?: IslandAccent;
  island?: string;
  slack?: Slack;
  trackUnit?: number;
  canvasNavigation?: boolean;
  zoom?: number;
  detail?: SemanticDetail;
  showContentAtAnyZoom?: boolean;
  compact?: boolean;
  sources?: readonly SourceState[];
  sourceById?: ReadonlyMap<string, SourceState>;
  estimatedHeight?: number;
  remembered?: boolean;
  eager?: boolean;
  measuring?: boolean;
  inViewport?: boolean;
  interacting?: boolean;
  measureKey?: string | null;
  onWidthChange?(id: string, width: number, trackUnit?: number): void;
  onSelect(id: string): void;
  onHeadPointerDown?(event: ReactPointerEvent<HTMLDivElement>, id: string): void;
  onMeasure?(id: string, height: number, key: string): void;
  onRealization?(id: string, realized: boolean): void;
}

const emptySources: readonly SourceState[] = [];

const acknowledgedChanges = new Map<string, number>();

export const NodeCard = memo(function NodeCard({
  threadId,
  node,
  change,
  selected,
  workspace,
  actions,
  style,
  left,
  top,
  width,
  emphasis,
  accent,
  island,
  slack,
  trackUnit,
  canvasNavigation = false,
  zoom = 1,
  detail: detailProp,
  showContentAtAnyZoom = false,
  compact = false,
  sources = emptySources,
  sourceById: sourceByIdProp,
  estimatedHeight,
  remembered = false,
  eager = false,
  measuring = false,
  inViewport = true,
  interacting = false,
  measureKey = "",
  onWidthChange,
  onSelect,
  onHeadPointerDown,
  onMeasure,
  onRealization,
}: NodeCardProps) {
  const {
    element,
    content,
    realized,
    settled,
    frameDocument,
    frameHeight,
    mediaReady,
    frameLoaded,
  } = useNodeMeasurement({
    node,
    threadId,
    eager,
    measureKey,
    remembered,
    measuring,
    inViewport,
    interacting,
    protectedLive: selected || Boolean(node.conversation),
    onMeasure,
    onRealization,
  });

  const resize = useRef<{ x: number; width: number } | null>(null);
  const [draftWidth, setDraftWidth] = useState<number | null>(null);
  const [localAcknowledgement, setLocalAcknowledgement] = useState<number | null>(null);
  const changeMarker = threadId === undefined ? null : `${threadId}/${node.id}`;

  const changeSeen =
    localAcknowledgement === node.updatedRevision ||
    (changeMarker !== null && acknowledgedChanges.get(changeMarker) === node.updatedRevision);

  function acknowledgeChange() {
    if (change === null || measuring || changeSeen) return;
    setLocalAcknowledgement(node.updatedRevision);

    if (changeMarker === null) return;
    acknowledgedChanges.delete(changeMarker);
    acknowledgedChanges.set(changeMarker, node.updatedRevision);

    while (acknowledgedChanges.size > 128) {
      const first = acknowledgedChanges.keys().next().value;

      if (first === undefined) break;
      acknowledgedChanges.delete(first);
    }
  }

  const acknowledgeRef = useRef(acknowledgeChange);
  acknowledgeRef.current = acknowledgeChange;
  useEffect(() => {
    const card = element.current;
    const acknowledge = () => acknowledgeRef.current();
    const reference = () => actions.reference?.(node.id);
    card?.addEventListener("canvas-frame-engaged", acknowledge);

    if (!measuring && actions.reference) card?.addEventListener("canvas-frame-click", reference);

    return () => {
      card?.removeEventListener("canvas-frame-engaged", acknowledge);
      card?.removeEventListener("canvas-frame-click", reference);
    };
  }, [actions.reference, element, measuring, node.id]);

  const sourceById = useMemo(
    () =>
      sourceByIdProp ??
      new Map(sources.map((entry) => [entry.source.definition.id, entry] as const)),
    [sourceByIdProp, sources],
  );

  const source = node.binding ? sourceById.get(node.binding.sourceId) : undefined;

  const computedDetail = useSemanticDetail(detailProp === undefined ? zoom : 1, compact);
  const detail = compact ? "evidence" : (detailProp ?? computedDetail);
  const tile = !showContentAtAnyZoom && showsTitleTile(detail, node.views?.overview !== undefined);

  const review =
    node.evidence?.sourceIds.some(
      (id) => sourceById.get(id)?.dataset?.revision !== node.evidence?.revisions[id],
    ) ?? false;

  const baseWidth = width ?? style?.width;

  useEffect(() => setDraftWidth(null), [baseWidth, node.width]);

  const cardStyle: React.CSSProperties =
    style !== undefined
      ? { ...style }
      : {
          ...(left !== undefined ? { left } : undefined),
          ...(top !== undefined ? { top } : undefined),
          ...(width !== undefined ? { width } : undefined),
        };

  if (draftWidth !== null) cardStyle.width = draftWidth;

  if (estimatedHeight !== undefined && (!settled || tile)) {
    cardStyle.height = estimatedHeight;
    cardStyle.overflow = "clip";
    cardStyle.overflowClipMargin = 10;
  }

  if (measuring) {
    cardStyle.visibility = "hidden";
    cardStyle.pointerEvents = "none";
  }

  const initialFrameHeight =
    remembered && estimatedHeight !== undefined ? Math.max(40, estimatedHeight - 64) : undefined;

  function isControl(target: EventTarget) {
    return (
      actions.reference && target instanceof Element && target.closest(interactiveTarget) !== null
    );
  }

  const card = (
    <div
      ref={element}
      className="cnv-node"
      data-node-id={measuring ? undefined : node.id}
      data-fixed={node.position !== null || undefined}
      data-measuring={measuring || undefined}
      aria-hidden={measuring || undefined}
      inert={measuring}
      data-content-deferred={!realized || undefined}
      data-kind={node.kind}
      data-conversation={node.conversation ? true : undefined}
      data-emphasis={emphasis}
      data-accent={accent}
      data-island={island}
      data-slack-blank={slack?.blank}
      data-slack-row={slack?.row}
      data-change={change ?? undefined}
      data-change-seen={changeSeen || undefined}
      data-selected={selected}
      data-source-revision={source?.dataset?.revision}
      data-tile={tile}
      style={cardStyle}
      onLoadCapture={(event) => {
        if (event.target instanceof HTMLIFrameElement) frameLoaded();
      }}
      tabIndex={measuring ? undefined : 0}
      role="article"
      aria-label={`${kindLabels[node.kind]}: ${node.title ?? node.id}`}
      onClick={(event) => {
        if (
          measuring ||
          node.conversation ||
          event.defaultPrevented ||
          event.button !== 0 ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey ||
          isControl(event.target)
        )
          return;
        actions.reference?.(node.id);
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter" && event.target === event.currentTarget && !node.conversation)
          actions.reference?.(node.id);
      }}
      onPointerEnter={acknowledgeChange}
      onPointerDown={(event) => {
        if (event.button === 0) acknowledgeChange();

        if (isControl(event.target)) return;

        if (
          node.conversation &&
          event.target instanceof Element &&
          !event.target.closest(".cnv-node-head")
        )
          return;
        onSelect(node.id);
      }}
      onFocus={(event) => {
        acknowledgeChange();

        if (!node.conversation && !isControl(event.target)) onSelect(node.id);
      }}
    >
      {tile ? (
        <div className="cnv-node-tile" aria-hidden="true">
          <span>{node.title ?? kindLabels[node.kind]}</span>
        </div>
      ) : null}
      {change === null ? null : (
        <span className="cnv-node-flag" data-change={change} aria-hidden={changeSeen || undefined}>
          {change === "new" ? "New" : "Updated"}
        </span>
      )}
      <div className="cnv-node-head" onPointerDown={(event) => onHeadPointerDown?.(event, node.id)}>
        {node.tone === "neutral" ? null : (
          <span
            className="cnv-tone"
            data-tone={node.tone}
            role="img"
            aria-label={`${toneLabels[node.tone]} tone`}
            title={`${toneLabels[node.tone]} tone`}
          />
        )}
        <span className="text-2xs font-semibold tracking-[0.05em] uppercase text-subtle-foreground">
          {kindLabels[node.kind]}
        </span>
        <span className="flex-1" />
        {selected && !measuring && !node.conversation && threadId !== undefined ? (
          <ItemShareButton
            boardThreadId={threadId}
            nodeId={node.id}
            nodeTitle={node.title}
            variant="toolbar"
          />
        ) : null}
        {node.pinned ? (
          <span className="cnv-muted" role="img" aria-label="Pinned" title="Pinned">
            📌
          </span>
        ) : null}
      </div>
      {node.title === null || node.kind === "decision" ? null : (
        <div className="cnv-node-title" role="heading" aria-level={2}>
          {node.title}
        </div>
      )}
      <div ref={content} className="cnv-node-content">
        {tile ? null : node.conversation && threadId ? (
          <CanvasConversation threadId={threadId} regionId={node.conversation.id} />
        ) : !realized ? (
          <div aria-busy="true" style={{ minHeight: 120 }} />
        ) : (
          <FrameSelectionBoard.Provider value={measuring ? undefined : threadId}>
            <NodeContent
              node={node}
              accent={accent}
              workspace={workspace}
              actions={actions}
              canvasNavigation={canvasNavigation}
              zoom={zoom}
              detail={detail}
              compact={compact}
              sourceById={sourceById}
              initialFrameHeight={initialFrameHeight}
              onFrameHeight={frameHeight}
              onFrameDocument={frameDocument}
              onMediaReady={mediaReady}
            />
          </FrameSelectionBoard.Provider>
        )}
      </div>
      {review ? (
        <p className="cnv-module-meta cnv-evidence-review" role="status">
          Evidence changed · review this interpretation
        </p>
      ) : null}
      {selected && onWidthChange ? (
        <button
          type="button"
          className="cnv-resize-handle"
          aria-label="Resize module width"
          aria-keyshortcuts="ArrowLeft ArrowRight"
          onKeyDown={(event) => {
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
            event.preventDefault();
            event.stopPropagation();
            const current = element.current?.offsetWidth ?? 360;

            const width = Math.min(
              1600,
              Math.max(240, current + (event.key === "ArrowRight" ? 40 : -40)),
            );

            if (width !== current) onWidthChange(node.id, width, trackUnit);
          }}
          onPointerDown={(event) => {
            event.stopPropagation();
            event.preventDefault();
            resize.current = { x: event.clientX, width: element.current?.offsetWidth ?? 360 };
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={(event) => {
            const origin = resize.current;

            if (origin)
              setDraftWidth(
                Math.min(
                  1600,
                  Math.max(240, Math.round(origin.width + (event.clientX - origin.x) / zoom)),
                ),
              );
          }}
          onPointerUp={(event) => {
            const origin = resize.current;

            if (!origin) return;
            resize.current = null;

            const width = Math.min(
              1600,
              Math.max(240, Math.round(origin.width + (event.clientX - origin.x) / zoom)),
            );

            onWidthChange(node.id, width, trackUnit);
            setDraftWidth(null);
          }}
          onPointerCancel={() => {
            resize.current = null;
            setDraftWidth(null);
          }}
        />
      ) : null}
    </div>
  );

  if (measuring) {
    return card;
  }

  const menuItems: ResourceOverflowMenuItem[] = [
    ...(!selected
      ? [
          {
            label: "Select module",
            icon: "Check" as const,
            onSelect: () => onSelect(node.id),
          },
        ]
      : []),
    ...(node.title
      ? [
          {
            label: "Copy title",
            icon: "Copy" as const,
            onSelect: () => void experimental_copyToClipboard({ text: node.title ?? "" }),
          },
        ]
      : []),
    ...(node.body
      ? [
          {
            label: "Copy content",
            icon: "FileText" as const,
            onSelect: () => void experimental_copyToClipboard({ text: node.body ?? "" }),
          },
        ]
      : []),
    ...(node.href
      ? [
          {
            label: "Copy link",
            icon: "Copy" as const,
            onSelect: () => void experimental_copyToClipboard({ text: node.href ?? "" }),
          },
        ]
      : []),
    {
      label: "Copy module ID",
      icon: "Copy",
      onSelect: () => void experimental_copyToClipboard({ text: node.id }),
    },
  ];

  return (
    <ResourceContextMenu
      label={node.title ? `${node.title} actions` : `${kindLabels[node.kind]} actions`}
      items={menuItems}
      shouldOpen={(event) => isContainerContextMenuTarget(event.target, "iframe, button")}
    >
      {card}
    </ResourceContextMenu>
  );
});

const NodeContent = memo(function NodeContent({
  node,
  accent,
  workspace,
  actions,
  canvasNavigation,
  zoom,
  detail,
  compact,
  sourceById,
  initialFrameHeight,
  onFrameHeight,
  onFrameDocument,
  onMediaReady,
}: {
  node: CanvasNode;
  accent?: IslandAccent;
  workspace: NodeWorkspace;
  actions: NodeActions;
  canvasNavigation: boolean;
  zoom: number;
  detail: SemanticDetail;
  compact: boolean;
  sourceById: ReadonlyMap<string, SourceState>;
  initialFrameHeight?: number;
  onFrameHeight(): void;
  onFrameDocument(): void;
  onMediaReady(assetId: string): void;
}) {
  if (node.binding) {
    const binding = node.binding;
    const state = sourceById.get(binding.sourceId);
    const authored = binding.view === "html";
    const bound = authored ? [binding.sourceId, ...(binding.sources ?? [])] : [];

    const data = authored
      ? frameData(
          state?.dataset ?? null,
          Object.fromEntries(bound.map((id) => [id, sourceById.get(id)?.dataset ?? null])),
        )
      : null;

    return (
      <SemanticLayers
        title={node.title ?? "Module"}
        accent={accent}
        views={node.views}
        detail={detail}
        compact={compact}
        canvasNavigation={canvasNavigation}
        data={data}
        initialHeight={initialFrameHeight}
        onHeight={onFrameHeight}
        onDocument={onFrameDocument}
      >
        {(active) =>
          authored ? (
            <HtmlFrame
              html={node.views?.evidence ?? node.html ?? ""}
              active={active}
              title={node.title ?? "Module"}
              accent={accent}
              canvasNavigation={canvasNavigation}
              data={data}
              initialHeight={initialFrameHeight}
              onHeight={onFrameHeight}
              onDocument={onFrameDocument}
            />
          ) : (
            <BoundModule
              binding={binding}
              dataset={state?.dataset ?? null}
              source={state?.source}
            />
          )
        }
      </SemanticLayers>
    );
  }

  switch (node.kind) {
    case "image":
    case "video":
      return <MediaContent node={node} zoom={zoom} onReady={onMediaReady} />;
    case "file":
      return <FileContent node={node} workspace={workspace} />;
    case "decision":
      return <DecisionContent node={node} actions={actions} />;
    case "status":
      return <StatusContent node={node} />;
    case "code":
      return <CodeContent body={node.body ?? ""} language={node.language} />;
    case "html":
      return (
        <SemanticHtmlDetail
          html={node.html ?? ""}
          title={node.title ?? "Visual"}
          accent={accent}
          views={node.views}
          detail={detail}
          compact={compact}
          canvasNavigation={canvasNavigation}
          initialHeight={initialFrameHeight}
          onHeight={onFrameHeight}
          onDocument={onFrameDocument}
        />
      );
    case "link":
      return (
        <>
          {node.href === null ? null : <UrlLink href={node.href}>{node.href}</UrlLink>}
          <Body body={node.body} />
        </>
      );
    case "note":
      return <Body body={node.body} />;
  }
});

function Body({ body }: { body: string | null }) {
  return body === null || body.trim() === "" ? null : <Markdown content={body} />;
}

function MediaContent({
  node,
  zoom,
  onReady,
}: {
  node: CanvasNode;
  zoom: number;
  onReady(assetId: string): void;
}) {
  const pluginId = experimental_usePluginId();

  const assetId = node.assetId;

  if (assetId === null) return <Body body={node.body} />;

  const url = `/api/v1/plugins/${pluginId}/http/asset?id=${assetId}`;

  return (
    <>
      {node.kind === "video" ? (
        <BoardVideo
          key={url}
          url={url}
          title={node.title ?? "Board video"}
          onReady={() => onReady(assetId)}
        />
      ) : (
        <ResponsiveMedia
          key={assetId}
          assetId={assetId}
          title={node.title ?? "Board image"}
          zoom={zoom}
          onReady={onReady}
        />
      )}
      {node.body === null ? null : (
        <div className="cnv-muted" style={{ marginTop: 6 }}>
          <Markdown content={node.body} />
        </div>
      )}
    </>
  );
}

function BoardVideo({ url, title, onReady }: { url: string; title: string; onReady(): void }) {
  const [failed, setFailed] = useState(false);

  if (failed)
    return (
      <div role="alert">
        Video could not load.{" "}
        <button type="button" className="cnv-button" onClick={() => setFailed(false)}>
          Retry
        </button>
      </div>
    );

  return (
    <VideoPreview
      src={url}
      aria-label={title}
      controls
      loop
      muted
      playsInline
      preload="metadata"
      onLoadedMetadata={onReady}
      onError={() => {
        setFailed(true);
        onReady();
      }}
    />
  );
}

function fileTarget(href: string, workspace: NodeWorkspace): ExperimentalLiveFileTarget | null {
  if (href.startsWith("/"))
    return workspace.hostId === null
      ? null
      : { kind: "host", hostId: workspace.hostId, path: href };

  return workspace.environmentId === null
    ? null
    : { kind: "workspace", environmentId: workspace.environmentId, path: href };
}

function FileContent({ node, workspace }: { node: CanvasNode; workspace: NodeWorkspace }) {
  const href = node.href ?? "";
  const name = href.split("/").at(-1) ?? href;
  const extension = name.includes(".") ? (name.split(".").at(-1) ?? "").slice(0, 4) : "FILE";
  const target = href.startsWith("https://") ? null : fileTarget(href, workspace);

  return (
    <>
      <div className="cnv-file">
        <span className="grid place-items-center w-8 h-[38px] flex-none border border-border rounded-[5px] bg-surface-recessed text-muted-foreground text-2xs font-bold">
          {extension.toUpperCase()}
        </span>
        <div style={{ minWidth: 0 }}>
          {href.startsWith("https://") ? (
            <UrlLink href={href}>{name}</UrlLink>
          ) : target === null ? (
            <span>{name}</span>
          ) : (
            <FileLink target={target}>{name}</FileLink>
          )}
          <div className="cnv-muted" style={{ overflowWrap: "anywhere" }}>
            {href}
          </div>
        </div>
      </div>
      <Body body={node.body} />
    </>
  );
}

type DecisionState =
  | { kind: "idle" }
  | { kind: "sending"; option: string }
  | { kind: "sent"; option: string }
  | { kind: "failed"; error: string };

function DecisionContent({ node, actions }: { node: CanvasNode; actions: NodeActions }) {
  const [state, setState] = useState<DecisionState>({ kind: "idle" });
  const sendingLock = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
    };
  }, []);

  async function choose(option: string) {
    if (sendingLock.current || state.kind === "sending" || state.kind === "sent") return;
    sendingLock.current = true;
    setState({ kind: "sending", option });

    try {
      await actions.choose(node, option);

      if (mountedRef.current) setState({ kind: "sent", option });
    } catch {
      if (mountedRef.current)
        setState({ kind: "failed", error: "Your choice could not be sent. Try again." });
    } finally {
      sendingLock.current = false;
    }
  }

  const disabled = state.kind === "sending" || state.kind === "sent";
  const sent = state.kind === "sent" ? state.option : null;
  const error = state.kind === "failed" ? state.error : null;

  return (
    <>
      <div style={{ fontWeight: 600 }}>{node.title}</div>
      {node.options.map((option) => (
        <button
          key={option}
          type="button"
          className="cnv-option"
          data-recommended={option === node.recommended}
          disabled={disabled}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={() => void choose(option)}
        >
          <span>{sent === option ? `✓ ${option}` : option}</span>
          {option === node.recommended ? (
            <span className="flex-none whitespace-nowrap text-muted-foreground text-2xs font-bold">
              Recommended
            </span>
          ) : null}
        </button>
      ))}
      {error === null ? null : (
        <div className="cnv-state" data-state="failed" role="alert" style={{ marginTop: 6 }}>
          {error}
        </div>
      )}
      <div style={{ marginTop: 6 }}>
        <Body body={node.body} />
      </div>
    </>
  );
}

function StatusContent({ node }: { node: CanvasNode }) {
  return (
    <>
      {node.state === null ? null : (
        <div className="cnv-state" data-state={node.state} style={{ fontWeight: 600 }}>
          {stateLabels[node.state]}
          {node.progress === null ? null : (
            <>
              {" "}
              · <PublishedValue value={`${Math.round(node.progress * 100)}%`} />
            </>
          )}
        </div>
      )}
      {node.progress === null ? null : (
        <div
          className="cnv-progress"
          role="progressbar"
          aria-label={`${node.title ?? "Status"} progress`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(node.progress * 100)}
        >
          <span style={{ width: `${node.progress * 100}%` }} />
        </div>
      )}
      <Body body={node.body} />
    </>
  );
}

function CodeContent({ body, language }: { body: string; language: string | null }) {
  const diff = language === "diff" || language === "patch";

  return (
    <pre className="cnv-code" onPointerDown={(event) => event.stopPropagation()}>
      {diff
        ? body.split("\n").map((row, index) => (
            <div
              key={index}
              className={
                row.startsWith("+")
                  ? "text-success-foreground"
                  : row.startsWith("-")
                    ? "text-destructive-text"
                    : ""
              }
            >
              {row || " "}
            </div>
          ))
        : body}
    </pre>
  );
}
