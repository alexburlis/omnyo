import { useSidebarScopedProject } from "@/components/sidebar/sidebarScope";
import { sidebarProjectColor } from "@/components/sidebar/SidebarScopeHeader";

export function PaneScopeChip() {
  const project = useSidebarScopedProject();

  if (!project) return null;

  return (
    <span
      data-pane-scope-chip={project.id}
      className="inline-flex max-w-full items-center gap-1 rounded-sm bg-state-hover px-1.5 py-0.5 text-[10px] leading-3 font-medium text-muted-foreground"
    >
      <span
        aria-hidden="true"
        className="size-1 shrink-0 rounded-full"
        style={{
          backgroundColor: sidebarProjectColor(project.id),
        }}
      />
      <span className="truncate">{project.name}</span>
    </span>
  );
}
