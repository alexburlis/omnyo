import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import {
  getProjectPathValidationMessage,
  normalizeProjectPathInput,
  type ProjectSource,
} from "@omnyo/domain";
import { Button } from "@omnyo/shared-ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@omnyo/shared-ui/dialog";
import { Icon } from "@omnyo/shared-ui/icon";
import { Input } from "@omnyo/shared-ui/input";
import { RadioGroup, RadioGroupItem } from "@omnyo/shared-ui/radio-group";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { RemotePathBrowser } from "@/components/dialogs/RemotePathBrowser";
import { useAddProjectSource } from "@/hooks/mutations/project-mutations";
import {
  isHostPathMissing,
  useHostPathExistence,
} from "@/hooks/queries/host-path-queries";
import { useHostCloneDefaultPath } from "@/hooks/queries/host-queries";
import { OmnyoHttpError } from "@omnyo/sdk/browser";
import { appToast } from "@/components/ui/app-toast";
import { getMutationErrorMessage } from "@/lib/mutation-errors";

export interface ProjectMachineSetupDialogTarget {
  projectId: string;
  projectName: string;
  gitRemoteUrl: string | null;
  hostId: string;
  hostName: string;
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
  const targetKey = target ? `${target.projectId}:${target.hostId}` : null;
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
      <DialogContent>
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

  const [customClonePath, setCustomClonePath] = useState<string | null>(null);
  const [isEditingClonePath, setIsEditingClonePath] = useState(false);
  const [clonePathDraft, setClonePathDraft] = useState("");
  const [folderPath, setFolderPath] = useState<string | null>(null);

  const [validationMessage, setValidationMessage] = useState<string | null>(
    null,
  );

  const defaultClonePathQuery = useHostCloneDefaultPath(
    target.hostId,
    target.projectId,
    { enabled: hasRemote },
  );

  const clonePath = customClonePath ?? defaultClonePathQuery.data ?? null;

  const folderExistence = useHostPathExistence(
    option === "folder" ? target.hostId : null,
    folderPath !== null ? [folderPath] : [],
  );

  const pending = addSource.isPending;

  const selectOption = (nextOption: SetupOption) => {
    if (pending || option === nextOption) return;
    setOption(nextOption);
    setValidationMessage(null);
    setIsEditingClonePath(false);
    addSource.reset();
  };

  const commitClonePathEdit = () => {
    setIsEditingClonePath(false);
    const normalized = normalizeProjectPathInput(clonePathDraft);

    if (!normalized) return;
    setCustomClonePath(normalized);
    setValidationMessage(null);
    addSource.reset();
  };

  const submit = (request: Parameters<typeof addSource.mutate>[0]) => {
    addSource.mutate(request, {
      onSuccess: (source) => {
        onComplete({ hostId: target.hostId, source });
      },
    });
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (pending) return;
    setValidationMessage(null);

    if (option === "clone") {
      if (customClonePath !== null) {
        const pathValidationMessage =
          getProjectPathValidationMessage(customClonePath);

        if (pathValidationMessage) {
          setValidationMessage(pathValidationMessage);

          return;
        }
      }

      if (!clonePath) return;
      const { hostId, projectId, hostName, projectName } = target;
      void addSource
        .mutateAsync({
          projectId,
          request: { type: "clone", hostId, targetPath: clonePath },
        })
        .then(
          () => appToast.success(`${projectName} is ready on ${hostName}.`),
          (error: unknown) =>
            appToast.error(`Couldn't clone ${projectName} on ${hostName}.`, {
              description:
                error instanceof OmnyoHttpError &&
                error.code === "target_not_empty"
                  ? "Choose an empty destination or use the existing folder."
                  : getMutationErrorMessage({
                      error,
                      fallbackMessage: "Check the repository and retry setup.",
                    }),
            }),
        );
      onComplete({ hostId, clonePath });

      return;
    }

    if (folderPath === null) {
      setValidationMessage("Choose a folder.");

      return;
    }

    if (isHostPathMissing(folderExistence, folderPath)) {
      setValidationMessage(
        `That folder no longer exists on ${target.hostName}.`,
      );

      return;
    }

    submit({
      projectId: target.projectId,
      request: { type: "local_path", hostId: target.hostId, path: folderPath },
    });
  };

