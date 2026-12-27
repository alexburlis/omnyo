import type { ComponentPropsWithRef, ReactNode } from "react";
import { Avatar, AvatarFallback } from "@omnyo/shared-ui/avatar";
import { Button } from "@omnyo/shared-ui/button";
import { FOCUS_RING_CLASS } from "@omnyo/shared-ui/focus-ring";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  CONTROL_PRESS_FEEDBACK,
  CONTROL_PRESS_TRANSITION,
} from "@omnyo/shared-ui/motion";
import { NavAction } from "@omnyo/shared-ui/nav-strip";
import { FooterStatusLine } from "@/components/plugin/FooterStatusLine";
import { ProviderIcon } from "@/components/plugin/ProviderIcon";
import { authorInitials } from "@/lib/initials";
import claude from "../../../../plugins/provider-claude-code/icons/claude-code.svg?inline";
import codex from "../../../../plugins/provider-codex/icons/codex.svg?inline";
import improve from "../../../../standalone-plugins/self-improvement/assets/improve.svg?inline";

const name = "Jamie Davis";

export function SceneAccount({
  className,
  ...props
}: ComponentPropsWithRef<"button">) {
  return (
    <button
      type="button"
      aria-label="Profile"
      title={`${name} account`}
      className={cn(
        "relative flex h-9 min-w-9 shrink-0 items-center justify-center gap-1.5 rounded-full transition-colors hover:bg-state-hover",
        FOCUS_RING_CLASS,
        className,
      )}
      {...props}
    >
      <span className="rail-avatar inline-flex size-[30px] items-center justify-center rounded-full border border-[color-mix(in_oklab,var(--ink)_15%,transparent)]">
        <Avatar className="size-[26px]">
          <AvatarFallback className="rail-avatar-fallback bg-state-active text-[9.5px] font-[650] text-foreground">
            {authorInitials(name)}
          </AvatarFallback>
        </Avatar>
      </span>
      <span className="hidden max-w-28 truncate pr-2 text-[13px] font-medium text-foreground @[25rem]/app-footer:block">
        {name}
      </span>
    </button>
  );
}

const providers = [
  {
    id: "claude-code",
    label: "Claude Code",
    logoUrl: claude,
    strings: { iconTint: { light: "#D97757", dark: "#D97757" } },
    remaining: 41,
  },
  { id: "codex", label: "Codex", logoUrl: codex, remaining: 78 },
];

function usageReadings(busy: boolean) {
  return providers.map((provider) => {
    const low = busy && provider.id === "codex";
    const percent = low ? 12 : provider.remaining;
    const label = `${provider.label} · ${percent}% left this week`;

    return { provider, low, percent, label };
  });
}

export function UsageDetails({ busy }: { busy: boolean }) {
  return usageReadings(busy).map(({ provider, label }) => (
    <p key={provider.id}>{label}</p>
  ));
}

function SceneUsage({ busy, onOpen }: { busy: boolean; onOpen: () => void }) {
  const readings = usageReadings(busy);

  return (
    <button
      type="button"
      aria-label={`Account usage. ${readings.map(({ label }) => label).join(". ")}. Show usage details`}
      onClick={onOpen}
      className={cn(
        "flex h-6 min-w-0 cursor-pointer items-center overflow-hidden rounded-md border-0 bg-transparent px-2 text-left text-xs leading-none font-medium tabular-nums hover:bg-state-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-sidebar-ring @max-[17rem]/app-footer:px-1",
        CONTROL_PRESS_TRANSITION,
        CONTROL_PRESS_FEEDBACK,
      )}
    >
      <span
        data-usage-layout="rings"
        className="flex items-center gap-3 @max-[17rem]/app-footer:gap-2"
      >
        {readings.map(({ provider, low, percent, label }) => (
          <span
            key={provider.id}
            data-usage-ring={provider.id}
            title={label}
            className="flex shrink-0 items-center gap-1.5"
          >
            <span
              aria-hidden
              className="relative grid size-4.5 shrink-0 place-items-center"
            >
              <svg
                viewBox="0 0 18 18"
                fill="none"
                strokeWidth={1.75}
                className="absolute inset-0 size-full -rotate-90"
              >
                <circle
                  cx={9}
                  cy={9}
                  r={7.5}
                  className="stroke-sidebar-foreground/15"
                />
                <circle
                  cx={9}
                  cy={9}
                  r={7.5}
                  strokeLinecap="round"
                  pathLength={100}
                  strokeDasharray={`${percent} 100`}
                  className={low ? "stroke-warning" : "stroke-muted-foreground"}
                />
              </svg>
              <ProviderIcon
                providerKind="agent"
                provider={provider}
                className="relative size-2.5 shrink-0 opacity-80"
              />
            </span>
            <span
              className={low ? "text-warning-text" : "text-muted-foreground"}
            >
              {percent}
              <span className="text-subtle-foreground @max-[17rem]/app-footer:hidden">
                %
              </span>
            </span>
          </span>
        ))}
      </span>
    </button>
  );
}

export function SceneFooter({
  account,
  busy,
  onOpen,
}: {
  account: ReactNode;
  busy: boolean;
  onOpen: (label: string) => void;
}) {
  return (
    <div
      data-testid="sidebar-footer-bar"
      className="sidebar-tray @container/app-footer flex shrink-0 items-center gap-0.5 text-xs text-muted-foreground select-none"
    >
      <div className="relative flex shrink-0">
        {account}
        <span
          role="img"
          aria-label="Online in Team Chat"
          className="pointer-events-none absolute top-1 left-1 size-2 rounded-full bg-success ring-1 ring-sidebar"
        />
      </div>
      <FooterStatusLine fadePx={12}>
        <SceneUsage busy={busy} onOpen={() => onOpen("Account usage")} />
      </FooterStatusLine>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="relative size-8 shrink-0 text-sidebar-foreground pointer-coarse:size-10"
        aria-label="Customize Omnyo"
        onClick={() => onOpen("Customize Omnyo")}
      >
        <span
          aria-hidden
          className="size-4 bg-current"
          style={{ mask: `url("${improve}") center / contain no-repeat` }}
        />
      </Button>
      {busy && (
        <NavAction
          icon={<Icon name="Download" aria-hidden />}
          tooltipSide="top"
          label="View updates"
          onClick={() => onOpen("View updates")}
        />
      )}
      <NavAction
        icon={<Icon name="Laptop" aria-hidden />}
        tooltipSide="top"
        label="Machines"
        badge={busy ? { tone: "neutral" } : undefined}
        onClick={() => onOpen("Machines")}
      />
      <NavAction
        icon={<Icon name="Settings" aria-hidden />}
        tooltipSide="top"
        label="Settings"
        onClick={() => onOpen("Settings")}
      />
    </div>
  );
}
