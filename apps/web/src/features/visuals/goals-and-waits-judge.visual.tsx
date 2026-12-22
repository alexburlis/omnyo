export const label =
  "A Codex goal tracks the date parser tests. The chat fixes two failing formats and reports all nine tests passing.";

function Compass() {
  return (
    <svg viewBox="0 0 24 24">
      <circle cx="12" cy="12" r="9" />
      <path d="m15.5 8.5-2.2 4.8-4.8 2.2 2.2-4.8z" />
    </svg>
  );
}

export function Visual() {
  return (
    <div className="fv fv-goals-and-waits-judge" aria-hidden="true">
      <section className="fv-gj-chat">
        <header className="fv-gj-bar">
          <b>Date parser tests</b>
          <span className="fv-gj-pill">
            <span className="is-3">
              <Compass />
              Codex goal
            </span>
            <span className="is-4">
              <Compass />
              Active
            </span>
            <span className="is-met">
              <Compass />
              Complete
            </span>
          </span>
        </header>
        <div className="fv-gj-thread">
          <p className="fv-gj-say fv-gj-reveal is-r1">
            Fixed parseDate for dd.mm.yyyy. 7 of 9 tests pass.
          </p>
          <div className="fv-gj-nudge fv-gj-reveal is-r2">
            <small>Running tests</small>
            dd/mm/yy and d.m.yyyy still fail.
          </div>
          <p className="fv-gj-say fv-gj-reveal is-r3">
            Handled two-digit years and single-digit days.
          </p>
          <p className="fv-gj-end fv-gj-reveal is-r4">
            Ran pnpm test date-parser · 9 passed
          </p>
        </div>
      </section>
      <aside className="fv-gj-judge">
        <h4>
          Codex goal
          <small>All date parser tests pass</small>
        </h4>
        <div className="fv-gj-check is-c1">
          <small>Testing formats</small>
          <span className="fv-gj-verdict">
            <span className="is-spin">
              <i />
              Running…
            </span>
            <span className="is-unmet">2 formats fail</span>
          </span>
        </div>
        <div className="fv-gj-check is-c2">
          <small>Rerunning tests</small>
          <span className="fv-gj-verdict">
            <span className="is-spin">
              <i />
              Running…
            </span>
            <span className="is-met">9 passed</span>
          </span>
        </div>
        <p className="fv-gj-budget">
          Open the goal to see time and tokens used.
        </p>
      </aside>
    </div>
  );
}
