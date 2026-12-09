import { LoadError } from "@omnyo/shared-ui/load-error";
import { CanvasLoadingSkeleton } from "./loading-skeleton";
import { useEffect, useMemo, useRef, useState } from "react";
import { z } from "zod";
import {
  bentoColumns,
  compositionSchema,
  nodeFieldsSchema,
  nodeTones,
  type Board,
  type CanvasNode,
  type Composition,
  type NodeFields,
  type NodeInspection,
} from "../contract";
import {
  changeFlow,
  draftChanged,
  draftFields,
  draftFor,
  evidenceFor,
  mergeDraft,
  selectedFlow,
  type NodeDraft,
} from "../lib/editor";
import { nodeBindingSchema, type SourceState } from "../source-contract";
import type { RenderVerification } from "../workspace-contract";
import type { EditorActions } from "./editor-actions";
import { errorSchema, failureText, FieldValue } from "./editor-value";
import { ItemShareButton } from "./item-share";

type BusyOp = "applying" | "reviewing" | "verifying" | "acting";

type InspectorSnapshot = {
  base: NodeInspection;
  draft: NodeDraft;
  reviewed: boolean;
};

type InspectorState =
  | { kind: "loading" }
  | { kind: "loadFailed"; error: string }
  | ({ kind: "ready"; error: string | null } & InspectorSnapshot)
  | ({ kind: "busy"; op: BusyOp; requestId: number } & InspectorSnapshot);

