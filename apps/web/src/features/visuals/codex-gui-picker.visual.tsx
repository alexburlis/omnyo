import "./gui-picker.css";
import "./codex-gui-picker.css";
import { FvCodexMark, FvSendArrow } from "./primitives";

export const label =
  "The model picker for a Codex chat: the arrow key steps GPT-5.6 Sol from High to xHigh to Max, Enter applies it, and the lightning button steps the service tier to Fast and then Ultrafast.";

const LEVELS = [
  "None",
  "Low",
  "Medium",
  "High",
  "xHigh",
  "Max",
  "Ultra",
] as const;

const MODELS = ["GPT-5.6 Sol", "GPT-5.6 Luna", "GPT-5.5"] as const;

function Codex() {
  return <FvCodexMark className="fv-xp-mark" />;
}

export function Visual() {
  return (
    <div className="fv fv-gp fv-codex-gui-picker" aria-hidden="true">
      <div className="fv-thread fv-gp-thread fv-xp-thread">
        <p className="fv-you fv-gp-you fv-xp-you">
          Review the CSV export branch.
        </p>
        <p className="fv-say fv-xp-say">
          Reading feat/csv-export. Three files changed, one new test.
        </p>
      </div>
      <section className="fv-pop fv-gp-pop fv-xp-pop fv-panel">
        <p className="fv-xp-head">
          <Codex />
          <b>Codex</b>
          <span className="fv-xp-keys fv-dim">
            <kbd className="fv-key">←</kbd>
            <kbd className="fv-key is-right">→</kbd>
            level
            <kbd className="fv-key is-enter">↵</kbd>
          </span>
        </p>
        <div className="fv-xp-grid">
          <span />
          {LEVELS.map((level) => (
            <span key={level} className="fv-xp-level">
              {level}
            </span>
          ))}
          {MODELS.map((model, row) => (
            <div
              key={model}
              className={`fv-xp-row${row === 0 ? " is-on" : ""}`}
            >
              <span className="fv-xp-model">{model}</span>
              {LEVELS.map((level) => (
                <span key={level} className="fv-xp-cell">
                  <i />
                </span>
              ))}
            </div>
          ))}
          <i className="fv-xp-pick" />
        </div>
      </section>
      <div className="fv-composer fv-gp-composer fv-xp-composer">
        <span className="fv-gp-placeholder fv-xp-placeholder">
          Ask for a follow-up
        </span>
        <div className="fv-gp-tools fv-xp-tools">
          <span className="fv-gp-chip fv-xp-chip">
            <Codex />
            GPT-5.6 Sol
            <span className="fv-xp-swap">
              <span className="is-a">High</span>
              <span className="is-b">Max</span>
            </span>
          </span>
          <span className="fv-xp-bolt">
            <svg viewBox="0 0 16 16">
              <path d="M9 1.5 3.5 9H8l-1 5.5L12.5 7H8z" />
            </svg>
            <span className="fv-xp-tier">
              <span className="is-fast">Fast</span>
              <span className="is-ultra">Ultrafast</span>
            </span>
          </span>
          <span className="fv-gp-chip fv-xp-chip is-mode">Approve for me</span>
          <span className="fv-send fv-gp-send fv-xp-send">
            <FvSendArrow />
          </span>
        </div>
      </div>
    </div>
  );
}
