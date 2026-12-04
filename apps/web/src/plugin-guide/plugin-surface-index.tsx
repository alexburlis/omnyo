import type { MouseEvent } from "react";

import { plainSurfaceCopy } from "omnyo-plugin-plugin-api-docs/surface-copy";
import {
  SURFACE_GROUPS,
  type PluginSurface,
  type SurfaceGroup,
} from "omnyo-plugin-plugin-api-docs/surfaces";

import { pluginDocAreaForSlide, pluginDocPath } from "../docs/docs-areas";

function surfaceDescription(surface: PluginSurface): string {
  return plainSurfaceCopy(
    surface.summary.replace(/ With this, a plugin can:$/, ""),
  );
}

function groupHref(groupId: SurfaceGroup["id"]): string {
  const area = pluginDocAreaForSlide(groupId);

  return area ? pluginDocPath(area) : "/docs/plugins";
}

export function PluginSurfaceIndex({
  groupIds,
  title = "All plugin surfaces",
  subtitle = "Every surface in the map, with what it lets a plugin do.",
  onOpenSlide,
}: {
  groupIds?: readonly SurfaceGroup["id"][];
  title?: string;
  subtitle?: string;
  onOpenSlide?: (slideId: string) => void;
}) {
  const groups = groupIds
    ? SURFACE_GROUPS.filter((group) => groupIds.includes(group.id))
    : SURFACE_GROUPS;

  const open = (slideId: string) => (event: MouseEvent<HTMLAnchorElement>) => {
    if (
      onOpenSlide === undefined ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }

    event.preventDefault();
    onOpenSlide(slideId);
  };

  return (
    <section className="surface-index" aria-labelledby="surface-index-title">
      <h2 id="surface-index-title">{title}</h2>
      <p className="surface-index-sub">{subtitle}</p>
      <div className="surface-index-groups">
        {groups.map((group) => (
          <section key={group.id} aria-labelledby={`surface-index-${group.id}`}>
            <h3 id={`surface-index-${group.id}`}>
              <a href={groupHref(group.id)} onClick={open(group.id)}>
                {group.title}
              </a>
            </h3>
            <ul>
              {group.surfaces.map((surface) => (
                <li key={surface.id}>
                  <span className="surface-index-name">{surface.title}</span>
                  <span className="surface-index-description">
                    {surfaceDescription(surface)}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </section>
  );
}
