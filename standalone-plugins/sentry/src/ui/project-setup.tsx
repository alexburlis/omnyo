import { useEffect, useReducer, useRef } from "react";
import type { ComponentProps, FormEvent } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { usePortalScopeProps } from "@omnyo/shared-ui/lib/portal-scope";
import {
  routeSchema,
  type Route,
  type SentryProject,
  type ProjectRepository,
} from "../../contract";
import { assertNever } from "../state-machine";
import { ProjectChoicesError } from "./project-choices-error";

export function SentryEditorSurface(props: ComponentProps<typeof Dialog.Content>) {
  const scopeProps = usePortalScopeProps();

  return (
    <Dialog.Portal>
      <div className="sentry-panel" style={{ display: "contents" }}>
        <Dialog.Content {...scopeProps} {...props} />
      </div>
    </Dialog.Portal>
  );
}

const repositoryKey = (repository: ProjectRepository) =>
  JSON.stringify([repository.hostId, repository.path]);

type CatalogState =
  | { kind: "idle"; projects: SentryProject[]; selectedId: string; error: string | null }
  | { kind: "loading"; requestId: number };

type RepoDiscoveryState =
  | { kind: "idle" }
  | { kind: "loading"; projectId: string; requestId: number }
  | {
      kind: "ready";
      projectId: string;
      repositories: ProjectRepository[];
      selectedKey: string;
      error: string | null;
    };

type SubmitState = { kind: "idle" } | { kind: "saving" } | { kind: "error"; message: string };

type SetupState = {
  organization: string;
  catalogRequest: number;
  repoRequest: number;
  catalog: CatalogState;
  repoDiscovery: RepoDiscoveryState;
  submit: SubmitState;
  baseRef: string;
  checkCommand: string;
  checkArgs: string;
};

type SetupAction =
  | { type: "organization.changed"; organization: string }
  | { type: "catalog.started"; requestId: number }
  | { type: "catalog.succeeded"; requestId: number; projects: SentryProject[] }
  | { type: "catalog.failed"; requestId: number }
  | { type: "catalog.selected"; sentryId: string }
  | { type: "project.cleared" }
  | { type: "repos.started"; projectId: string; requestId: number }
  | {
      type: "repos.succeeded";
      projectId: string;
      requestId: number;
      repositories: ProjectRepository[];
    }
  | { type: "repos.failed"; projectId: string; requestId: number }
  | { type: "repo.selected"; key: string }
  | { type: "draft.baseRef"; baseRef: string }
  | { type: "draft.checkCommand"; checkCommand: string }
  | { type: "draft.checkArgs"; checkArgs: string }
  | { type: "submit.started" }
  | { type: "submit.failed"; message: string }
  | { type: "submit.cleared" };

