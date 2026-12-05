import { experimental_Icon as Icon } from "@omnyo/plugin-sdk/app";

import type { ContextSchema, DraftState, DraftTransition, Problem } from "../data/contract.js";
import {
  type EditOperation,
  resetEdgeRouteOperation,
  setEdgeLabelOperation,
  updateTransitionOperation,
} from "../graph/edit-model.js";
import {
  guardSummary,
  parseTriggerValue,
  patchSummary,
  triggerLabel,
  triggerOptions,
  triggerValue,
} from "../graph/labels.js";
import { isExceptionTrigger } from "../graph/flow.js";
import { isFailureEnd, KindGlyph } from "../kind.js";
import { Button, formatAbsolute, formatRelative, useNow } from "../primitives.js";
import { CommitInput, problemFor, Section, SelectField } from "./fields.js";
import { contextPaths, GuardBuilder, PatchEditor } from "./GuardBuilder.js";

export function TransitionInspector({
  edge,
  index,
  states,
  editable,
  problems,
  edgeLabels,
  hasCustomRoute,
  contextSchema,
  dispatch,
  onDelete,
  onSelectState,
  liveTaken,
}: {
  edge: DraftTransition;
  index: number;
  states: readonly DraftState[];
  editable: boolean;
  problems: readonly Problem[];
  edgeLabels: Readonly<Record<string, string>>;
  hasCustomRoute: boolean;
  contextSchema: ContextSchema;
  dispatch(operation: EditOperation): void;
  onDelete(): void;
  onSelectState(id: string): void;
  liveTaken?: { lastAt: number | null } | null;
}) {
  const path = `/transitions/${index}`;
  const source = states.find((state) => state.id === edge.from);
  const options = source === undefined ? [] : triggerOptions(source);
  const current = triggerValue(edge.trigger);

  const allOptions = options.some((option) => option.value === current)
    ? options
    : [
        { value: current, label: `${triggerLabel(edge.trigger)} (not offered by this state)` },
        ...options,
      ];

  const stateOptions = states.map((state) => ({ value: state.id, label: state.title }));

  const update = (label: string, fn: (edge: DraftTransition) => DraftTransition) =>
    dispatch(updateTransitionOperation(edge.id, label, fn));

  const suggestions = [
    ...contextPaths(contextSchema).map((item) => `context.${item}`),
    ...(source?.kind === "agent"
      ? source.action.result.outcomes.flatMap((outcome) =>
          outcome.fields.map((field) => `result.${field.name}`),
        )
      : []),
  ];

  const target = edge.to === null ? undefined : states.find((state) => state.id === edge.to);
  const customLabel = edgeLabels[edge.id];
  const pillText = customLabel ?? triggerLabel(edge.trigger);
  const guard = guardSummary(edge.guard);
  const exception = isExceptionTrigger(edge.trigger);

  return (
    <div className="stm-insp">
      <header className="stm-inspector-header stm-transition-header">
        <p className="stm-eyebrow">Transition</p>
        <h2 className="stm-transition-title">
          <StateChip state={source} id={edge.from} onSelect={onSelectState} />
          <Icon name="ArrowRight" fallback="ChevronRight" aria-hidden className="stm-next-arrow" />
          <span className="sr-only"> to </span>
          {edge.to === null ? (
            <span className="stm-state-chip stm-state-chip--none">no target</span>
          ) : (
            <StateChip state={target} id={edge.to} onSelect={onSelectState} />
          )}
        </h2>
        <div className="stm-meta-row">
          <span
            className={`stm-trigger-pill${exception ? " stm-trigger-pill--alt" : ""}`}
            title={guard.length > 0 ? `${pillText} if ${guard}` : pillText}
          >
            {guard.length > 0 ? <span className="stm-trigger-if">if</span> : null}
            <span className="stm-trigger-text">{pillText}</span>
          </span>
          {customLabel === undefined ? null : (
            <span className="stm-meta-note">on {triggerLabel(edge.trigger)}</span>
          )}
          {exception ? <span className="stm-meta-note">Error path</span> : null}
          <span className="stm-meta-note">Priority {edge.priority}</span>
        </div>
        {liveTaken === undefined || liveTaken === null ? null : (
          <LiveTaken lastAt={liveTaken.lastAt} />
        )}
      </header>
      {editable ? (
        <>
          <Section title="Route">
            <SelectField
              label="From"
              value={edge.from}
              options={stateOptions}
              disabled={!editable}
              onChange={(from) =>
                update("Change transition source", (current) => ({ ...current, from }))
              }
            />
            <SelectField
              label="To"
              value={edge.to}
              options={stateOptions}
              disabled={!editable}
              placeholder="Choose a target"
              error={problemFor(problems, `${path}/to`)}
              onChange={(to) =>
                update("Change transition target", (current) => ({ ...current, to }))
              }
            />
            <SelectField
              label="Trigger"
              value={current}
              options={allOptions}
              disabled={!editable}
              error={problemFor(problems, `${path}/trigger`)}
              onChange={(value) => {
                const trigger = parseTriggerValue(value);

                if (trigger !== null) update("Change trigger", (item) => ({ ...item, trigger }));
              }}
            />
            <CommitInput
              label="Label"
              value={edgeLabels[edge.id] ?? ""}
              placeholder={triggerLabel(edge.trigger)}
              maxLength={320}
              disabled={!editable}
              hint="Display only."
              onCommit={(label) => dispatch(setEdgeLabelOperation(edge.id, label))}
            />
            <p className="stm-field-hint">
              Priority {edge.priority}. Reorder in the source state's transition list.
            </p>
            {hasCustomRoute ? (
              <Button onClick={() => dispatch(resetEdgeRouteOperation(edge.id))}>
                Reset route
              </Button>
            ) : null}
          </Section>
          <Section title="Condition">
            <GuardBuilder
              guard={edge.guard}
              suggestions={suggestions}
              disabled={!editable}
              onChange={(guard) => update("Edit condition", (item) => ({ ...item, guard }))}
            />
            {problemFor(problems, `${path}/guard`) === null ? null : (
              <p className="stm-field-error">{problemFor(problems, `${path}/guard`)}</p>
            )}
          </Section>
          <Section title="Context changes">
            <PatchEditor
              patches={edge.contextPatch}
              writablePaths={contextPaths(contextSchema, true)}
              disabled={!editable}
              onChange={(contextPatch) =>
                update("Edit context changes", (item) => ({ ...item, contextPatch }))
              }
            />
          </Section>
          <div className="stm-danger-row">
            <Button variant="destructive" icon="Trash2" onClick={onDelete}>
              Delete transition
            </Button>
          </div>
        </>
      ) : (
        <>
          <Section title="Condition" collapsible={false}>
            {guard.length > 0 ? (
              <pre className="stm-code-block">{guard}</pre>
            ) : (
              <p className="stm-insp-text stm-insp-text--muted">
                None. It follows whenever {source?.title ?? edge.from} reports “
                {triggerLabel(edge.trigger)}”.
              </p>
            )}
          </Section>
          {edge.contextPatch.length > 0 ? (
            <Section title="Context changes" collapsible={false}>
              <ul className="stm-patch-list">
                {edge.contextPatch.map((patch, patchIndex) => (
                  <li key={patchIndex}>{patchSummary(patch)}</li>
                ))}
              </ul>
            </Section>
          ) : null}
        </>
      )}
    </div>
  );
}

function StateChip({
  state,
  id,
  onSelect,
}: {
  state: DraftState | undefined;
  id: string;
  onSelect(id: string): void;
}) {
  return (
    <button type="button" className="stm-state-chip" onClick={() => onSelect(id)}>
      {state === undefined ? null : (
        <KindGlyph kind={state.kind} failure={isFailureEnd(state)} size="sm" />
      )}
      <span className="stm-state-chip-title">{state?.title ?? id}</span>
    </button>
  );
}

function LiveTaken({ lastAt }: { lastAt: number | null }) {
  const now = useNow(lastAt !== null, 30_000);

  if (lastAt === null) return <p className="stm-meta-line">Not taken in retained history.</p>;

  return (
    <p className="stm-meta-line">
      <span className="stm-live-dot" aria-hidden="true" />
      Last taken{" "}
      <time dateTime={formatAbsolute(lastAt)} title={new Date(lastAt).toLocaleString()}>
        {formatRelative(lastAt, now)}
      </time>
      .
    </p>
  );
}
