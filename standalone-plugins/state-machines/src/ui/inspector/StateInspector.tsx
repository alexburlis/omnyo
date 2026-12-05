import { experimental_Icon as Icon } from "@omnyo/plugin-sdk/app";
import { type ReactNode, useMemo, useState } from "react";

import type {
  AgentDraftState,
  ArgvPart,
  CommandDraftState,
  ContextSchema,
  DraftState,
  DraftTransition,
  Effect,
  EnvironmentOption,
  GraphDefinition,
  ManualDraftState,
  Problem,
  ResultOutcome,
  WaitDraftState,
} from "../data/contract.js";
import {
  type EditOperation,
  renameStateIdOperation,
  setInitialOperation,
  updateStateOperation,
} from "../graph/edit-model.js";
import { analyzeFlow, isExceptionTrigger } from "../graph/flow.js";
import { edgeLabel, guardSummary, KIND_LABEL, triggerLabel } from "../graph/labels.js";
import { isFailureEnd, KindGlyph } from "../kind.js";
import { Button, Dialog } from "../primitives.js";
import {
  CommitInput,
  CommitTextarea,
  DurationField,
  IconButton,
  KvGrid,
  KvRow,
  problemFor,
  RadioField,
  Section,
  SelectField,
} from "./fields.js";
import { contextPaths } from "./GuardBuilder.js";
import { ModelField, PermissionField } from "./ModelField.js";

export interface StateInspectorProps {
  state: DraftState;
  stateIndex: number;
  editable: boolean;
  published: boolean;
  isInitial: boolean;
  problems: readonly Problem[];
  outgoing: readonly DraftTransition[];
  incoming: readonly DraftTransition[];
  edgeLabels: Readonly<Record<string, string>>;
  stateTitles: ReadonlyMap<string, string>;
  contextSchema: ContextSchema;
  environments: readonly EnvironmentOption[] | undefined;
  projectId: string | null;
  standingAuthority: { reference: string; scope: string } | null;
  /**
   * The whole machine. When given, transition rows show each neighbour's
   * kind glyph and exception exits are grouped with `analyzeFlow`; without it
   * rows fall back to the trigger alone.
   */
  definition?: GraphDefinition;
  /** Read-only labels for environment ids the `environments` list lacks. */
  environmentLabels?: ReadonlyMap<string, string>;
  /** Rendered right after the header (live "Now" card, attention). */
  beforeSections?: ReactNode;
  /** Rendered after the transition lists, before execution details. */
  afterSections?: ReactNode;
  dispatch(operation: EditOperation): void;
  onSelectTransition(id: string): void;
  onAddTransition(): void;
  onReorder(id: string, direction: -1 | 1): void;
  titleRef?: (element: HTMLInputElement | null) => void;
}

const EFFECT_OPTIONS: { value: Effect; label: string }[] = [
  { value: "local-read", label: "Reads local files" },
  { value: "local-edit", label: "Edits local files" },
  { value: "external-read", label: "Reads external services" },
  { value: "external-write", label: "Changes external services" },
];