export function NodeInspector({
  node,
  board,
  sources,
  busy,
  actions,
}: {
  node: CanvasNode;
  board: Board;
  sources: SourceState[];
  busy: boolean;
  actions: EditorActions;
}) {
  const [state, setState] = useState<InspectorState>({ kind: "loading" });

  const [verification, setVerification] = useState<{
    scope: string;
    value: RenderVerification;
  } | null>(null);

  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
    };
  }, []);

  const disabled = busy || state.kind === "busy";

  const dirty =
    (state.kind === "ready" || state.kind === "busy") && draftChanged(state.base.node, state.draft);

  const currentRef = useRef({
    base: state.kind === "ready" || state.kind === "busy" ? state.base : null,
    dirty,
    nodeRevision: node.updatedRevision,
  });

  currentRef.current = {
    base: state.kind === "ready" || state.kind === "busy" ? state.base : null,
    dirty,
    nodeRevision: node.updatedRevision,
  };

  const inspectionRequest = useRef(0);
  const opRequestRef = useRef(0);
  const inspect = useRef(actions.inspect);
  inspect.current = actions.inspect;

  const boundSource = sources.find(
    (entry) => entry.source.definition.id === node.binding?.sourceId,
  );

  const verificationScope = JSON.stringify([
    board.revision,
    node.updatedRevision,
    node.binding ?? null,
    boundSource?.dataset?.revision ?? null,
    boundSource?.source.status ?? null,
    boundSource?.source.error ?? null,
    boundSource?.source.definition ?? null,
  ]);

  const verificationRequest = useRef({ scope: verificationScope });

  if (verificationRequest.current.scope !== verificationScope)
    verificationRequest.current = { scope: verificationScope };

  useEffect(() => {
    const existingBase = currentRef.current.base;

    if (
      currentRef.current.dirty ||
      (existingBase !== null && existingBase.node.updatedRevision >= node.updatedRevision)
    )
      return;

    let live = true;
    const request = ++inspectionRequest.current;
    inspect.current(node.id).then(
      (result) => {
        if (
          !live ||
          !mountedRef.current ||
          request !== inspectionRequest.current ||
          currentRef.current.dirty ||
          result.node.updatedRevision < currentRef.current.nodeRevision ||
          (currentRef.current.base?.node.updatedRevision ?? 0) > result.node.updatedRevision
        )
          return;
        setState({
          kind: "ready",
          base: result,
          draft: draftFor(result.node),
          reviewed: false,
          error: null,
        });
      },
      (failure) => {
        if (!live || !mountedRef.current || request !== inspectionRequest.current) return;
        const message = failureText(errorSchema.parse(failure));

        setState((current) =>
          current.kind === "loading" || current.kind === "loadFailed"
            ? { kind: "loadFailed", error: message }
            : { ...current, kind: "ready", error: message },
        );
      },
    );

    return () => {
      live = false;
    };
  }, [node.id, node.updatedRevision, dirty]);

  function update<Key extends keyof NodeDraft>(key: Key, value: NodeDraft[Key]) {
    setState((current) =>
      current.kind === "ready"
        ? { ...current, draft: { ...current.draft, [key]: value } }
        : current,
    );
  }

  async function retryInitialLoad() {
    if (state.kind !== "loadFailed" || busy) return;
    const request = ++inspectionRequest.current;
    setState({ kind: "loading" });

    try {
      const latest = await actions.inspect(node.id);

      if (!mountedRef.current || request !== inspectionRequest.current) return;

      if (latest.node.updatedRevision < currentRef.current.nodeRevision)
        throw new Error("The module changed while loading. Review latest again.");
      setState({
        kind: "ready",
        base: latest,
        draft: draftFor(latest.node),
        reviewed: false,
        error: null,
      });
      setVerification(null);
    } catch (failure) {
      if (!mountedRef.current) return;
      setState({ kind: "loadFailed", error: failureText(errorSchema.parse(failure)) });
    }
  }

  async function perform(
    op: BusyOp,
    action: (snapshot: InspectorSnapshot) => Promise<InspectorSnapshot | void>,
  ) {
    if (state.kind !== "ready" || busy) return;
    const requestId = ++opRequestRef.current;

    const snapshot: InspectorSnapshot = {
      base: state.base,
      draft: state.draft,
      reviewed: state.reviewed,
    };

    setState({ kind: "busy", op, requestId, ...snapshot });

    try {
      const updated = await action(snapshot);

      if (!mountedRef.current) return;

      setState((current) => {
        if (current.kind !== "busy" || current.requestId !== requestId) return current;

        return {
          kind: "ready",
          base: updated?.base ?? current.base,
          draft: updated?.draft ?? current.draft,
          reviewed: updated?.reviewed ?? current.reviewed,
          error: null,
        };
      });
    } catch (failure) {
      if (!mountedRef.current) return;
      const message = failureText(errorSchema.parse(failure));

      setState((current) => {
        if (current.kind !== "busy" || current.requestId !== requestId) return current;

        return {
          kind: "ready",
          base: current.base,
          draft: current.draft,
          reviewed: current.reviewed,
          error: message,
        };
      });
    }
  }

  async function reviewLatest(
    snapshot: InspectorSnapshot,
    discard = false,
  ): Promise<InspectorSnapshot> {
    const request = ++inspectionRequest.current;
    const latest = await actions.inspect(node.id);

    if (request !== inspectionRequest.current) return snapshot;

    if (latest.node.updatedRevision < currentRef.current.nodeRevision)
      throw new Error("The module changed while loading. Review latest again.");

    setVerification(null);

    return {
      base: latest,
      draft: discard
        ? draftFor(latest.node)
        : mergeDraft(snapshot.base.node, snapshot.draft, latest.node),
      reviewed: !discard,
    };
  }

  async function apply(
    snapshot: InspectorSnapshot,
    fields?: NodeFields,
  ): Promise<InspectorSnapshot> {
    const changes = fields ?? draftFields(snapshot.base.node, snapshot.draft, sources);

    if (!Object.keys(changes).length) return snapshot;

    const expectedVersions = Object.fromEntries(
      Object.keys(changes).map((field) => [field, snapshot.base.fieldVersions[field] ?? 0]),
    );

    inspectionRequest.current += 1;
    await actions.edit({
      id: node.id,
      fields: changes,
      expectedVersions,
      label: `Edit ${snapshot.base.node.title ?? node.id}`,
    });

    try {
      const request = ++inspectionRequest.current;
      const latest = await actions.inspect(node.id);

      if (request !== inspectionRequest.current) return snapshot;

      if (latest.node.updatedRevision < currentRef.current.nodeRevision)
        throw new Error("The saved module changed again.");
      setVerification(null);

      return {
        base: latest,
        draft: fields
          ? mergeDraft(snapshot.base.node, snapshot.draft, latest.node)
          : draftFor(latest.node),
        reviewed: false,
      };
    } catch {
      throw new Error("Change saved. Review latest to reload the editor.");
    }
  }

  if (state.kind === "loading" || state.kind === "loadFailed")
    return (
      <div className="cnv-editor-form">
        {state.kind === "loadFailed" ? (
          <LoadError
            title="Couldn't load module"
            message={state.error}
            onRetry={() => void retryInitialLoad()}
            retryLabel="Review latest"
            retryDisabled={disabled}
          />
        ) : (
          <>
            <CanvasLoadingSkeleton label="module" variant="form" />
            <button type="button" className="cnv-button" disabled>
              Review latest
            </button>
          </>
        )}
      </div>
    );

  const { base, draft, reviewed } = state;
  const error = state.kind === "ready" ? state.error : null;
  const submitting = state.kind === "busy" && state.op === "applying";

  const bindingColumns =
    sources.find((entry) => entry.source.definition.id === draft.bindingSource)?.dataset?.columns ??
    [];

  let currentFields: NodeFields = {};

  try {
    currentFields = draftFields(base.node, draft, sources);
  } catch {
    currentFields = {};
  }

  const evidenceIds = [
    ...new Set([...sources.map((entry) => entry.source.definition.id), ...draft.evidenceSources]),
  ];

  return (
    <form
      className="cnv-editor-form"
      onSubmit={(event) => {
        event.preventDefault();

        if (!disabled && dirty) void perform("applying", (snapshot) => apply(snapshot));
      }}
    >
      {node.updatedRevision > base.node.updatedRevision ? (
        <p className="m-0 text-[var(--warning-text)] text-xs leading-normal">
          Newer changes are available. Your draft is kept.
        </p>
      ) : null}
      <ErrorBanner error={error} />
      <div className="cnv-editor-actions">
        <button
          type="button"
          className="cnv-button"
          disabled={disabled}
          onClick={() => void perform("reviewing", (snapshot) => reviewLatest(snapshot))}
        >
          Review latest
        </button>
        {dirty ? (
          <button
            type="button"
            className="cnv-button"
            disabled={disabled}
            onClick={() => void perform("reviewing", (snapshot) => reviewLatest(snapshot, true))}
          >
            Discard draft
          </button>
        ) : null}
      </div>
      {reviewed && dirty ? (
        <div className="grid gap-3 mt-3 text-xs" aria-label="Current values and your draft">
          <p className="cnv-muted">Your draft is kept. Review these values before applying.</p>
          {Object.entries(currentFields).map(([field, value]) => (
            <div key={field}>
              <strong>{field}</strong>
              <div className="cnv-before">
                <span className="text-muted-foreground text-xs font-medium">Current</span>
                <FieldValue value={base.node[nodeFieldsSchema.keyof().parse(field)]} />
              </div>
              <div className="cnv-after">
                <span className="text-muted-foreground text-xs font-medium">Your draft</span>
                <FieldValue value={value} />
              </div>
            </div>
          ))}
        </div>
      ) : null}
      <fieldset className="grid min-w-0 m-0 p-0 gap-4 border-0" disabled={disabled}>
        <label className="cnv-field">
          Title
          <input
            aria-label="Title"
            maxLength={120}
            value={draft.title}
            onChange={(event) => update("title", event.target.value)}
          />
        </label>
        <label className="cnv-field">
          Notes
          <textarea
            aria-label="Notes"
            rows={3}
            value={draft.body}
            onChange={(event) => update("body", event.target.value)}
          />
        </label>
        <div className="grid grid-cols-2 items-start gap-3 min-w-0">
          <label className="cnv-field">
            Tone
            <select
              aria-label="Tone"
              value={draft.tone}
              onChange={(event) => update("tone", z.enum(nodeTones).parse(event.target.value))}
            >
              {nodeTones.map((tone) => (
                <option key={tone} value={tone}>
                  {tone[0]?.toUpperCase()}
                  {tone.slice(1)}
                </option>
              ))}
            </select>
          </label>
          <label className="cnv-field">
            Width
            <input
              aria-label="Width"
              type="number"
              min={240}
              max={1600}
              placeholder="Flow width"
              value={draft.width}
              onChange={(event) => update("width", event.target.value)}
            />
            <small>Blank uses the flow width.</small>
          </label>
        </div>
        {node.kind === "link" || node.kind === "file" ? (
          <label className="cnv-field">
            Link or file path
            <input
              aria-label="Link or file path"
              value={draft.href}
              onChange={(event) => update("href", event.target.value)}
            />
          </label>
        ) : null}
        <fieldset className="cnv-editor-section">
          <legend>Connected data</legend>
          <label className="cnv-field">
            Source
            <select
              aria-label="Connected source"
              value={draft.bindingSource}
              onChange={(event) => update("bindingSource", event.target.value)}
            >
              <option value="">No data binding</option>
              {sources.map((entry) => (
                <option key={entry.source.definition.id} value={entry.source.definition.id}>
                  {entry.source.definition.title}
                </option>
              ))}
              {draft.bindingSource &&
              !sources.some((entry) => entry.source.definition.id === draft.bindingSource) ? (
                <option value={draft.bindingSource}>{draft.bindingSource} · unavailable</option>
              ) : null}
            </select>
          </label>
          {draft.bindingSource ? (
            <>
              <div className="grid grid-cols-2 items-start gap-3 min-w-0">
                <label className="cnv-field">
                  View
                  <select
                    aria-label="Data view"
                    value={draft.bindingView}
                    onChange={(event) =>
                      update("bindingView", nodeBindingSchema.shape.view.parse(event.target.value))
                    }
                  >
                    {["metric", "bar", "line", "table", "html"].map((value) => (
                      <option key={value} value={value}>
                        {value}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="cnv-field">
                  Format
                  <select
                    aria-label="Value format"
                    value={draft.bindingFormat}
                    onChange={(event) =>
                      update(
                        "bindingFormat",
                        event.target.value === "percent"
                          ? "percent"
                          : event.target.value === "currency"
                            ? "currency"
                            : "number",
                      )
                    }
                  >
                    <option value="number">Number</option>
                    <option value="percent">Percent</option>
                    <option value="currency">Currency</option>
                  </select>
                </label>
              </div>
              <div className="grid grid-cols-2 items-start gap-3 min-w-0">
                <label className="cnv-field">
                  Labels
                  <input
                    list={`columns-${node.id}`}
                    value={draft.bindingX}
                    onChange={(event) => update("bindingX", event.target.value)}
                  />
                </label>
                <label className="cnv-field">
                  Values
                  <input
                    list={`columns-${node.id}`}
                    value={draft.bindingY}
                    onChange={(event) => update("bindingY", event.target.value)}
                  />
                </label>
              </div>
              <datalist id={`columns-${node.id}`}>
                {bindingColumns.map((column) => (
                  <option key={column.key} value={column.key}>
                    {column.label}
                  </option>
                ))}
              </datalist>
            </>
          ) : null}
        </fieldset>
        {node.kind === "html" ? (
          <details className="cnv-editor-section">
            <summary>HTML and zoom views</summary>
            <label className="cnv-field">
              HTML
              <textarea
                aria-label="HTML"
                data-code="true"
                rows={10}
                spellCheck={false}
                value={draft.html}
                onChange={(event) => update("html", event.target.value)}
              />
            </label>
            <label className="cnv-field">
              Overview
              <textarea
                aria-label="Overview HTML"
                data-code="true"
                rows={4}
                spellCheck={false}
                value={draft.overview}
                onChange={(event) => update("overview", event.target.value)}
              />
            </label>
            <label className="cnv-field">
              Evidence
              <textarea
                aria-label="Evidence HTML"
                data-code="true"
                rows={5}
                spellCheck={false}
                value={draft.viewEvidence}
                onChange={(event) => update("viewEvidence", event.target.value)}
              />
              <small>Blank uses the primary HTML.</small>
            </label>
            <label className="cnv-field">
              Sources
              <textarea
                aria-label="Sources HTML"
                data-code="true"
                rows={4}
                spellCheck={false}
                value={draft.sources}
                onChange={(event) => update("sources", event.target.value)}
              />
            </label>
          </details>
        ) : null}
        {evidenceIds.length ? (
          <fieldset className="cnv-editor-section">
            <legend>Evidence references</legend>
            {evidenceIds.map((id) => (
              <label key={id} className="cnv-evidence-choice">
                <input
                  type="checkbox"
                  checked={draft.evidenceSources.includes(id)}
                  onChange={(event) =>
                    update(
                      "evidenceSources",
                      event.target.checked
                        ? [...draft.evidenceSources, id]
                        : draft.evidenceSources.filter((value) => value !== id),
                    )
                  }
                />
                {sources.find((entry) => entry.source.definition.id === id)?.source.definition
                  .title ?? `${id} · unavailable`}
              </label>
            ))}
            {draft.evidenceSources.length ? (
              <button
                type="button"
                className="cnv-button"
                disabled={disabled}
                onClick={() =>
                  void perform("applying", (snapshot) =>
                    apply(snapshot, {
                      evidence: evidenceFor(snapshot.draft.evidenceSources, sources, true),
                    }),
                  )
                }
              >
                Mark evidence reviewed
              </button>
            ) : null}
          </fieldset>
        ) : null}
      </fieldset>
      <div className="cnv-editor-actions">
        <button
          type="submit"
          className="cnv-button"
          data-variant="primary"
          disabled={disabled || !dirty}
        >
          {submitting ? "Applying…" : "Apply change"}
        </button>
        <button
          type="button"
          className="cnv-button"
          disabled={disabled}
          onClick={() =>
            void perform("verifying", async () => {
              const request = verificationRequest.current;
              const result = await actions.verify(node.id);

              if (mountedRef.current && request === verificationRequest.current)
                setVerification({ scope: verificationScope, value: result });
            })
          }
        >
          Verify render
        </button>
      </div>
      {verification?.scope === verificationScope ? (
        <Verification value={verification.value} />
      ) : null}
      {board.composition ? (
        <FlowEditor
          composition={board.composition}
          nodeId={node.id}
          busy={disabled}
          onCompose={actions.compose}
        />
      ) : null}
      <div className="cnv-editor-actions" aria-label="Module actions">
        <button
          type="button"
          className="cnv-button"
          disabled={disabled}
          onClick={() => actions.reference(node)}
        >
          Reference
        </button>
        <button
          type="button"
          className="cnv-button"
          disabled={disabled}
          onClick={() => void perform("acting", () => actions.pin(node))}
        >
          {node.pinned ? "Unpin" : "Pin"}
        </button>
        {node.position ? (
          <button
            type="button"
            className="cnv-button"
            disabled={disabled}
            onClick={() => void perform("acting", () => actions.resetPosition(node))}
          >
            Reset position
          </button>
        ) : null}
        <button
          type="button"
          className="cnv-button"
          disabled={disabled || dirty}
          onClick={() => void perform("acting", () => actions.duplicate(node.id))}
        >
          Duplicate
        </button>
        <button
          type="button"
          className="cnv-button"
          disabled={disabled || dirty}
          onClick={() => void perform("acting", () => actions.hide(node))}
        >
          Hide
        </button>
        {!node.conversation && board.threadId ? (
          <ItemShareButton
            boardThreadId={board.threadId}
            nodeId={node.id}
            nodeTitle={node.title}
            disabled={disabled}
            variant="inspector"
          />
        ) : null}
      </div>
    </form>
  );
}

function Verification({ value }: { value: RenderVerification }) {
  const ready = value.current && value.report?.ready === true;

  return (
    <div
      className="cnv-verification"
      data-state={
        ready && !value.issues.length ? "verified" : value.issues.length ? "failed" : "pending"
      }
      role="status"
    >
      <strong>
        {value.report === null
          ? "Not reported"
          : !value.current
            ? "Stale render"
            : !value.report.ready
              ? "Waiting for render"
              : "Current render"}
      </strong>
      {value.report ? (
        <span>
          {Math.round(value.report.bounds.width)} × {Math.round(value.report.bounds.height)} ·{" "}
          {Math.round(value.report.zoom * 100)}% zoom · {value.report.view}
        </span>
      ) : null}
      {value.issues.map((issue) => (
        <p key={issue}>{issue}</p>
      ))}
      {value.report?.text ? (
        <details>
          <summary>Rendered text</summary>
          <p>{value.report.text}</p>
        </details>
      ) : null}
    </div>
  );
}

function ErrorBanner({ error }: { error: string | null }) {
  return error ? (
    <p
      className="m-0 text-destructive-text text-xs leading-normal [overflow-wrap:anywhere]"
      role="alert"
    >
      {error}
    </p>
  ) : null;
}

interface FlowDraft {
  flow: "row" | "column" | "wrap" | "bento";
  gap: string;
  weight: string;
  span: string;
  columns: string;
}

type FlowSaveStatus = { kind: "idle"; error: string | null } | { kind: "saving" };

interface FlowEditorState {
  base: Composition;
  draft: FlowDraft;
  status: FlowSaveStatus;
}

function flowDraftFrom(composition: Composition, nodeId: string): FlowDraft {
  const initial = selectedFlow(composition.root, nodeId);

  return {
    flow: initial?.parent.flow ?? "row",
    gap: String(initial?.parent.gap ?? 24),
    weight: String(initial?.leaf.weight ?? 1),
    span: String(initial?.leaf.span ?? 1),
    columns: String(initial?.parent.columns ?? bentoColumns),
  };
}

function FlowEditor({
  composition,
  nodeId,
  busy,
  onCompose,
}: {
  composition: Composition;
  nodeId: string;
  busy: boolean;
  onCompose(value: Composition): Promise<void>;
}) {
  const selected = selectedFlow(composition.root, nodeId);

  const [state, setState] = useState<FlowEditorState>(() => ({
    base: composition,
    draft: flowDraftFrom(composition, nodeId),
    status: { kind: "idle", error: null },
  }));

  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
    };
  }, []);

  const initial = selectedFlow(state.base.root, nodeId);

  const changed = useMemo(() => {
    if (!initial) return false;

    return (
      state.draft.flow !== initial.parent.flow ||
      state.draft.gap !== String(initial.parent.gap ?? 24) ||
      state.draft.weight !== String(initial.leaf.weight ?? 1) ||
      state.draft.span !== String(initial.leaf.span ?? 1) ||
      state.draft.columns !== String(initial.parent.columns ?? bentoColumns)
    );
  }, [initial, state.draft]);

  const stale = useMemo(
    () => JSON.stringify(state.base) !== JSON.stringify(composition),
    [state.base, composition],
  );

  if (!selected || !initial) return null;

  const processing = state.status.kind === "saving";
  const error = state.status.kind === "idle" ? state.status.error : null;

  function updateDraft<Key extends keyof FlowDraft>(key: Key, value: FlowDraft[Key]) {
    setState((current) => ({ ...current, draft: { ...current.draft, [key]: value } }));
  }

  function review() {
    setState({
      base: composition,
      draft: flowDraftFrom(composition, nodeId),
      status: { kind: "idle", error: null },
    });
  }

  async function save(direction = 0) {
    if (state.status.kind === "saving") return;
    setState((current) => ({ ...current, status: { kind: "saving" } }));

    try {
      if (stale) throw new Error("The layout changed. Review the latest layout before applying.");

      const next = compositionSchema.parse(
        changeFlow(
          state.base,
          nodeId,
          {
            flow: state.draft.flow,
            gap: Number(state.draft.gap),
            weight: Number(state.draft.weight),
            span: Math.min(Number(state.draft.span), Number(state.draft.columns)),
            columns: Number(state.draft.columns),
          },
          direction,
        ),
      );

      await onCompose(next);

      if (!mountedRef.current) return;
      setState({
        base: next,
        draft: flowDraftFrom(next, nodeId),
        status: { kind: "idle", error: null },
      });
    } catch (failure) {
      if (!mountedRef.current) return;
      setState((current) => ({
        ...current,
        status: { kind: "idle", error: failureText(errorSchema.parse(failure)) },
      }));
    }
  }

  return (
    <fieldset className="cnv-editor-section" disabled={busy || processing}>
      <legend>Layout</legend>
      {stale ? (
        <p className="m-0 text-[var(--warning-text)] text-xs leading-normal">
          The board layout changed.
        </p>
      ) : null}
      <div className="grid grid-cols-2 items-start gap-3 min-w-0">
        <label className="cnv-field">
          Group flow
          <select
            aria-label="Group flow"
            value={state.draft.flow}
            onChange={(event) =>
              updateDraft(
                "flow",
                event.target.value === "column"
                  ? "column"
                  : event.target.value === "wrap"
                    ? "wrap"
                    : event.target.value === "bento"
                      ? "bento"
                      : "row",
              )
            }
          >
            <option value="row">Row</option>
            <option value="column">Column</option>
            <option value="wrap">Wrap</option>
            <option value="bento">Bento</option>
          </select>
        </label>
        <label className="cnv-field">
          Gap
          <input
            aria-label="Group gap"
            type="number"
            min={0}
            max={120}
            value={state.draft.gap}
            onChange={(event) => updateDraft("gap", event.target.value)}
          />
        </label>
      </div>
      {state.draft.flow === "bento" ? (
        <div className="grid grid-cols-2 items-start gap-3 min-w-0">
          <label className="cnv-field">
            Columns
            <input
              aria-label="Bento columns"
              type="number"
              min={1}
              max={6}
              value={state.draft.columns}
              onChange={(event) => updateDraft("columns", event.target.value)}
            />
          </label>
          <label className="cnv-field">
            Span
            <input
              aria-label="Bento span"
              type="number"
              min={1}
              max={Number(state.draft.columns) || bentoColumns}
              value={state.draft.span}
              onChange={(event) => updateDraft("span", event.target.value)}
            />
          </label>
        </div>
      ) : (
        <label className="cnv-field">
          Relative width
          <input
            aria-label="Relative width"
            type="number"
            min={0.25}
            max={8}
            step={0.25}
            value={state.draft.weight}
            onChange={(event) => updateDraft("weight", event.target.value)}
          />
        </label>
      )}
      <ErrorBanner error={error} />
      <div className="cnv-editor-actions">
        <button
          type="button"
          className="cnv-button"
          disabled={busy || processing || !changed}
          onClick={() => void save()}
        >
          Apply layout
        </button>
        <button type="button" className="cnv-button" disabled={busy || processing} onClick={review}>
          Review layout
        </button>
        <button
          type="button"
          className="cnv-button"
          disabled={busy || processing || changed || selected.index === 0}
          onClick={() => void save(-1)}
        >
          Earlier
        </button>
        <button
          type="button"
          className="cnv-button"
          disabled={
            busy || processing || changed || selected.index === selected.parent.children.length - 1
          }
          onClick={() => void save(1)}
        >
          Later
        </button>
      </div>
    </fieldset>
  );
}
