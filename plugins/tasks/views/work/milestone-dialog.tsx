import { useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  ConfirmDeleteDialog,
  ConfirmDeleteDialogContent,
} from "@/components/ui/confirm-delete-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { errorMessage } from "../../shared/errors";
import {
  MILESTONE_COPY,
  deleteMilestoneTitle,
  newMilestoneLabel,
} from "./copy";
import {
  WORK_DIALOG_FOCUS_SCOPE_CLASS,
  WORK_OUTLINE_SOLID_CLASS,
} from "./focus";

export interface MilestoneFields {
  name: string;
  description: string;
  targetDate: string | null;
}

export type MilestoneDialogTarget =
  | { kind: "create"; projectId: string; projectName: string }
  | { kind: "edit"; milestoneId: string; fields: MilestoneFields };

/** One dialog creates and edits a milestone; a refused save stays open with the server's message. */
export function MilestoneDialog({
  target,
  onOpenChange,
  onSubmit,
}: {
  target: MilestoneDialogTarget | null;
  onOpenChange: (open: boolean) => void;
  onSubmit: (
    target: MilestoneDialogTarget,
    fields: MilestoneFields,
  ) => Promise<void>;
}) {
  const id = useId();
  const [name, setName] = useState("");
  const [targetDate, setTargetDate] = useState("");
  const [description, setDescription] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (target === null) return;
    const fields = target.kind === "edit" ? target.fields : null;
    setName(fields?.name ?? "");
    setTargetDate(fields?.targetDate ?? "");
    setDescription(fields?.description ?? "");
    setError(null);
    setSaving(false);
  }, [target]);

  const save = async () => {
    if (target === null || saving || name.trim() === "") return;
    setSaving(true);
    setError(null);

    try {
      await onSubmit(target, {
        name: name.trim(),
        description,
        targetDate: targetDate === "" ? null : targetDate,
      });
      onOpenChange(false);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  };

  const title =
    target?.kind === "edit"
      ? MILESTONE_COPY.editMilestone
      : MILESTONE_COPY.newMilestone;

  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!saving) onOpenChange(open);
      }}
    >
      <DialogContent className={cn("max-w-md", WORK_DIALOG_FOCUS_SCOPE_CLASS)}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription
            className={target?.kind === "create" ? undefined : "sr-only"}
          >
            {target?.kind === "create"
              ? newMilestoneLabel(target.projectName)
              : title}
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <label className="block space-y-1.5 text-sm" htmlFor={`${id}-name`}>
            <span>{MILESTONE_COPY.name}</span>
            <Input
              id={`${id}-name`}
              value={name}
              required
              autoFocus
              disabled={saving}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <label className="block space-y-1.5 text-sm" htmlFor={`${id}-date`}>
            <span>
              {MILESTONE_COPY.targetDate}{" "}
              <span className="text-muted-foreground">
                {MILESTONE_COPY.optional}
              </span>
            </span>
            <Input
              id={`${id}-date`}
              type="date"
              value={targetDate}
              disabled={saving}
              onChange={(event) => setTargetDate(event.target.value)}
            />
          </label>
          <label
            className="block space-y-1.5 text-sm"
            htmlFor={`${id}-description`}
          >
            <span>
              {MILESTONE_COPY.description}{" "}
              <span className="text-muted-foreground">
                {MILESTONE_COPY.optional}
              </span>
            </span>
            <Textarea
              id={`${id}-description`}
              value={description}
              rows={3}
              disabled={saving}
              onChange={(event) => setDescription(event.target.value)}
            />
          </label>
          {error ? (
            <p role="alert" className="text-xs text-destructive-text">
              {error}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              disabled={saving}
              onClick={() => onOpenChange(false)}
              className={WORK_OUTLINE_SOLID_CLASS}
            >
              {MILESTONE_COPY.cancel}
            </Button>
            <Button
              type="submit"
              disabled={saving || name.trim() === ""}
              className={WORK_OUTLINE_SOLID_CLASS}
            >
              {target?.kind === "edit"
                ? MILESTONE_COPY.save
                : MILESTONE_COPY.create}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Confirms a delete; items keep everything but their milestone. */
export function DeleteMilestoneDialog({
  milestone,
  onOpenChange,
  onConfirm,
}: {
  milestone: { id: string; name: string } | null;
  onOpenChange: (open: boolean) => void;
  onConfirm: (milestoneId: string) => Promise<void>;
}) {
  const [pending, setPending] = useState(false);

  return (
    <ConfirmDeleteDialog
      className="max-w-sm"
      open={milestone !== null}
      onOpenChange={(open) => {
        if (!pending) onOpenChange(open);
      }}
    >
      {milestone ? (
        <ConfirmDeleteDialogContent
          title={deleteMilestoneTitle(milestone.name)}
          description={MILESTONE_COPY.deleteBody}
          confirmLabel={MILESTONE_COPY.deleteConfirm}
          intent="consequence"
          pending={pending}
          size="sm"
          onCancel={() => onOpenChange(false)}
          onConfirm={() => {
            setPending(true);
            void onConfirm(milestone.id).finally(() => {
              setPending(false);
              onOpenChange(false);
            });
          }}
        />
      ) : null}
    </ConfirmDeleteDialog>
  );
}
