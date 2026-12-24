import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { Icon } from "./icon.js";
import { cn } from "../../lib/utils.js";
import { MENU_SHORTCUT_BASE_CLASS, truncateMenuLabel } from "./menu-styles.js";

export function ContextMenuShortcut({
  className,
  ...props
}: React.HTMLAttributes<HTMLSpanElement>) {
  return (
    <span className={cn(MENU_SHORTCUT_BASE_CLASS, className)} {...props} />
  );
}

ContextMenuShortcut.displayName = "ContextMenuShortcut";

export type NativeMenuItem =
  | { type: "separator"; id: string }
  | { type: "label"; id: string; label: string }
  | {
      type: "item";
      id: string;
      label: string;
      enabled: boolean;
      checked?: boolean;
      checkKind?: "checkbox" | "radio";
      submenu?: NativeMenuItem[];
    };

export interface NativeMenuRequest {
  items: NativeMenuItem[];
  x?: number;
  y?: number;
}

export interface NativeMenuBridge {
  show(request: NativeMenuRequest): Promise<string | null>;
  navigate(href: string): void;
  reportError(error: unknown): void;
}

export const NativeMenuBridgeContext =
  React.createContext<NativeMenuBridge | null>(null);

interface Activation {
  x: number;
  y: number;
  generation: number;
}

interface NativeRoot {
  bridge: NativeMenuBridge;
  activation: Activation | null;
  openAt(point: Pick<Activation, "x" | "y">): void;
  close(): void;
}

export const NativeMenuRootContext = React.createContext<NativeRoot | null>(
  null,
);

export function NativeContextMenuRoot({
  bridge,
  children,
  open,
  onOpenChange,
}: {
  bridge: NativeMenuBridge;
  children?: React.ReactNode;
  open?: boolean;
  onOpenChange?(open: boolean): void;
}) {
  const [activation, setActivation] = React.useState<Activation | null>(null);

  const generation = React.useRef(0);

  const openAt = React.useCallback(
    (point: Pick<Activation, "x" | "y">) => {
      generation.current += 1;
      setActivation({ ...point, generation: generation.current });
      onOpenChange?.(true);
    },
    [onOpenChange],
  );

  const close = React.useCallback(() => {
    setActivation(null);
    onOpenChange?.(false);
  }, [onOpenChange]);

  return (
    <NativeMenuRootContext.Provider
      value={{
        bridge,
        activation: open === false ? null : activation,
        openAt,
        close,
      }}
    >
      {children}
    </NativeMenuRootContext.Provider>
  );
}

export function NativeContextMenuTrigger({
  root,
  asChild,
  disabled,
  shouldOpen,
  onContextMenu,
  ...props
}: React.ComponentPropsWithRef<"span"> & {
  root: NativeRoot;
  asChild?: boolean;
  disabled?: boolean;
  shouldOpen?: (event: React.MouseEvent) => boolean;
}) {
  const Trigger = asChild ? Slot : "span";

  return (
    <Trigger
      {...props}
      data-state={root.activation ? "open" : "closed"}
      data-disabled={disabled ? "" : undefined}
      onContextMenu={(event) => {
        onContextMenu?.(event);

        if (event.defaultPrevented || disabled) return;

        if (shouldOpen && !shouldOpen(event)) return;
        event.preventDefault();
        root.openAt({
          x: Math.max(0, Math.round(event.clientX)),
          y: Math.max(0, Math.round(event.clientY)),
        });
      }}
    />
  );
}

interface NativeMenuRegistration {
  build(): NativeMenuItem;
  choose?(): void;
  submenu?: NativeMenuList;
}

type NativeMenuList = Map<string, NativeMenuRegistration>;

function findRegistration(
  items: NativeMenuList,
  id: string,
): NativeMenuRegistration | undefined {
  const registration = items.get(id);

  if (registration) return registration;

  for (const item of items.values()) {
    if (!item.submenu) continue;
    const child = findRegistration(item.submenu, id);

    if (child) return child;
  }
}

const NativeMenuCollectorContext = React.createContext<NativeMenuList | null>(
  null,
);

const NativeMenuSubContext = React.createContext<NativeMenuList | null>(null);

const NativeMenuRadioContext = React.createContext<{
  value?: string;
  onValueChange?(value: string): void;
} | null>(null);

export function NativeContextMenuContent({
  root,
  children,
  label,
  onCloseAutoFocus,
}: {
  root: NativeRoot;
  children?: React.ReactNode;
  label?: string;
  onCloseAutoFocus?(event: Event): void;
}) {
  const host = React.useRef<HTMLDivElement>(null);
  const [items] = React.useState<NativeMenuList>(() => new Map());
  const { activation, bridge, close } = root;

  const finish = React.useEffectEvent(() => {
    close();
    onCloseAutoFocus?.(
      new Event("context-menu.closeAutoFocus", { cancelable: true }),
    );
  });

  React.useLayoutEffect(() => {
    if (activation === null) return;

    let active = true;
    queueMicrotask(() => {
      if (!active) return;

      const name = label || "Context menu";

      const hasUnsupportedContent =
        host.current &&
        (host.current.childElementCount > 0 ||
          host.current.textContent.trim() !== "");

      if (hasUnsupportedContent) {
        finish();
        bridge.reportError(
          new Error(
            name + " contains content that requires an HTML context menu",
          ),
        );

        return;
      }

      const descriptors = [...items.values()].map((item) => item.build());

      if (!descriptors.length) {
        finish();
        bridge.reportError(new Error(name + " has no native menu items"));

        return;
      }

      void bridge
        .show({ x: activation.x, y: activation.y, items: descriptors })
        .then(
          (id) => {
            if (!active) return;

            try {
              if (id !== null) findRegistration(items, id)?.choose?.();
            } finally {
              finish();
            }
          },
          (error: unknown) => {
            if (!active) return;
            finish();
            bridge.reportError(error);
          },
        );
    });

    return () => {
      active = false;
    };
  }, [activation, bridge, items, label]);

  if (activation === null) return null;

  return (
    <div hidden ref={host}>
      <NativeMenuCollectorContext.Provider
        key={activation.generation}
        value={items}
      >
        {children}
      </NativeMenuCollectorContext.Provider>
    </div>
  );
}

