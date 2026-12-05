import { experimental_Icon as Icon } from "@omnyo/plugin-sdk/app";

import type { ChangeSummary, EditorDraft, Problem } from "../data/contract.js";
import type { Selection } from "../routes.js";
import { Section } from "./fields.js";

export function selectionForProblem(
  problem: Problem,
  draft: EditorDraft,
): Exclude<Selection, null> | null {
  if (problem.stateId !== null) return { kind: "state", id: problem.stateId };

  if (problem.transitionId !== null) return { kind: "transition", id: problem.transitionId };

  const stateMatch = /^\/states\/(\d+)/.exec(problem.path);

  if (stateMatch?.[1] !== undefined) {
    const state = draft.states[Number(stateMatch[1])];

    return state === undefined ? null : { kind: "state", id: state.id };
  }

  const transitionMatch = /^\/transitions\/(\d+)/.exec(problem.path);

  if (transitionMatch?.[1] !== undefined) {
    const edge = draft.transitions[Number(transitionMatch[1])];

    return edge === undefined ? null : { kind: "transition", id: edge.id };
  }

  return null;
}

export function DraftOverview({
  draft,
  problems,
  changeSummary,
  baseVersion,
  onSelect,
}: {
  draft: EditorDraft;
  problems: readonly Problem[];
  changeSummary: ChangeSummary | null;
  baseVersion: number | null;
  onSelect(selection: Exclude<Selection, null>): void;
}) {
  const errors = problems.filter((problem) => problem.severity === "error");
  const others = problems.filter((problem) => problem.severity !== "error");

  return (
    <div className="stm-insp">
      <header className="stm-inspector-header stm-state-header">
        <span className="stm-header-tile" aria-hidden="true">
          <Icon name="Edit" fallback="Circle" />
        </span>
        <div className="stm-state-header-text">
          <p className="stm-eyebrow">Draft</p>
          <h2 className="stm-inspector-title">{draft.name}</h2>
        </div>
      </header>
      <Section
        title="Problems"
        collapsible={false}
        aside={
          problems.length === 0 ? null : (
            <span className={`stm-count${errors.length > 0 ? " stm-count--danger" : ""}`}>
              {problems.length}
            </span>
          )
        }
      >
        {problems.length === 0 ? (
          <p className="stm-ready">
            {draft.states.length === 0 ? null : (
              <Icon name="CircleCheck" fallback="Circle" aria-hidden />
            )}
            {draft.states.length === 0 ? "Add a state to begin." : "No problems. Ready to publish."}
          </p>
        ) : null}
        {problems.length > 0 ? (
          <ul className="stm-problem-list">
            {[...errors, ...others].map((problem) => {
              const target = selectionForProblem(problem, draft);

              return (
                <li
                  key={`${problem.code}:${problem.path}`}
                  className={`stm-problem stm-problem--${problem.severity}`}
                >
                  <button
                    type="button"
                    className="stm-problem-row"
                    disabled={target === null}
                    onClick={() => target !== null && onSelect(target)}
                  >
                    <Icon
                      name={problem.severity === "error" ? "AlertCircle" : "AlertTriangle"}
                      fallback="Circle"
                      aria-hidden
                      className="stm-problem-icon"
                    />
                    <span className="stm-problem-message">{problem.message}</span>
                    {target === null ? null : (
                      <Icon
                        name="ChevronRight"
                        fallback="Circle"
                        aria-hidden
                        className="stm-problem-chevron"
                      />
                    )}
                  </button>
                  {target === null ? (
                    <span className="stm-problem-path">{problem.path}</span>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : null}
        {errors.length > 0 ? (
          <p className="stm-field-hint">Errors block publishing. Warnings don't.</p>
        ) : null}
      </Section>
      <Section
        title={`Changes ${baseVersion === null ? "(not published yet)" : `since v${baseVersion}`}`}
        collapsible={false}
      >
        {changeSummary === null ? (
          <p className="stm-empty-text">Save to compare.</p>
        ) : (
          <ChangeSummaryList summary={changeSummary} />
        )}
      </Section>
      <section className="stm-tips" aria-labelledby="stm-draft-howto">
        <h3 id="stm-draft-howto" className="stm-tips-title">
          How editing works
        </h3>
        <ul className="stm-tips-list">
          <li>Select a state or arrow to edit it here.</li>
          <li>Add states from the toolbar; drag from a state's edge to connect it.</li>
          <li>Changes save automatically to this draft. Running instances don't change.</li>
          <li>Publish turns the draft into a new version you can start.</li>
        </ul>
      </section>
    </div>
  );
}

export function ChangeSummaryList({ summary }: { summary: ChangeSummary }) {
  const rows: [string, string[]][] = [
    ["Added states", summary.states.added],
    ["Removed states", summary.states.removed],
    [
      "Changed states",
      summary.states.changed.map((item) => `${item.stateId}: ${item.fields.join(", ")}`),
    ],
    ["Added transitions", summary.transitions.added],
    ["Removed transitions", summary.transitions.removed],
    ["Changed transitions", summary.transitions.changed],
  ];

  const visible = rows.filter(([, items]) => items.length > 0);

  if (visible.length === 0) return <p className="stm-empty-text">No changes.</p>;

  return (
    <dl className="stm-kv-grid">
      {visible.map(([label, items]) => (
        <div key={label} className="stm-kv-grid-row">
          <dt>{label}</dt>
          <dd>{items.join("; ")}</dd>
        </div>
      ))}
    </dl>
  );
}
