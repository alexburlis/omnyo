import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Badge } from "@omnyo/shared-ui/badge";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { ListRow } from "@omnyo/shared-ui/list-row";
import { Popover, PopoverContent, PopoverTrigger } from "@omnyo/shared-ui/popover";
import { SearchField } from "@omnyo/shared-ui/search-field";
import { cn } from "@omnyo/shared-ui/lib/utils";
import type { Target } from "./contract";
import { groupAndFilterTargets, isSecondaryTarget, targetDisplay } from "./target-ranking";

export interface FolderPickerProps {
  targets: readonly Target[];
  value: string;
  onChange: (environmentId: string) => void;
  variant: "field" | "compact";
  disabled?: boolean;
  ariaLabel?: string;
}

export function FolderPicker({
  targets,
  value,
  onChange,
  variant,
  disabled = false,
  ariaLabel = "Chat folder",
}: FolderPickerProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [showSecondary, setShowSecondary] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const listboxId = useId();

  const selected = targets.find((item) => item.id === value) ?? null;

  const selectedDisplay = selected ? targetDisplay(selected) : null;

  const hasMultipleHosts = useMemo(() => {
    const hosts = new Set(targets.map((target) => target.hostName?.trim()).filter(Boolean));

    return hosts.size > 1;
  }, [targets]);

  const grouped = useMemo(
    () => groupAndFilterTargets(targets, query, value),
    [targets, query, value],
  );

  const secondaryOpen = showSecondary || grouped.expandSecondary;

  const visibleItems = useMemo(
    () => (secondaryOpen ? [...grouped.primary, ...grouped.secondary] : grouped.primary),
    [grouped.primary, grouped.secondary, secondaryOpen],
  );

  const prevOpenRef = useRef(false);

  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;

    if (!open) {
      setQuery("");
      setShowSecondary(false);
      setActiveIndex(0);

      return;
    }

    if (!wasOpen) {
      const index = visibleItems.findIndex((item) => item.id === value);
      setActiveIndex(index >= 0 ? index : 0);
    }
  }, [open, value, visibleItems]);

  useEffect(() => {
    if (!open) return;

    if (activeIndex >= visibleItems.length) {
      setActiveIndex(Math.max(0, visibleItems.length - 1));
    }
  }, [activeIndex, open, visibleItems.length]);

  useEffect(() => {
    if (!open) return;
    const item = visibleItems[activeIndex];

    if (!item) return;

    const element = listRef.current?.querySelector<HTMLElement>(
      `[data-folder-option="${CSS.escape(item.id)}"]`,
    );

    element?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, open, visibleItems]);

  function choose(environmentId: string) {
    onChange(environmentId);
    setOpen(false);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key === "ArrowDown") {
      if (visibleItems.length === 0) return;
      event.preventDefault();
      event.stopPropagation();
      setActiveIndex((current) => (current + 1) % visibleItems.length);
    } else if (event.key === "ArrowUp") {
      if (visibleItems.length === 0) return;
      event.preventDefault();
      event.stopPropagation();
      setActiveIndex((current) => (current - 1 + visibleItems.length) % visibleItems.length);
    } else if (event.key === "Enter") {
      if (
        event.target instanceof HTMLElement &&
        event.target.dataset.folderToggle === "secondary"
      ) {
        return;
      }

      const item = visibleItems[activeIndex];

      if (!item) return;
      event.preventDefault();
      event.stopPropagation();
      choose(item.id);
    }
  }

  const folderIcon = selected && isSecondaryTarget(selected) ? "FolderGit" : "Folder";

  const trigger =
    variant === "field" ? (
      <Button
        type="button"
        variant="outline"
        role="combobox"
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        disabled={disabled}
        className="h-9 w-full justify-between gap-2 px-3 font-normal"
      >
        <span
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
          title={selected?.path ?? "Choose a chat folder"}
        >
          <Icon
            name={folderIcon}
            aria-hidden="true"
            className="size-4 shrink-0 text-muted-foreground"
          />
          {selectedDisplay ? (
            <>
              <span className="truncate font-medium text-foreground">{selectedDisplay.title}</span>
              {hasMultipleHosts && selectedDisplay.hostName ? (
                <Badge variant="outline" size="sm" className="shrink-0">
                  {selectedDisplay.hostName}
                </Badge>
              ) : null}
              <span className="min-w-0 truncate text-xs text-muted-foreground">
                {selectedDisplay.subtitle}
              </span>
            </>
          ) : (
            <span className="truncate text-muted-foreground">Choose a chat folder</span>
          )}
        </span>
        <Icon
          name="ChevronDown"
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground"
        />
      </Button>
    ) : (
      <Button
        type="button"
        variant="ghost"
        size="sm"
        role="combobox"
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        disabled={disabled}
        className="h-7 max-w-44 min-w-0 gap-1.5 px-2 text-xs font-normal text-muted-foreground hover:text-foreground"
      >
        <span
          className="flex min-w-0 items-center gap-1.5"
          title={selected?.path ?? "Choose a chat folder"}
        >
          <Icon name={folderIcon} aria-hidden="true" className="size-3.5 shrink-0" />
          <span className="truncate">{selectedDisplay?.title ?? "Choose folder"}</span>
        </span>
        <Icon
          name="ChevronDown"
          aria-hidden="true"
          className="size-3 shrink-0 text-subtle-foreground"
        />
      </Button>
    );

  const renderRow = (target: Target, index: number) => {
    const display = targetDisplay(target);
    const active = index === activeIndex;
    const isSelected = target.id === value;

    return (
      <ListRow
        key={target.id}
        role="option"
        aria-selected={isSelected}
        selected={isSelected}
        data-folder-option={target.id}
        data-highlighted={active ? "" : undefined}
        className={cn("items-start gap-2 py-1.5", active && !isSelected && "bg-state-hover")}
        onPointerMove={() => {
          if (activeIndex !== index) setActiveIndex(index);
        }}
        onClick={() => choose(target.id)}
      >
        <Icon
          name={isSelected ? "Check" : isSecondaryTarget(target) ? "FolderGit" : "Folder"}
          aria-hidden="true"
          className={cn(
            "mt-0.5 size-3.5 shrink-0",
            isSelected ? "text-foreground" : "text-muted-foreground",
          )}
        />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="truncate text-xs font-medium text-foreground">{display.title}</span>
            {display.branch ? (
              <Badge
                variant="outline"
                size="sm"
                className="max-w-24 shrink-0 text-subtle-foreground"
              >
                {display.branch}
              </Badge>
            ) : null}
            {hasMultipleHosts && display.hostName ? (
              <Badge variant="secondary" size="sm" className="shrink-0 text-muted-foreground">
                {display.hostName}
              </Badge>
            ) : null}
          </span>
          <span className="block truncate text-xs text-muted-foreground">{display.subtitle}</span>
        </span>
      </ListRow>
    );
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent
        align="start"
        autoFocusRef={searchRef}
        data-self-improvement=""
        className="flex w-80 max-w-[calc(100vw-1rem)] flex-col overflow-hidden p-0"
        onKeyDown={handleKeyDown}
      >
        <div className="border-b border-border p-1.5">
          <SearchField
            ref={searchRef}
            aria-label="Search folders"
            placeholder="Filter folders, projects, machines…"
            value={query}
            onValueChange={(next) => {
              setQuery(next);
              setActiveIndex(0);
            }}
            clearOnEscape
          />
        </div>
        <div
          ref={listRef}
          id={listboxId}
          role="listbox"
          aria-label={ariaLabel}
          className="max-h-72 overflow-y-auto overscroll-contain p-1"
        >
          {grouped.primary.length > 0 ? (
            <div role="group" aria-label="Primary folders">
              <div className="px-2 pt-1 pb-0.5 text-xs font-medium text-muted-foreground">
                Primary folders
              </div>
              {grouped.primary.map((target, index) => renderRow(target, index))}
            </div>
          ) : null}
          {grouped.secondary.length > 0 ? (
            <div
              role="group"
              aria-label="Worktrees and other folders"
              className={
                grouped.primary.length > 0 ? "mt-1 border-t border-border pt-1" : undefined
              }
            >
              <button
                type="button"
                data-folder-toggle="secondary"
                aria-expanded={secondaryOpen}
                onClick={() => setShowSecondary((current) => !current)}
                className="flex w-full items-center gap-1.5 rounded-sm px-2 py-1 text-left text-xs font-medium text-muted-foreground hover:bg-state-hover hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
              >
                <Icon
                  name={secondaryOpen ? "ChevronDown" : "ChevronRight"}
                  aria-hidden="true"
                  className="size-3.5 shrink-0"
                />
                <span className="truncate">
                  Worktrees &amp; other folders ({grouped.secondary.length})
                </span>
              </button>
              {secondaryOpen
                ? grouped.secondary.map((target, offset) =>
                    renderRow(target, grouped.primary.length + offset),
                  )
                : null}
            </div>
          ) : null}
          {grouped.primary.length === 0 && grouped.secondary.length === 0 ? (
            <p className="px-2 py-4 text-center text-xs text-muted-foreground">
              No matching folders
            </p>
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}
