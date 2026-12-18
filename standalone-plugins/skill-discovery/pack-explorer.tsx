import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import {
  experimental_copyToClipboard,
  experimental_Icon as Icon,
  UrlLink,
  useRpc,
  useSdk,
  type experimental_PluginBrowserSdk,
} from "@omnyo/plugin-sdk/app";
import { Title as DialogTitle } from "@radix-ui/react-dialog";
import { ResourceContextMenu } from "@omnyo/shared-ui/resource-list";
import type { z } from "zod";
import type { Collection, Workspace } from "./library-contract";
import type { libraryRpc } from "./library-rpc";
import {
  packDigestSchema,
  packSlugSchema,
  skillPackSchema,
  type PackDestinationScope,
  type SkillPack,
  type packConfirmResult,
  type packReviewInput,
  type packReviewResult,
} from "./pack";
import { readSkillMetadata } from "./skill-metadata";
import {
  exportTransition,
  initialExportState,
  initialPackFlow,
  isPackInstallBusy,
  packFlowTransition,
} from "./ui-fsm";
import type { SkillWorkspaceState } from "./use-skill-workspace";

export type PackInput = z.infer<typeof packReviewInput>["source"];

type Review = z.infer<typeof packReviewResult>;

type Receipt = z.infer<typeof packConfirmResult>;

type Environment = Awaited<
  ReturnType<experimental_PluginBrowserSdk["environments"]["list"]>
>[number];

