import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useAtom } from "jotai";
import { atomWithStorage } from "jotai/utils";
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

type Menu =
  | { kind: "closed" }
  | { kind: "more" }
  | { kind: "customize"; name: string };

interface Toolbar {
  hidden: string[];
  target: HTMLDivElement | null;
  setTarget: (target: HTMLDivElement | null) => void;
  menu: Menu;
  setMenu: (menu: Menu) => void;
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
  const [menu, setMenu] = useState<Menu>({ kind: "closed" });

  return (
    <Context.Provider
      value={
        enabled ? { hidden, target, setTarget, menu, setMenu, narrow } : null
      }
    >
      {children}
    </Context.Provider>
  );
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
    <div
      className="contents"
      data-composer-control={name}
      onContextMenu={(event) => {
        if (
          event.defaultPrevented ||
          !event.currentTarget.contains(event.target as Node)
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        cancel();
        toolbar.setMenu({ kind: "customize", name });
      }}
      onPointerDownCapture={(event) => {
        cancel();
        held.current = false;

        if (
          event.pointerType !== "touch" ||
          event.button !== 0 ||
          !event.currentTarget.contains(event.target as Node)
        )
          return;
        origin.current = { x: event.clientX, y: event.clientY };
        press.current = setTimeout(() => {
          held.current = true;
          toolbar.setMenu({ kind: "customize", name });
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
  );

  return inMenu && toolbar.target
    ? createPortal(control, toolbar.target)
    : control;
}

export function ToolbarPreferences({ toolbar }: { toolbar: Toolbar }) {
  const [hidden, setHidden] = useAtom(hiddenControls);
  const [percent, setPercent] = useAtom(contextPercentageAtom);
  const { menu, setMenu } = toolbar;

  const item =
    "flex w-full items-center gap-2 rounded-md p-2 text-left text-sm hover:bg-state-hover";

  if (menu.kind === "customize") {
    const { name } = menu;
    const pinned = !hidden.includes(name);

    return (
      <div className="min-w-44">
        <button
          type="button"
          className={item}
          onClick={() => {
            setHidden(
              pinned ? [...hidden, name] : hidden.filter((id) => id !== name),
            );
            setMenu({ kind: "closed" });
          }}
        >
          <Icon name="Pin" className="size-4" />
          {pinned ? "Unpin" : "Pin"} {name}
        </button>
        {name === "Context" && (
          <button
            type="button"
            className={item}
            onClick={() => {
              setPercent(!percent);
              setMenu({ kind: "closed" });
            }}
          >
            {percent ? "Show ring" : "Show percentage"}
          </button>
        )}
      </div>
    );
  }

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
