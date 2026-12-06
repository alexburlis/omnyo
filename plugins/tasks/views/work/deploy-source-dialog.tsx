import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { DeploySourceCheck } from "../../shared/work-contract";
import { workRepoSchema } from "../../shared/work-contract";
import { errorMessage } from "../../shared/errors";
import { useWorkSession } from "../../shell/data";
import { formatRelativeTime, useNowTick } from "../activity/time";
import { DEPLOY_SOURCE_COPY, deployCheckResultLabel } from "./copy";
import { useWorkActions } from "./data";
import {
  WORK_DIALOG_FOCUS_SCOPE_CLASS,
  WORK_OUTLINE_SOLID_CLASS,
} from "./focus";

export interface DeploySourceProject {
  projectId: string;
  name: string;
  source: { repo: string; environment: string } | null;
}

export function DeploySourceCheckResult({
  result,
  repo,
  environment,
  now,
}: {
  result: DeploySourceCheck | null;
  repo: string;
  environment: string;
  now: number;
}) {
  if (!result) return null;

  const age =
    result.ok && result.latest
      ? formatRelativeTime(result.latest.createdAt, now)
      : null;

  return (
    <p
      role={result.ok ? "status" : "alert"}
      className={`text-xs ${result.ok ? "text-muted-foreground" : "text-destructive-text"}`}
    >
      {deployCheckResultLabel(result, repo, environment, age)}
    </p>
  );
}

export function DeploySourceDialog({
  open,
  project,
  suggestedRepo,
  onOpenChange,
  onSaved,
}: {
  open: boolean;
  project: DeploySourceProject | null;
  suggestedRepo: string | null;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void | Promise<void>;
}) {
  const session = useWorkSession().data;
  const canManage = session?.capabilities.configureDeploySources === true;
  const actions = useWorkActions();
  const actionsRef = useRef(actions);
  actionsRef.current = actions;
  const now = useNowTick();
  const [repo, setRepo] = useState("");
  const [environment, setEnvironment] = useState("");
  const [environments, setEnvironments] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<DeploySourceCheck | null>(null);
  const [error, setError] = useState<string | null>(null);
  const projectId = project?.projectId;
  const sourceRepo = project?.source?.repo;
  const sourceEnvironment = project?.source?.environment;

  useEffect(() => {
    if (!open) return;
    setRepo(sourceRepo ?? suggestedRepo ?? "");
    setEnvironment(sourceEnvironment ?? "");
    setResult(null);
    setError(null);
  }, [open, projectId, sourceRepo, sourceEnvironment, suggestedRepo]);

  useEffect(() => {
    const parsed = workRepoSchema.safeParse(repo);

    if (!open || !canManage || !parsed.success) {
      setEnvironments([]);
      setLoading(false);

      return;
    }

    let active = true;
    setLoading(true);
    setError(null);
    void actionsRef.current
      .listDeployEnvironments(parsed.data)
      .then(
        ({ environments: names }) => {
          if (!active) return;
          setEnvironments(names);
        },
        (cause: unknown) => {
          if (active) {
            setEnvironments([]);
            setError(errorMessage(cause));
          }
        },
      )
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [open, canManage, repo]);

  const save = async () => {
    const parsed = workRepoSchema.safeParse(repo);

    if (!canManage || !project || !parsed.success || !environment || busy)
      return;
    setBusy(true);
    setError(null);
    setResult(null);

    try {
      const checked = await actions.checkDeploySource(parsed.data, environment);
      setResult(checked);

      if (!checked.ok) return;
      await actions.setDeploySource(project.projectId, {
        repo: parsed.data,
        environment,
      });
      await onSaved();
      onOpenChange(false);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!canManage || !project || busy) return;
    setBusy(true);
    setError(null);
    setResult(null);

    try {
      await actions.setDeploySource(project.projectId, null);
      await onSaved();
      onOpenChange(false);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  if (!canManage || !project) return null;

  const options =
    environment && !environments.includes(environment)
      ? [environment, ...environments]
      : environments;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) onOpenChange(next);
      }}
    >
      <DialogContent className={cn("max-w-md", WORK_DIALOG_FOCUS_SCOPE_CLASS)}>
        <DialogHeader>
          <DialogTitle>{DEPLOY_SOURCE_COPY.title}</DialogTitle>
          <DialogDescription>
            {DEPLOY_SOURCE_COPY.description}
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <label className="block space-y-1.5 text-sm">
            <span>{DEPLOY_SOURCE_COPY.repository}</span>
            <Input
              aria-label={DEPLOY_SOURCE_COPY.repository}
              placeholder={DEPLOY_SOURCE_COPY.repositoryPlaceholder}
              value={repo}
              disabled={busy}
              onChange={(event) => {
                setRepo(event.target.value);
                setEnvironment("");
                setResult(null);
              }}
            />
          </label>
          <div className="space-y-1.5 text-sm">
            <span>{DEPLOY_SOURCE_COPY.environment}</span>
            <Select
              value={environment}
              onValueChange={(value) => {
                setEnvironment(value);
                setResult(null);
              }}
              disabled={busy || loading || options.length === 0}
            >
              <SelectTrigger aria-label={DEPLOY_SOURCE_COPY.environment}>
                <SelectValue placeholder={DEPLOY_SOURCE_COPY.environment} />
              </SelectTrigger>
              <SelectContent>
                {options.map((name) => (
                  <SelectItem key={name} value={name}>
                    {name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <DeploySourceCheckResult
            result={result}
            repo={repo.trim()}
            environment={environment}
            now={now}
          />
          {error ? (
            <p role="alert" className="text-xs text-destructive-text">
              {error}
            </p>
          ) : null}
          <DialogFooter>
            {project.source ? (
              <Button
                type="button"
                variant="ghost"
                disabled={busy}
                onClick={() => void remove()}
                className={WORK_OUTLINE_SOLID_CLASS}
              >
                {DEPLOY_SOURCE_COPY.remove}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={() => onOpenChange(false)}
              className={WORK_OUTLINE_SOLID_CLASS}
            >
              {DEPLOY_SOURCE_COPY.cancel}
            </Button>
            <Button
              type="submit"
              className={WORK_OUTLINE_SOLID_CLASS}
              disabled={
                busy ||
                loading ||
                !workRepoSchema.safeParse(repo).success ||
                !environment
              }
            >
              {DEPLOY_SOURCE_COPY.checkAndSave}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
