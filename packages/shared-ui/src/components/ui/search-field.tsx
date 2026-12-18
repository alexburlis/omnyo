import {
  forwardRef,
  useImperativeHandle,
  useRef,
  type ComponentPropsWithoutRef,
  type KeyboardEvent,
} from "react";
import { cn } from "../../lib/utils";
import { Button } from "./button";
import { COARSE_POINTER_COMPACT_ICON_SIZE_SHRINK_CLASS } from "./coarse-pointer-sizing";
import { Icon } from "./icon";
import { Input } from "./input";

const SURFACE_CLASS = {
  /** On the page or in a popover. */
  plain: "",
  /** On a grouped or tinted background. */
  raised: "bg-card",
  /** A well with no border, for a sidebar. */
  recessed:
    "border-transparent bg-surface-recessed inset-shadow-[0_1px_2px_var(--shadow-color)]",
} as const;

/**
 * A field that filters or searches what is next to it. `className` places the
 * field; everything else goes to the input, so a combobox keeps its ARIA props.
 */
export const SearchField = forwardRef<
  HTMLInputElement,
  Omit<ComponentPropsWithoutRef<"input">, "onChange" | "type" | "value"> & {
    "aria-label": string;
    value: string;
    onValueChange: (value: string) => void;
    surface?: keyof typeof SURFACE_CLASS;
    /** Results for the current text are still on their way. */
    busy?: boolean;
    /**
     * Escape empties the field before it reaches the surface around it. Leave
     * it off where Escape already closes that surface.
     */
    clearOnEscape?: boolean;
  }
>(
  (
    {
      value,
      onValueChange,
      surface = "plain",
      busy = false,
      clearOnEscape = false,
      disabled,
      className,
      onKeyDown,
      ...props
    },
    ref,
  ) => {
    const inputRef = useRef<HTMLInputElement>(null);
    useImperativeHandle<HTMLInputElement | null, HTMLInputElement | null>(
      ref,
      () => inputRef.current,
      [],
    );

    const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
      onKeyDown?.(event);

      if (
        !clearOnEscape ||
        event.defaultPrevented ||
        event.key !== "Escape" ||
        event.nativeEvent.isComposing ||
        value === ""
      ) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      onValueChange("");
    };

    const clear = () => {
      onValueChange("");
      inputRef.current?.focus();
    };

    return (
      <div
        data-slot="search-field"
        className={cn("relative w-full min-w-0", className)}
      >
        <Icon
          name={busy ? "Spinner" : "Search"}
          aria-hidden="true"
          className={cn(
            "pointer-events-none absolute top-1/2 left-2 -translate-y-1/2 text-subtle-foreground pointer-coarse:left-2.5",
            COARSE_POINTER_COMPACT_ICON_SIZE_SHRINK_CLASS,
            busy && "animate-spin",
            disabled && "opacity-50",
          )}
        />
        <Input
          role="searchbox"
          enterKeyHint="search"
          spellCheck={false}
          aria-busy={busy || undefined}
          {...props}
          ref={inputRef}
          value={value}
          disabled={disabled}
          onChange={(event) => onValueChange(event.target.value)}
          onKeyDown={handleKeyDown}
          className={cn(
            "pr-7 pl-7 text-ellipsis pointer-coarse:pr-9 pointer-coarse:pl-9",
            SURFACE_CLASS[surface],
          )}
        />
        {value === "" || disabled ? null : (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Clear search"
            onClick={clear}
            className="absolute top-1/2 right-1 -translate-y-1/2 text-muted-foreground pointer-coarse:right-0"
          >
            <Icon name="X" aria-hidden="true" />
          </Button>
        )}
      </div>
    );
  },
);

SearchField.displayName = "SearchField";
