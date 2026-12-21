import { useCallback, useState, type ReactNode } from "react";
import { PROJECT_CHECKOUT_ENVIRONMENT_PROVIDER_ID } from "@omnyo/client-core";
import type { Host } from "@omnyo/domain";
import {
  ProjectMachineSetupDialog,
  type ProjectMachineSetupCompletion,
  type ProjectMachineSetupDialogTarget,
} from "@/components/dialogs/ProjectMachineSetupDialog";
import { encodeProviderValue } from "@/components/pickers/environment-picker-value";
import type { NewThreadComposerState } from "@/components/promptbox/NewThreadComposer";

export interface ProjectMachineSetup {
  request: (host: Host, initialPath?: string) => void;
  dialog: ReactNode;
}

export function useProjectMachineSetup({
  projectId,
  currentProject,
  parsedEnvironment,
  setEnvironmentSelectionValue,
}: Pick<
  NewThreadComposerState,
  | "projectId"
  | "currentProject"
  | "parsedEnvironment"
  | "setEnvironmentSelectionValue"
>): ProjectMachineSetup {
  const [machineSetupTarget, setMachineSetupTarget] =
    useState<ProjectMachineSetupDialogTarget | null>(null);

  const currentProjectName = currentProject?.name ?? null;
  const currentProjectGitRemoteUrl = currentProject?.gitRemoteUrl ?? null;

  const handleRequestMachineSetup = useCallback(
    (setupHost: Host, initialPath?: string) => {
      if (!projectId || currentProjectName === null) return;
      setMachineSetupTarget({
        projectId,
        projectName: currentProjectName,
        gitRemoteUrl: currentProjectGitRemoteUrl,
        hostId: setupHost.id,
        hostName: setupHost.name,
        initialPath,
      });
    },
    [currentProjectGitRemoteUrl, currentProjectName, projectId],
  );

  const handleMachineSetupComplete = useCallback(
    (completion: ProjectMachineSetupCompletion) => {
      setMachineSetupTarget(null);
      setEnvironmentSelectionValue(
        encodeProviderValue(
          parsedEnvironment?.type === "provider"
            ? parsedEnvironment.environmentProviderId
            : PROJECT_CHECKOUT_ENVIRONMENT_PROVIDER_ID,
        ),
        "clonePath" in completion
          ? {
              type: "existing",
              hostId: completion.hostId,
              clonePath: completion.clonePath,
            }
          : completion.hostId,
      );
    },
    [parsedEnvironment, setEnvironmentSelectionValue],
  );

  return {
    request: handleRequestMachineSetup,
    dialog: (
      <ProjectMachineSetupDialog
        target={
          machineSetupTarget?.projectId === projectId
            ? machineSetupTarget
            : null
        }
        onOpenChange={(open) => {
          if (!open) setMachineSetupTarget(null);
        }}
        onComplete={handleMachineSetupComplete}
      />
    ),
  };
}
