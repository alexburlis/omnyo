import { experimental_useSidebarThreads } from "@omnyo/plugin-sdk/app";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

const NO_PROJECT = "__no_project__";

export function ChannelProjectField({
  value,
  onChange,
}: {
  value: string | null;
  onChange: (projectId: string | null) => void;
}) {
  const { projects } = experimental_useSidebarThreads();

  const current =
    value !== null && !projects.some((project) => project.id === value);

  return (
    <label className="block space-y-1">
      <span className="text-xs font-medium text-muted-foreground">Project</span>
      <Select
        value={value ?? NO_PROJECT}
        onValueChange={(next) => onChange(next === NO_PROJECT ? null : next)}
      >
        <SelectTrigger aria-label="Channel project">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={NO_PROJECT}>No project</SelectItem>
          {current ? <SelectItem value={value}>{value}</SelectItem> : null}
          {projects.map((project) => (
            <SelectItem key={project.id} value={project.id}>
              {project.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </label>
  );
}
