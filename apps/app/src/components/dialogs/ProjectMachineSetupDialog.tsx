import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { ProjectSource } from "@omnyo/domain";
import { Button } from "@omnyo/shared-ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@omnyo/shared-ui/dialog";
import { RadioGroup, RadioGroupItem } from "@omnyo/shared-ui/radio-group";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { RemotePathBrowser } from "@/components/dialogs/RemotePathBrowser";
import { useAddProjectSource } from "@/hooks/mutations/project-mutations";
import {
  isHostPathMissing,
  useHostPathExistence,
} from "@/hooks/queries/host-path-queries";
import {
  CheckoutDecisionForm,
  type CheckoutConfirmation,
} from "./CheckoutDecisionForm";
import { OmnyoHttpError } from "@omnyo/sdk/browser";
import { appToast } from "@/components/ui/app-toast";
import { getMutationErrorMessage } from "@/lib/mutation-errors";

export interface ProjectMachineSetupDialogTarget {
  projectId: string;
  projectName: string;
  gitRemoteUrl: string | null;
  hostId: string;
  hostName: string;
  initialPath?: string;
}

export type ProjectMachineSetupCompletion =
  | { hostId: string; source: ProjectSource }
  | { hostId: string; clonePath: string };

interface ProjectMachineSetupDialogProps {
  target: ProjectMachineSetupDialogTarget | null;
  onOpenChange: (open: boolean) => void;
  onComplete: (completion: ProjectMachineSetupCompletion) => void;
}