  const errorMessage = addSource.isError
    ? getMutationErrorMessage({
        error: addSource.error,
        fallbackMessage: `Couldn't set up ${target.projectName} on ${target.hostName}.`,
      })
    : null;

  const submitDisabled =
    pending ||
    isEditingClonePath ||
    (option === "clone" ? clonePath === null : folderPath === null);

  const cloneDestination: ReactNode = isEditingClonePath ? (
    <div className="flex items-center gap-1">
      <Input
        aria-label="Clone destination"
        className="h-7 flex-1 text-xs"
        value={clonePathDraft}
        disabled={pending}
        autoFocus
        placeholder={defaultClonePathQuery.data ?? "/path/to/checkout"}
        onChange={(event) => setClonePathDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commitClonePathEdit();
          } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            setIsEditingClonePath(false);
          }
        }}
      />
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-7 shrink-0"
        aria-label="Use this destination"
        disabled={pending}
        onClick={commitClonePathEdit}
      >
        <Icon name="Check" />
      </Button>
    </div>
  ) : (
    <p className="break-all text-xs text-muted-foreground">
      into <span className="text-foreground">{clonePath ?? "…"}</span>{" "}
      <button
        type="button"
        className="text-primary hover:underline disabled:opacity-50"
        disabled={pending}
        onClick={() => {
          setClonePathDraft(clonePath ?? "");
          setIsEditingClonePath(true);
        }}
      >
        change
      </button>
    </p>
  );

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          Set up {target.projectName} on {target.hostName}
        </DialogTitle>
        <DialogDescription>
          {hasRemote
            ? `${target.hostName} doesn't have this project yet. Pick how to get it there — this happens once.`
            : `${target.hostName} doesn't have this project yet. Point at the project folder on ${target.hostName} — this happens once.`}
        </DialogDescription>
      </DialogHeader>
      <form className="space-y-4" onSubmit={handleSubmit}>
        {hasRemote ? (
          <RadioGroup
            value={option}
            onValueChange={(next) => {
              if (next === "clone" || next === "folder") selectOption(next);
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
              title="Clone from the project remote"
              summary={
                <p className="break-all text-xs text-muted-foreground">
                  {target.gitRemoteUrl}
                </p>
              }
            >
              {option === "clone" ? cloneDestination : null}
            </SetupOptionCard>
            <SetupOptionCard
              id="setup-option-folder"
              value="folder"
              selected={option === "folder"}
              disabled={pending}
              title={`Use an existing folder on ${target.hostName}`}
              summary={
                <p className="text-xs text-muted-foreground">
                  Browse {target.hostName}'s files and point at a checkout you
                  already have.
                </p>
              }
            />
          </RadioGroup>
        ) : null}
        {option === "folder" ? (
          <RemotePathBrowser
            hostId={target.hostId}
            allowCreateFolder={false}
            onDirectoryChange={(directory) => {
              setFolderPath(directory);
              setValidationMessage(null);
            }}
            disabled={pending}
          />
        ) : null}
        {validationMessage ? (
          <p className="text-sm text-destructive-text">{validationMessage}</p>
        ) : null}
        {errorMessage ? (
          <div className="space-y-1">
            <p className="whitespace-pre-wrap break-words text-sm text-destructive-text">
              {errorMessage}
            </p>
          </div>
        ) : null}
        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            disabled={pending}
            onClick={() => onOpenChange(false)}
          >
            Cancel
          </Button>
          <Button type="submit" disabled={submitDisabled}>
            {option === "clone" ? "Clone & continue" : "Use folder & continue"}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}

interface SetupOptionCardProps {
  id: string;
  value: SetupOption;
  selected: boolean;
  disabled: boolean;
  title: string;
  summary: ReactNode;
  children?: ReactNode;
}

function SetupOptionCard({
  id,
  value,
  selected,
  disabled,
  title,
  summary,
  children,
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
        {children}
      </div>
    </div>
  );
}
