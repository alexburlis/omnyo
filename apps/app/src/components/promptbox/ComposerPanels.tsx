import {
  createContext,
  useContext,
  useId,
  useEffect,
  useLayoutEffect,
  type Dispatch,
  type SetStateAction,
  type KeyboardEvent,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useAtom } from "jotai";
import { atomWithStorage } from "jotai/utils";
import { DISCLOSURE_CHEVRON_TRANSITION } from "@omnyo/shared-ui/motion";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { Icon } from "@omnyo/shared-ui/icon";
import { createJsonLocalStorage } from "@/lib/browser-storage";
import { ComposerControl, useComposerToolbar } from "./ComposerToolbar";
import type { ComposerDrawerGroup } from "./chrome/composer-chrome-registry";

const preference = atomWithStorage<string | null>(
  "omnyo.composer.openPanel",
  null,
  createJsonLocalStorage<string | null>(
    (value): value is string | null =>
      value === null || typeof value === "string",
  ),
  { getOnInit: true },
);

const PanelContext = createContext<{
  temporaryId: string | null;
  setTemporaryId: Dispatch<SetStateAction<string | null>>;
  activeDrawer: ComposerDrawerGroup | null;
  setActiveDrawer: Dispatch<SetStateAction<ComposerDrawerGroup | null>>;
  target: HTMLDivElement | null;
} | null>(null);

function createComposerPanelsHost(): HTMLDivElement | null {
  if (typeof document === "undefined") return null;
  const host = document.createElement("div");
  host.dataset.composerPanels = "";

  return host;
}

export function ComposerPanelsProvider({
  children,
  enabled = true,
  reservedHeight = 0,
}: {
  children: ReactNode;
  enabled?: boolean;
  reservedHeight?: number;
}) {
  const [host, setHost] = useState<HTMLDivElement | null>(() =>
    enabled ? createComposerPanelsHost() : null,
  );

  if (enabled && host === null && typeof document !== "undefined") {
    setHost(createComposerPanelsHost());
  }

  const target = enabled ? host : null;

  useLayoutEffect(() => {
    if (!target) return;

    if (reservedHeight > 0) {
      target.dataset.composerPanelsReserved = "true";
      target.style.setProperty(
        "--composer-panels-reserved-height",
        `${reservedHeight}px`,
      );
    } else {
      delete target.dataset.composerPanelsReserved;
      target.style.removeProperty("--composer-panels-reserved-height");
    }
  }, [target, reservedHeight]);

  const [temporaryId, setTemporaryId] = useState<string | null>(null);

  const [activeDrawer, setActiveDrawer] = useState<ComposerDrawerGroup | null>(
    null,
  );

  const value = useMemo(
    () => ({
      target,
      temporaryId,
      setTemporaryId,
      activeDrawer,
      setActiveDrawer,
    }),
    [target, temporaryId, activeDrawer],
  );

  return (
    <PanelContext.Provider value={value}>{children}</PanelContext.Provider>
  );
}

export function ComposerPanelSlot({ compact = false }: { compact?: boolean }) {
  const scope = useContext(PanelContext);
  const anchorRef = useRef<HTMLTemplateElement>(null);
  const target = scope?.target ?? null;

  useLayoutEffect(() => {
    if (!target) return;

    if (compact) {
      target.dataset.composerPanelsCompact = "true";
    } else {
      delete target.dataset.composerPanelsCompact;
    }
  }, [target, compact]);

  useLayoutEffect(() => {
    const anchor = anchorRef.current;

    if (!anchor || !target) return;
    anchor.after(target);

    return () => {
      if (target.previousSibling === anchor) {
        target.remove();
      }
    };
  }, [target]);

  return target ? (
    <template data-composer-panels-anchor="" ref={anchorRef} />
  ) : null;
}

