import { useId } from "react";
import { Button } from "@omnyo/shared-ui/button";
import { Notice } from "@omnyo/shared-ui/notice";
import type { PluginListItem } from "@/hooks/queries/plugin-settings-queries";
import { ErrorDetail } from "@/components/ui/error-detail";
import { pluginsNeedingAttention } from "@/hooks/usePluginAttention";
import { pluginRuntimeStatusPresentation } from "./plugin-status";

export function PluginAttentionBanner({
  plugins,
  onOpenPlugin,
}: {
  plugins: readonly PluginListItem[];
  onOpenPlugin: (pluginId: string, trigger: HTMLButtonElement) => void;
}) {
  const titleId = useId();
  const affected = pluginsNeedingAttention(plugins);

  if (affected.length === 0) return null;

  const title =
    affected.length === 1
      ? "1 plugin isn’t running"
      : `${affected.length} plugins aren’t running`;

  return (
    <Notice
      tone="warning"
      heading={<span id={titleId}>{title}</span>}
      aria-labelledby={titleId}
    >
      <ul className="mt-1 space-y-1">
        {affected.map((plugin) => {
          const status = pluginRuntimeStatusPresentation(plugin);

          return (
            <li key={plugin.id} className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <p className="font-medium">
                  {status?.headline ?? plugin.name ?? plugin.id}
                </p>
                {status?.errorDetail ? (
                  <ErrorDetail text={status.errorDetail} className="mt-1" />
                ) : null}
              </div>
              <Button
                variant="soft"
                size="xs"
                className="shrink-0"
                onClick={(event) =>
                  onOpenPlugin(plugin.id, event.currentTarget)
                }
                aria-label={`View details for ${plugin.name ?? plugin.id}`}
              >
                View details
              </Button>
            </li>
          );
        })}
      </ul>
    </Notice>
  );
}
