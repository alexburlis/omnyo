import { Icon } from "@omnyo/shared-ui/icon";
import { PluginItemIcon } from "@/components/plugin/PluginIcon";
import { usePluginNavPanelChrome } from "@/lib/plugin-nav-panel-chrome";
import { getPluginPanelRoutePath, PLUGINS_ROUTE_PATH } from "@/lib/route-paths";
import {
  NativeShellPage,
  NativeShellRow,
  NativeShellSection,
} from "./NativeShellPage";
import { NATIVE_SHELL_TAB_PANELS } from "./native-shell-model";

const GLYPH_CLASS = "size-[22px] text-muted-foreground";

/**
 * The Apps tab holds the plugin pages the desktop sidebar lists as source
 * rows (Tasks, Canvas and the rest), plus the Plugins page that manages them.
 */
export function NativeShellAppsPage() {
  const panels = usePluginNavPanelChrome().filter(
    ({ chrome }) =>
      !NATIVE_SHELL_TAB_PANELS.has(`${chrome.pluginId}/${chrome.id}`),
  );

  return (
    <NativeShellPage title="Apps" testId="native-shell-apps">
      {panels.length === 0 ? null : (
        <NativeShellSection title="Apps">
          {panels.map(({ chrome }, index) => (
            <NativeShellRow
              key={`${chrome.pluginId}/${chrome.id}`}
              href={getPluginPanelRoutePath({
                pluginId: chrome.pluginId,
                path: chrome.path,
              })}
              leading={
                <PluginItemIcon
                  pluginId={chrome.pluginId}
                  icon={chrome.icon}
                  className={GLYPH_CLASS}
                />
              }
              title={chrome.title}
              detail={null}
              isFirst={index === 0}
            />
          ))}
        </NativeShellSection>
      )}
      <NativeShellSection title="Manage">
        <NativeShellRow
          href={PLUGINS_ROUTE_PATH}
          leading={<Icon name="Puzzle" className={GLYPH_CLASS} />}
          title="Plugins"
          detail={null}
          isFirst
        />
      </NativeShellSection>
    </NativeShellPage>
  );
}
