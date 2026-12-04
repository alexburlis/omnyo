import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  type ReactNode,
} from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  deriveProjectNameFromPath,
  PERSONAL_PROJECT_ID,
  type Host,
} from "@omnyo/domain";
import type { HostPlatform } from "@omnyo/host-daemon-contract";
import type { ProjectResponse } from "@omnyo/server-contract";
import { createOptimisticProjectId } from "@/hooks/cache-owners/project-cache-owner";
import { useCreateProject } from "@/hooks/mutations/project-mutations";
import { selectHosts, useHosts } from "@/hooks/queries/host-queries";
import {
  useLocalPathPicker,
  type LocalPathSubmitParams,
} from "@/hooks/useLocalPathPicker";
import {
  APP_ROOT_ROUTE_PATH,
  getRootComposeRoutePath,
} from "@/lib/route-paths";
import { useSetRootComposeProjectId } from "@/lib/root-compose-selection";
import { AppNavigationHostProvider } from "@/lib/app-navigation-host";
import type {
  ProjectPathDialogSubmitHandler,
  ProjectPathDialogTarget,
} from "@/components/dialogs/ProjectPathDialog";
import type { ProjectSelectorCreateProjectConfig } from "@/components/pickers/ProjectSelector";

export type QuickCreateAfterCreate = "show-new-chat" | "select-only";

interface QuickCreateProjectDialogState {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  target: ProjectPathDialogTarget | null;
}

interface QuickCreateProjectController {
  isAvailable: boolean;
  isCreating: boolean;
  openCreateDialog: () => void;
  /** Opens Add project with a folder on this machine chosen; false without one. */
  openCreateDialogForLocalFolder: (path: string) => boolean;
  openCreateDialogSelectOnly: (
    onCreated?: (project: Pick<ProjectResponse, "id" | "name">) => void,
  ) => boolean;
  platform: HostPlatform | null;
  hostId: string | null;
  hostName: string | null;
  hosts: readonly Host[];
  projectPathDialog: QuickCreateProjectDialogState;
  submitProjectPath: ProjectPathDialogSubmitHandler;
}

const quickCreateProjectContext =
  createContext<QuickCreateProjectController | null>(null);

export function useQuickCreateProject(): QuickCreateProjectController {
  const { mutate } = useCreateProject();
  const hostsQuery = useHosts();

  const hosts = useMemo(
    () => selectHosts(hostsQuery.data, "all"),
    [hostsQuery.data],
  );

  const navigate = useNavigate();
  const location = useLocation();
  const setRootComposeProjectId = useSetRootComposeProjectId();
  const shouldReplaceRoute = location.pathname === APP_ROOT_ROUTE_PATH;

  const submit = useCallback(
    ({ path, hostId, target, closeDialog }: LocalPathSubmitParams) => {
      if (target.kind !== "create") return;
      const name = deriveProjectNameFromPath(path).trim();

      if (!name) return;

      const optimisticId = createOptimisticProjectId();

      closeDialog();

      if (target.select === undefined) {
        setRootComposeProjectId(optimisticId);
        void navigate(getRootComposeRoutePath(), {
          replace: shouldReplaceRoute,
        });
      }

      mutate(
        {
          optimisticId,
          name,
          source: { type: "local_path", hostId, path },
        },
        {
          onSuccess: (project) => {
            setRootComposeProjectId(project.id);

            if (target.select !== undefined) {
              target.select.onCreated?.({ id: project.id, name: project.name });
            }
          },
          onError: () => {
            if (target.select === undefined) {
              setRootComposeProjectId(PERSONAL_PROJECT_ID);
            }
          },
        },
      );
    },
    [mutate, navigate, setRootComposeProjectId, shouldReplaceRoute],
  );

  const controller = useLocalPathPicker({
    isPending: false,
    submit,
  });

  const openCreateDialog = useCallback(() => {
    controller.openPathEntry({ kind: "create" });
  }, [controller]);

  const { onOpen: openProjectPathDialog } = controller.projectPathDialog;

  const { localHostId } = controller;

  const openCreateDialogForLocalFolder = useCallback<
    QuickCreateProjectController["openCreateDialogForLocalFolder"]
  >(
    (path) => {
      if (localHostId === null) return false;
      openProjectPathDialog({
        kind: "create",
        initialSelection: { hostId: localHostId, path },
      });

      return true;
    },
    [localHostId, openProjectPathDialog],
  );

  const openCreateDialogSelectOnly = useCallback<
    QuickCreateProjectController["openCreateDialogSelectOnly"]
  >(
    (onCreated) => {
      if (!controller.isAvailable || controller.projectPathDialog.isOpen)
        return false;

      controller.openPathEntry({ kind: "create", select: { onCreated } });

      return true;
    },
    [controller],
  );

  return useMemo(
    () => ({
      isAvailable: controller.isAvailable,
      isCreating: false,
      openCreateDialog,
      openCreateDialogForLocalFolder,
      openCreateDialogSelectOnly,
      platform: controller.platform,
      hostId: controller.hostId,
      hostName: controller.hostName,
      hosts,
      projectPathDialog: controller.projectPathDialog,
      submitProjectPath: controller.submitProjectPath,
    }),
    [
      controller,
      hosts,
      openCreateDialog,
      openCreateDialogForLocalFolder,
      openCreateDialogSelectOnly,
    ],
  );
}

interface QuickCreateProjectProviderProps {
  children: ReactNode;
}

export function QuickCreateProjectProvider({
  children,
}: QuickCreateProjectProviderProps) {
  const quickCreateProject = useQuickCreateProject();

  return (
    <quickCreateProjectContext.Provider value={quickCreateProject}>
      <AppNavigationHostProvider
        capabilities={{
          openProjectCreator: quickCreateProject.openCreateDialogSelectOnly,
        }}
      >
        {children}
      </AppNavigationHostProvider>
    </quickCreateProjectContext.Provider>
  );
}

export function useQuickCreateProjectController(): QuickCreateProjectController {
  const quickCreateProject = useContext(quickCreateProjectContext);

  if (!quickCreateProject) {
    throw new Error("QuickCreateProjectProvider is required");
  }

  return quickCreateProject;
}

/**
 * New-project entry for a project picker. `onCreated` runs after a
 * "select-only" creation succeeds, for a picker whose selection is not the New
 * chat selection that creation already updates.
 */
export function useQuickCreateProjectConfig(
  afterCreate: QuickCreateAfterCreate,
  onCreated?: (project: Pick<ProjectResponse, "id" | "name">) => void,
): ProjectSelectorCreateProjectConfig {
  const {
    isAvailable,
    isCreating,
    openCreateDialog,
    openCreateDialogSelectOnly,
  } = useQuickCreateProjectController();

  return useMemo(
    () => ({
      onCreate:
        afterCreate === "select-only"
          ? () => {
              openCreateDialogSelectOnly(onCreated);
            }
          : openCreateDialog,
      disabled: !isAvailable || isCreating,
      isCreating,
    }),
    [
      afterCreate,
      isAvailable,
      isCreating,
      onCreated,
      openCreateDialog,
      openCreateDialogSelectOnly,
    ],
  );
}