export function linkedReview(subPath: string): PackInput | null {
  const [route, slug, digest, extra] = subPath.replace(/^\//u, "").split("/");

  if (extra !== undefined || !packDigestSchema.safeParse(digest).success) return null;

  if (route === "import" && packSlugSchema.safeParse(slug).success)
    return { kind: "published", slug, digest };

  if (route === "source" && slug.length <= 160 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(slug))
    return { kind: "marketplace", slug, digest };

  return null;
}

function readPack(input: string): SkillPack {
  return skillPackSchema.parse(JSON.parse(input));
}

const slugAcronyms = new Set([
  "ai",
  "api",
  "cli",
  "css",
  "db",
  "html",
  "js",
  "json",
  "llm",
  "mcp",
  "os",
  "pr",
  "qa",
  "sdk",
  "seo",
  "sql",
  "ts",
  "ui",
  "url",
  "ux",
]);

function formatPackSlugTitle(slug: string): string {
  const words: string[] = [];

  for (const part of slug.split("-")) {
    if (!part) continue;
    words.push(
      slugAcronyms.has(part) ? part.toUpperCase() : part.charAt(0).toUpperCase() + part.slice(1),
    );
  }

  return words.join(" ");
}

function initialPackTitle(source: PackInput | null): string {
  if (!source) return "Import skills";

  if (source.kind === "published" || source.kind === "marketplace") {
    return formatPackSlugTitle(source.slug);
  }

  if (source.kind === "markdown") {
    return source.filename.replace(/\.(?:md|markdown)$/iu, "") || source.filename;
  }

  return "Skill pack";
}

function skillSummary(skill: SkillPack["skills"][number]): string {
  const entry = skill.files.find((file) => file.path === "SKILL.md");

  return entry ? (readSkillMetadata(entry.content)?.description ?? "") : "";
}

function skillCountText(count: number): string {
  if (count === 0) return "prompt pack";

  return count === 1 ? "skill" : `${count} skills`;
}

function PackContents({ pack, inspect }: { pack: SkillPack; inspect: boolean }) {
  const [filter, setFilter] = useState("");
  const needle = filter.trim().toLowerCase();

  const matchingSkills = useMemo(() => {
    if (!needle) return pack.skills;

    return pack.skills.filter((skill) => {
      if (skill.id.toLowerCase().includes(needle)) return true;

      return skillSummary(skill).toLowerCase().includes(needle);
    });
  }, [pack.skills, needle]);

  const singleSkill = pack.skills.length === 1;

  return (
    <div className="sd-pack-skills">
      {pack.skills.length > 0 && (
        <>
          <div className="sd-pack-skills-head">
            <h3>
              Included {pack.skills.length === 1 ? "skill" : "skills"} ({pack.skills.length})
            </h3>
            {pack.skills.length > 6 && (
              <input
                type="search"
                className="sd-pack-skill-filter"
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
                placeholder={`Filter ${pack.skills.length} skills…`}
                aria-label="Filter included skills"
              />
            )}
          </div>
          {matchingSkills.length === 0 ? (
            <p className="sd-muted">No skills match “{filter}”.</p>
          ) : (
            <div className="sd-pack-skill-list">
              {matchingSkills.map((skill) => {
                const summary = skillSummary(skill);

                return (
                  <ResourceContextMenu
                    key={skill.id}
                    label={skill.id}
                    items={[
                      {
                        label: "Copy skill ID",
                        icon: "Copy",
                        onSelect: () => void experimental_copyToClipboard({ text: skill.id }),
                      },
                      ...(skill.files.length === 1 && skill.files[0]
                        ? [
                            {
                              label: "Copy file path",
                              icon: "Copy" as const,
                              onSelect: () =>
                                void experimental_copyToClipboard({
                                  text: skill.files[0]?.path ?? "",
                                }),
                            },
                          ]
                        : []),
                    ]}
                  >
                    <details className="sd-pack-skill" open={inspect && singleSkill}>
                      <summary className="sd-pack-skill-summary">
                        <span className="sd-pack-skill-title">
                          <strong>{skill.id}</strong>
                          <span className="sd-pack-skill-count">
                            {skill.files.length} {skill.files.length === 1 ? "file" : "files"}
                          </span>
                        </span>
                        {summary && <small className="sd-pack-skill-desc">{summary}</small>}
                      </summary>
                      <div className="sd-pack-skill-files">
                        {skill.files.map((file) =>
                          inspect ? (
                            <details
                              key={file.path}
                              className="sd-pack-file"
                              open={singleSkill && skill.files.length === 1}
                            >
                              <summary>
                                <code>{file.path}</code>
                              </summary>
                              <pre className="sd-file-content">{file.content}</pre>
                            </details>
                          ) : (
                            <div key={file.path} className="sd-pack-file-static">
                              <code>{file.path}</code>
                            </div>
                          ),
                        )}
                      </div>
                    </details>
                  </ResourceContextMenu>
                );
              })}
            </div>
          )}
        </>
      )}
      {pack.prompts.length > 0 && (
        <div className="sd-pack-prompts">
          <h3>Saved prompts ({pack.prompts.length})</h3>
          <div className="sd-pack-skill-list">
            {pack.prompts.map((prompt, index) => (
              <ResourceContextMenu
                key={`${index}:${prompt.title}`}
                label={prompt.title}
                items={[
                  {
                    label: "Copy prompt",
                    icon: "Copy",
                    onSelect: () => void experimental_copyToClipboard({ text: prompt.body }),
                  },
                  {
                    label: "Copy title",
                    icon: "Copy",
                    onSelect: () => void experimental_copyToClipboard({ text: prompt.title }),
                  },
                ]}
              >
                <div className="sd-pack-skill">
                  {inspect ? (
                    <details>
                      <summary className="sd-pack-skill-summary">
                        <strong>{prompt.title}</strong>
                      </summary>
                      <div className="sd-pack-skill-files">
                        <pre className="sd-file-content">{prompt.body}</pre>
                      </div>
                    </details>
                  ) : (
                    <div className="sd-pack-skill-summary">
                      <strong>{prompt.title}</strong>
                    </div>
                  )}
                </div>
              </ResourceContextMenu>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export function PackExplorer({
  source,
  invalidLink,
  presentation = "page",
  onCancel,
  onChooseFile,
  state,
  onOpenCollection,
  onInstallBusy,
}: {
  source: PackInput | null;
  invalidLink: boolean;
  presentation?: "page" | "modal";
  onCancel(): void;
  onChooseFile(): void;
  state: SkillWorkspaceState;
  onOpenCollection(receipt: Receipt): void;
  onInstallBusy(busy: boolean): void;
}) {
  const rpc = useRpc<typeof libraryRpc>();
  const sdk = useSdk();
  const [flow, dispatch] = useReducer(packFlowTransition, source, initialPackFlow);
  const [mode, setMode] = useState<PackDestinationScope>("global");
  const [selectedProjectId, setSelectedProjectId] = useState("");
  const [selectedEnvironmentId, setSelectedEnvironmentId] = useState<string | null>(null);
  const [environments, setEnvironments] = useState<Environment[]>([]);

  const mounted = useRef(true);
  const request = useRef(0);
  const activeTicket = useRef<number | null>(null);
  const onInstallBusyRef = useRef(onInstallBusy);
  onInstallBusyRef.current = onInstallBusy;
  const previousSource = useRef<PackInput | null>(source);

  const autoStarted = useRef<{
    source: PackInput;
    projectId: string;
    environmentId: string | null;
    scope: PackDestinationScope;
  } | null>(null);

  const personalProject = useMemo(
    () => state.projectList.find((project) => project.kind === "personal"),
    [state.projectList],
  );

  const checkoutProjects = useMemo(
    () =>
      state.projectList.filter((project) =>
        project.sources.some((item) => item.isDefault && Boolean(item.path && item.hostId)),
      ),
    [state.projectList],
  );

  useEffect(() => {
    if (checkoutProjects.length === 0) {
      if (selectedProjectId !== "") setSelectedProjectId("");

      if (mode === "project") setMode("global");

      return;
    }

    if (checkoutProjects.some((project) => project.id === selectedProjectId)) return;

    const preferred =
      state.project &&
      state.project.kind !== "personal" &&
      checkoutProjects.some((project) => project.id === state.project?.id)
        ? state.project.id
        : checkoutProjects[0].id;

    setSelectedProjectId(preferred);
    setSelectedEnvironmentId(null);
  }, [checkoutProjects, mode, selectedProjectId, state.project]);

  useEffect(() => {
    if (mode !== "project" || !selectedProjectId) {
      setEnvironments([]);

      return;
    }

    const controller = new AbortController();

    void sdk.environments
      .list({ projectId: selectedProjectId, signal: controller.signal })
      .then((value) => {
        if (controller.signal.aborted) return;

        const ready = value.filter((item) => item.status === "ready" && Boolean(item.path));
        setEnvironments(ready);
        setSelectedEnvironmentId((current) =>
          current !== null && ready.some((item) => item.id === current) ? current : null,
        );
      })
      .catch(() => {
        if (!controller.signal.aborted) setEnvironments([]);
      });

    return () => controller.abort();
  }, [mode, sdk, selectedProjectId]);

  const selectedProject =
    checkoutProjects.find((project) => project.id === selectedProjectId) ?? null;

  const selectedEnvironment =
    environments.find((item) => item.id === selectedEnvironmentId) ?? null;

  const projectPath =
    selectedEnvironment?.path ??
    selectedProject?.sources.find((item) => item.isDefault)?.path ??
    null;

  const targetScope: PackDestinationScope =
    mode === "project" && selectedProject !== null ? "project" : "global";

  const targetProjectId =
    targetScope === "global" ? (personalProject?.id ?? null) : (selectedProject?.id ?? null);

  const targetEnvironmentId = targetScope === "project" ? selectedEnvironmentId : null;
  const canReview = targetProjectId !== null;

  useEffect(() => {
    mounted.current = true;

    return () => {
      mounted.current = false;
      request.current += 1;
      activeTicket.current = null;
      onInstallBusyRef.current(false);
    };
  }, []);

  const installBusy = isPackInstallBusy(flow);

  useEffect(() => {
    onInstallBusyRef.current(installBusy);
  }, [installBusy]);

  useEffect(() => {
    const sourceChanged = previousSource.current !== source;
    previousSource.current = source;
    request.current += 1;
    activeTicket.current = null;
    dispatch({ type: "context_changed", source, preserveReview: !sourceChanged });
  }, [targetProjectId, targetEnvironmentId, targetScope, source]);

  const startReview = useCallback(async () => {
    if (
      !source ||
      targetProjectId === null ||
      !canReview ||
      activeTicket.current !== null ||
      (flow.kind !== "awaiting_workspace" && flow.kind !== "review_failed")
    )
      return;

    const ticket = ++request.current;
    activeTicket.current = ticket;
    dispatch({
      type: "start_review",
      ticket,
      projectId: targetProjectId,
      environmentId: targetEnvironmentId,
      scope: targetScope,
      canReview,
    });

    try {
      const next = await rpc.call("packReview", {
        projectId: targetProjectId,
        environmentId: targetEnvironmentId,
        scope: targetScope,
        source,
      });

      if (mounted.current && ticket === request.current) {
        dispatch({ type: "review_succeeded", ticket, review: next });
      }
    } catch (reason) {
      if (mounted.current && ticket === request.current) {
        dispatch({
          type: "review_failed",
          ticket,
          error: reason instanceof Error ? reason.message : "Try again.",
        });
      }
    } finally {
      if (activeTicket.current === ticket) activeTicket.current = null;
    }
  }, [canReview, flow.kind, rpc, source, targetEnvironmentId, targetProjectId, targetScope]);

  useEffect(() => {
    if (
      source === null ||
      targetProjectId === null ||
      !canReview ||
      flow.kind !== "awaiting_workspace" ||
      activeTicket.current !== null
    )
      return;

    const previous = autoStarted.current;

    if (
      previous?.source === source &&
      previous.projectId === targetProjectId &&
      previous.environmentId === targetEnvironmentId &&
      previous.scope === targetScope
    )
      return;

    autoStarted.current = {
      source,
      projectId: targetProjectId,
      environmentId: targetEnvironmentId,
      scope: targetScope,
    };
    void startReview();
  }, [
    canReview,
    flow.kind,
    source,
    startReview,
    targetEnvironmentId,
    targetProjectId,
    targetScope,
  ]);

  async function confirm() {
    if (
      flow.kind !== "reviewed" ||
      targetProjectId === null ||
      flow.review.projectId !== targetProjectId ||
      flow.review.environmentId !== targetEnvironmentId ||
      flow.review.scope !== targetScope ||
      activeTicket.current !== null
    )
      return;

    const currentReview = flow.review;
    const ticket = ++request.current;
    activeTicket.current = ticket;
    dispatch({
      type: "start_install",
      ticket,
      projectId: targetProjectId,
      environmentId: targetEnvironmentId,
      scope: targetScope,
    });

    try {
      const nextReceipt = await rpc.call("packConfirm", {
        reviewId: currentReview.reviewId,
        digest: currentReview.digest,
      });

      if (mounted.current && ticket === request.current) {
        dispatch({ type: "install_succeeded", ticket, receipt: nextReceipt });
      }
    } catch (reason) {
      if (mounted.current && ticket === request.current) {
        dispatch({
          type: "install_failed",
          ticket,
          error: reason instanceof Error ? reason.message : "Try again.",
        });
      }
    } finally {
      if (activeTicket.current === ticket) activeTicket.current = null;
    }
  }

  function cancel() {
    if (flow.kind === "installing") return;
    request.current += 1;
    activeTicket.current = null;
    dispatch({ type: "cancel", source });
    onCancel();
  }

  const isModal = presentation === "modal";
  const receipt = flow.kind === "installed" ? flow.receipt : null;

  const currentReview: Review | null =
    flow.kind === "reviewed" || flow.kind === "installing" ? flow.review : null;

  const previousReview: Review | null =
    flow.kind === "awaiting_workspace" || flow.kind === "reviewing" || flow.kind === "review_failed"
      ? flow.previousReview
      : null;

  const displayReview = currentReview ?? previousReview;

  const hasReadyReview =
    currentReview !== null &&
    currentReview.projectId === targetProjectId &&
    currentReview.environmentId === targetEnvironmentId &&
    currentReview.scope === targetScope;

  const reviewing = flow.kind === "reviewing";
  const installing = flow.kind === "installing";
  const destinationBusy = installing || reviewing;
  const error = flow.kind === "review_failed" || flow.kind === "reviewed" ? flow.error : "";

  const loadingInitial =
    source !== null && displayReview === null && (reviewing || state.projectsStatus === "loading");

  const skillTotal = displayReview?.pack.skills.length ?? 0;

  const fileTotal = displayReview
    ? displayReview.pack.skills.reduce((total, skill) => total + skill.files.length, 0)
    : 0;

  const skillNoun = skillCountText(skillTotal);

  const installLabel = installing
    ? "Installing…"
    : !hasReadyReview && displayReview !== null
      ? "Checking destination…"
      : currentReview?.destination === "installed"
        ? "Open installed pack"
        : currentReview?.destination === "recoverable"
          ? "Resume install"
          : targetScope === "global"
            ? `Install ${skillNoun} globally`
            : `Install ${skillNoun} in ${selectedProject?.name ?? "project"}`;

  const globalPathHint =
    currentReview?.scope === "global"
      ? currentReview.workspacePath
      : previousReview?.scope === "global"
        ? previousReview.workspacePath
        : "~/.omnyo/skills";

  const Heading = presentation === "modal" ? DialogTitle : "h2";

  const headerContent = (
    <header className="sd-pack-header">
      <p className="sd-kind">
        <Icon name="Archive" aria-hidden="true" />{" "}
        {source?.kind === "local" || source?.kind === "published" ? "Skill pack" : "Skill import"}
      </p>
      <Heading className="sd-title" data-sd-heading tabIndex={-1}>
        {receipt
          ? `${receipt.pack.title} installed`
          : displayReview
            ? displayReview.pack.title
            : initialPackTitle(source)}
      </Heading>
      {loadingInitial && !receipt && (
        <p className="sd-summary sd-muted">Loading package details…</p>
      )}
      {displayReview && !receipt && (
        <>
          <p className="sd-summary">{displayReview.pack.description}</p>
          <div className="sd-pack-pills">
            {skillTotal > 0 && (
              <span className="sd-pack-pill">
                {skillTotal} {skillTotal === 1 ? "skill" : "skills"}
              </span>
            )}
            {fileTotal > 0 && (
              <span className="sd-pack-pill">
                {fileTotal} {fileTotal === 1 ? "file" : "files"}
              </span>
            )}
            {displayReview.pack.prompts.length > 0 && (
              <span className="sd-pack-pill">
                {displayReview.pack.prompts.length}{" "}
                {displayReview.pack.prompts.length === 1 ? "prompt" : "prompts"}
              </span>
            )}
            <span className="sd-pack-pill">v{displayReview.pack.version}</span>
            <span className="sd-pack-pill">{displayReview.pack.license}</span>
            <span className="sd-pack-pill">
              {source?.kind === "marketplace" ? (
                <UrlLink href={`https://omnyohq.com/explore/skills/source/${source.slug}`}>
                  Marketplace
                </UrlLink>
              ) : source?.kind === "published" ? (
                <UrlLink href={`https://omnyohq.com/explore/skills/${source.slug}`}>
                  omnyohq.com
                </UrlLink>
              ) : source?.kind === "markdown" ? (
                source.filename
              ) : (
                "Local file"
              )}
            </span>
          </div>
        </>
      )}
    </header>
  );

  const actionButtons = receipt ? (
    <div className="sd-actions sd-pack-cta">
      {isModal ? (
        <>
          <button className="sd-button sd-primary" type="button" onClick={cancel}>
            Done
          </button>
          <button className="sd-button" type="button" onClick={() => onOpenCollection(receipt)}>
            Open in Skills
          </button>
        </>
      ) : (
        <>
          <button
            className="sd-button sd-primary"
            type="button"
            onClick={() => onOpenCollection(receipt)}
          >
            Open collection
          </button>
          <button className="sd-button" type="button" onClick={cancel}>
            Done
          </button>
        </>
      )}
    </div>
  ) : source ? (
    <div className="sd-actions sd-pack-cta">
      {displayReview ? (
        <button
          className="sd-button sd-primary"
          type="button"
          disabled={!hasReadyReview || installing}
          onClick={() => void confirm()}
        >
          {installLabel}
        </button>
      ) : (
        <button
          className="sd-button sd-primary"
          type="button"
          disabled={!canReview || loadingInitial}
          onClick={() => void startReview()}
        >
          {loadingInitial ? "Loading pack…" : error ? "Retry" : "Review pack"}
        </button>
      )}
      {displayReview && flow.kind === "review_failed" && (
        <button
          className="sd-button"
          type="button"
          disabled={!canReview}
          onClick={() => void startReview()}
        >
          Retry check
        </button>
      )}
      <button className="sd-button" type="button" onClick={cancel} disabled={installing}>
        Cancel
      </button>
    </div>
  ) : (
    <div className="sd-actions sd-pack-cta">
      <button className="sd-button sd-primary" type="button" onClick={onChooseFile}>
        Choose file
      </button>
      <button className="sd-button" type="button" onClick={cancel}>
        Cancel
      </button>
    </div>
  );

  const receiptSummary = receipt && (
    <p className="sd-summary">
      {skillCountText(receipt.pack.skills.length)} installed{" "}
      {receipt.scope === "global"
        ? "globally and ready across all projects."
        : `in ${
            state.projectList.find((project) => project.id === receipt.projectId)?.name ??
            "the selected project"
          }.`}
    </p>
  );

  const receiptDetails = receipt && (
    <details className="sd-pack-details">
      <summary>Install receipt &amp; SHA-256</summary>
      <dl className="sd-meta">
        <dt>Receipt</dt>
        <dd>
          <code>{receipt.receipt}</code>
        </dd>
        <dt>SHA-256</dt>
        <dd>
          <code>{receipt.digest}</code>
        </dd>
      </dl>
    </details>
  );

  const destinationCard = source && (
    <section className="sd-dest-card" aria-label="Install destination">
      <div className="sd-dest-head">
        <span className="sd-dest-label">Destination</span>
        <div className="sd-dest-segment" role="radiogroup" aria-label="Install destination">
          <button
            type="button"
            role="radio"
            aria-label="Global (All projects)"
            aria-checked={targetScope === "global"}
            className="sd-dest-option"
            data-selected={targetScope === "global"}
            disabled={destinationBusy}
            onClick={() => setMode("global")}
          >
            <Icon name="Globe" aria-hidden="true" />
            <span>Global</span>
            <small>All projects</small>
          </button>
          <button
            type="button"
            role="radio"
            aria-label={
              checkoutProjects.length === 0 ? "Project (No checkouts)" : "Project (Single project)"
            }
            aria-checked={targetScope === "project"}
            className="sd-dest-option"
            data-selected={targetScope === "project"}
            disabled={destinationBusy || checkoutProjects.length === 0}
            onClick={() => setMode("project")}
          >
            <Icon name="Folder" aria-hidden="true" />
            <span>Project</span>
            <small>{checkoutProjects.length === 0 ? "No checkouts" : "Single project"}</small>
          </button>
        </div>
      </div>

      {targetScope === "global" ? (
        <p className="sd-dest-note">
          Available across every project and agent. Installs to <code>{globalPathHint}</code>.
        </p>
      ) : (
        <div className="sd-dest-fields">
          <label>
            Project
            <select
              value={selectedProjectId}
              disabled={destinationBusy}
              onChange={(event) => {
                setSelectedProjectId(event.target.value);
                setSelectedEnvironmentId(null);
              }}
            >
              {checkoutProjects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
            </select>
          </label>
          {environments.length > 0 && (
            <label>
              Environment
              <select
                value={selectedEnvironmentId ?? ""}
                disabled={destinationBusy}
                onChange={(event) => setSelectedEnvironmentId(event.target.value || null)}
              >
                <option value="">Source checkout</option>
                {environments.map((environment) => (
                  <option key={environment.id} value={environment.id}>
                    {environment.name ?? environment.branchName ?? environment.id}
                  </option>
                ))}
              </select>
            </label>
          )}
          {projectPath && (
            <p className="sd-dest-note">
              Checkout path <code>{projectPath}</code>
            </p>
          )}
        </div>
      )}
    </section>
  );

  const notices = (
    <>
      {invalidLink && (
        <p role="alert" className="sd-notice">
          This link is missing a valid skill ID and revision.
        </p>
      )}

      {hasReadyReview && currentReview.destination === "installed" && (
        <p className="sd-notice">
          <strong>Already installed</strong> This exact version is installed at this destination.
        </p>
      )}

      {hasReadyReview && currentReview.destination === "recoverable" && (
        <p className="sd-notice">Resume the previous installation with the same reviewed files.</p>
      )}

      {source?.kind === "marketplace" && displayReview?.pack.publisher === "local" && (
        <p className="sd-notice">
          This import contains only SKILL.md. Check the source for any required files or setup.
        </p>
      )}

      {error && (
        <p role="alert" className="sd-notice">
          {error}
        </p>
      )}

      {source && !canReview && state.projectsStatus === "loaded" && (
        <p role="alert" className="sd-notice">
          Global destination is unavailable because Personal project could not be found.
        </p>
      )}
    </>
  );

  const loadingSkeleton = loadingInitial && (
    <div className="sd-pack-skeleton" aria-hidden="true">
      <div className="sd-pack-skeleton-row" />
      <div className="sd-pack-skeleton-row" />
      <div className="sd-pack-skeleton-row" />
    </div>
  );

  const detailsAndContents = displayReview && (
    <>
      <details className="sd-pack-details">
        <summary>Package details &amp; SHA-256</summary>
        <dl className="sd-meta">
          <dt>Publisher</dt>
          <dd>{displayReview.pack.publisher}</dd>
          <dt>Version</dt>
          <dd>{displayReview.pack.version}</dd>
          <dt>License</dt>
          <dd>{displayReview.pack.license}</dd>
          <dt>Destination</dt>
          <dd>
            <code>
              {targetScope === "global"
                ? globalPathHint
                : (projectPath ?? displayReview.workspacePath)}
            </code>
          </dd>
          <dt>SHA-256</dt>
          <dd>
            <code>{displayReview.digest}</code>
          </dd>
        </dl>
      </details>
      <PackContents pack={displayReview.pack} inspect />
    </>
  );

  if (isModal) {
    return (
      <div className="sd-modal-surface" data-drop-zone={source === null}>
        <div className="sd-modal-header">
          {headerContent}
          <button
            type="button"
            className="sd-icon-button sd-modal-close"
            aria-label="Close skill installer"
            onClick={cancel}
            disabled={installing}
          >
            <Icon name="X" aria-hidden="true" />
          </button>
        </div>
        <div className="sd-modal-body">
          {receipt ? (
            <div className="sd-pack-done">
              {receiptSummary}
              {receiptDetails}
            </div>
          ) : (
            <div className="sd-pack-review">
              {destinationCard}
              {notices}
              {loadingSkeleton}
              {detailsAndContents}
            </div>
          )}
        </div>
        <div className="sd-modal-footer">{actionButtons}</div>
      </div>
    );
  }

  return (
    <div className="sd-pack-review" data-drop-zone={source === null}>
      {headerContent}

      {receipt ? (
        <div className="sd-pack-done">
          {receiptSummary}
          {actionButtons}
          {receiptDetails}
        </div>
      ) : source ? (
        <>
          {destinationCard}
          {notices}
          {actionButtons}
          {detailsAndContents}
        </>
      ) : (
        <>
          {invalidLink && (
            <p role="alert" className="sd-notice">
              This link is missing a valid skill ID and revision.
            </p>
          )}
          <p className="sd-summary">Drop a Markdown file or skill pack here.</p>
          {actionButtons}
        </>
      )}
    </div>
  );
}

export function PackExportForm({
  workspace,
  collection,
  onClose,
}: {
  workspace: Workspace;
  collection: Collection;
  onClose(): void;
}) {
  const rpc = useRpc<typeof libraryRpc>();
  const [exportState, dispatch] = useReducer(exportTransition, undefined, initialExportState);
  const mounted = useRef(true);
  const requestCounter = useRef(0);
  const activeRequest = useRef<number | null>(null);

  const suggestedSlug = collection.title
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replace(/^-|-$/gu, "")
    .slice(0, 64);

  useEffect(() => {
    mounted.current = true;

    return () => {
      mounted.current = false;
      requestCounter.current += 1;
      activeRequest.current = null;
    };
  }, []);

  const readyUrl = exportState.kind === "ready" ? exportState.url : null;

  useEffect(() => {
    if (readyUrl === null) return;

    return () => URL.revokeObjectURL(readyUrl);
  }, [readyUrl]);

  async function prepare(form: HTMLFormElement) {
    if (exportState.kind === "exporting" || activeRequest.current !== null) return;
    const fields = new FormData(form);
    const requestId = ++requestCounter.current;
    activeRequest.current = requestId;
    dispatch({ type: "start", requestId });

    try {
      const result = await rpc.call("packExport", {
        ...workspace,
        collectionId: collection.id,
        publisher: String(fields.get("publisher") ?? ""),
        slug: String(fields.get("slug") ?? ""),
        version: String(fields.get("version") ?? ""),
        license: String(fields.get("license") ?? ""),
      });

      if (!mounted.current || requestId !== requestCounter.current) return;

      const pack = readPack(result.text);
      const url = URL.createObjectURL(new Blob([result.text], { type: "application/json" }));
      dispatch({ type: "succeeded", requestId, url, pack, digest: result.digest });
    } catch (reason) {
      if (mounted.current && requestId === requestCounter.current) {
        dispatch({
          type: "failed",
          requestId,
          error: reason instanceof Error ? reason.message : "Try again.",
        });
      }
    } finally {
      if (activeRequest.current === requestId) activeRequest.current = null;
    }
  }

  const busy = exportState.kind === "exporting";
  const error = exportState.kind === "failed" ? exportState.error : "";
  const preview = exportState.kind === "ready" ? exportState : null;

  return (
    <div className="sd-editor">
      <h3>Export {collection.title}</h3>
      <p>Exports linked skills and saved prompts. Project references stay in their workspace.</p>
      <form
        className="sd-form"
        onSubmit={(event) => {
          event.preventDefault();
          void prepare(event.currentTarget);
        }}
      >
        <label>
          Publisher ID
          <input name="publisher" required pattern="[a-z0-9]+(-[a-z0-9]+)*" maxLength={64} />
        </label>
        <label>
          Pack ID
          <input
            name="slug"
            required
            defaultValue={suggestedSlug}
            pattern="[a-z0-9]+(-[a-z0-9]+)*"
            maxLength={64}
          />
        </label>
        <label>
          Version
          <input name="version" required defaultValue="1.0.0" maxLength={40} />
        </label>
        <label>
          License
          <input name="license" required maxLength={160} />
        </label>
        <div className="sd-actions">
          <button type="submit" className="sd-button sd-primary" disabled={busy}>
            {busy ? "Preparing…" : "Preview export"}
          </button>
          <button type="button" className="sd-button" onClick={onClose} disabled={busy}>
            Close export
          </button>
        </div>
      </form>
      {error && (
        <p className="sd-notice" role="alert">
          {error}
        </p>
      )}
      {preview && (
        <>
          <PackContents pack={preview.pack} inspect={false} />
          <p className="sd-muted">
            SHA-256 <code>{preview.digest}</code>
          </p>
          <a
            className="sd-button sd-primary"
            href={preview.url}
            download={`${preview.pack.slug}.omnyoskillpack`}
          >
            Download pack
          </a>
        </>
      )}
    </div>
  );
}
