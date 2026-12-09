import { useEffect } from "react";
import { useAtom } from "jotai";
import { atomWithStorage } from "jotai/utils";
import { Link, useNavigate } from "react-router-dom";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@omnyo/shared-ui/context-menu";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { truncateMenuLabel } from "@omnyo/shared-ui/menu-styles";
import { getToolsOwnedCollectionRoutePath } from "@/components/tools/tools-navigation";
import { SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar.js";
import { usePluginList } from "@/hooks/queries/plugin-settings-queries";
import {
  pluginAttentionLabel,
  pluginsNeedingAttention,
} from "@/hooks/usePluginAttention";
import { createJsonLocalStorage } from "@/lib/browser-storage";

const acknowledgedAttentionKeyAtom = atomWithStorage<string | null>(
  "omnyo.sidebar.pluginAttentionAcknowledged",
  null,
  createJsonLocalStorage<string | null>(),
  { getOnInit: true },
);

export function SidebarPluginAttentionGlyph({
  className,
  onNavigate,
}: {
  className: string;
  onNavigate?: () => void;
}) {
  const navigate = useNavigate();

  const plugins = pluginsNeedingAttention(
    usePluginList({ enabled: true }).data?.plugins ?? [],
  );

  const [acknowledgedKey, setAcknowledgedKey] = useAtom(
    acknowledgedAttentionKeyAtom,
  );

  const key =
    plugins.length === 0
      ? null
      : JSON.stringify(
          [...plugins]
            .sort((a, b) => a.id.localeCompare(b.id))
            .map((p) => [p.id, p.status, p.statusDetail]),
        );

  useEffect(() => {
    if (key === null && acknowledgedKey !== null) setAcknowledgedKey(null);
  }, [key, acknowledgedKey, setAcknowledgedKey]);

  if (key === null || key === acknowledgedKey) return null;
  const label = pluginAttentionLabel(plugins);
  const pluginsPath = getToolsOwnedCollectionRoutePath("plugins");

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <SidebarMenuItem className="shrink-0">
          <SidebarMenuButton
            asChild
            aria-label={label}
            tooltip={{ children: label, hidden: false, side: "top" }}
            className={cn(
              className,
              "text-warning-text hover:text-warning-text",
            )}
          >
            <Link
              to={pluginsPath}
              onClick={() => {
                setAcknowledgedKey(key);
                onNavigate?.();
              }}
              data-testid="sidebar-plugin-attention-glyph"
            >
              <Icon name="AlertTriangle" />
              <span className="sr-only">{label}</span>
            </Link>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </ContextMenuTrigger>
      <ContextMenuContent
        size="default"
        aria-label={truncateMenuLabel("Plugin attention actions")}
      >
        <ContextMenuItem
          onSelect={() => {
            setAcknowledgedKey(key);
            onNavigate?.();
            void navigate(pluginsPath);
          }}
        >
          <Icon name="Plug02" aria-hidden />
          View plugins
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => setAcknowledgedKey(key)}>
          <Icon name="Check" aria-hidden />
          Acknowledge warning
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}
