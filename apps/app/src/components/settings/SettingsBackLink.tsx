import { Link, useLocation } from "react-router-dom";
import { Icon } from "@omnyo/shared-ui/icon";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { classifyOpenIntent } from "@/components/ui/app-route-anchor";
import { useSettingsNavigate } from "@/hooks/useAppSettingsRouteMemory";
import { getSettingsRoutePath, SETTINGS_ROUTE_PATH } from "@/lib/route-paths";
import { resolveSettingsRoute } from "./settings-route";

function parentOf(route: ReturnType<typeof resolveSettingsRoute>) {
  if (route?.kind === "core" && route.section === "index") return null;

  switch (route?.kind) {
    case "machine":
      return { label: "Machines", path: getSettingsRoutePath("machines") };
    case "project":
      return { label: "Projects", path: getSettingsRoutePath("projects") };
    case "installed-detail": {
      const details = route.detailsParent;

      return details
        ? { label: "Plugin details", path: details }
        : {
            label: "Installed plugins",
            path: getSettingsRoutePath("plugins"),
          };
    }

    case "core":
    case "plugin":
    case "installed":
      return { label: "Settings", path: SETTINGS_ROUTE_PATH };
    default:
      return null;
  }
}

export function SettingsBackLink({
  placement,
  className,
}: {
  placement: "header" | "inline";
  className: string;
}) {
  const compact = useIsCompactViewport();
  const location = useLocation();
  const navigate = useSettingsNavigate();
  const header = placement === "header";

  if (compact !== header) return null;
  const parent = parentOf(resolveSettingsRoute(location, compact));

  if (!parent) return null;

  return (
    <Link
      to={parent.path}
      aria-label={header ? `Back to ${parent.label}` : undefined}
      className={className}
      onClick={(event) => {
        if (event.defaultPrevented || classifyOpenIntent(event) !== "here")
          return;
        event.preventDefault();
        navigate(parent.path, "back");
      }}
    >
      <Icon
        name="ChevronLeft"
        aria-hidden="true"
        className={header ? undefined : "size-3.5"}
      />
      {header ? null : parent.label}
    </Link>
  );
}
