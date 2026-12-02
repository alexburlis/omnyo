import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { observeResize } from "./observer-pool";
import {
  experimental_Icon as Icon,
  experimental_NewThreadComposer as NewThreadComposer,
  experimental_ThreadStatusGlyph as ThreadStatusGlyph,
  experimental_useAppNavigate,
  experimental_useSidebarThreads,
  ThreadChat,
  ThreadTitle,
  useRpc,
  useSdk,
  experimental_ResponsiveDrawerShell as ResponsiveDrawerShell,
} from "@omnyo/plugin-sdk/app";
import type { CanvasRpcContract } from "../contract";
import type { ProjectCanvas, ProjectChat } from "../project-contract";
import type { Rect, Viewport } from "../lib/layout";
import { useProjectHistory } from "./project-history";
import { chatConnector, openChatCardRect, OPEN_CHAT_CARD_WIDTH } from "./project-geometry";

export interface CanvasChatTarget {
  regionId: string | null;
  kind: ProjectChat["anchorKind"];
  id: string | null;
  x: number;
  y: number;
  label: string;
}

type ChatDragState =
  | { kind: "idle" }
  | { kind: "dragging"; threadId: string; x: number; y: number }
  | {
      kind: "saving";
      threadId: string;
      x: number;
      y: number;
      savedAtRevision: number;
      requestId: number;
    };

type ChatComposerState = { kind: "collapsed"; recipient: string | null } | { kind: "composing" };