function menuLabel(children: React.ReactNode): string {
  if (typeof children === "string" || typeof children === "number")
    return String(children);

  if (Array.isArray(children)) return children.map(menuLabel).join("");

  if (
    !React.isValidElement<{
      children?: React.ReactNode;
      "aria-hidden"?: boolean | "true" | "false";
    }>(children) ||
    children.type === Icon ||
    children.type === ContextMenuShortcut ||
    children.type === "svg" ||
    children.props["aria-hidden"] === true ||
    children.props["aria-hidden"] === "true"
  ) {
    return "";
  }

  return menuLabel(children.props.children);
}

function nativeLabel(
  children: React.ReactNode,
  ariaLabel?: string,
  textValue?: string,
) {
  return (
    truncateMenuLabel(textValue ?? menuLabel(children)) ||
    truncateMenuLabel(ariaLabel ?? "")
  );
}

function hrefFromChild(child: React.ReactNode): string | undefined {
  if (!React.isValidElement<{ href?: string; to?: string }>(child))
    return undefined;

  return (
    child.props.href ??
    (typeof child.props.to === "string" ? child.props.to : undefined)
  );
}

interface NativeItemProps {
  children?: React.ReactNode;
  "aria-label"?: string;
  textValue?: string;
  disabled?: boolean;
  asChild?: boolean;
  onSelect?(event: Event): void;
}

function useRegistration(
  registration: (id: string) => NativeMenuRegistration,
  submenu = false,
) {
  const id = React.useId();
  const collector = React.useContext(NativeMenuCollectorContext);
  const parent = React.useContext(NativeMenuSubContext);
  const list = submenu ? parent : collector;
  const latest = React.useEffectEvent(() => registration(id));

  React.useLayoutEffect(() => {
    if (!list) return;

    const entry = latest();
    list.set(id, entry);

    return () => {
      list.delete(id);
    };
  }, [id, list]);

  return id;
}

function selectEvent(onSelect: NativeItemProps["onSelect"]): Event {
  const event = new Event("menu.itemSelect", {
    cancelable: true,
    bubbles: true,
  });

  onSelect?.(event);

  return event;
}

export function NativeContextMenuItem({
  children,
  "aria-label": ariaLabel,
  textValue,
  disabled,
  asChild,
  onSelect,
  checkKind,
  checked,
  onCheckedChange,
  radioValue,
  submenu,
}: NativeItemProps & {
  checkKind?: "checkbox" | "radio";
  checked?: boolean | "indeterminate";
  onCheckedChange?(checked: boolean): void;
  radioValue?: string;
  submenu?: boolean;
}) {
  const root = React.useContext(NativeMenuRootContext);
  const childItems = React.useContext(NativeMenuCollectorContext);
  const radioGroup = React.useContext(NativeMenuRadioContext);
  const href = asChild ? hrefFromChild(children) : undefined;

  useRegistration(
    (id) => ({
      build: () => ({
        type: "item",
        id,
        label: nativeLabel(children, ariaLabel, textValue),
        enabled: !disabled,
        ...(checkKind
          ? {
              checkKind,
              checked:
                checkKind === "radio"
                  ? radioGroup?.value === radioValue
                  : checked === true,
            }
          : {}),
        ...(submenu && childItems
          ? { submenu: [...childItems.values()].map((item) => item.build()) }
          : {}),
      }),
      submenu: submenu ? (childItems ?? undefined) : undefined,
      choose: () => {
        if (disabled || submenu) return;

        const event = selectEvent(onSelect);

        if (checkKind === "checkbox") onCheckedChange?.(checked !== true);

        if (checkKind === "radio" && radioValue !== undefined)
          radioGroup?.onValueChange?.(radioValue);

        if (!event.defaultPrevented && href !== undefined)
          root?.bridge.navigate(href);
      },
    }),
    submenu,
  );

  return null;
}

export function NativeContextMenuLabel({
  children,
  "aria-label": ariaLabel,
}: {
  children?: React.ReactNode;
  "aria-label"?: string;
}) {
  useRegistration((id) => ({
    build: () => ({
      type: "label",
      id,
      label: nativeLabel(children, ariaLabel),
    }),
  }));

  return null;
}

export function NativeContextMenuSeparator() {
  useRegistration((id) => ({ build: () => ({ type: "separator", id }) }));

  return null;
}

export function NativeContextMenuSub({
  children,
}: {
  children?: React.ReactNode;
}) {
  const parent = React.useContext(NativeMenuCollectorContext);
  const [items] = React.useState<NativeMenuList>(() => new Map());

  return (
    <NativeMenuSubContext.Provider value={parent}>
      <NativeMenuCollectorContext.Provider value={items}>
        {children}
      </NativeMenuCollectorContext.Provider>
    </NativeMenuSubContext.Provider>
  );
}

export function NativeContextMenuRadioGroup({
  children,
  value,
  onValueChange,
}: {
  children?: React.ReactNode;
  value?: string;
  onValueChange?(value: string): void;
}) {
  return (
    <NativeMenuRadioContext.Provider value={{ value, onValueChange }}>
      {children}
    </NativeMenuRadioContext.Provider>
  );
}
