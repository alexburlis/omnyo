import { Button } from "@omnyo/shared-ui/button";
import { SELECT_TRIGGER_CLASS } from "@omnyo/shared-ui/control-styles";
import { Icon } from "@omnyo/shared-ui/icon";
import { Popover, PopoverContent, PopoverTrigger } from "@omnyo/shared-ui/popover";
import type { SkillWorkspaceState } from "./use-skill-workspace";

export function WorkspacePicker({
  state,
  destinationLocked,
  provider,
  scope,
  providerLabel,
  scopeLabel,
  providerFilter,
  scopeFilter,
}: {
  state: SkillWorkspaceState;
  destinationLocked: boolean;
  provider: string;
  scope: string;
  scopeLabel(scope: string): string;
  providerLabel(provider: string | null): string;
  providerFilter(value: string): void;
  scopeFilter(value: string): void;
}) {
  const providers = [...new Set(state.sources.map((source) => source.provider ?? "shared"))];
  const scopes = [...new Set(state.sources.map((source) => source.scope))].sort();

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button type="button" variant="ghost" className="sd-workspace">
          <Icon name="SlidersHorizontal" aria-hidden="true" /> Workspace
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        aria-label="Skill workspace"
        mobileTitle="Workspace"
        className="grid w-72 gap-3"
      >
        <label className="grid min-w-0 gap-1 text-xs text-muted-foreground">
          Project
          <select
            className={SELECT_TRIGGER_CLASS.default}
            value={state.workspace.projectId ?? ""}
            disabled={destinationLocked}
            onChange={(event) =>
              state.setWorkspace({ projectId: event.target.value || null, environmentId: null })
            }
          >
            <option value="" disabled>
              Choose a project
            </option>
            {state.projectList.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>
        </label>
        <label className="grid min-w-0 gap-1 text-xs text-muted-foreground">
          Environment
          <select
            className={SELECT_TRIGGER_CLASS.default}
            value={state.workspace.environmentId ?? ""}
            disabled={destinationLocked || state.workspace.projectId === null}
            onChange={(event) =>
              state.setWorkspace({ ...state.workspace, environmentId: event.target.value || null })
            }
          >
            <option value="">Source checkout</option>
            {state.workspace.environmentId &&
              !state.environmentList.some(
                (environment) => environment.id === state.workspace.environmentId,
              ) && (
                <option disabled value={state.workspace.environmentId}>
                  Selected environment unavailable
                </option>
              )}
            {state.environmentList.map((environment) => (
              <option
                key={environment.id}
                value={environment.id}
                disabled={environment.status !== "ready"}
              >
                {environment.name ?? environment.branchName ?? environment.id}
              </option>
            ))}
          </select>
        </label>
        <label className="grid min-w-0 gap-1 text-xs text-muted-foreground">
          Provider filter
          <select
            className={SELECT_TRIGGER_CLASS.default}
            value={provider}
            onChange={(event) => providerFilter(event.target.value)}
          >
            <option value="">All providers</option>
            {providers.map((item) => (
              <option key={item} value={item}>
                {providerLabel(item)}
              </option>
            ))}
          </select>
        </label>
        <label className="grid min-w-0 gap-1 text-xs text-muted-foreground">
          Scope filter
          <select
            className={SELECT_TRIGGER_CLASS.default}
            value={scope}
            onChange={(event) => scopeFilter(event.target.value)}
          >
            <option value="">All scopes</option>
            {scopes.map((item) => (
              <option key={item} value={item}>
                {scopeLabel(item)}
              </option>
            ))}
          </select>
        </label>
        <Button variant="outline" type="button" onClick={state.reload}>
          <Icon name="RotateCcw" aria-hidden="true" /> Refresh inventory
        </Button>
      </PopoverContent>
    </Popover>
  );
}
