import type { PluginMessageDirectiveProps } from "@omnyo/plugin-sdk/app";
import { resolveDirectiveAttributes } from "./block-fields";
import { ReadableFallback } from "./invalid";
import { stepLabels, stepsProblem } from "./steps-model";
import "./steps.css";

export function OrderedSteps(props: PluginMessageDirectiveProps) {
  const attributes = resolveDirectiveAttributes("ordered-steps", props.attributes, props.source);
  const label = attributes.label ?? "Steps";
  const labels = stepLabels(attributes);
  const details = attributes.details?.split("|");
  const states = attributes.states?.split("|").map((state) => state.trim().toLowerCase());
  const refs = attributes.refs?.split("|");
  const asof = attributes.asof;
  const note = attributes.note;
  const problem = stepsProblem(attributes);

  if (problem !== null || !labels) {
    return (
      <ReadableFallback
        attributes={attributes}
        reason={problem ?? "it needs labels"}
        source={props.source}
      />
    );
  }

  return (
    <section className="omnyo-inline-steps" aria-label={label.trim()}>
      <div className="omnyo-inline-steps__header">
        <strong className="omnyo-inline-steps__title">{label.trim()}</strong>
        {asof?.trim() ? <span className="omnyo-inline-steps__asof">{asof.trim()}</span> : null}
      </div>
      <ol className="omnyo-inline-steps__list" role="list">
        {labels.map((itemLabel, index) => (
          <li className="omnyo-inline-steps__item" data-state={states?.[index]} key={index}>
            <span className="omnyo-inline-steps__marker" aria-hidden="true">
              {index + 1}
            </span>
            <div className="omnyo-inline-steps__body">
              <div className="omnyo-inline-steps__heading">
                <strong className="omnyo-inline-steps__label">{itemLabel.trim()}</strong>
                {states?.[index] ? (
                  <span className="omnyo-inline-steps__state">{states[index]}</span>
                ) : null}
              </div>
              {details?.[index]?.trim() ? (
                <div className="omnyo-inline-steps__detail">{details[index].trim()}</div>
              ) : null}
              {refs?.[index]?.trim() ? (
                <div className="omnyo-inline-steps__ref">{refs[index].trim()}</div>
              ) : null}
            </div>
          </li>
        ))}
      </ol>
      {note?.trim() ? <div className="omnyo-inline-steps__note">{note.trim()}</div> : null}
    </section>
  );
}