export function ProjectMachineSetupDialog({
  target,
  onOpenChange,
  onComplete,
}: ProjectMachineSetupDialogProps) {
  const addSource = useAddProjectSource();

  const targetKey = target
    ? JSON.stringify([target.projectId, target.hostId, target.initialPath])
    : null;

  const resetAddSource = addSource.reset;
  useEffect(() => {
    resetAddSource();
  }, [resetAddSource, targetKey]);

  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open && addSource.isPending) return;
        onOpenChange(open);
      }}
    >
      <DialogContent className="max-h-[85dvh] overflow-y-auto">
        {target ? (
          <ProjectMachineSetupDialogContent
            key={targetKey}
            target={target}
            addSource={addSource}
            onOpenChange={onOpenChange}
            onComplete={onComplete}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

type SetupOption = "clone" | "folder";

interface ProjectMachineSetupDialogContentProps {
  target: ProjectMachineSetupDialogTarget;
  addSource: ReturnType<typeof useAddProjectSource>;
  onOpenChange: (open: boolean) => void;
  onComplete: (completion: ProjectMachineSetupCompletion) => void;
}

function ProjectMachineSetupDialogContent({
  target,
  addSource,
  onOpenChange,
  onComplete,
}: ProjectMachineSetupDialogContentProps) {
  const hasRemote = target.gitRemoteUrl !== null;

  const [option, setOption] = useState<SetupOption>(
    hasRemote ? "clone" : "folder",
  );

  const [folderPath, setFolderPath] = useState<string | null>(null);

  const folderExistence = useHostPathExistence(
    hasRemote ? null : target.hostId,
    folderPath ? [folderPath] : [],
  );

  const { hostId, projectId, hostName, projectName } = target;
  const { isPending: pending, reset } = addSource;

  const onDirectoryChange = useCallback(
    (path: string | null) => {
      setFolderPath(path);
      reset();
    },
    [reset],
  );

  const complete = (source: ProjectSource) => onComplete({ hostId, source });

  function confirm({ choice, decisionId, targetPath }: CheckoutConfirmation) {
    if (choice !== "clone") {
      addSource.mutate(
        {
          projectId,
          request: {
            type: "adopt",
            hostId,
            targetPath,
            decisionId,
            allowChanges: choice === "adopt-dirty",
          },
        },
        { onSuccess: complete },
      );

      return;
    }

    void addSource
      .mutateAsync({
        projectId,
        request: { type: "clone", hostId, targetPath, decisionId },
      })
      .then(
        () => appToast.success(`${projectName} is ready on ${hostName}.`),
        (error: unknown) =>
          appToast.error(`Couldn't clone ${projectName} on ${hostName}.`, {
            description:
              error instanceof OmnyoHttpError &&
              error.code === "target_not_empty"
                ? "Check the existing folder or choose another destination."
                : getMutationErrorMessage({
                    error,
                    fallbackMessage: "Check the repository and retry setup.",
                  }),
          }),
      );
    onComplete({ hostId, clonePath: targetPath });
  }

  const errorMessage = addSource.isError
    ? getMutationErrorMessage({
        error: addSource.error,
        fallbackMessage: `Couldn't set up ${projectName} on ${hostName}.`,
      })
    : null;

  const cancel = () => onOpenChange(false);

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          Set up {projectName} on {hostName}
        </DialogTitle>
        <DialogDescription>
          {hasRemote
            ? "Check the destination before cloning or using a checkout."
            : "Choose the project folder on this machine."}
        </DialogDescription>
      </DialogHeader>
      {hasRemote ? (
        <RadioGroup
          value={option}
          onValueChange={(next) => {
            if (next !== "clone" && next !== "folder") return;
            reset();
            setFolderPath(null);
            setOption(next);
          }}
          disabled={pending}
          aria-label="Setup method"
          className="flex flex-col gap-2"
        >
          <SetupOptionCard
            id="setup-option-clone"
            value="clone"
            selected={option === "clone"}
            disabled={pending}
            title="Check destination"
            summary={
              <p className="break-all text-xs text-muted-foreground">
                {target.gitRemoteUrl}
              </p>
            }
          />
          <SetupOptionCard
            id="setup-option-folder"
            value="folder"
            selected={option === "folder"}
            disabled={pending}
            title={`Use an existing folder on ${hostName}`}
          />
        </RadioGroup>
      ) : null}
      {option === "folder" ? (
        <RemotePathBrowser
          hostId={hostId}
          allowCreateFolder={false}
          onDirectoryChange={onDirectoryChange}
          disabled={pending}
        />
      ) : null}
      {hasRemote ? (
        <CheckoutDecisionForm
          key={option}
          projectId={projectId}
          hostId={hostId}
          initialPath={target.initialPath}
          selectedFolder={option === "folder" ? folderPath : undefined}
          pending={pending}
          confirm={confirm}
          cancel={cancel}
          reset={reset}
          error={errorMessage}
        />
      ) : (
        <>
          {errorMessage ? (
            <p role="alert" className="text-sm text-destructive-text">
              {errorMessage}
            </p>
          ) : null}
          {isHostPathMissing(folderExistence, folderPath) ? (
            <p role="alert">That folder no longer exists on {hostName}.</p>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              disabled={pending}
              onClick={cancel}
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={
                pending || !folderPath || folderExistence[folderPath] !== true
              }
              onClick={() => {
                if (!folderPath || folderExistence[folderPath] !== true) return;
                addSource.mutate(
                  {
                    projectId,
                    request: { type: "local_path", hostId, path: folderPath },
                  },
                  { onSuccess: complete },
                );
              }}
            >
              Use folder &amp; continue
            </Button>
          </DialogFooter>
        </>
      )}
    </>
  );
}

interface SetupOptionCardProps {
  id: string;
  value: SetupOption;
  selected: boolean;
  disabled: boolean;
  title: string;
  summary?: ReactNode;
}

function SetupOptionCard({
  id,
  value,
  selected,
  disabled,
  title,
  summary,
}: SetupOptionCardProps) {
  return (
    <div
      className={cn(
        "flex items-start gap-3 rounded-md border p-3",
        selected ? "border-primary" : "border-border",
      )}
    >
      <RadioGroupItem
        id={id}
        value={value}
        disabled={disabled}
        className="mt-0.5 shrink-0"
      />
      <div className="min-w-0 flex-1 space-y-1">
        <label
          htmlFor={id}
          className={cn("block space-y-1", !disabled && "cursor-pointer")}
        >
          <p className="text-sm font-medium">{title}</p>
          {summary}
        </label>
      </div>
    </div>
  );
}
