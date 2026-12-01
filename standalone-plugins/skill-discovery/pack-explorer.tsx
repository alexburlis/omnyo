import { useCallback, useEffect, useReducer, useRef } from "react";
import { experimental_Icon as Icon, UrlLink, useRpc } from "@omnyo/plugin-sdk/app";
import type { Collection, Workspace } from "./library-contract";
import type { libraryRpc } from "./library-rpc";
import { packDigestSchema, packSlugSchema, skillPackSchema } from "./pack";
import type { SkillPack } from "./pack";
import type { SkillWorkspaceState } from "./use-skill-workspace";
import type { z } from "zod";
import type { packConfirmResult, packReviewInput, packReviewResult } from "./pack";
import {
  exportTransition,
  initialExportState,
  initialPackFlow,
  isPackInstallBusy,
  packFlowTransition,
} from "./ui-fsm";

export type PackInput = z.infer<typeof packReviewInput>["source"];

type Review = z.infer<typeof packReviewResult>;

type Receipt = z.infer<typeof packConfirmResult>;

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

function PackContents({ pack, inspect }: { pack: SkillPack; inspect: boolean }) {
  return (
    <div className="sd-pack-contents">
      <h3>Pack contents</h3>
      <ul>
        {pack.skills.map((skill) => (
          <li key={skill.id}>
            <strong>{skill.id}</strong>
            <ul>
              {skill.files.map((file) => (
                <li key={file.path}>
                  {inspect ? (
                    <details>
                      <summary>
                        <code>{file.path}</code>
                      </summary>
                      <pre className="sd-file-content">{file.content}</pre>
                    </details>
                  ) : (
                    <code>{file.path}</code>
                  )}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
      {pack.prompts.length > 0 && (
        <div>
          <h3>Saved prompts</h3>
          <ul>
            {pack.prompts.map((prompt, index) => (
              <li key={`${index}:${prompt.title}`}>
                {inspect ? (
                  <details>
                    <summary>{prompt.title}</summary>
                    <pre className="sd-file-content">{prompt.body}</pre>
                  </details>
                ) : (
                  <span>{prompt.title}</span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

export function PackExplorer({
  source,
  invalidLink,
  onCancel,
  onChooseFile,
  state,
  onOpenCollection,
  onInstallBusy,
}: {
  source: PackInput | null;
  invalidLink: boolean;
  onCancel(): void;
  onChooseFile(): void;
  state: SkillWorkspaceState;
  onOpenCollection(receipt: Receipt): void;
  onInstallBusy(busy: boolean): void;
}) {
  const rpc = useRpc<typeof libraryRpc>();
  const [flow, dispatch] = useReducer(packFlowTransition, source, initialPackFlow);
  const mounted = useRef(true);
  const request = useRef(0);
  const activeTicket = useRef<number | null>(null);
  const onInstallBusyRef = useRef(onInstallBusy);
  onInstallBusyRef.current = onInstallBusy;

  const autoStarted = useRef<{
    source: PackInput;
    projectId: string;
    environmentId: string | null;
  } | null>(null);

  const canReview = state.workspace.projectId !== null && state.rootPath !== null;
  const { projectId, environmentId } = state.workspace;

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
    request.current += 1;
    activeTicket.current = null;
    dispatch({ type: "context_changed", source });
  }, [projectId, environmentId, source]);

  const startReview = useCallback(async () => {
    if (
      !source ||
      projectId === null ||
      !canReview ||
      activeTicket.current !== null ||
      (flow.kind !== "awaiting_workspace" && flow.kind !== "review_failed")
    )
      return;

    const ticket = ++request.current;
    activeTicket.current = ticket;
    dispatch({ type: "start_review", ticket, projectId, environmentId, canReview });

    try {
      const next = await rpc.call("packReview", { projectId, environmentId, source });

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
  }, [canReview, environmentId, flow.kind, projectId, rpc, source]);

  useEffect(() => {
    if (
      source === null ||
      projectId === null ||
      !canReview ||
      flow.kind !== "awaiting_workspace" ||
      activeTicket.current !== null
    )
      return;

    const previous = autoStarted.current;

    if (
      previous?.source === source &&
      previous.projectId === projectId &&
      previous.environmentId === environmentId
    )
      return;

    autoStarted.current = { source, projectId, environmentId };
    void startReview();
  }, [canReview, environmentId, flow.kind, projectId, source, startReview]);

  async function confirm() {
    if (
      flow.kind !== "reviewed" ||
      projectId === null ||
      flow.review.projectId !== projectId ||
      flow.review.environmentId !== environmentId ||
      activeTicket.current !== null
    )
      return;

    const currentReview = flow.review;
    const ticket = ++request.current;
    activeTicket.current = ticket;
    dispatch({ type: "start_install", ticket, projectId, environmentId });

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
    if (flow.kind === "reviewing" || flow.kind === "installing") return;
    request.current += 1;
    activeTicket.current = null;
    dispatch({ type: "cancel", source });
    onCancel();
  }

  const receipt = flow.kind === "installed" ? flow.receipt : null;

  const review: Review | null =
    flow.kind === "reviewed" || flow.kind === "installing" ? flow.review : null;

  const hasReview =
    review !== null && review.projectId === projectId && review.environmentId === environmentId;

  const reviewing = flow.kind === "reviewing";
  const installing = flow.kind === "installing";
  const error = flow.kind === "review_failed" || flow.kind === "reviewed" ? flow.error : "";

  return (
    <div className="sd-pack-review" data-drop-zone={source === null}>
      <p className="sd-kind">
        <Icon name="Archive" aria-hidden="true" />{" "}
        {source?.kind === "local" || source?.kind === "published" ? "Skill pack" : "Skill import"}
      </p>
      <h2 className="sd-title" data-sd-heading tabIndex={-1}>
        {receipt
          ? `${receipt.pack.title} is installed`
          : hasReview
            ? `Install ${review.pack.title}`
            : source
              ? "Review skill import"
              : "Import skills"}
      </h2>
      {receipt ? (
        <>
          <p className="sd-summary">
            Installed in{" "}
            {state.projectList.find((project) => project.id === receipt.projectId)?.name ??
              "the reviewed project"}
            .
          </p>
          <p className="sd-muted">
            Receipt <code>{receipt.receipt}</code>
          </p>
          <button
            className="sd-button sd-primary"
            type="button"
            onClick={() => onOpenCollection(receipt)}
          >
            Open collection
          </button>
        </>
      ) : (
        <>
          <div className="sd-pack-destination">
            <span>Destination</span>
            <strong>{state.project?.name ?? "Choose a project"}</strong>
            {state.rootPath && <code>{state.rootPath}</code>}
          </div>
          {hasReview ? (
            <>
              <p className="sd-summary">{review.pack.description}</p>
              <dl className="sd-meta">
                <dt>Source</dt>
                <dd>
                  {source?.kind === "marketplace" ? (
                    <UrlLink href={`https://omnyohq.com/explore/skills/source/${source.slug}`}>
                      Marketplace listing
                    </UrlLink>
                  ) : source?.kind === "published" ? (
                    "omnyohq.com"
                  ) : source?.kind === "markdown" ? (
                    source.filename
                  ) : (
                    "Local file"
                  )}
                </dd>
                <dt>Publisher</dt>
                <dd>{review.pack.publisher}</dd>
                <dt>Version</dt>
                <dd>{review.pack.version}</dd>
                <dt>License</dt>
                <dd>{review.pack.license}</dd>
                <dt>SHA-256</dt>
                <dd>
                  <code>{review.digest}</code>
                </dd>
              </dl>
              {review.destination === "installed" ? (
                <p className="sd-notice">
                  <strong>Installed</strong> This version already has a receipt.
                </p>
              ) : review.destination === "recoverable" ? (
                <p className="sd-notice">
                  Resume the previous installation with the same reviewed files.
                </p>
              ) : null}
              {source?.kind === "marketplace" && review.pack.publisher === "local" && (
                <p className="sd-notice">
                  This import contains only SKILL.md. Check the source for any required files or
                  setup.
                </p>
              )}
              <PackContents pack={review.pack} inspect />
              <div className="sd-actions">
                <button
                  className="sd-button sd-primary"
                  type="button"
                  onClick={() => void confirm()}
                  disabled={installing}
                >
                  {installing
                    ? "Installing…"
                    : review.destination === "installed"
                      ? "Open installed pack"
                      : review.destination === "recoverable"
                        ? "Resume install"
                        : `Install in ${state.project?.name ?? "project"}`}
                </button>
                <button className="sd-button" type="button" onClick={cancel} disabled={installing}>
                  Cancel
                </button>
              </div>
            </>
          ) : (
            <>
              {invalidLink && (
                <p role="alert" className="sd-notice">
                  This link is missing a valid skill ID and revision.
                </p>
              )}
              <p className="sd-summary">
                {source
                  ? "Confirm the destination, then review the files and prompts."
                  : "Drop a Markdown file or skill pack here."}
              </p>
              <div className="sd-actions">
                {source ? (
                  <>
                    <button
                      type="button"
                      className="sd-button sd-primary"
                      disabled={!canReview || reviewing}
                      onClick={() => void startReview()}
                    >
                      {reviewing ? "Preparing review…" : error ? "Retry review" : "Review pack"}
                    </button>
                    <button
                      type="button"
                      className="sd-button"
                      disabled={reviewing}
                      onClick={cancel}
                    >
                      Cancel
                    </button>
                  </>
                ) : (
                  <button className="sd-button sd-primary" type="button" onClick={onChooseFile}>
                    Choose file
                  </button>
                )}
              </div>
              {source && !canReview && (
                <p className="sd-muted">Select a project with a checkout to review this pack.</p>
              )}
            </>
          )}
        </>
      )}
      {error && (
        <p role="alert" className="sd-notice">
          {error}
        </p>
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
    <div className="sd-notice">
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
