import { Link } from "react-router-dom";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { useOptionalSidebarActions } from "@/components/ui/sidebar.js";
import { useTeamMe } from "@/lib/team";
import { useVersionSummary } from "@/hooks/useVersionSummary";
import type { VersionHealth } from "@/lib/version-summary";
import { getSettingsSectionRoutePath } from "./settings-sections";

const HEALTH_DOT_CLASS: Record<VersionHealth["kind"], string> = {
  checking: "bg-subtle-foreground",
  unavailable: "bg-subtle-foreground",
  current: "bg-success",
  updating: "bg-success animate-pulse",
  blocked: "bg-warning",
  "update-available": "bg-warning",
  "interface-differs": "bg-warning",
};

/** Which server, interface and app build this window runs, and whether it is current. */
export function VersionOverview({ className }: { className?: string }) {
  const summary = useVersionSummary();
  const sidebar = useOptionalSidebarActions();
  const canOpenUpdates = useTeamMe().data?.role === "owner";

  const style = cn(
    "block rounded-2xl border border-border-hairline px-3 py-2.5",
    canOpenUpdates &&
      "hover:bg-state-hover focus-visible:bg-state-active focus-visible:outline-none",
    className,
  );

  const content = (
    <>
      <span className="flex items-center gap-2 text-sm font-medium text-foreground">
        <span
          aria-hidden="true"
          className={cn(
            "size-2 shrink-0 rounded-full",
            HEALTH_DOT_CLASS[summary.health.kind],
          )}
        />
        <span className="min-w-0 truncate">{summary.headline}</span>
      </span>
      <span className="mt-1.5 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-xs">
        {summary.rows.map((row) => (
          <span key={row.label} className="contents">
            <span className="text-muted-foreground">{row.label}</span>
            <span className="truncate text-right font-mono tabular-nums text-foreground">
              {row.value}
            </span>
          </span>
        ))}
      </span>
      {summary.detail === null ? null : (
        <span className="mt-1.5 line-clamp-2 block text-xs text-muted-foreground">
          {summary.detail}
        </span>
      )}
    </>
  );

  return canOpenUpdates ? (
    <Link
      to={getSettingsSectionRoutePath("updates")}
      onClick={sidebar?.closeMobileSidebar}
      data-testid="settings-version-overview"
      aria-label={`Version: ${summary.headline}. ${summary.rows
        .map((row) => `${row.label} ${row.value}`)
        .join(", ")}`}
      className={style}
    >
      {content}
    </Link>
  ) : (
    <div data-testid="settings-version-overview" className={style}>
      {content}
    </div>
  );
}