function formatArgvPart(part: ArgvPart): string {
  if ("contextPath" in part) return `{{context.${part.contextPath}}}`;

  if (part.literal.length === 0) return '""';

  return /[\s"'\\]/u.test(part.literal) ? JSON.stringify(part.literal) : part.literal;
}

function outcomeFields(outcome: ResultOutcome): string {
  if (outcome.fields.length === 0) return "no fields";

  return outcome.fields
    .map((field) => `${field.name}${field.required ? "" : "?"}: ${field.schema.type}`)
    .join(", ");
}

function environmentLabel(
  environmentId: string | null,
  environments: readonly EnvironmentOption[] | undefined,
  labels: ReadonlyMap<string, string> | undefined,
): string {
  if (environmentId === null) return "Not set";

  return (
    environments?.find((environment) => environment.environmentId === environmentId)?.label ??
    labels?.get(environmentId) ??
    environmentId
  );
}

function formatEvery(ms: number): string {
  if (ms < 60_000) return `${Math.round(ms / 1000)} s`;

  if (ms >= 3_600_000 && ms % 3_600_000 === 0) return `${ms / 3_600_000} h`;

  return `${Math.round(ms / 60_000)} min`;
}

function AuthorityBanner({
  standingAuthority,
}: {
  standingAuthority: { reference: string; scope: string } | null;
}) {
  if (standingAuthority !== null) {
    return (
      <p className="stm-authority stm-authority--covered">
        <Icon name="SecurityCheck" fallback="CircleCheck" aria-hidden />
        <span>
          Covered by existing standing authority:{" "}
          <code className="font-mono">{standingAuthority.reference}</code> · scope{" "}
          {standingAuthority.scope}
        </span>
      </p>
    );
  }

  return (
    <blockquote className="stm-authority">
      Steps that change external services need an approval Omnyo can verify came from you. That
      isn't available yet, so this step will stop and ask for authority (AUTHORITY_REQUIRED).
    </blockquote>
  );
}

function StateHeader({ state, isInitial }: { state: DraftState; isInitial: boolean }) {
  const subtitle = state.kind === "end" ? "" : state.subtitle.trim();

  return (
    <header className="stm-inspector-header stm-state-header">
      <KindGlyph kind={state.kind} failure={isFailureEnd(state)} size="lg" />
      <div className="stm-state-header-text">
        <h2 className="stm-inspector-title">{state.title}</h2>
        {subtitle.length > 0 ? <p className="stm-inspector-subtitle">{subtitle}</p> : null}
        <div className="stm-meta-row">
          <span className="stm-meta-chip">{KIND_LABEL[state.kind]}</span>
          {isInitial ? <span className="stm-meta-chip stm-meta-chip--start">Start</span> : null}
          <code className="stm-state-id" title="State id">
            {state.id}
          </code>
        </div>
      </div>
    </header>
  );
}

/** Edge grouping and neighbour lookup shared by both inspector modes. */
function useNeighbours(props: StateInspectorProps) {
  const { definition, state } = props;

  const flow = useMemo(
    () => (definition === undefined ? null : analyzeFlow(definition)),
    [definition],
  );

  const states = useMemo(
    () => new Map((definition?.states ?? []).map((item) => [item.id, item])),
    [definition],
  );

  const isException = (edge: DraftTransition): boolean =>
    flow === null
      ? isExceptionTrigger(edge.trigger)
      : flow.tier.get(edge.id) === "secondary" && !flow.offPath.has(state.id);

  return { states, isException };
}

function TransitionRow({
  edge,
  otherId,
  direction,
  exception,
  props,
  states,
}: {
  edge: DraftTransition;
  otherId: string | null;
  direction: "out" | "in";
  exception: boolean;
  props: StateInspectorProps;
  states: ReadonlyMap<string, DraftState>;
}) {
  const label = props.edgeLabels[edge.id] ?? triggerLabel(edge.trigger);
  const guard = guardSummary(edge.guard);
  const other = otherId === null ? undefined : states.get(otherId);

  const otherTitle = otherId === null ? "no target" : (props.stateTitles.get(otherId) ?? otherId);

  const name =
    direction === "out"
      ? `${edgeLabel(edge, props.edgeLabels)} → ${otherTitle}`
      : `${otherTitle} on ${edgeLabel(edge, props.edgeLabels)}`;

  const pill = (
    <span className="stm-trigger-pill" title={guard.length > 0 ? `${label} if ${guard}` : label}>
      {guard.length > 0 ? <span className="stm-trigger-if">if</span> : null}
      <span className="stm-trigger-text">{label}</span>
    </span>
  );

  const target = (
    <span className="stm-next-target">
      {other === undefined ? null : (
        <KindGlyph kind={other.kind} failure={isFailureEnd(other)} size="sm" />
      )}
      <span className={`stm-next-title${otherId === null ? " stm-next-title--none" : ""}`}>
        {otherTitle}
      </span>
    </span>
  );

  return (
    <button
      type="button"
      className={`stm-next-row${exception ? " stm-next-row--alt" : ""}`}
      aria-label={name}
      onClick={() => props.onSelectTransition(edge.id)}
    >
      {direction === "out" ? (
        <>
          {pill}
          <Icon name="ArrowRight" fallback="ChevronRight" aria-hidden className="stm-next-arrow" />
          {target}
        </>
      ) : (
        <>
          {target}
          {pill}
        </>
      )}
    </button>
  );
}

function ComesFrom(props: StateInspectorProps & { states: ReadonlyMap<string, DraftState> }) {
  return (
    <Section title="Comes from" defaultOpen={false} aside={<Count value={props.incoming.length} />}>
      {props.incoming.length === 0 ? <p className="stm-empty-text">Nothing leads here.</p> : null}
      <ul className="stm-next-list">
        {props.incoming.map((edge) => (
          <li key={edge.id}>
            <TransitionRow
              edge={edge}
              otherId={edge.from}
              direction="in"
              exception={false}
              props={props}
              states={props.states}
            />
          </li>
        ))}
      </ul>
    </Section>
  );
}

function Count({ value }: { value: number }) {
  return value === 0 ? null : <span className="stm-count">{value}</span>;
}

function ReadOnlyTransitions(props: StateInspectorProps) {
  const { states, isException } = useNeighbours(props);
  const sorted = [...props.outgoing].sort((a, b) => a.priority - b.priority);
  const main = sorted.filter((edge) => !isException(edge));
  const exceptions = sorted.filter(isException);

  return (
    <>
      <Section title="Next" collapsible={false}>
        {sorted.length === 0 ? (
          <p className="stm-empty-text">
            {props.state.kind === "end"
              ? "Nothing. The instance ends here."
              : "No transitions yet."}
          </p>
        ) : null}
        {main.length > 0 ? (
          <ul className="stm-next-list">
            {main.map((edge) => (
              <li key={edge.id}>
                <TransitionRow
                  edge={edge}
                  otherId={edge.to}
                  direction="out"
                  exception={false}
                  props={props}
                  states={states}
                />
              </li>
            ))}
          </ul>
        ) : null}
        {exceptions.length > 0 ? (
          <div className="stm-exception-group">
            <p className="stm-exception-heading">If something goes wrong</p>
            <ul className="stm-next-list">
              {exceptions.map((edge) => (
                <li key={edge.id}>
                  <TransitionRow
                    edge={edge}
                    otherId={edge.to}
                    direction="out"
                    exception
                    props={props}
                    states={states}
                  />
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </Section>
      <ComesFrom {...props} states={states} />
    </>
  );
}

function EditableTransitions(props: StateInspectorProps) {
  const { states, isException } = useNeighbours(props);
  const sorted = [...props.outgoing].sort((a, b) => a.priority - b.priority);

  return (
    <>
      <Section title="Next" aside={<Count value={sorted.length} />}>
        {sorted.length === 0 ? <p className="stm-empty-text">None yet.</p> : null}
        {sorted.length > 0 ? (
          <ol className="stm-next-list">
            {sorted.map((edge, index) => (
              <li key={edge.id} className="stm-next-item">
                <TransitionRow
                  edge={edge}
                  otherId={edge.to}
                  direction="out"
                  exception={isException(edge)}
                  props={props}
                  states={states}
                />
                <span className="stm-row-actions">
                  <IconButton
                    icon="ArrowUp"
                    label="Move up"
                    disabled={index === 0}
                    onClick={() => props.onReorder(edge.id, -1)}
                  />
                  <IconButton
                    icon="ArrowDown"
                    label="Move down"
                    disabled={index === sorted.length - 1}
                    onClick={() => props.onReorder(edge.id, 1)}
                  />
                </span>
              </li>
            ))}
          </ol>
        ) : null}
        {sorted.length > 1 ? (
          <p className="stm-field-hint">Checked top to bottom; the first match wins.</p>
        ) : null}
        {props.state.kind === "end" ? null : (
          <div>
            <Button variant="ghost" icon="Plus" onClick={props.onAddTransition}>
              Add transition
            </Button>
          </div>
        )}
      </Section>
      <ComesFrom {...props} states={states} />
    </>
  );
}

export function StateInspector(props: StateInspectorProps) {
  if (!props.editable) return <ReadOnlyStateInspector {...props} />;

  return <EditableStateInspector {...props} />;
}

function WaitPhrase({ triggers }: { triggers: WaitDraftState["triggers"] }) {
  if (triggers.length === 0) return <p className="stm-empty-text">No triggers.</p>;

  const parts = triggers.map((trigger, index) => {
    const first = index === 0;

    if (trigger.kind === "check")
      return (
        <span key={index}>
          {first ? "Every" : "every"} {formatEvery(trigger.everyMs)}
        </span>
      );

    return (
      <span key={index}>
        {first ? "When" : "when"} <code className="stm-inline-code">{trigger.eventType}</code>{" "}
        arrives
      </span>
    );
  });

  return (
    <p className="stm-insp-text">
      {parts.map((part, index) => (
        <span key={index}>
          {index === 0 ? null : ", or "}
          {part}
        </span>
      ))}
    </p>
  );
}

function PromptPreview({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false);
  const long = text.length > 280 || text.split("\n").length > 5;

  return (
    <div className="stm-prompt">
      <p className={`stm-prompt-text${long && !expanded ? " stm-prompt-text--clamped" : ""}`}>
        {text}
      </p>
      {long ? (
        <button
          type="button"
          className="stm-text-button"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? "Show less" : "Show full prompt"}
        </button>
      ) : null}
    </div>
  );
}

function OutcomeChips({ outcomes }: { outcomes: readonly ResultOutcome[] }) {
  if (outcomes.length === 0) return null;

  return (
    <div className="stm-insp-group">
      <p className="stm-micro-label">Reports one of</p>
      <ul className="stm-chip-list">
        {outcomes.map((outcome) => (
          <li key={outcome.name} className="stm-token">
            {outcome.name}
          </li>
        ))}
      </ul>
    </div>
  );
}

function WhatItDoes(props: StateInspectorProps) {
  const { state } = props;

  return (
    <Section title="What it does" collapsible={false}>
      {state.kind === "command" ? (
        <pre className="stm-code-block">
          {state.action.argv.length > 0
            ? state.action.argv.map(formatArgvPart).join(" ")
            : "No command configured."}
        </pre>
      ) : null}
      {state.kind === "agent" ? (
        <>
          <div className="stm-chip-list">
            {state.action.execution === null ? (
              <span className="stm-token stm-token--muted">No model chosen</span>
            ) : (
              <span
                className="stm-token stm-token--model"
                title={`${state.action.execution.providerId} / ${state.action.execution.model}`}
              >
                <Icon name="Bot" fallback="Circle" aria-hidden />
                {state.action.execution.model}
                <span className="stm-token-meta">{state.action.execution.reasoningLevel}</span>
              </span>
            )}
          </div>
          {state.action.prompt ? (
            <PromptPreview text={state.action.prompt} />
          ) : (
            <p className="stm-empty-text">No prompt yet.</p>
          )}
          <OutcomeChips outcomes={state.action.result.outcomes} />
        </>
      ) : null}
      {state.kind === "wait" ? <WaitPhrase triggers={state.triggers} /> : null}
      {state.kind === "manual" ? (
        <>
          {state.prompt.trim().length > 0 ? (
            <p className="stm-insp-text stm-insp-text--prose">{state.prompt}</p>
          ) : null}
          {state.decisions.length > 0 ? (
            <div className="stm-insp-group">
              <p className="stm-micro-label">A person chooses</p>
              <ul className="stm-decision-list">
                {state.decisions.map((decision) => (
                  <li key={decision.id} title={`decision.${decision.id}`}>
                    <span className="stm-decision-label">{decision.label}</span>
                    {decision.evidenceRequired ? (
                      <span className="stm-decision-note">evidence required</span>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </>
      ) : null}
      {state.kind === "choice" ? (
        <p className="stm-insp-text">Takes the first transition below whose condition matches.</p>
      ) : null}
      {state.kind === "end" ? (
        <>
          <p className="stm-insp-text">
            Ends the instance as a {state.outcome === "success" ? "success" : "failure"}.
          </p>
          {state.reason.trim().length > 0 ? (
            <p className="stm-insp-text stm-insp-text--muted">{state.reason}</p>
          ) : null}
        </>
      ) : null}
      {(state.kind === "agent" || state.kind === "command") && state.effect === "external-write" ? (
        <AuthorityBanner standingAuthority={props.standingAuthority} />
      ) : null}
    </Section>
  );
}

function ExecutionDetails(props: StateInspectorProps) {
  const { state } = props;

  if (state.kind !== "agent" && state.kind !== "command") return null;

  const runsIn = environmentLabel(
    state.action.environmentId,
    props.environments,
    props.environmentLabels,
  );

  const labelled =
    state.action.environmentId === null ||
    runsIn !== state.action.environmentId ||
    props.environmentLabels?.has(state.action.environmentId) === true;

  return (
    <Section title="Execution details" defaultOpen={false}>
      <KvGrid>
        {state.kind === "agent" ? (
          <>
            <KvRow label="Model">
              {state.action.execution
                ? `${state.action.execution.providerId} / ${state.action.execution.model} · ${state.action.execution.reasoningLevel}`
                : "Not set"}
            </KvRow>
            <KvRow label="Permissions">{state.action.permissionMode}</KvRow>
          </>
        ) : (
          <KvRow label="Working dir" mono>
            {state.action.cwd || "."}
          </KvRow>
        )}
        <KvRow label="Runs in" mono={!labelled}>
          {runsIn}
        </KvRow>
        {state.kind === "command" ? (
          <>
            <KvRow label="Exit codes">{state.action.successExitCodes.join(", ")}</KvRow>
            <KvRow label="Output">Up to 1 MiB; the step stops at the cap.</KvRow>
            <KvRow label="Retry safety">
              {state.action.retrySafety === "never"
                ? "Never retried automatically after it may have started."
                : "Adapter-verified safe to retry."}
            </KvRow>
          </>
        ) : null}
        <KvRow label="Attempts">{state.maxAttempts}</KvRow>
        <KvRow label="Deadline">{Math.round(state.deadlineMs / 60_000)} min</KvRow>
        <KvRow label="Effect">
          {EFFECT_OPTIONS.find((option) => option.value === state.effect)?.label ?? state.effect}
        </KvRow>
        <KvRow label="Target">{state.effectTarget || "—"}</KvRow>
        {state.annotations.category ? (
          <KvRow label="Category">{state.annotations.category}</KvRow>
        ) : null}
        {state.kind === "agent"
          ? state.action.result.outcomes.map((outcome) => (
              <KvRow
                key={outcome.name}
                label={`Outcome ${outcome.name}`}
                mono={outcome.fields.length > 0}
              >
                {outcomeFields(outcome)}
              </KvRow>
            ))
          : null}
      </KvGrid>
    </Section>
  );
}

function ReadOnlyStateInspector(props: StateInspectorProps) {
  return (
    <div className="stm-insp">
      <StateHeader state={props.state} isInitial={props.isInitial} />
      {props.beforeSections}
      <WhatItDoes {...props} />
      <ReadOnlyTransitions {...props} />
      {props.afterSections}
      <ExecutionDetails {...props} />
    </div>
  );
}

function EditableStateInspector(props: StateInspectorProps) {
  const { state, editable, dispatch, problems } = props;
  const path = `/states/${props.stateIndex}`;

  const update = (label: string, fn: (state: DraftState) => DraftState) =>
    dispatch(updateStateOperation(state.id, label, fn));

  const [idDraft, setIdDraft] = useState<string | null>(null);

  return (
    <div className="stm-insp">
      <StateHeader state={state} isInitial={props.isInitial} />
      {props.beforeSections}
      <Section title="Basics">
        <CommitInput
          label="Title"
          value={state.title}
          maxLength={48}
          disabled={!editable}
          error={problemFor(problems, `${path}/title`)}
          inputRef={props.titleRef}
          onCommit={(title) =>
            title.trim().length > 0 &&
            update("Rename state", (current) => ({ ...current, title: title.trim() }))
          }
        />
        {state.kind === "end" ? null : (
          <CommitInput
            label="Subtitle"
            value={state.subtitle}
            maxLength={48}
            disabled={!editable}
            hint="Optional. Shown under the title."
            onCommit={(subtitle) =>
              update("Edit subtitle", (current) =>
                current.kind === "end" ? current : { ...current, subtitle },
              )
            }
          />
        )}
        <CommitInput
          label="State id"
          value={idDraft ?? state.id}
          mono
          maxLength={48}
          disabled={!editable || props.published}
          hint={
            props.published
              ? "Used by published versions."
              : "Letters, digits and dashes; starts with a letter."
          }
          error={
            idDraft !== null && !/^[a-z][a-z0-9-]{0,47}$/.test(idDraft)
              ? "Use lowercase letters, digits and dashes; start with a letter."
              : null
          }
          onCommit={(next) => {
            if (/^[a-z][a-z0-9-]{0,47}$/.test(next)) {
              setIdDraft(null);
              dispatch(renameStateIdOperation(state.id, next));
            } else {
              setIdDraft(next);
            }
          }}
        />
        <div className="stm-start-row">
          {props.isInitial ? (
            <p className="stm-insp-text stm-insp-text--muted">
              <span className="stm-meta-chip stm-meta-chip--start">Start</span> Every instance
              begins here.
            </p>
          ) : (
            <Button
              variant="secondary"
              disabled={!editable}
              onClick={() => dispatch(setInitialOperation(state.id))}
            >
              Make initial
            </Button>
          )}
        </div>
      </Section>
      {state.kind === "agent" ? <AgentSection {...props} state={state} path={path} /> : null}
      {state.kind === "command" ? <CommandSection {...props} state={state} path={path} /> : null}
      {state.kind === "wait" ? (
        <WaitSection
          state={state}
          editable={editable}
          update={update}
          problems={problems}
          path={path}
        />
      ) : null}
      {state.kind === "manual" ? (
        <ManualSection
          state={state}
          editable={editable}
          update={update}
          problems={problems}
          path={path}
        />
      ) : null}
      {state.kind === "end" ? (
        <Section title="Outcome">
          <RadioField
            label="Outcome"
            value={state.outcome}
            disabled={!editable}
            options={[
              { value: "success", label: "Success" },
              { value: "failure", label: "Failure" },
            ]}
            onChange={(outcome) =>
              update("Change end outcome", (current) =>
                current.kind === "end" ? { ...current, outcome } : current,
              )
            }
          />
          <CommitInput
            label="Reason"
            value={state.reason}
            maxLength={1024}
            disabled={!editable}
            onCommit={(reason) =>
              update("Edit end reason", (current) =>
                current.kind === "end" ? { ...current, reason } : current,
              )
            }
          />
        </Section>
      ) : null}
      <EditableTransitions {...props} />
      {state.kind === "agent" || state.kind === "command" ? (
        <ActionPolicy {...props} state={state} path={path} />
      ) : null}
      {props.afterSections}
    </div>
  );
}

function environmentOptions(environments: readonly EnvironmentOption[] | undefined) {
  return (environments ?? []).map((environment) => ({
    value: environment.environmentId,
    label: `${environment.label}${environment.available ? "" : " (offline)"}${environment.persistent ? "" : " (may be retired)"}`,
    disabled: !environment.available,
  }));
}

function AgentSection(props: StateInspectorProps & { state: AgentDraftState; path: string }) {
  const { state, editable, path, problems } = props;

  const update = (
    label: string,
    fn: (action: AgentDraftState["action"]) => AgentDraftState["action"],
  ) =>
    props.dispatch(
      updateStateOperation(state.id, label, (current) =>
        current.kind === "agent" ? { ...current, action: fn(current.action) } : current,
      ),
    );

  return (
    <Section title="Agent step">
      <CommitTextarea
        label="Prompt"
        value={state.action.prompt ?? ""}
        rows={6}
        maxLength={32768}
        disabled={!editable}
        hint="Use {{context.name}} to insert context values."
        error={problemFor(problems, `${path}/action/prompt`)}
        onCommit={(prompt) =>
          update("Edit prompt", (action) => ({
            ...action,
            prompt: prompt.length > 0 ? prompt : null,
          }))
        }
      />
      <SelectField
        label="Runs in"
        value={state.action.environmentId}
        options={environmentOptions(props.environments)}
        disabled={!editable}
        placeholder={
          props.environments === undefined ? "Loading environments…" : "Choose an environment"
        }
        error={problemFor(problems, `${path}/action/environmentId`)}
        onChange={(environmentId) =>
          update("Choose environment", (action) => ({ ...action, environmentId }))
        }
      />
      <ModelField
        value={state.action.execution}
        environmentId={state.action.environmentId}
        disabled={!editable}
        error={problemFor(problems, `${path}/action/execution`)}
        onCommit={(execution) => update("Choose model", (action) => ({ ...action, execution }))}
      />
      <PermissionField
        value={state.action.permissionMode}
        providerId={state.action.execution?.providerId ?? null}
        environmentId={state.action.environmentId}
        disabled={!editable}
        onCommit={(permissionMode) =>
          update("Change permission mode", (action) => ({ ...action, permissionMode }))
        }
      />
      <OutcomesEditor
        outcomes={state.action.result.outcomes}
        editable={editable}
        error={problemFor(problems, `${path}/action/result`)}
        onChange={(outcomes) =>
          update("Edit result outcomes", (action) => ({ ...action, result: { outcomes } }))
        }
      />
      <p className="stm-note">
        Each run starts a new thread. The step succeeds only when the agent submits a result. A
        finished turn without a result routes as “no result”.
      </p>
    </Section>
  );
}

function OutcomesEditor({
  outcomes,
  editable,
  error,
  onChange,
}: {
  outcomes: readonly ResultOutcome[];
  editable: boolean;
  error: string | null;
  onChange(outcomes: ResultOutcome[]): void;
}) {
  const [name, setName] = useState("");

  const valid =
    /^[a-z][a-z0-9-]{0,63}$/.test(name) && !outcomes.some((outcome) => outcome.name === name);

  return (
    <div className={`stm-field${error ? " stm-field--error" : ""}`}>
      <span className="stm-field-label">Result outcomes</span>
      {outcomes.length > 0 ? (
        <ul className="stm-edit-list">
          {outcomes.map((outcome) => (
            <li key={outcome.name} className="stm-edit-item">
              <span className="stm-edit-item-text">
                <code className="font-mono">{outcome.name}</code>
                <span className="stm-edit-item-meta">{outcomeFields(outcome)}</span>
              </span>
              {editable ? (
                <IconButton
                  icon="X"
                  label={`Remove outcome ${outcome.name}`}
                  onClick={() => onChange(outcomes.filter((item) => item.name !== outcome.name))}
                />
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {editable ? (
        <div className="stm-add-row">
          <input
            className="stm-input font-mono"
            aria-label="New outcome name"
            placeholder="pr-opened"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
          <Button
            disabled={!valid}
            onClick={() => {
              onChange([...outcomes, { name, fields: [] }]);
              setName("");
            }}
          >
            Add outcome
          </Button>
        </div>
      ) : null}
      {error ? (
        <p className="stm-field-error">{error}</p>
      ) : (
        <p className="stm-field-hint">Each outcome becomes a trigger, e.g. “result: pr-opened”.</p>
      )}
    </div>
  );
}

function CommandSection(props: StateInspectorProps & { state: CommandDraftState; path: string }) {
  const { state, editable, path, problems } = props;

  const update = (
    label: string,
    fn: (action: CommandDraftState["action"]) => CommandDraftState["action"],
  ) =>
    props.dispatch(
      updateStateOperation(state.id, label, (current) =>
        current.kind === "command" ? { ...current, action: fn(current.action) } : current,
      ),
    );

  const program = state.action.argv[0];
  const programText = program !== undefined && "literal" in program ? program.literal : "";
  const args = state.action.argv.slice(1);
  const scalarPaths = contextPaths(props.contextSchema);

  return (
    <Section title="Command step">
      <CommitInput
        label="Program"
        value={programText}
        mono
        maxLength={8192}
        disabled={!editable}
        placeholder="pnpm"
        error={problemFor(problems, `${path}/action/argv`)}
        onCommit={(literal) =>
          update("Edit program", (action) => ({
            ...action,
            argv:
              literal.length === 0 && action.argv.length <= 1
                ? []
                : [{ literal }, ...action.argv.slice(1)],
          }))
        }
      />
      <div className="stm-field">
        <span className="stm-field-label">Arguments</span>
        {args.length > 0 ? (
          <ol className="stm-argv-list">
            {args.map((part, index) => (
              <ArgumentRow
                key={index}
                part={part}
                editable={editable}
                contextPaths={scalarPaths}
                isFirst={index === 0}
                isLast={index === args.length - 1}
                onChange={(next) =>
                  update("Edit argument", (action) => ({
                    ...action,
                    argv: action.argv.map((item, itemIndex) =>
                      itemIndex === index + 1 ? next : item,
                    ),
                  }))
                }
                onRemove={() =>
                  update("Remove argument", (action) => ({
                    ...action,
                    argv: action.argv.filter((_, itemIndex) => itemIndex !== index + 1),
                  }))
                }
                onMove={(direction) =>
                  update("Reorder argument", (action) => {
                    const argv = [...action.argv];
                    const from = index + 1;
                    const to = from + direction;
                    const moving = argv[from];
                    const other = argv[to];

                    if (moving === undefined || other === undefined || to < 1) return action;

                    argv[from] = other;
                    argv[to] = moving;

                    return { ...action, argv };
                  })
                }
              />
            ))}
          </ol>
        ) : null}
        {editable ? (
          <div>
            <Button
              variant="ghost"
              icon="Plus"
              disabled={programText.length === 0}
              disabledReason="Enter a program first."
              onClick={() =>
                update("Add argument", (action) => ({
                  ...action,
                  argv: [...action.argv, { literal: "" }],
                }))
              }
            >
              Argument
            </Button>
          </div>
        ) : null}
        <p className="stm-field-hint">No shell. Arguments are passed as-is.</p>
      </div>
      <CommitInput
        label="Working directory"
        value={state.action.cwd}
        mono
        maxLength={1024}
        disabled={!editable}
        hint="Relative to the environment's root."
        onCommit={(cwd) => update("Edit working directory", (action) => ({ ...action, cwd }))}
      />
      <SelectField
        label="Runs in"
        value={state.action.environmentId}
        options={environmentOptions(props.environments)}
        disabled={!editable}
        placeholder={
          props.environments === undefined ? "Loading environments…" : "Choose an environment"
        }
        error={problemFor(problems, `${path}/action/environmentId`)}
        onChange={(environmentId) =>
          update("Choose environment", (action) => ({ ...action, environmentId }))
        }
      />
      <CommitInput
        label="Success exit codes"
        value={state.action.successExitCodes.join(", ")}
        mono
        disabled={!editable}
        hint="Exit code 0 by default."
        onCommit={(text) => {
          const codes = text
            .split(",")
            .map((part) => Number(part.trim()))
            .filter((code) => Number.isInteger(code) && code >= 0 && code <= 255);

          if (codes.length > 0)
            update("Edit success exit codes", (action) => ({ ...action, successExitCodes: codes }));
        }}
      />
      <KvGrid>
        <KvRow label="Output">Up to 1 MiB; the step stops at the cap.</KvRow>
        <KvRow label="Retry safety">
          {state.action.retrySafety === "never"
            ? "Never retried automatically after it may have started."
            : "Adapter-verified safe to retry."}
        </KvRow>
      </KvGrid>
      <p className="stm-field-hint">Retry safety is set by the command adapter, not here.</p>
    </Section>
  );
}

function ArgumentRow({
  part,
  editable,
  contextPaths: paths,
  onChange,
  onRemove,
  onMove,
  isFirst,
  isLast,
}: {
  part: ArgvPart;
  editable: boolean;
  contextPaths: readonly string[];
  onChange(part: ArgvPart): void;
  onRemove(): void;
  onMove(direction: -1 | 1): void;
  isFirst: boolean;
  isLast: boolean;
}) {
  const mode = "literal" in part ? "literal" : "context";
  const literal = "literal" in part ? part.literal : "";
  const [text, setText] = useState(literal);
  const [syncedLiteral, setSyncedLiteral] = useState(literal);

  // Rows are keyed by position, so a reorder, removal or source switch hands
  // this row a different argument. Reset the local text when that happens;
  // `part` only changes on blur, so typing is never interrupted.
  if (syncedLiteral !== literal) {
    setSyncedLiteral(literal);
    setText(literal);
  }

  return (
    <li className="stm-argv-row">
      {"literal" in part ? (
        <input
          className="stm-input font-mono"
          aria-label="Argument text"
          value={text}
          disabled={!editable}
          onChange={(event) => setText(event.target.value)}
          onBlur={() => text !== part.literal && onChange({ literal: text })}
        />
      ) : (
        <select
          className="stm-input font-mono"
          aria-label="Context value"
          value={part.contextPath}
          disabled={!editable}
          onChange={(event) => onChange({ contextPath: event.target.value })}
        >
          {paths.map((path) => (
            <option key={path} value={path}>
              {path}
            </option>
          ))}
        </select>
      )}
      <select
        className="stm-input stm-argv-source"
        aria-label="Argument source"
        value={mode}
        disabled={!editable}
        onChange={(event) =>
          onChange(
            event.target.value === "literal" ? { literal: "" } : { contextPath: paths[0] ?? "" },
          )
        }
      >
        <option value="literal">Text</option>
        <option value="context" disabled={paths.length === 0}>
          Context
        </option>
      </select>
      {editable ? (
        <span className="stm-row-actions">
          <IconButton
            icon="ArrowUp"
            label="Move argument up"
            disabled={isFirst}
            onClick={() => onMove(-1)}
          />
          <IconButton
            icon="ArrowDown"
            label="Move argument down"
            disabled={isLast}
            onClick={() => onMove(1)}
          />
          <IconButton icon="X" label="Remove argument" onClick={onRemove} />
        </span>
      ) : null}
    </li>
  );
}

function ActionPolicy(
  props: StateInspectorProps & { state: AgentDraftState | CommandDraftState; path: string },
) {
  const { state, editable } = props;

  const update = (
    label: string,
    fn: (state: AgentDraftState | CommandDraftState) => AgentDraftState | CommandDraftState,
  ) =>
    props.dispatch(
      updateStateOperation(state.id, label, (current) =>
        current.kind === "agent" || current.kind === "command" ? fn(current) : current,
      ),
    );

  const isAgent = state.kind === "agent";

  return (
    <>
      <Section title="Retries and deadline">
        <div className="stm-field-pair">
          <SelectField
            label="Attempts in total"
            value={String(state.maxAttempts)}
            disabled={!editable}
            options={[
              { value: "1", label: "1" },
              { value: "2", label: "2" },
              { value: "3", label: "3" },
            ]}
            onChange={(value) =>
              update("Change attempts", (current) => ({ ...current, maxAttempts: Number(value) }))
            }
          />
          <DurationField
            label="Deadline per attempt"
            valueMs={state.deadlineMs}
            minMs={60_000}
            maxMs={7_200_000}
            disabled={!editable}
            onCommit={(deadlineMs) =>
              update("Change deadline", (current) => ({ ...current, deadlineMs }))
            }
          />
        </div>
        <p className="stm-note">
          Default deadline {isAgent ? "30" : "10"} minutes. It starts at dispatch, not while queued,
          and keeps running while paused. Retries back off 5s, then 30s. Only rejections before the
          step started retry; after it may have started, only adapter-verified safe steps retry.
          Unknown outcomes always go to a person.
        </p>
      </Section>
      <Section title="Effects and authority">
        <RadioField
          label="Effect"
          value={state.effect}
          options={EFFECT_OPTIONS}
          disabled={!editable}
          onChange={(effect) => update("Change effect", (current) => ({ ...current, effect }))}
        />
        {state.effect === "external-write" ? (
          <AuthorityBanner standingAuthority={props.standingAuthority} />
        ) : null}
        <CommitInput
          label="Target"
          value={state.effectTarget}
          maxLength={1024}
          disabled={!editable}
          hint="The project, repository or channel this step acts on."
          onCommit={(effectTarget) =>
            effectTarget.trim().length > 0 &&
            update("Change target", (current) => ({
              ...current,
              effectTarget: effectTarget.trim(),
            }))
          }
        />
        <SelectField
          label="Category (display only)"
          value={state.annotations.category ?? "none"}
          disabled={!editable}
          options={[
            { value: "none", label: "None" },
            { value: "repository", label: "Repository" },
            { value: "release", label: "Release" },
          ]}
          onChange={(value) =>
            update("Change category", (current) => ({
              ...current,
              annotations: { category: value === "none" ? null : value },
            }))
          }
        />
      </Section>
    </>
  );
}

function WaitSection({
  state,
  editable,
  update,
  problems,
  path,
}: {
  state: WaitDraftState;
  editable: boolean;
  update(label: string, fn: (state: DraftState) => DraftState): void;
  problems: readonly Problem[];
  path: string;
}) {
  const [eventType, setEventType] = useState("");

  const set = (label: string, triggers: WaitDraftState["triggers"]) =>
    update(label, (current) => (current.kind === "wait" ? { ...current, triggers } : current));

  const check = state.triggers.find((trigger) => trigger.kind === "check");
  const triggersError = problemFor(problems, `${path}/triggers`);

  return (
    <Section title="Wakes on">
      {state.triggers.length > 0 ? (
        <ul className="stm-edit-list">
          {state.triggers.map((trigger, index) => (
            <li key={index} className="stm-edit-item">
              <span className="stm-edit-item-text">
                {trigger.kind === "event" ? (
                  <>
                    <span className="stm-edit-item-meta">Event</span>
                    <code className="font-mono">{trigger.eventType}</code>
                  </>
                ) : (
                  <span>Check every {formatEvery(trigger.everyMs)}</span>
                )}
              </span>
              {editable ? (
                <IconButton
                  icon="X"
                  label="Remove trigger"
                  onClick={() =>
                    set(
                      "Remove trigger",
                      state.triggers.filter((_, itemIndex) => itemIndex !== index),
                    )
                  }
                />
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="stm-empty-text">Nothing wakes this state yet.</p>
      )}
      {triggersError === null ? null : <p className="stm-field-error">{triggersError}</p>}
      {editable ? (
        <>
          <div className="stm-add-row">
            <input
              className="stm-input font-mono"
              aria-label="Event type"
              placeholder="source.new-sha"
              value={eventType}
              onChange={(event) => setEventType(event.target.value)}
            />
            <Button
              disabled={eventType.trim().length === 0}
              onClick={() => {
                set("Add event trigger", [
                  ...state.triggers,
                  { kind: "event", eventType: eventType.trim(), filter: {} },
                ]);
                setEventType("");
              }}
            >
              Add event
            </Button>
          </div>
          {check === undefined ? (
            <div>
              <Button
                variant="ghost"
                icon="Clock"
                onClick={() =>
                  set("Add check interval", [
                    ...state.triggers,
                    { kind: "check", everyMs: 5 * 60_000 },
                  ])
                }
              >
                Check every 5 minutes
              </Button>
            </div>
          ) : (
            <DurationField
              label="Check every"
              valueMs={check.everyMs}
              minMs={30_000}
              maxMs={24 * 3_600_000}
              disabled={!editable}
              hint="Minimum 30 seconds. Missed checks coalesce."
              onCommit={(everyMs) =>
                set(
                  "Change check interval",
                  state.triggers.map((trigger) =>
                    trigger.kind === "check" ? { kind: "check", everyMs } : trigger,
                  ),
                )
              }
            />
          )}
        </>
      ) : null}
      <p className="stm-note">
        Person actions (such as “Request promotion”) come from the instance's event catalog and only
        enter a manual gate; they authorize nothing.
      </p>
    </Section>
  );
}

function ManualSection({
  state,
  editable,
  update,
  problems,
  path,
}: {
  state: ManualDraftState;
  editable: boolean;
  update(label: string, fn: (state: DraftState) => DraftState): void;
  problems: readonly Problem[];
  path: string;
}) {
  const [label, setLabel] = useState("");
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);

  const set = (text: string, fn: (state: ManualDraftState) => ManualDraftState) =>
    update(text, (current) => (current.kind === "manual" ? fn(current) : current));

  const slug = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

  const decisionsError = problemFor(problems, `${path}/decisions`);

  return (
    <Section title="Needs a person">
      <CommitTextarea
        label="Prompt"
        value={state.prompt}
        maxLength={8192}
        disabled={!editable}
        hint="Markdown. Shown on the attention card."
        onCommit={(prompt) =>
          prompt.trim().length > 0 && set("Edit gate prompt", (current) => ({ ...current, prompt }))
        }
      />
      <div className="stm-field">
        <span className="stm-field-label">Decisions</span>
        {state.decisions.length > 0 ? (
          <ul className="stm-edit-list">
            {state.decisions.map((decision) => (
              <li key={decision.id} className="stm-edit-item">
                <span className="stm-edit-item-text">
                  <span className="font-medium">{decision.label}</span>
                  <code className="stm-edit-item-meta font-mono">decision.{decision.id}</code>
                </span>
                <label className="stm-check stm-check--compact">
                  <input
                    type="checkbox"
                    checked={decision.evidenceRequired}
                    disabled={!editable}
                    onChange={(event) =>
                      set("Change evidence requirement", (current) => ({
                        ...current,
                        decisions: current.decisions.map((item) =>
                          item.id === decision.id
                            ? { ...item, evidenceRequired: event.target.checked }
                            : item,
                        ),
                      }))
                    }
                  />
                  <span>Evidence required</span>
                </label>
                {editable ? (
                  <IconButton
                    icon="X"
                    label={`Remove ${decision.label}`}
                    onClick={() => setConfirmRemove(decision.id)}
                  />
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
        {decisionsError === null ? null : <p className="stm-field-error">{decisionsError}</p>}
        {editable ? (
          <div className="stm-add-row">
            <input
              className="stm-input"
              aria-label="New decision label"
              placeholder="Resume waiting"
              value={label}
              maxLength={40}
              onChange={(event) => setLabel(event.target.value)}
            />
            <Button
              disabled={
                slug.length === 0 || state.decisions.some((decision) => decision.id === slug)
              }
              onClick={() => {
                set("Add decision", (current) => ({
                  ...current,
                  decisions: [
                    ...current.decisions,
                    { id: slug, label: label.trim(), evidenceRequired: false, evidencePrompt: "" },
                  ],
                }));
                setLabel("");
              }}
            >
              Add decision
            </Button>
          </div>
        ) : null}
        <p className="stm-field-hint">
          Decisions record operator intent. They never approve external changes.
        </p>
      </div>
      <Dialog
        open={confirmRemove !== null}
        onOpenChange={(open) => !open && setConfirmRemove(null)}
        title="Remove this decision?"
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirmRemove(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                const id = confirmRemove;

                setConfirmRemove(null);

                if (id !== null)
                  set("Remove decision", (current) => ({
                    ...current,
                    decisions: current.decisions.filter((decision) => decision.id !== id),
                  }));
              }}
            >
              Remove
            </Button>
          </>
        }
      >
        <p className="m-0 text-sm">
          Transitions that use this decision keep their trigger and will show a problem until you
          change them.
        </p>
      </Dialog>
    </Section>
  );
}
