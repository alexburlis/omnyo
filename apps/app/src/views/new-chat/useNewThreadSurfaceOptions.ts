import type { ReactNode } from "react";
import type { Host } from "@omnyo/domain";
import type { ProjectSelectorCreateProjectConfig } from "@/components/pickers/ProjectSelector";
import type { NewThreadComposerState } from "@/components/promptbox/NewThreadComposer";
import { useQuickCreateProjectConfig } from "@/hooks/useQuickCreateProject";
import { useProjectMachineSetup } from "./useProjectMachineSetup";
import { useProviderCliGate } from "./useProviderCliGate";

export interface NewThreadSurfaceOptions {
  /** Install or update banner for the selected provider's CLI. */
  banner: ReactNode;
  /** Set while the selected provider's CLI blocks sending. */
  blockedReason: string | undefined;
  /** New-project entry in the project picker; the created project gets selected. */
  createProject: ProjectSelectorCreateProjectConfig;
  onRequestMachineSetup: (host: Host) => void;
  /** Machine setup dialog; render it beside the prompt box. */
  dialog: ReactNode;
}

/**
 * The prompt-box options every standalone new-thread surface shares with the
 * New chat launcher: the provider CLI gate, the new-project entry and machine
 * setup. Spread everything but `dialog` into `renderPromptBox` and render
 * `dialog` next to it.
 *
 * Creating a project selects it in the New chat selection. A composer that
 * keeps its own project instead passes `ownsProject` so the created project is
 * selected in it too.
 */
export function useNewThreadSurfaceOptions(
  composer: NewThreadComposerState,
  { ownsProject = false }: { ownsProject?: boolean } = {},
): NewThreadSurfaceOptions {
  const providerCliGate = useProviderCliGate({
    hostId: composer.projectHostId,
    providerId: composer.selectedProviderId,
  });

  const machineSetup = useProjectMachineSetup(composer);
  const { selectProject } = composer;

  const createProject = useQuickCreateProjectConfig(
    "select-only",
    ownsProject
      ? (project) => {
          void selectProject(project.id);
        }
      : undefined,
  );

  return {
    banner: providerCliGate.banner,
    blockedReason: providerCliGate.blockedReason,
    createProject,
    onRequestMachineSetup: machineSetup.request,
    dialog: machineSetup.dialog,
  };
}
