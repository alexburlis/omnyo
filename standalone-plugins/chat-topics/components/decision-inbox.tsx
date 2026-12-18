import { experimental_useAppNavigate, experimental_useSidebarThreads } from "@omnyo/plugin-sdk/app";
import { decisionGroups, DECISION_SECTIONS } from "../lib/decision-inbox.ts";
import { needsYouSubtitle, replyTarget } from "../lib/inbox.ts";
import { INBOX_SECTION_LABEL } from "../lib/inbox-order.ts";
import { useInbox } from "../lib/use-inbox.ts";

export function DecisionInbox() {
  const { load, refresh } = useInbox();
  const { projects } = experimental_useSidebarThreads();
  const navigate = experimental_useAppNavigate();
  const names = new Map(projects.map(({ id, name }) => [id, name]));
  const groups = load.status === "ready" ? decisionGroups(load.snapshot) : null;

  return (
    <div className="ct-decisions">
      <div>
        <h1>
          Inbox <small>All projects</small>
        </h1>
        {load.status === "loading" && <p role="status">Loading chats…</p>}
        {(load.status === "error" || (load.status === "ready" && load.failed)) && (
          <p role="alert">
            {load.status === "error"
              ? "Couldn’t load the Inbox."
              : "Showing the last available Inbox."}{" "}
            <button type="button" onClick={refresh}>
              Try again
            </button>
          </p>
        )}
        {load.status === "ready" &&
          !load.failed &&
          groups &&
          Object.values(groups).every((rows) => !rows.length) && (
            <p role="status">You’re all caught up.</p>
          )}
        {groups &&
          DECISION_SECTIONS.map((section) => {
            const rows = groups[section];

            if (!rows.length) return null;

            return (
              <section key={section}>
                <h2>
                  {INBOX_SECTION_LABEL[section]} · {rows.length}
                </h2>
                {rows.map((entry) => {
                  const reason =
                    entry.waiting?.reason ?? needsYouSubtitle(entry) ?? entry.reason.text;

                  const target =
                    entry.reason.kind === "question" ? entry.reason.threadId : replyTarget(entry);

                  return (
                    <button
                      type="button"
                      key={entry.threadId}
                      onClick={() =>
                        navigate.toThread(target, { experimental_userInitiated: true })
                      }
                    >
                      <span>{entry.title}</span>
                      <small>{names.get(entry.projectId) ?? entry.projectId}</small>
                      {reason && reason !== entry.title && (
                        <small className="ct-decision-reason">{reason}</small>
                      )}
                    </button>
                  );
                })}
              </section>
            );
          })}
      </div>
    </div>
  );
}
