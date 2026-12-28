import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useAtom } from "jotai";
import { atomWithStorage } from "jotai/utils";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
  isContainerContextMenuTarget,
} from "@omnyo/shared-ui/context-menu";
import { Icon } from "@omnyo/shared-ui/icon";
import {
  createBooleanPreferenceAtom,
  createJsonLocalStorage,
} from "@/lib/browser-storage";

export const contextPercentageAtom = createBooleanPreferenceAtom(
  "omnyo.contextPercentage",
  false,
);

const hiddenControls = atomWithStorage<string[]>(
  "omnyo.composer.unpinned",
  [],
  createJsonLocalStorage<string[]>(
    (value): value is string[] =>
      Array.isArray(value) && value.every((key) => typeof key === "string"),
  ),
  { getOnInit: true },
);

interface Toolbar {
  hidden: string[];
  target: HTMLDivElement | null;
  setTarget: (target: HTMLDivElement | null) => void;
  moreOpen: boolean;
  setMoreOpen: (open: boolean) => void;
  narrow: boolean;
}

const Context = createContext<Toolbar | null>(null);

export const useComposerToolbar = () => useContext(Context);

export function ComposerToolbar({
  children,
  enabled,
  narrow,
}: {
  children: ReactNode;
  enabled: boolean;
  narrow: boolean;
}) {
  const [hidden] = useAtom(hiddenControls);
  const [target, setTarget] = useState<HTMLDivElement | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);

  const value = useMemo<Toolbar | null>(
    () =>
      enabled
        ? { hidden, target, setTarget, moreOpen, setMoreOpen, narrow }
        : null,
    [enabled, hidden, moreOpen, narrow, target],
  );

  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function ComposerControl({
  name,
  children,
  fold = false,
}: {
  name: string;
  children: ReactNode;
  fold?: boolean;
}) {
  const toolbar = useComposerToolbar();
  const press = useRef<ReturnType<typeof setTimeout> | null>(null);
  const origin = useRef({ x: 0, y: 0 });
  const held = useRef(false);

  function cancel() {
    if (press.current !== null) clearTimeout(press.current);
    press.current = null;
  }

  useEffect(() => cancel, []);

  if (!toolbar) return children;
  const inMenu = toolbar.hidden.includes(name) || (fold && toolbar.narrow);

  if (inMenu && !toolbar.target) return null;

  const control = (
    <ContextMenu modal={false}>
      <ContextMenuTrigger
        asChild
        shouldOpen={(event) => isContainerContextMenuTarget(event.target)}
      >
        <div
          className="contents"
          data-composer-control={name}
          onContextMenuCapture={(event) => {
            if (!event.currentTarget.contains(event.target as Node)) return;

            if (held.current) event.preventDefault();

            if (press.current !== null) held.current = true;
            cancel();
          }}
          onKeyDownCapture={() => {
            held.current = false;
            cancel();
          }}
          onPointerDownCapture={(event) => {
            cancel();
            held.current = false;

            if (
              event.pointerType !== "touch" ||
              event.button !== 0 ||
              !isContainerContextMenuTarget(event.target) ||
              !event.currentTarget.contains(event.target as Node)
            )
              return;
            const { currentTarget, clientX, clientY } = event;
            origin.current = { x: clientX, y: clientY };
            press.current = setTimeout(() => {
              currentTarget.dispatchEvent(
                new MouseEvent("contextmenu", {
                  bubbles: true,
                  cancelable: true,
                  button: 2,
                  clientX,
                  clientY,
                }),
              );
            }, 500);
          }}
          onPointerMoveCapture={(event) => {
            if (
              Math.hypot(
                event.clientX - origin.current.x,
                event.clientY - origin.current.y,
              ) > 9
            )
              cancel();
          }}
          onPointerCancelCapture={cancel}
          onPointerUpCapture={cancel}
          onClickCapture={(event) => {
            if (
              !held.current ||
              !event.currentTarget.contains(event.target as Node)
            )
              return;
            event.preventDefault();
            event.stopPropagation();
            held.current = false;
          }}
        >
          {children}
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent
        aria-label={`${name} controls`}
        size="compact"
        data-composer-control-menu=""
      >
        <ControlPreferences name={name} />
      </ContextMenuContent>
    </ContextMenu>
  );

  return inMenu && toolbar.target
    ? createPortal(control, toolbar.target)
    : control;
}

function ControlPreferences({ name }: { name: string }) {
  const [hidden, setHidden] = useAtom(hiddenControls);
  const [percent, setPercent] = useAtom(contextPercentageAtom);
  const pinned = !hidden.includes(name);

  return (
    <>
      <ContextMenuItem
        onSelect={() => {
          setHidden(
            pinned ? [...hidden, name] : hidden.filter((id) => id !== name),
          );
        }}
      >
        <Icon name="Pin" className="size-4" />
        {pinned ? "Unpin" : "Pin"} {name}
      </ContextMenuItem>
      {name === "Context" && (
        <ContextMenuItem onSelect={() => setPercent(!percent)}>
          {percent ? "Show ring" : "Show percentage"}
        </ContextMenuItem>
      )}
    </>
  );
}

export function ToolbarPreferences() {
  const [hidden, setHidden] = useAtom(hiddenControls);
  const [percent, setPercent] = useAtom(contextPercentageAtom);

  const item =
    "flex w-full items-center gap-2 rounded-md p-2 text-left text-sm hover:bg-state-hover";

  return (
    <div className="w-full border-t border-border pt-1">
      {hidden.map((name) => (
        <button
          type="button"
          className={item}
          key={name}
          onClick={() => setHidden(hidden.filter((id) => id !== name))}
        >
          <Icon name="Pin" className="size-4" />
          Pin {name}
        </button>
      ))}
      <button
        type="button"
        className={item}
        onClick={() => setPercent(!percent)}
      >
        {percent ? "Show context ring" : "Show context percentage"}
      </button>
    </div>
  );
}