function setupReducer(state: SetupState, action: SetupAction): SetupState {
  switch (action.type) {
    case "organization.changed":
      return {
        ...state,
        organization: action.organization,
        catalogRequest: state.catalogRequest + 1,
        catalog: { kind: "idle", projects: [], selectedId: "", error: null },
      };
    case "catalog.started":
      return {
        ...state,
        catalogRequest: action.requestId,
        catalog: { kind: "loading", requestId: action.requestId },
      };
    case "catalog.succeeded":
      if (state.catalog.kind !== "loading" || state.catalog.requestId !== action.requestId)
        return state;

      return {
        ...state,
        catalog: {
          kind: "idle",
          projects: action.projects,
          selectedId: "",
          error: action.projects.length ? null : "No Sentry projects found in this organization.",
        },
      };
    case "catalog.failed":
      if (state.catalog.kind !== "loading" || state.catalog.requestId !== action.requestId)
        return state;

      return {
        ...state,
        catalog: {
          kind: "idle",
          projects: [],
          selectedId: "",
          error: "Sentry projects could not load. Check the organization and connection.",
        },
      };
    case "catalog.selected":
      if (state.catalog.kind !== "idle") return state;

      return {
        ...state,
        catalog: { ...state.catalog, selectedId: action.sentryId },
      };
    case "project.cleared":
      return {
        ...state,
        repoRequest: state.repoRequest + 1,
        repoDiscovery: { kind: "idle" },
        baseRef: "",
        checkCommand: "",
        checkArgs: "[]",
      };
    case "repos.started":
      return {
        ...state,
        repoRequest: action.requestId,
        repoDiscovery: {
          kind: "loading",
          projectId: action.projectId,
          requestId: action.requestId,
        },
        baseRef: "",
        checkCommand: "",
        checkArgs: "[]",
      };
    case "repos.succeeded":
      if (
        state.repoDiscovery.kind !== "loading" ||
        state.repoDiscovery.requestId !== action.requestId
      )
        return state;

      return {
        ...state,
        repoDiscovery: {
          kind: "ready",
          projectId: action.projectId,
          repositories: action.repositories,
          selectedKey: "",
          error: action.repositories.length
            ? null
            : "No Git repositories found in this Omnyo project's local sources.",
        },
      };
    case "repos.failed":
      if (
        state.repoDiscovery.kind !== "loading" ||
        state.repoDiscovery.requestId !== action.requestId
      )
        return state;

      return {
        ...state,
        repoDiscovery: {
          kind: "ready",
          projectId: action.projectId,
          repositories: [],
          selectedKey: "",
          error: "Repositories could not load. Check this project's machine connection.",
        },
      };
    case "repo.selected": {
      if (state.repoDiscovery.kind !== "ready") return state;

      const selected = state.repoDiscovery.repositories.find(
        (repository) => repositoryKey(repository) === action.key,
      );

      return {
        ...state,
        repoDiscovery: { ...state.repoDiscovery, selectedKey: action.key },
        baseRef: selected?.baseRef ?? "",
        checkCommand: selected?.checks[0]?.command ?? "",
        checkArgs: JSON.stringify(selected?.checks[0]?.args ?? []),
      };
    }

    case "draft.baseRef":
      return { ...state, baseRef: action.baseRef };
    case "draft.checkCommand":
      return { ...state, checkCommand: action.checkCommand };
    case "draft.checkArgs":
      return { ...state, checkArgs: action.checkArgs };
    case "submit.started":
      return { ...state, submit: { kind: "saving" } };
    case "submit.failed":
      return { ...state, submit: { kind: "error", message: action.message } };
    case "submit.cleared":
      return { ...state, submit: { kind: "idle" } };
    default:
      return assertNever(action);
  }
}

