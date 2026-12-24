import { FLOATING_PLACEMENT } from "./surface-styles.js";
import { useEffect, useId, useRef } from "react";
import * as PopoverPrimitive from "@radix-ui/react-popover";
import { usePortalScopeProps } from "../../lib/portal-scope";
import { Icon } from "./icon";
import { COARSE_POINTER_ICON_SIZE_CLASS } from "./coarse-pointer-sizing";
import { cn } from "../../lib/utils";
import { SIDEBAR_CONTROL_BUTTON_CLASS } from "./sidebar-row-classes";
import type { InlineRenameEditorProps } from "./inline-rename";

export function InlineRenameEditor({
  session,
  controller,
  fitContent = false,
}: InlineRenameEditorProps) {
  const isPending = Boolean(session.pending);
  const inputRef = useRef<HTMLInputElement>(null);
  const groupRef = useRef<HTMLSpanElement>(null);
  const anchorRef = useRef<HTMLElement | null>(null);
  const restoreFocusRef = useRef(false);
  const composingRef = useRef(false);
  const openingRef = useRef(true);
  const errorId = useId();
  const portalScopeProps = usePortalScopeProps();

  useEffect(() => {
    const input = inputRef.current;
    const row = input?.closest("[data-sidebar-rename-row]");
    const opener = document.activeElement;
    anchorRef.current =
      row?.querySelector<HTMLElement>("[data-sidebar-rename-anchor]") ??
      (opener instanceof HTMLElement && opener !== document.body
        ? opener
        : null);

    const frame = requestAnimationFrame(() => {
      input?.focus({ preventScroll: true });
      input?.select();
      openingRef.current = false;
    });

    return () => cancelAnimationFrame(frame);
  }, []);

  const restoreFocus = () => {
    const anchor = anchorRef.current;
    requestAnimationFrame(() => {
      if (
        anchor?.isConnected &&
        (document.activeElement === document.body ||
          groupRef.current?.contains(document.activeElement))
      ) {
        anchor.focus({ preventScroll: true });
      }
    });
  };

  const submit = async (restore: boolean, clear = false) => {
    restoreFocusRef.current = restore;
    const input = inputRef.current;
    input?.setSelectionRange(input.value.length, input.value.length);
    const saved = await controller.save(clear);

    if (saved && restoreFocusRef.current) restoreFocus();
  };

  const cancel = (restore: boolean) => {
    if (isPending) return;
    controller.cancel();

    if (restore) restoreFocus();
  };

  return (
    <PopoverPrimitive.Root open={Boolean(session.error)}>
      <PopoverPrimitive.Anchor asChild>
        <span
          ref={groupRef}
          data-sidebar-rename-editor=""
          className="relative z-50 flex min-w-0 flex-1 items-center gap-1"
          aria-busy={isPending}
          onBlur={(event) => {
            if (
              openingRef.current ||
              event.currentTarget.contains(event.relatedTarget)
            )
              return;
            restoreFocusRef.current = false;

            if (!isPending) void submit(false);
          }}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
          }}
          onDoubleClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
          }}
          onPointerDown={(event) => event.stopPropagation()}
          onPointerUp={(event) => event.stopPropagation()}
          onContextMenu={(event) => event.stopPropagation()}
          onDragStart={(event) => {
            event.preventDefault();
            event.stopPropagation();
          }}
          onKeyUp={(event) => event.stopPropagation()}
          onKeyDown={(event) => {
            event.stopPropagation();

            if (event.nativeEvent.isComposing || composingRef.current) return;

            if (event.key === "Escape") {
              event.preventDefault();
              cancel(true);
            } else if (
              event.key === "Enter" &&
              event.target === inputRef.current
            ) {
              event.preventDefault();
              void submit(true);
            }
          }}
        >
          <input
            ref={inputRef}
            aria-label={session.label}
            aria-invalid={Boolean(session.error)}
            aria-describedby={session.error ? errorId : undefined}
            autoCapitalize="sentences"
            autoCorrect="off"
            className={cn(
              "-mx-1 min-w-0 flex-1 appearance-none rounded-sm border-0 bg-background px-1 py-0 [font:inherit] shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--ink)_22%,transparent)] outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-ring/60 dark:bg-popover",
              fitContent && "field-sizing-content",
              isPending && "animate-shine motion-reduce:opacity-60",
            )}
            spellCheck={false}
            value={session.draft}
            placeholder={session.placeholder}
            readOnly={isPending || session.cannotRetry}
            onChange={(event) => controller.change(event.target.value)}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={() => {
              composingRef.current = false;
            }}
          />
          {isPending && (
            <span role="status" aria-label="Saving name" className="sr-only">
              Saving name
            </span>
          )}
          {session.onClear && session.name && (
            <button
              type="button"
              aria-label="Clear custom name"
              disabled={isPending || session.cannotRetry}
              className={cn(
                SIDEBAR_CONTROL_BUTTON_CLASS,
                "inline-flex items-center justify-center disabled:opacity-50",
              )}
              onClick={(event) => {
                void submit(event.detail === 0, true);
              }}
            >
              <Icon
                name="RotateCcw"
                className={COARSE_POINTER_ICON_SIZE_CLASS}
              />
            </button>
          )}
        </span>
      </PopoverPrimitive.Anchor>
      {session.error && (
        <PopoverPrimitive.Portal>
          <PopoverPrimitive.Content
            {...portalScopeProps}
            id={errorId}
            role="alert"
            align="start"
            sideOffset={FLOATING_PLACEMENT.sideOffset}
            collisionPadding={FLOATING_PLACEMENT.collisionPadding}
            hideWhenDetached
            onOpenAutoFocus={(event) => event.preventDefault()}
            onCloseAutoFocus={(event) => event.preventDefault()}
            onInteractOutside={(event) => event.preventDefault()}
            onEscapeKeyDown={(event) => {
              if (groupRef.current?.contains(document.activeElement)) {
                event.preventDefault();
                cancel(true);
              }
            }}
            className="z-50 w-max max-w-[min(22rem,var(--radix-popover-content-available-width))] max-h-(--radix-popover-content-available-height) overflow-auto rounded-lg omnyo-glass-popover px-2 py-1 text-xs text-destructive-text whitespace-normal [overflow-wrap:anywhere]"
          >
            {session.error}
          </PopoverPrimitive.Content>
        </PopoverPrimitive.Portal>
      )}
    </PopoverPrimitive.Root>
  );
}