export const ProjectChatSurface = memo(function ProjectChatSurface({
  project,
  camera,
  size,
  target,
  sectionRects,
  openThreadId,
  changedNodes,
  filterActive = false,
  onRegisterCameraSync,
  onOpen,
  onClose,
  onCreated,
  onJumpNode,
  onChanges,
}: {
  project: ProjectCanvas;
  camera: Viewport;
  size: { width: number; height: number };
  target: CanvasChatTarget;
  sectionRects: ReadonlyMap<string, Rect>;
  openThreadId: string | null;
  changedNodes: readonly { sectionId: string; nodeId: string; rect: Rect }[];
  filterActive?: boolean;
  onRegisterCameraSync?(listener: ((viewport: Viewport) => void) | null): void;
  onOpen(threadId: string): void;
  onClose(): void;
  onCreated(threadId: string): void;
  onJumpNode(sectionId: string, nodeId: string): void;
  onChanges(sectionId: string, threadId: string): void;
}) {
  const compact = useIsCompactViewport();
  const sdk = useSdk();
  const rpc = useRpc<CanvasRpcContract>();
  const remember = useProjectHistory();
  const navigate = experimental_useAppNavigate();

  const { threads } = experimental_useSidebarThreads({
    experimental_lifecycles: ["active", "archived", "shelved"],
  });

  const emptyCanvas = !project.sections.some((section) => section.archivedAt === null);

  const [composer, setComposer] = useState<ChatComposerState>(() =>
    emptyCanvas ? { kind: "composing" } : { kind: "collapsed", recipient: openThreadId },
  );

  const [initialPrompt, setInitialPrompt] = useState("");
  const [wholeCanvas, setWholeCanvas] = useState(false);
  const targetKey = `${target.regionId ?? ""}:${target.kind}:${target.id ?? ""}`;
  const [syncedTargetKey, setSyncedTargetKey] = useState(targetKey);

  if (syncedTargetKey !== targetKey) {
    setSyncedTargetKey(targetKey);

    if (wholeCanvas) setWholeCanvas(false);
  }

  const [syncedOpenThreadId, setSyncedOpenThreadId] = useState(openThreadId);

  if (syncedOpenThreadId !== openThreadId) {
    setSyncedOpenThreadId(openThreadId);

    if (openThreadId !== null) setComposer({ kind: "collapsed", recipient: openThreadId });
    else if (composer.kind === "collapsed") setComposer({ kind: "collapsed", recipient: null });
  }

  const expanded = composer.kind === "composing";
  const recipient = composer.kind === "collapsed" ? composer.recipient : null;
  const [error, setError] = useState<string | null>(null);
  const [focusRequest, setFocusRequest] = useState(() => (emptyCanvas ? 1 : 0));

  const [drag, setDrag] = useState<ChatDragState>({ kind: "idle" });

  if (drag.kind === "saving" && drag.savedAtRevision !== project.revision)
    setDrag({ kind: "idle" });

  const [openCardHeight, setOpenCardHeight] = useState<number | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const connectorsRef = useRef<SVGGElement>(null);

  const cardEntriesRef = useRef(
    new Map<
      string,
      {
        el: HTMLElement;
        baseLeft: number;
        baseTop: number;
        worldX: number;
        worldY: number;
        isOpen: boolean;
        isAttention: boolean;
      }
    >(),
  );

  const connectorPathListRef = useRef<Array<SVGPathElement | null>>([]);
  const cameraRef = useRef(camera);
  cameraRef.current = camera;
  const dragCleanup = useRef<(() => void) | null>(null);
  const dragRequestRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
      dragCleanup.current?.();
    };
  }, []);

  const measureOpenCard = useCallback((element: HTMLElement) => {
    const measure = () => setOpenCardHeight(element.offsetHeight || null);
    measure();
    const unobserve = observeResize(element, measure);

    return () => {
      unobserve();
      setOpenCardHeight(null);
    };
  }, []);

  function focus() {
    setFocusRequest((value) => value + 1);

    if (recipient) {
      onOpen(recipient);
      setComposer({ kind: "collapsed", recipient });
    } else setComposer({ kind: "composing" });
  }

  const keyHandlerRef = useRef<(event: KeyboardEvent) => void>(() => {});

  keyHandlerRef.current = (event: KeyboardEvent) => {
    const eventTarget = event.target;

    if (
      !(
        eventTarget === document.body ||
        (eventTarget instanceof Element &&
          eventTarget.closest(".cnv-project, .cnv-project-toolbar") !== null)
      )
    )
      return;

    if (event.key === "Escape" && !event.defaultPrevented) {
      setComposer((current) =>
        current.kind === "composing" ? { kind: "collapsed", recipient: null } : current,
      );
      onClose();

      return;
    }

    if (
      eventTarget instanceof Element &&
      eventTarget.closest("input,textarea,select,[contenteditable=true]")
    )
      return;

    if (event.key === "/" && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      focus();
    }
  };

  useEffect(() => {
    const keyboard = (event: KeyboardEvent) => keyHandlerRef.current(event);

    window.addEventListener("keydown", keyboard);

    return () => window.removeEventListener("keydown", keyboard);
  }, []);

  const connectors = useMemo(
    () => [
      ...new Map(changedNodes.map((node) => [`${node.sectionId}:${node.nodeId}`, node])).values(),
    ],
    [changedNodes],
  );

  const cards = project.chats.filter(
    (chat) =>
      chat.role === "spawned" &&
      chat.state === "open" &&
      !threads.find((thread) => thread.id === chat.threadId)?.isArchived,
  );

  function worldPoint(chat: ProjectChat) {
    if (drag.kind !== "idle" && drag.threadId === chat.threadId) return drag;
    const section = project.sections.find((entry) => entry.id === chat.regionId);

    return { x: chat.x + (section?.x ?? 0), y: chat.y + (section?.y ?? 0) };
  }

  function screenPoint(chat: ProjectChat, activeCamera: Viewport = cameraRef.current) {
    const point = worldPoint(chat);

    return {
      x: activeCamera.x + point.x * activeCamera.zoom,
      y: activeCamera.y + point.y * activeCamera.zoom,
    };
  }

  const openCard = compact ? undefined : cards.find((entry) => entry.threadId === openThreadId);

  const openCardRect = openCard
    ? openChatCardRect(screenPoint(openCard, camera), size, openCardHeight)
    : null;

  useLayoutEffect(() => {
    for (const entry of cardEntriesRef.current.values()) {
      entry.el.style.transform = "";
    }
  });

  const syncCamera = useCallback(
    (nextCamera: Viewport) => {
      cameraRef.current = nextCamera;
      const container = root.current;

      if (container === null || compact || nextCamera.zoom <= 0.12) return;

      const activeOpenCardRect = openCard
        ? openChatCardRect(
            {
              x:
                nextCamera.x +
                (drag.kind !== "idle" && drag.threadId === openCard.threadId
                  ? drag.x
                  : openCard.x +
                    (project.sections.find((entry) => entry.id === openCard.regionId)?.x ?? 0)) *
                  nextCamera.zoom,
              y:
                nextCamera.y +
                (drag.kind !== "idle" && drag.threadId === openCard.threadId
                  ? drag.y
                  : openCard.y +
                    (project.sections.find((entry) => entry.id === openCard.regionId)?.y ?? 0)) *
                  nextCamera.zoom,
            },
            size,
            openCardHeight,
          )
        : null;

      for (const entry of cardEntriesRef.current.values()) {
        if (entry.isOpen && activeOpenCardRect) {
          const dx = activeOpenCardRect.x - entry.baseLeft;
          const dy = activeOpenCardRect.y - entry.baseTop;
          entry.el.style.transform = dx === 0 && dy === 0 ? "" : `translate3d(${dx}px, ${dy}px, 0)`;
          continue;
        }

        const sx = nextCamera.x + entry.worldX * nextCamera.zoom;
        const sy = nextCamera.y + entry.worldY * nextCamera.zoom;

        const targetX = entry.isAttention ? Math.max(8, Math.min(size.width - 220, sx)) : sx;
        const targetY = entry.isAttention ? Math.max(8, Math.min(size.height - 50, sy)) : sy;
        const dx = targetX - entry.baseLeft;
        const dy = targetY - entry.baseTop;
        entry.el.style.transform = dx === 0 && dy === 0 ? "" : `translate3d(${dx}px, ${dy}px, 0)`;
      }

      if (activeOpenCardRect) {
        const paths = connectorPathListRef.current;
        let index = 0;

        for (const node of connectors) {
          const path = paths[index++];

          if (!path) continue;

          const line = chatConnector(activeOpenCardRect, {
            x: nextCamera.x + node.rect.x * nextCamera.zoom,
            y: nextCamera.y + node.rect.y * nextCamera.zoom,
            width: node.rect.width * nextCamera.zoom,
            height: node.rect.height * nextCamera.zoom,
          });

          if (line)
            path.setAttribute("d", `M${line.from.x},${line.from.y} L${line.to.x},${line.to.y}`);
        }
      }
    },
    [compact, openCard, size, openCardHeight, connectors, drag, project.sections],
  );

  useEffect(() => {
    onRegisterCameraSync?.(syncCamera);

    return () => onRegisterCameraSync?.(null);
  }, [onRegisterCameraSync, syncCamera]);

  function startDrag(event: React.PointerEvent<HTMLElement>, chat: ProjectChat) {
    if (
      event.button !== 0 ||
      (event.target instanceof Element && event.target.closest("button,select"))
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    dragCleanup.current?.();
    const start = { x: event.clientX, y: event.clientY };
    const element = event.currentTarget;
    const cardElement = element.closest<HTMLElement>(".cnv-project-chat-card");
    const activeCam = cameraRef.current;

    const activeOpenRect =
      openCard && openCard.threadId === chat.threadId
        ? openChatCardRect(screenPoint(openCard, activeCam), size, openCardHeight)
        : null;

    const origin =
      activeOpenRect && openCard?.threadId === chat.threadId
        ? {
            x: (activeOpenRect.x - activeCam.x) / activeCam.zoom,
            y: (activeOpenRect.y - activeCam.y) / activeCam.zoom,
          }
        : worldPoint(chat);

    const dropPoint = (next: PointerEvent) => {
      const z = cameraRef.current.zoom;

      return {
        x: origin.x + (next.clientX - start.x) / z,
        y: origin.y + (next.clientY - start.y) / z,
      };
    };

    const initialLeft = cardElement?.style.left ?? "";
    const initialTop = cardElement?.style.top ?? "";

    if (cardElement !== null) cardElement.style.transform = "";

    element.setPointerCapture(event.pointerId);

    const move = (next: PointerEvent) => {
      if (next.pointerId !== event.pointerId || cardElement === null) return;
      const world = dropPoint(next);
      const cam = cameraRef.current;
      cardElement.style.left = `${cam.x + world.x * cam.zoom}px`;
      cardElement.style.top = `${cam.y + world.y * cam.zoom}px`;
    };

    const resetPosition = () => {
      if (cardElement === null) return;
      cardElement.style.left = initialLeft;
      cardElement.style.top = initialTop;
    };

    const cancel = (next: PointerEvent) => {
      if (next.pointerId !== event.pointerId) return;
      resetPosition();
      dragCleanup.current?.();
      setDrag({ kind: "idle" });
    };

    const stop = (next: PointerEvent) => {
      if (next.pointerId !== event.pointerId) return;
      dragCleanup.current?.();

      if (Math.hypot(next.clientX - start.x, next.clientY - start.y) < 4) {
        resetPosition();
        setDrag({ kind: "idle" });

        return;
      }

      const world = dropPoint(next);
      const requestId = ++dragRequestRef.current;
      setDrag({
        kind: "saving",
        threadId: chat.threadId,
        ...world,
        savedAtRevision: project.revision,
        requestId,
      });

      const section = project.sections.find((entry) => {
        const rect = sectionRects.get(entry.id);

        return (
          entry.archivedAt === null &&
          rect &&
          world.x >= rect.x &&
          world.x <= rect.x + rect.width &&
          world.y >= rect.y &&
          world.y <= rect.y + rect.height
        );
      });

      void rpc
        .call("project.chat.move", {
          projectId: project.projectId,
          expectedRevision: project.revision,
          actor: "human",
          threadId: chat.threadId,
          regionId: section?.id ?? null,
          anchorKind: section ? "section" : "free",
          anchorId: section?.id ?? null,
          x: world.x - (section?.x ?? 0),
          y: world.y - (section?.y ?? 0),
        })
        .then(remember)
        .catch((reason) => {
          if (!mountedRef.current) return;
          setDrag((current) =>
            current.kind === "saving" && current.requestId === requestId
              ? { kind: "idle" }
              : current,
          );
          setError(reason instanceof Error ? reason.message : "The chat card could not move.");
        });
    };

    dragCleanup.current = () => {
      element.removeEventListener("pointermove", move);
      element.removeEventListener("pointerup", stop);
      element.removeEventListener("pointercancel", cancel);
      element.removeEventListener("lostpointercapture", cancel);
      dragCleanup.current = null;
    };

    element.addEventListener("pointermove", move);
    element.addEventListener("pointerup", stop);
    element.addEventListener("pointercancel", cancel);
    element.addEventListener("lostpointercapture", cancel);
  }

  const focusLabel = target.label.split(" › ").at(-1) ?? target.label;

  const placeholder = recipient
    ? "Reply in this chat…"
    : emptyCanvas
      ? "Describe the dashboard you want"
      : wholeCanvas
        ? "Ask or change something on this canvas…"
        : target.kind === "free"
          ? "Ask for something new here…"
          : `Ask or change something in ${focusLabel}…`;

  return (
    <div ref={root} className="cnv-project-chat-layer">
      {openCardRect && camera.zoom > 0.12 ? (
        <svg className="cnv-project-chat-connectors" aria-hidden="true">
          <g ref={connectorsRef}>
            {connectors.map((node, index) => {
              const line = chatConnector(openCardRect, {
                x: camera.x + node.rect.x * camera.zoom,
                y: camera.y + node.rect.y * camera.zoom,
                width: node.rect.width * camera.zoom,
                height: node.rect.height * camera.zoom,
              });

              return line ? (
                <path
                  key={`${node.sectionId}:${node.nodeId}`}
                  ref={(el) => {
                    connectorPathListRef.current[index] = el;
                  }}
                  d={`M${line.from.x},${line.from.y} L${line.to.x},${line.to.y}`}
                />
              ) : null;
            })}
          </g>
        </svg>
      ) : null}
      {camera.zoom <= 0.12
        ? null
        : cards.map((chat) => {
            const thread = threads.find((entry) => entry.id === chat.threadId);
            const wp = worldPoint(chat);
            const { x, y } = screenPoint(chat);
            const open = openThreadId === chat.threadId;
            const changedSection = chat.regionId ?? connectors[0]?.sectionId;
            const offscreen = x < 0 || y < 0 || x > size.width - 40 || y > size.height - 40;

            if (offscreen && !open) {
              const ax = Math.max(8, Math.min(size.width - 220, x));
              const ay = Math.max(8, Math.min(size.height - 50, y));

              return thread?.hasPendingInteraction ? (
                <button
                  key={chat.threadId}
                  data-chat-card-id={chat.threadId}
                  ref={(el) => {
                    if (el) {
                      cardEntriesRef.current.set(chat.threadId, {
                        el,
                        baseLeft: ax,
                        baseTop: ay,
                        worldX: wp.x,
                        worldY: wp.y,
                        isOpen: false,
                        isAttention: true,
                      });
                    } else {
                      cardEntriesRef.current.delete(chat.threadId);
                    }
                  }}
                  type="button"
                  className="cnv-project-attention"
                  title="This chat needs you. Click to open it."
                  style={{
                    left: ax,
                    top: ay,
                  }}
                  onClick={() => onOpen(chat.threadId)}
                >
                  <ThreadStatusGlyph indicator={thread.indicator} />
                  <span className="cnv-project-chat-title">
                    <ThreadTitle threadId={chat.threadId} />
                  </span>
                  <Icon name="ArrowRight" className="cnv-project-icon" aria-hidden />
                </button>
              ) : null;
            }

            const baseLeft = open && openCardRect ? openCardRect.x : x;
            const baseTop = open && openCardRect ? openCardRect.y : y;
            let openCleanup: (() => void) | undefined;

            const card = (
              <section
                key={chat.threadId}
                data-chat-card-id={chat.threadId}
                ref={(el) => {
                  if (el) {
                    cardEntriesRef.current.set(chat.threadId, {
                      el,
                      baseLeft,
                      baseTop,
                      worldX: wp.x,
                      worldY: wp.y,
                      isOpen: open,
                      isAttention: false,
                    });

                    if (open && !compact) openCleanup = measureOpenCard(el);
                  } else {
                    cardEntriesRef.current.delete(chat.threadId);
                    openCleanup?.();
                    openCleanup = undefined;
                  }
                }}
                className="cnv-project-chat-card"
                data-open={open || compact}
                data-attention={thread?.hasPendingInteraction}
                data-unread={thread?.isUnread || undefined}
                style={
                  compact
                    ? {
                        position: "relative",
                        inset: "auto",
                        width: "100%",
                        maxWidth: "none",
                        border: 0,
                        borderRadius: 0,
                        boxShadow: "none",
                      }
                    : open && openCardRect
                      ? { left: openCardRect.x, top: openCardRect.y, width: OPEN_CHAT_CARD_WIDTH }
                      : { left: x, top: y }
                }
                aria-label={thread?.displayTitle ?? "Canvas chat"}
                onClickCapture={(event) => {
                  const href =
                    event.target instanceof Element
                      ? event.target.closest("a[href]")?.getAttribute("href")
                      : null;

                  if (href?.startsWith("#canvas-node-") && chat.regionId) {
                    event.preventDefault();
                    onJumpNode(
                      chat.regionId,
                      decodeURIComponent(href.slice("#canvas-node-".length)),
                    );
                  }
                }}
              >
                <header onPointerDown={compact ? undefined : (event) => startDrag(event, chat)}>
                  {thread ? <ThreadStatusGlyph indicator={thread.indicator} /> : null}
                  <button
                    type="button"
                    className="cnv-project-chat-title"
                    title={open ? undefined : "Open this chat here"}
                    onClick={() => onOpen(chat.threadId)}
                  >
                    <ThreadTitle threadId={chat.threadId} />
                  </button>
                  {open || compact ? (
                    <>
                      <button
                        type="button"
                        className="cnv-project-icon-button"
                        aria-label="Open full chat"
                        title="Open as a full chat"
                        onClick={() => navigate.toThread(chat.threadId)}
                      >
                        <Icon name="ExternalLink" className="cnv-project-icon" aria-hidden />
                      </button>
                      <button
                        type="button"
                        className="cnv-project-icon-button"
                        aria-label="Close chat card"
                        title="Close (Esc)"
                        onClick={onClose}
                      >
                        <Icon name="Minus" className="cnv-project-icon" aria-hidden />
                      </button>
                    </>
                  ) : null}
                </header>
                {open || compact ? (
                  <>
                    <div className="cnv-project-chat-transcript">
                      <ThreadChat
                        threadId={chat.threadId}
                        variant="compact"
                        layout="contained"
                        focusRequest={focusRequest}
                      />
                    </div>
                    {changedSection ? (
                      <footer className="cnv-project-chat-card-foot">
                        <button
                          type="button"
                          className="cnv-project-quiet-button"
                          aria-pressed={filterActive}
                          title="Show only the changes this chat made"
                          onClick={() => {
                            onChanges(changedSection, chat.threadId);
                          }}
                        >
                          <Icon name="Clock" className="cnv-project-icon" aria-hidden />
                          Changed by this chat
                        </button>
                      </footer>
                    ) : null}
                  </>
                ) : null}
              </section>
            );

            if (!compact) return card;

            return (
              <Fragment key={chat.threadId}>
                {!open ? (
                  <button
                    type="button"
                    className="cnv-project-chat-card"
                    data-open="false"
                    data-attention={thread?.hasPendingInteraction}
                    style={{ left: x, top: y }}
                    onClick={() => onOpen(chat.threadId)}
                  >
                    {thread ? <ThreadStatusGlyph indicator={thread.indicator} /> : null}
                    <span className="cnv-project-chat-title">
                      <ThreadTitle threadId={chat.threadId} />
                    </span>
                  </button>
                ) : null}
                <ResponsiveDrawerShell
                  open={open}
                  onOpenChange={(next) => {
                    if (!next) onClose();
                  }}
                  srLabel={thread?.displayTitle ?? "Canvas chat"}
                  contentClassName="min-h-0 overflow-hidden"
                >
                  {card}
                </ResponsiveDrawerShell>
              </Fragment>
            );
          })}
      <section
        className="cnv-project-chat-box"
        data-expanded={expanded}
        data-composer={expanded && recipient === null}
        aria-label="Canvas chat composer"
      >
        <div className="flex items-center gap-1.5 min-w-0 px-0.5">
          {emptyCanvas ? null : (
            <button
              type="button"
              className="cnv-project-chat-target"
              data-scope={wholeCanvas ? "canvas" : target.kind}
              aria-label={
                wholeCanvas
                  ? `Sending to the whole canvas. Switch to ${target.label}`
                  : `Sending to ${target.label}. Switch to the whole canvas`
              }
              title={
                wholeCanvas
                  ? `Click to send to ${target.label} instead`
                  : "Click to send to the whole canvas instead"
              }
              onClick={() => setWholeCanvas((current) => !current)}
            >
              <Icon
                name={wholeCanvas ? "GridView" : "Target"}
                className="cnv-project-icon"
                aria-hidden
              />
              <span className="min-w-0 truncate">
                {wholeCanvas ? "Whole canvas" : target.label}
              </span>
              {wholeCanvas ? null : (
                <Icon name="X" className="cnv-project-icon cnv-project-chat-clear" aria-hidden />
              )}
            </button>
          )}
          <span className="flex-1 min-w-1" />
          {cards.length > 0 ? (
            <label
              className="cnv-project-chat-recipient"
              title="Start a new chat, or continue one already on the canvas"
            >
              <Icon
                name={recipient ? "MessageSquare" : "MessageSquarePlus"}
                className="cnv-project-icon"
                aria-hidden
              />
              <select
                aria-label="Chat recipient"
                value={recipient ?? ""}
                onChange={(event) => {
                  const value = event.target.value || null;

                  if (value) {
                    setComposer({ kind: "collapsed", recipient: value });
                    onOpen(value);
                  } else {
                    setComposer({ kind: "composing" });
                    setFocusRequest((current) => current + 1);
                  }
                }}
              >
                <option value="">New chat</option>
                {cards.map((chat) => (
                  <option key={chat.threadId} value={chat.threadId}>
                    {threads.find((thread) => thread.id === chat.threadId)?.displayTitle ??
                      "Canvas chat"}
                  </option>
                ))}
              </select>
              <Icon name="ChevronDown" className="cnv-project-icon" aria-hidden />
            </label>
          ) : (
            <span
              className="cnv-project-chat-recipient"
              data-static
              title="Each message starts a new chat, shown as a card here"
            >
              <Icon name="MessageSquarePlus" className="cnv-project-icon" aria-hidden />
              New chat
            </span>
          )}
          {expanded ? (
            <button
              type="button"
              className="cnv-project-icon-button"
              aria-label="Collapse chat box"
              title="Collapse (Esc)"
              onClick={() => setComposer({ kind: "collapsed", recipient: null })}
            >
              <Icon name="ChevronDown" className="cnv-project-icon" aria-hidden />
            </button>
          ) : null}
        </div>
        {expanded && recipient === null ? (
          <div className="cnv-project-new-chat">
            <NewThreadComposer
              defaultProjectId={project.projectId}
              draftKey={`canvas-project-${project.projectId}`}
              initialPrompt={initialPrompt}
              placeholder={placeholder}
              layout="contained"
              focusRequest={focusRequest}
              onSubmit={async (request) => {
                if (request.projectId !== project.projectId)
                  throw new Error("Choose this canvas’s project before sending.");

                const anchor = wholeCanvas
                  ? {
                      regionId: null,
                      kind: "free",
                      id: null,
                      x: (-camera.x + size.width / 2) / camera.zoom,
                      y: (-camera.y + size.height / 2) / camera.zoom,
                    }
                  : target;

                try {
                  const thread = await sdk.threads.spawn({
                    ...request,
                    visibility: "visible",
                    pluginMetadata: {
                      canvasChat: true,
                      projectId: project.projectId,
                      regionId: anchor.regionId,
                      anchorKind: anchor.kind,
                      anchorId: anchor.id,
                      x: anchor.x,
                      y: anchor.y,
                    },
                  });

                  setComposer({ kind: "collapsed", recipient: thread.id });
                  setInitialPrompt("");
                  setError(null);
                  onCreated(thread.id);
                } catch (reason) {
                  setError(
                    reason instanceof Error ? reason.message : "The canvas chat could not start.",
                  );
                  throw reason;
                }
              }}
            />
          </div>
        ) : (
          <div className="cnv-project-chat-field">
            <input
              className="cnv-project-chat-line"
              aria-label={recipient ? "Reply in this canvas chat" : "Start a canvas chat"}
              placeholder={placeholder}
              value={initialPrompt}
              onChange={(event) => {
                setInitialPrompt(event.target.value);
                focus();
              }}
              onFocus={focus}
            />
            <kbd className="cnv-project-kbd" title="Press / to focus" aria-hidden="true">
              /
            </kbd>
            <button
              type="button"
              className="cnv-project-chat-expand"
              aria-label="Open canvas chat composer"
              title="Write a message"
              onClick={focus}
            >
              <Icon name="ArrowUp" className="cnv-project-icon" aria-hidden />
            </button>
          </div>
        )}
        {error ? (
          <p className="cnv-project-chat-error" role="alert">
            {error}
          </p>
        ) : null}
      </section>
    </div>
  );
});