export function useComposerDrawer() {
  const scope = useContext(PanelContext);

  const [localDrawer, setLocalDrawer] = useState<ComposerDrawerGroup | null>(
    null,
  );

  const activeDrawer = scope ? scope.activeDrawer : localDrawer;
  const setDrawer = scope ? scope.setActiveDrawer : setLocalDrawer;
  const setTemporaryId = scope?.setTemporaryId;

  return useMemo(
    () => ({
      activeDrawer,
      closeDrawer: () => {
        setDrawer(null);
      },
      toggleDrawer: (group: ComposerDrawerGroup) => {
        setTemporaryId?.(null);
        setDrawer((current) => (current === group ? null : group));
      },
    }),
    [activeDrawer, setDrawer, setTemporaryId],
  );
}

export function useComposerPanel() {
  return useContext(PanelContext)?.target ? ComposerPanel : undefined;
}

interface PanelProps {
  title: string;
  icon: ReactNode;
  children: ReactNode;
  trigger?: ReactNode;
  triggerLabel?: string;
  status?: ReactNode;
  label?: string;
  panelKey?: string;
}

export function ComposerPanel({
  title,
  icon,
  children,
  trigger,
  triggerLabel,
  status,
  label,
  panelKey = title,
}: PanelProps) {
  const scope = useContext(PanelContext);
  const [selected, select] = useAtom(preference);
  const [local, setLocal] = useState(false);
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const temporary = trigger !== undefined;
  const toolbar = useComposerToolbar();
  const opener = useRef<HTMLButtonElement>(null);
  const setTemporaryId = scope?.setTemporaryId;
  useEffect(() => {
    if (!temporary || !setTemporaryId) return;

    return () => setTemporaryId((current) => (current === id ? null : current));
  }, [id, temporary, setTemporaryId]);

  if (!temporary && scope?.temporaryId) return null;

  const open = !scope
    ? local
    : scope.activeDrawer !== null
      ? false
      : temporary
        ? scope.temporaryId === id
        : selected === panelKey;

  function toggle() {
    if (!scope) setLocal(!open);
    else if (temporary) {
      scope.setActiveDrawer(null);
      scope.setTemporaryId(open ? null : id);

      toolbar?.setMoreOpen(false);

      if (open) opener.current?.focus({ preventScroll: true });
    } else {
      scope.setActiveDrawer(null);
      select(open ? null : panelKey);
    }
  }

  function onKeyDown(event: KeyboardEvent) {
    if (!open || event.key !== "Escape" || event.defaultPrevented) return;
    event.stopPropagation();
    event.preventDefault();
    toggle();

    if (!temporary) button.current?.focus({ preventScroll: true });
  }

  const region = open ? (
    <section
      id={id}
      role="region"
      aria-label={title}
      data-panel-body=""
      onKeyDown={onKeyDown}
    >
      {children}
    </section>
  ) : null;

  const disclosure = (
    <button
      type="button"
      ref={button}
      aria-label={label ?? title}
      aria-expanded={open}
      aria-controls={open ? id : undefined}
      data-panel-toggle={temporary ? "temporary" : panelKey}
      onClick={toggle}
      onKeyDown={onKeyDown}
    >
      {icon}
      <span className="truncate font-medium">{title}</span>
      {status}
      <Icon
        name="ChevronUp"
        className={cn(
          "ml-auto size-3.5 shrink-0 text-muted-foreground",
          DISCLOSURE_CHEVRON_TRANSITION,
          open && "rotate-180",
        )}
        aria-hidden
      />
    </button>
  );

  const content =
    temporary && !open ? null : (
      <>
        {region}
        {disclosure}
      </>
    );

  return (
    <>
      {temporary ? (
        <ComposerControl name={title}>
          <button
            ref={opener}
            type="button"
            onKeyDown={onKeyDown}
            data-panel-trigger=""
            className="flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2 text-xs hover:bg-state-hover aria-expanded:bg-state-active"
            aria-label={triggerLabel ?? title}
            aria-expanded={open}
            aria-controls={open ? id : undefined}
            onClick={toggle}
          >
            {trigger}
          </button>
        </ComposerControl>
      ) : null}
      {scope?.target ? (
        createPortal(content, scope.target)
      ) : scope === null ? (
        <div data-composer-panels="">{content}</div>
      ) : null}
    </>
  );
}