export function ProjectSetup({
  organization,
  projects,
  onCatalog,
  onRepositories,
  onSave,
  onClose,
  onInteractOutside,
  targetsError,
  onRetryTargets,
}: {
  organization: string;
  projects: Array<{ id: string; name: string }>;
  onCatalog: (organization: string) => Promise<SentryProject[]>;
  onRepositories: (projectId: string) => Promise<ProjectRepository[]>;
  onSave: (route: Route) => Promise<boolean>;
  onClose: () => void;
  onInteractOutside: () => void;
  targetsError: string | null;
  onRetryTargets: () => void;
}) {
  const [state, dispatch] = useReducer(setupReducer, {
    organization,
    catalogRequest: 0,
    repoRequest: 0,
    catalog: { kind: "idle", projects: [], selectedId: "", error: null },
    repoDiscovery: { kind: "idle" },
    submit: { kind: "idle" },
    baseRef: "",
    checkCommand: "",
    checkArgs: "[]",
  });

  const nextCatalogRequest = useRef(0);
  const nextRepoRequest = useRef(0);
  const mounted = useRef(true);
  const organizationInput = useRef<HTMLInputElement | null>(null);

  const loadingCatalog = state.catalog.kind === "loading";
  const catalogProjects = state.catalog.kind === "idle" ? state.catalog.projects : [];
  const sentryId = state.catalog.kind === "idle" ? state.catalog.selectedId : "";
  const catalogError = state.catalog.kind === "idle" ? state.catalog.error : null;

  const projectId = state.repoDiscovery.kind === "idle" ? "" : state.repoDiscovery.projectId;

  const loadingRepositories = state.repoDiscovery.kind === "loading";

  const repositories = state.repoDiscovery.kind === "ready" ? state.repoDiscovery.repositories : [];

  const selectedRepository =
    state.repoDiscovery.kind === "ready" ? state.repoDiscovery.selectedKey : "";

  const repoError = state.repoDiscovery.kind === "ready" ? state.repoDiscovery.error : null;
  const saving = state.submit.kind === "saving";
  const submitError = state.submit.kind === "error" ? state.submit.message : null;

  const repository = repositories.find((entry) => repositoryKey(entry) === selectedRepository);

  async function findProjects(value: string) {
    if (!value) return;
    const requestId = ++nextCatalogRequest.current;
    dispatch({ type: "catalog.started", requestId });

    try {
      const found = await onCatalog(value);

      if (!mounted.current || requestId !== nextCatalogRequest.current) return;
      dispatch({ type: "catalog.succeeded", requestId, projects: found });
    } catch {
      if (!mounted.current || requestId !== nextCatalogRequest.current) return;
      dispatch({ type: "catalog.failed", requestId });
    }
  }

  useEffect(() => {
    mounted.current = true;
    void findProjects(organization);

    return () => {
      mounted.current = false;
      nextCatalogRequest.current++;
      nextRepoRequest.current++;
    };
  }, []);

  async function chooseProject(value: string) {
    const requestId = ++nextRepoRequest.current;

    if (!value) {
      dispatch({ type: "project.cleared" });

      return;
    }

    dispatch({ type: "repos.started", projectId: value, requestId });

    try {
      const found = await onRepositories(value);

      if (!mounted.current || requestId !== nextRepoRequest.current) return;
      dispatch({ type: "repos.succeeded", projectId: value, requestId, repositories: found });
    } catch {
      if (!mounted.current || requestId !== nextRepoRequest.current) return;
      dispatch({ type: "repos.failed", projectId: value, requestId });
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (state.submit.kind === "saving") return;

    if (!repository || !sentryId || !projectId) return;
    const data = new FormData(event.currentTarget);

    let parsed: Route;

    try {
      const project = catalogProjects.find((entry) => entry.id === sentryId);

      if (!project) throw new Error("Choose a Sentry project");

      parsed = routeSchema.parse({
        id: "route_" + crypto.randomUUID().replaceAll("-", ""),
        name: project.name,
        organization: state.organization,
        sentryProjectId: sentryId,
        environment: data.get("environment"),
        projectId,
        hostId: repository.hostId,
        repositoryPath: repository.path,
        baseRef: state.baseRef,
        githubRepository: repository.githubRepository,
        delivery: "local",
        enabled: false,
        checks: [
          {
            name: "Repository verification",
            command: state.checkCommand,
            args: JSON.parse(state.checkArgs),
            timeoutMs: 600000,
          },
        ],
        instructionPaths: repository.instructionPaths,
      });
    } catch {
      dispatch({
        type: "submit.failed",
        message: "Check the verification command, arguments and selected scope.",
      });

      return;
    }

    dispatch({ type: "submit.started" });

    try {
      const saved = await onSave(parsed);

      if (!mounted.current) return;

      if (saved) {
        dispatch({ type: "submit.cleared" });
        onClose();
      } else {
        dispatch({
          type: "submit.failed",
          message: "Project could not save. Your choices are retained.",
        });
      }
    } catch {
      if (!mounted.current) return;
      dispatch({
        type: "submit.failed",
        message: "Check the verification command, arguments and selected scope.",
      });
    }
  }

  const feedbackErrors = [submitError, catalogError, repoError].filter(
    (entry): entry is string => entry !== null,
  );

  return (
    <Dialog.Root
      open
      modal={false}
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <SentryEditorSurface
        className="sentry-dialog sentry-form"
        onInteractOutside={onInteractOutside}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          organizationInput.current?.focus();
        }}
      >
        <div className="sentry-heading">
          <div>
            <span className="sentry-eyebrow">New connection</span>
            <Dialog.Title>Add project</Dialog.Title>
          </div>
          <Dialog.Close aria-label="Close project setup" disabled={saving}>
            ×
          </Dialog.Close>
        </div>
        <Dialog.Description>Connect a Sentry project to its local repository.</Dialog.Description>
        <ProjectChoicesError error={targetsError} onRetry={onRetryTargets} />
        <form
          onSubmit={(event) => {
            void submit(event);
          }}
        >
          <fieldset disabled={saving}>
            <div className="sentry-setup-step">
              <span>1</span>Choose the source
            </div>
            <div className="sentry-discovery-row">
              <label>
                Sentry organization
                <input
                  ref={organizationInput}
                  required
                  value={state.organization}
                  onChange={(event) => {
                    nextCatalogRequest.current++;
                    dispatch({ type: "organization.changed", organization: event.target.value });
                  }}
                />
              </label>
              <button
                type="button"
                onClick={() => {
                  void findProjects(state.organization);
                }}
                disabled={!state.organization || loadingCatalog}
              >
                {loadingCatalog ? "Finding…" : "Find projects"}
              </button>
            </div>
            <label>
              Sentry project
              <select
                required
                aria-label="Sentry project"
                value={sentryId}
                disabled={loadingCatalog}
                onChange={(event) =>
                  dispatch({ type: "catalog.selected", sentryId: event.target.value })
                }
              >
                <option value="">
                  {loadingCatalog ? "Loading projects…" : "Choose a Sentry project"}
                </option>
                {catalogProjects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name} · {project.slug}
                  </option>
                ))}
              </select>
            </label>
            <div className="sentry-setup-step">
              <span>2</span>Choose where fixes belong
            </div>
            <div className="sentry-grid">
              <label>
                Omnyo project
                <select
                  required
                  aria-label="Omnyo project"
                  value={projectId}
                  onChange={(event) => {
                    void chooseProject(event.target.value);
                  }}
                >
                  <option value="">Choose an Omnyo project</option>
                  {projects.map((project) => (
                    <option key={project.id} value={project.id}>
                      {project.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Environment
                <input name="environment" required defaultValue="production" />
              </label>
            </div>
            <label>
              Repository
              <select
                required
                aria-label="Repository"
                value={selectedRepository}
                disabled={loadingRepositories || !projectId}
                onChange={(event) => dispatch({ type: "repo.selected", key: event.target.value })}
              >
                <option value="">
                  {loadingRepositories ? "Finding repositories…" : "Choose a repository"}
                </option>
                {repositories.map((entry) => (
                  <option key={repositoryKey(entry)} value={repositoryKey(entry)}>
                    {entry.name} · {entry.baseRef}
                  </option>
                ))}
              </select>
            </label>
            {repository && <p className="sentry-path">{repository.path}</p>}
            <details open={Boolean(repository && !repository.checks.length)}>
              <summary>Verification and base branch</summary>
              <label>
                Base branch
                <input
                  required
                  value={state.baseRef}
                  onChange={(event) =>
                    dispatch({ type: "draft.baseRef", baseRef: event.target.value })
                  }
                />
              </label>
              <label>
                Verification command
                <input
                  required
                  placeholder="npm"
                  value={state.checkCommand}
                  onChange={(event) =>
                    dispatch({ type: "draft.checkCommand", checkCommand: event.target.value })
                  }
                />
              </label>
              <label>
                Arguments (JSON)
                <input
                  required
                  value={state.checkArgs}
                  onChange={(event) =>
                    dispatch({ type: "draft.checkArgs", checkArgs: event.target.value })
                  }
                />
              </label>
            </details>
            <p className="sentry-setup-note">
              Watching starts after saving. Solvers stay manual and fixes stay local.
            </p>
            <div className="sentry-setup-feedback" role="status">
              {feedbackErrors.map((message) => (
                <span key={message} role="alert">
                  {message}
                </span>
              ))}
            </div>
            <div className="sentry-actions sentry-dialog-actions">
              <button type="button" onClick={onClose}>
                Cancel
              </button>
              <button
                className="sentry-primary"
                disabled={!repository || !sentryId || !state.checkCommand || saving}
              >
                {saving ? "Saving…" : "Save and watch"}
              </button>
            </div>
          </fieldset>
        </form>
      </SentryEditorSurface>
    </Dialog.Root>
  );
}
