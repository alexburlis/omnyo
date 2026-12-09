import { createContext, useContext, useEffect, useMemo } from "react";
import { z } from "zod";
import type { ExperimentalPageBreadcrumb } from "@omnyo/plugin-sdk";
import { useSidebarNavigation } from "@/hooks/queries/sidebar-navigation-query";
import { getProjectComposeRoutePath } from "@/lib/route-paths";

export type PluginPageBreadcrumbs = readonly ExperimentalPageBreadcrumb[];

type SetPluginPageBreadcrumbs = (
  breadcrumbs: PluginPageBreadcrumbs | null,
) => void;

/**
 * Set by the pane that draws a plugin page's header, so the page's own path
 * replaces the panel title there. Absent outside a page header (docked
 * panels, rail previews), where the hook does nothing.
 */
export const PluginPageBreadcrumbsContext =
  createContext<SetPluginPageBreadcrumbs | null>(null);

const breadcrumbsSchema = z
  .array(
    z.union([
      z.object({ projectId: z.string().min(1) }).strict(),
      z
        .object({
          label: z.string().min(1),
          href: z
            .string()
            .startsWith("/")
            .refine((value) => !value.startsWith("//"))
            .optional(),
        })
        .strict(),
    ]),
  )
  .min(1)
  .nullable();

/** Host side of `experimental_usePageBreadcrumbs`. */
export function usePluginPageBreadcrumbs(
  breadcrumbs: PluginPageBreadcrumbs | null,
): void {
  const setBreadcrumbs = useContext(PluginPageBreadcrumbsContext);
  const key = JSON.stringify(breadcrumbsSchema.parse(breadcrumbs));

  useEffect(() => {
    if (setBreadcrumbs === null) return;

    setBreadcrumbs(JSON.parse(key) as PluginPageBreadcrumbs | null);

    return () => setBreadcrumbs(null);
  }, [key, setBreadcrumbs]);
}

export interface ResolvedPageBreadcrumb {
  label: string;
  to?: string;
}

/** Turns a plugin's page path into header crumbs, naming projects as the sidebar does. */
export function useResolvedPluginPageBreadcrumbs(
  breadcrumbs: PluginPageBreadcrumbs | null,
): ResolvedPageBreadcrumb[] | null {
  const { data: catalog } = useSidebarNavigation();

  return useMemo(() => {
    if (breadcrumbs === null) return null;

    const projects = catalog
      ? [...catalog.projects, catalog.personalProject]
      : [];

    return breadcrumbs.map((crumb) =>
      "projectId" in crumb
        ? {
            label:
              projects.find((project) => project.id === crumb.projectId)
                ?.name ?? "Project",
            to: getProjectComposeRoutePath(crumb.projectId),
          }
        : { label: crumb.label, ...(crumb.href ? { to: crumb.href } : {}) },
    );
  }, [breadcrumbs, catalog]);
}
