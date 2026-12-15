import {
  ConnectorFields,
  connectorSpecsFor,
  readInstallation,
} from "./connector-fields.js";
import { WebhookFields, readWebhook } from "./webhook-fields.js";
import { ConnectorPanel } from "./connector-panel.js";
import { connectorOperation } from "./bot-connector-catalog.js";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { experimental_useAppNavigate, useRpc } from "@omnyo/plugin-sdk/app";
import type { BotAssignment, BotProfile } from "./bot-profile-contract.js";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  botOperations,
  draftOperations,
  draftOperation,
  mapping,
  watchTarget,
  pullTarget,
} from "./bot-operation-catalog.js";
import type {
  AssignmentAccess,
  AccessGrant,
  AccessRequest,
  AccessApproval,
  AccessKey,
  AccessRevoke,
  AccessView,
  botAccessContract,
} from "./bot-access-contract.js";

const explanations: Record<AccessView["status"], string> = {
  "assignment-changed":
    "The bot assignment changed. Open the current project to review it.",
  "workspace-policy": "Workspace policy blocks this read. Narrow the request.",
  "host-policy": "The selected host blocks this read. Review host permissions.",
  "action-ceiling": "This action exceeds the bot’s limits. Narrow the request.",
  "rule-changed": "The rule changed. Review the current revision.",
  "session-expired": "Verify your owner session again.",
  "host-unavailable":
    "The host cannot verify access. Check the host and plugin versions.",
  unsupported:
    "This source is unsupported. Choose a supported read or narrow the request.",
  "catalog-offline":
    "The plugin catalog is offline. Try again when it’s available.",
  missing: "Install the plugin for this workspace.",
  disabled: "The plugin is disabled. Review it before enabling it.",
  incompatible: "This plugin needs a compatible update.",
  untrusted: "The installed plugin could not be verified. Check its publisher.",
  unavailable:
    "This plugin cannot verify a scoped read. Check the integration.",
  disconnected: "Connect the selected account.",
  expired: "The connection expired. Sign in again.",
  denied: "The account lacks permission for this read. Review its scope.",
  "wrong-account":
    "The account or organization changed. Reconnect the selected account.",
  "wrong-resource": "The resource changed. Verify the destination.",
  stale: "Access information changed. Check again before granting access.",
  reserved: "A read is awaiting confirmation. A second use is blocked.",
  review: "Review access",
  ready: "Access granted",
};

interface Actions {
  save(input: AccessRequest): Promise<AccessKey>;
  usedBy(input: {
    pluginId: string;
    workspaceId: string;
    accountId: string;
    organizationId: string;
  }): Promise<Array<{ grant: AccessGrant; request: AccessRequest }>>;
  review(input: AccessKey): Promise<AccessView>;
  allow(input: AccessApproval): Promise<AccessView>;
  test(input: AccessKey & { reviewId: string }): Promise<AccessView>;
  revoke(input: AccessRevoke): Promise<{ state: "revoked" | "reconciling" }>;
}

type Screen =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "show" | "busy"; view: AccessView; message: string };

const control =
  "min-h-7 h-auto max-w-full whitespace-normal py-1 [overflow-wrap:anywhere] max-sm:min-h-11 pointer-coarse:min-h-11";

function setupPath(view: AccessView) {
  const { pluginId, status, request } = view;

  if (!pluginId) return null;

  const params = new URLSearchParams({
    botProject: request.projectId,
    botOperation: request.operationId,
    botRevision: String(request.revision),
  });

  if (status === "missing") params.set("listing", "omnyo-official");

  if (
    [
      "disconnected",
      "expired",
      "wrong-account",
      "wrong-resource",
      "denied",
    ].includes(status)
  )
    params.set("configure", pluginId);

  return "/plugins/" + encodeURIComponent(pluginId) + "?" + params.toString();
}

function ConnectionUsage({
  view,
  actions,
  select,
}: {
  view: AccessView;
  actions: Actions;
  select: (key: AccessKey) => void;
}) {
  const [uses, setUses] = useState<
    Awaited<ReturnType<Actions["usedBy"]>> | "error" | null
  >(null);

  const { workspaceId, accountId, organizationId } = view.request.scope;
  const { pluginId } = view;

  if (!pluginId) return null;

  return (
    <details
      onToggle={(event) => {
        if (!event.currentTarget.open) return;
        setUses(null);
        void actions
          .usedBy({ workspaceId, pluginId, accountId, organizationId })
          .then(setUses, () => setUses("error"));
      }}
    >
      <summary className="flex min-h-11 cursor-pointer items-center">
        Used by
      </summary>
      {uses === "error" ? (
        <p>Couldn’t load connection usage. Reopen to retry.</p>
      ) : uses === null ? (
        <p>Checking grants…</p>
      ) : !uses.length ? (
        <p>No matching grants.</p>
      ) : (
        uses.map(({ grant, request }) => (
          <Button
            key={grant.id}
            variant="ghost"
            className={control}
            onClick={() => select(request)}
          >
            {request.scope.profileId} · {request.projectId} ·{" "}
            {mapping(request.scope.operation)?.label} · {grant.state}
          </Button>
        ))
      )}
    </details>
  );
}

function accessPath(key: AccessKey) {
  return ["access", key.projectId, key.operationId, key.revision].join("/");
}

export function AssignmentAccessEditor({
  assignment,
  profile,
  workspaceId,
  hosts,
  returning,
}: {
  assignment: BotAssignment;
  profile: BotProfile;
  workspaceId: string;
  hosts: string[];
  returning: boolean;
}) {
  const rpc = useRpc<typeof botAccessContract>();
  const nav = experimental_useAppNavigate();
  const [operationId] = useState(() => crypto.randomUUID());
  const [data, setData] = useState<AssignmentAccess | "error" | null>(null);
  const [open, setOpen] = useState(returning);
  const [suggestion, setSuggestion] = useState<number>();
  const trigger = useRef<HTMLElement>(null);
  const { projectId, assignmentId } = assignment;

  const load = useEffectEvent(() => {
    void rpc
      .call("bot_access_list", { projectId, assignmentId })
      .then((result) => {
        if (
          ![result.requests, result.suggestions, result.rules].every(
            Array.isArray,
          )
        )
          throw new Error("Access response changed.");

        return result;
      })
      .then(setData, () => setData("error"));
  });

  useEffect(() => {
    if (open) load();
  }, [open]);
  useEffect(() => {
    if (returning) trigger.current?.focus();
  }, [returning]);

  function select(key: AccessKey) {
    nav.toPluginPanel("automations", { subPath: accessPath(key) });
  }

  const pinned = assignment.local?.hostId;

  const proposed =
    typeof data === "object" && data && suggestion !== undefined
      ? data.suggestions[suggestion]
      : undefined;

  return (
    <details
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary ref={trigger}>Access</summary>
      {!data ? (
        <p>Loading requests…</p>
      ) : data === "error" ? (
        <p>Access unavailable. Verify your owner session and reopen Access.</p>
      ) : (
        <div className="min-w-0 space-y-3">
          {data.requests.map((item) => (
            <Button
              key={item.operationId}
              className={control}
              variant="outline"
              onClick={() => select(item)}
            >
              {mapping(item.scope.operation)?.label ?? item.scope.operation} ·{" "}
              {item.scope.resourceId} · {item.scope.purpose}
            </Button>
          ))}
          <h3 className="font-medium">Request access</h3>
          {!!data.suggestions.length && (
            <label>
              Suggested reads
              <select
                className="block min-h-11 w-full rounded-md border border-input bg-background"
                onChange={(event) =>
                  setSuggestion(
                    event.target.value === ""
                      ? undefined
                      : Number(event.target.value),
                  )
                }
              >
                <option value="">Choose your own source</option>
                {data.suggestions.map((read, index) => (
                  <option key={index} value={index}>
                    {mapping(read.operation)?.label ?? explanations.unsupported}{" "}
                    · {read.required ? "Required" : "Optional"} · {read.purpose}
                  </option>
                ))}
              </select>
            </label>
          )}
          <AccessRequestEditor
            key={suggestion ?? "manual"}
            request={{
              operationId,
              projectId,
              revision: 1,
              required: proposed?.required ?? true,
              scope: {
                workspaceId,
                profileId: profile.profileId,
                assignmentId,
                generation: assignment.generation,
                assignmentRevision: assignment.revision,
                audience: "private",
                hostId: pinned ?? hosts[0] ?? "coordinator",
                operation: proposed?.operation ?? "",
                resourceId: "",
                accountId: "",
                organizationId: "",
                purpose:
                  proposed?.purpose ??
                  (assignment.pinnedRole ?? profile).role.slice(0, 500),
                unattended: false,
                rule: null,
              },
            }}
            rules={data.rules}
            hosts={pinned ? [pinned] : hosts}
            memories={() =>
              rpc.call("bot_access_memories", { projectId, assignmentId })
            }
            save={(input) => rpc.call("bot_access_save", input)}
            select={select}
          />
        </div>
      )}
    </details>
  );
}

export function AccessRequestEditor({
  hosts,
  rules,
  memories,
  request,
  save,
  select,
}: {
  hosts?: string[];
  rules?: AssignmentAccess["rules"];
  memories?: () => Promise<{ id: string; name: string }[]>;
  request: AccessRequest;
  save: Actions["save"];
  select: (key: AccessKey) => void;
}) {
  const [operation, setOperation] = useState(
    mapping(request.scope.operation) ? request.scope.operation : "",
  );

  const [resources, setResources] = useState<
    { id: string; name: string }[] | "error" | null
  >(null);

  const connectorSpecs = connectorSpecsFor(request);
  const spec = connectorSpecs[operation];
  const ask = operation === "private.ask";
  const input = operation === "schedule.input";

  const publication = draftOperation(operation);
  const webhook = operation === "webhook.events.receive";
  const reviewing = operation === "github.reviews.read";

  const investigation =
    operation === "github.diff.read" || operation === "github.logs.read";

  const [reviewOnly, setReviewOnly] = useState(
    request.scope.purpose === "private-pr-review",
  );

  const privateReview = operation === "github.diff.read" && reviewOnly;
  const local = operation === "memory.read";
  const listMemories = useEffectEvent(() => memories?.());
  useEffect(() => {
    let current = true;

    if (local)
      void listMemories()?.then(
        (items) => {
          if (current) setResources(items);
        },
        () => {
          if (current) setResources("error");
        },
      );

    return () => {
      current = false;
    };
  }, [local]);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  return (
    <form
      className="space-y-2"
      onSubmit={async (event) => {
        event.preventDefault();

        if (!mapping(operation) || busy) return;
        const values = new FormData(event.currentTarget);

        const installation = webhook
          ? readWebhook(values, request.revision)
          : spec && readInstallation(spec, values, request.revision);

        if (spec && !installation) {
          if (webhook) {
            setMessage(
              "Choose an active private automation. Check the hook ID, event type and unique field mappings.",
            );
            event.currentTarget
              .querySelector<HTMLInputElement>('input[name="eventType"]')
              ?.focus();

            return;
          }

          setMessage("Enter an allowed sender and select at least one event.");
          event.currentTarget
            .querySelector<HTMLInputElement>(
              String(values.get("actors") ?? "").trim()
                ? 'input[name="events"]'
                : 'input[name="actors"]',
            )
            ?.focus();

          return;
        }

        const unattended =
          input ||
          (ask && values.has("scheduledAsk")) ||
          ((investigation || operation === "sentry.issues.summary") &&
            !privateReview &&
            values.has("eventRead")) ||
          (operation === "github.checks.read" &&
            values.has("backgroundChecks"));

        if (
          ((reviewing || privateReview || publication) &&
            !pullTarget(String(values.get("resourceId")))) ||
          (operation === "github.checks.read" &&
            unattended &&
            !watchTarget({
              operation,
              unattended,
              audience: request.scope.audience,
              resourceId: String(values.get("resourceId")),
            }))
        ) {
          setMessage(
            "Enter one pull request in the format github:37:acme/web#84.",
          );
          event.currentTarget
            .querySelector<HTMLInputElement>('input[name="resourceId"]')
            ?.focus();

          return;
        }

        setMessage("");

        const selectedRule = rules?.find(
          (rule) => rule.id === values.get("rule"),
        );

        if (
          operation === "sentry.issues.summary" &&
          unattended &&
          selectedRule
        ) {
          setMessage(
            "A linked schedule cannot authorize an event rule. Choose This request to review event access.",
          );

          return;
        }

        setBusy(true);

        try {
          const scope = { ...request.scope };
          delete scope.connector;

          const key = await save({
            ...request,
            scope: {
              ...scope,
              operation,
              unattended,
              purpose: input
                ? "source-read"
                : publication
                  ? "reviewed-draft"
                  : reviewing
                    ? "private-review"
                    : privateReview
                      ? "private-pr-review"
                      : ask || investigation
                        ? "private-ask"
                        : String(values.get("purpose")),
              hostId: String(values.get("hostId") ?? request.scope.hostId),
              rule:
                ask ||
                reviewing ||
                publication ||
                investigation ||
                input ||
                (operation === "sentry.issues.summary" && unattended)
                  ? null
                  : rules
                    ? selectedRule
                      ? { id: selectedRule.id, revision: selectedRule.revision }
                      : null
                    : request.scope.rule,
              accountId:
                local || input ? "workspace" : String(values.get("accountId")),
              organizationId: ask
                ? "account-pool"
                : local || input
                  ? request.projectId
                  : String(values.get("organizationId")),
              resourceId: ask
                ? request.projectId
                : String(values.get("resourceId")),
              ...installation,
            },
          });

          select(key);
        } catch {
          setMessage(
            "Couldn’t save access. Check the assignment and reopen the request.",
          );
        } finally {
          setBusy(false);
        }
      }}
    >
      <label>
        Read operation
        <select
          className="block min-h-11 w-full rounded-md border border-input bg-transparent"
          value={operation}
          required
          onChange={(event) => {
            const next = event.target.value;
            setReviewOnly(false);
            setOperation(next);
            setResources(null);
          }}
        >
          <option value="">Choose a source</option>
          {Object.keys(connectorSpecs).map((id) => (
            <option key={id} value={id}>
              {connectorOperation(id)?.label}
            </option>
          ))}
          {Object.entries({ ...botOperations, ...draftOperations }).map(
            ([id, item]) => (
              <option key={id} value={id}>
                {item.label}
              </option>
            ),
          )}
        </select>
      </label>
      {input ? (
        <p>
          Enter one message ID in the form thread#msg=2. A read-only check can
          inspect this message after you confirm a schedule.
        </p>
      ) : ask ? (
        <>
          <p>Use one included Codex account for this project.</p>
          <label className="flex min-h-11 items-center gap-2">
            <input
              name="scheduledAsk"
              type="checkbox"
              defaultChecked={
                request.scope.operation === operation &&
                request.scope.unattended
              }
            />
            Scheduled questions, reviewed excerpts and event investigations
          </label>
          <p>
            Leave unchecked for interactive questions and private
            investigations.
          </p>
        </>
      ) : publication ? (
        <p>
          Use the watched PR, account and organization. A branch push and a
          draft PR need separate grants and one final review of the exact
          change.
        </p>
      ) : reviewing ? (
        <p>
          Read comments and merge status when you open private follow-up. Use
          the same account, organization and pull request as your check watch.
          This cannot start work or post replies.
        </p>
      ) : privateReview ? (
        <p>
          Review the changed paths on one watched pull request for unresolved
          merge markers. Save only file names, line references and findings. Use
          the same account, organization and resource ID as the watch.
        </p>
      ) : investigation ? (
        <p>
          Private investigations only. Read{" "}
          {operation === "github.diff.read"
            ? "a selected file diff"
            : "failure annotations for one selected check"}{" "}
          from a watched pull request. Use the same account, organization and
          resource ID as the watch, such as github:37:acme/web#84. This cannot
          start work or publish changes.
        </p>
      ) : (
        <label className="block">
          Purpose
          <Input
            name="purpose"
            className="min-h-11"
            defaultValue={request.scope.purpose}
            required
            maxLength={500}
            pattern=".*\S.*"
          />
        </label>
      )}
      {hosts && hosts.length > 1 && (
        <label>
          Host
          <select
            name="hostId"
            className="block min-h-11 w-full rounded-md border border-input bg-background"
          >
            {hosts.map((id) => (
              <option key={id}>{id}</option>
            ))}
          </select>
        </label>
      )}
      {!spec &&
        !ask &&
        !input &&
        !investigation &&
        !reviewing &&
        !publication &&
        !!rules?.length && (
          <label>
            Limit to a linked rule
            <select
              name="rule"
              className="block min-h-11 w-full rounded-md border border-input bg-background"
            >
              <option value="">This request</option>
              {rules.map((rule) => (
                <option key={rule.id} value={rule.id}>
                  {rule.name}
                </option>
              ))}
            </select>
          </label>
        )}
      {operation === "sentry.issues.summary" && (
        <p>
          Use your Sentry organization slug for the account and organization.
          Enter the numeric Sentry project ID as the resource.
        </p>
      )}
      {operation === "github.diff.read" && (
        <label className="flex min-h-11 items-center gap-2">
          <input
            type="checkbox"
            checked={privateReview}
            onChange={(event) => setReviewOnly(event.currentTarget.checked)}
          />
          Use only for manual PR review
        </label>
      )}
      {!privateReview &&
        (investigation || operation === "sentry.issues.summary") && (
          <label className="flex min-h-11 items-center gap-2">
            <input
              type="checkbox"
              key={operation}
              name="eventRead"
              defaultChecked={
                request.scope.operation === operation &&
                request.scope.unattended
              }
            />
            Allow this read for reviewed event rules
          </label>
        )}
      {operation === "github.checks.read" && (
        <div>
          <label className="flex min-h-11 items-center gap-2">
            <input
              type="checkbox"
              name="backgroundChecks"
              defaultChecked={
                request.scope.operation === operation &&
                request.scope.unattended
              }
            />
            Allow background checks for this pull request
          </label>
          <p>
            Start watching separately in GitHub. Watching cannot run an agent or
            post to GitHub.
          </p>
          <p className="[overflow-wrap:anywhere]">
            Use personal:USER_ID or app:APP_ID, the numeric repository owner ID
            and a resource such as github:37:acme/web#84.
          </p>
        </div>
      )}
      {local && Array.isArray(resources) && resources.length > 0 && (
        <label>
          Project memory
          <select
            name="resourceId"
            required
            className="block min-h-11 w-full rounded-md border border-input bg-background"
          >
            <option value="">Choose one memory</option>
            {resources.map((item) => (
              <option value={item.id} key={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {local && resources === "error" && (
        <p>Memory is unavailable. Enter a known ID to review setup.</p>
      )}
      {local && Array.isArray(resources) && !resources.length && (
        <p>No project memories available.</p>
      )}
      {webhook ? (
        <WebhookFields
          projectId={request.projectId}
          assignmentId={request.scope.assignmentId}
        />
      ) : (
        spec && (
          <ConnectorFields
            key={operation}
            spec={spec}
            current={
              request.scope.operation === operation
                ? request.scope.connector
                : undefined
            }
          />
        )
      )}
      {(["accountId", "organizationId", "resourceId"] as const)
        .filter((field) =>
          webhook
            ? field !== "organizationId"
            : ask
              ? field === "accountId"
              : input
                ? field === "resourceId"
                : !local ||
                  (field === "resourceId" &&
                    !(Array.isArray(resources) && resources.length)),
        )
        .map((field) => (
          <label key={field} className="block">
            {spec?.accounts[field] ??
              {
                accountId: "Account ID",
                organizationId: "Organization ID",
                resourceId: "Resource ID",
              }[field]}
            <Input
              name={field}
              className="min-h-11"
              key={operation}
              defaultValue={
                request.scope.operation === operation
                  ? request.scope[field]
                  : ""
              }
              required
              maxLength={256}
              pattern="[^*]+"
            />
          </label>
        ))}
      <p>
        Use the integration’s resource IDs. Keep credentials with the
        integration.
      </p>
      <p role="status">{message}</p>
      <Button
        className={control}
        variant="outline"
        type="submit"
        disabled={busy}
      >
        Review request
      </Button>
    </form>
  );
}

export function BotAccessReview({
  draft,
  actions,
  viewChecks,
  open,
  select,
  close,
}: {
  draft: AccessKey;
  actions: Actions;
  viewChecks?: (subPath: string) => void;
  open?: (path: string) => void;
  select: (key: AccessKey) => void;
  close: (request?: AccessRequest) => void;
}) {
  const title = useRef<HTMLHeadingElement>(null);
  const expiryField = useRef<HTMLInputElement>(null);
  const [expires, setExpires] = useState("");
  const [screen, setScreen] = useState<Screen>({ kind: "loading" });
  const sequence = useRef(0);
  const { projectId, operationId, revision } = draft;

  function verifiedView(view: AccessView) {
    const source = mapping(view.request.scope.operation);
    const actionable = view.status === "ready" || view.status === "review";

    if (
      view.version !== 1 ||
      !Object.hasOwn(explanations, view.status) ||
      view.request.projectId !== projectId ||
      view.request.operationId !== operationId ||
      view.request.revision !== revision ||
      (actionable &&
        (!source ||
          source.pluginId !== view.pluginId ||
          !view.connection?.reviewId?.trim() ||
          !view.connection.accountLabel ||
          !view.connection.resourceLabel)) ||
      (view.status === "ready" &&
        (view.grant?.state !== "active" || view.grant.issuer !== view.pluginId))
    )
      throw new Error("Access response changed.");

    return view;
  }

  async function load() {
    const id = ++sequence.current;
    setScreen({ kind: "loading" });

    try {
      const view = verifiedView(await actions.review(draft));

      if (sequence.current === id)
        setScreen({ kind: "show", view, message: "" });
    } catch {
      if (sequence.current === id)
        setScreen({
          kind: "error",
          message:
            "Cannot verify this request. Check the owner session and plugin versions.",
        });
    }
  }

  const start = useEffectEvent(load);

  const invalidate = useEffectEvent(() => {
    sequence.current++;
  });

  useEffect(() => {
    const trigger = document.activeElement;
    title.current?.focus();
    void start();

    return () => {
      invalidate();

      if (trigger instanceof HTMLElement && trigger.isConnected)
        trigger.focus();
    };
  }, [projectId, operationId, revision]);

  const view =
    screen.kind === "busy" || screen.kind === "show" ? screen.view : null;

  const busy = screen.kind === "busy";
  const status = view?.status;

  const install =
    status === "missing" || status === "disabled" || status === "incompatible";

  const connect =
    status === "expired" ||
    status === "disconnected" ||
    status === "wrong-account" ||
    status === "wrong-resource" ||
    status === "denied";

  const path = view && setupPath(view);
  const scope = view?.request.scope;
  const watch = scope && watchTarget(scope);
  const connector = scope && connectorOperation(scope.operation);
  const grant = view?.grant;
  const connection = view?.connection;
  const step = install ? 1 : connect ? 2 : 3;

  async function act(kind: "test" | "revoke" | AccessApproval["duration"]) {
    if (!view || busy) return;

    const expiresAt =
      kind === "project" || (kind === "rule" && connector)
        ? Date.parse(expires)
        : null;

    if (
      expiresAt !== null &&
      (!Number.isFinite(expiresAt) || expiresAt <= Date.now())
    ) {
      setScreen({ kind: "show", view, message: "Choose a future expiry." });
      expiryField.current?.focus();

      return;
    }

    const id = ++sequence.current;
    setScreen({ kind: "busy", view, message: "Checking access…" });

    try {
      let next: AccessView;
      let message: string;

      if (kind === "revoke" && grant) {
        const outcome = await actions.revoke({
          ...draft,
          grantId: grant.id,
          grantRevision: grant.revision,
        });

        next = verifiedView(await actions.review(draft));
        message =
          outcome.state === "revoked"
            ? "Access revoked. The connection stays available."
            : "Access revoked. Waiting for the source to confirm cancellation.";
      } else if (connection && kind !== "revoke") {
        const input = { ...draft, reviewId: connection.reviewId };

        if (kind === "test") {
          next = verifiedView(await actions.test(input));

          if (
            next.status !== "ready" ||
            next.connection?.reviewId !== input.reviewId
          )
            throw new Error("Read test changed.");
          message = "Read test passed. The request is still pending.";
        } else {
          next = verifiedView(
            await actions.allow({ ...input, duration: kind, expiresAt }),
          );
          message =
            next.status === "ready"
              ? "Access granted. The request is still pending."
              : "Review current access.";
        }
      } else return;

      if (id === sequence.current) {
        setScreen({ kind: "show", view: next, message });
        title.current?.focus();
      }
    } catch {
      if (id === sequence.current)
        setScreen({
          kind: "error",
          message:
            kind === "test"
              ? "Read test could not be verified. Check access again."
              : "The outcome is unconfirmed. Check access before trying again.",
        });
    }
  }

  return (
    <section
      className="@container min-w-0 space-y-3 text-sm [overflow-wrap:anywhere]"
      onKeyDown={(event) => {
        if (
          event.key !== "Escape" ||
          event.target instanceof HTMLInputElement ||
          event.target instanceof HTMLSelectElement
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        const details = event.currentTarget.querySelector("details[open]");

        if (details instanceof HTMLDetailsElement) {
          details.open = false;
          details.querySelector("summary")?.focus();
        } else if (!busy) close(view?.request);
      }}
    >
      <h2 tabIndex={-1} ref={title} className="text-base font-semibold">
        {view
          ? "Step " + step + " of 3 · " + explanations[view.status]
          : "Bot access"}
      </h2>
      <div role="status">
        {screen.kind === "loading" ? "Checking access…" : screen.message}
      </div>
      {view && scope && (
        <div className="grid gap-4 @2xl:grid-cols-[minmax(0,1fr)_minmax(0,18rem)]">
          <div className="min-w-0 space-y-2">
            <p>
              {scope.profileId} · {projectId} · {scope.audience}
            </p>
            <p className="font-medium">
              {mapping(scope.operation)?.label ?? scope.operation}
            </p>
            <p>
              {scope.operation === "github.diff.read" &&
              scope.purpose === "private-pr-review"
                ? "Manual PR review only. Check the selected diff for unresolved merge markers. Keep file names, line references and findings private."
                : scope.purpose}
            </p>
            <p>
              {view.request.required
                ? "Required"
                : status === "ready"
                  ? "Optional"
                  : "Optional · omitted until ready"}
            </p>
            {install && (
              <p>
                {view.publisher} · {view.pluginId} affects the whole workspace.
                Installing or enabling it grants no bot access.
              </p>
            )}
            <p>
              Account · {connection?.accountLabel} {scope.accountId} ·{" "}
              {scope.organizationId}
            </p>
            <p>
              Resource · {connection?.resourceLabel} {scope.resourceId}
            </p>
            <p>
              Host · {scope.hostId} ·{" "}
              {scope.unattended
                ? scope.operation === "private.ask"
                  ? "Scheduled and event model calls · Included account only"
                  : scope.operation === "slack.replies.send"
                    ? "Owner-approved replies"
                    : connector
                      ? "Incoming events"
                      : "Background reads"
                : "Interactive only"}
            </p>
            {scope.rule && (
              <p>
                Rule · {scope.rule.id} · revision {scope.rule.revision}
              </p>
            )}
            {scope.connector ? (
              <ConnectorPanel view={view} refresh={load} />
            ) : draftOperation(scope.operation) ? (
              <p>
                {scope.operation === "github.branch.push"
                  ? "Allow a new branch only. Existing branches stay unchanged."
                  : "Allow a draft PR on the reviewed branch only."}{" "}
                You approve the exact patch and both public actions together
                before anything leaves Omnyo.
              </p>
            ) : connector ? (
              <p>
                Only new failed checks enter this private investigation. No
                replies are posted.
              </p>
            ) : (
              <p>No posting, edits, worker starts or automatic runs.</p>
            )}
            {connection && (
              <p>
                Verified {new Date(connection.validatedAt).toLocaleString()}
              </p>
            )}
            {grant && (
              <p>
                Grant · {grant.state} · {grant.duration}
                {grant.expiresAt !== null
                  ? " · until " + new Date(grant.expiresAt).toLocaleString()
                  : ""}
              </p>
            )}
            {connection && (
              <ConnectionUsage
                key={connection.reviewId}
                view={view}
                actions={actions}
                select={select}
              />
            )}
            {!grant && !busy && (!connector || !!scope.connector) && (
              <details>
                <summary className="flex min-h-11 cursor-pointer items-center">
                  Change source or resource
                </summary>
                <AccessRequestEditor
                  request={{
                    ...view.request,
                    revision: view.request.revision + 1,
                  }}
                  save={actions.save}
                  select={select}
                />
              </details>
            )}
          </div>
          <div className="flex min-w-0 flex-col gap-2">
            {(install || connect) &&
              path &&
              (open ? (
                <Button
                  className={control}
                  disabled={busy}
                  onClick={() => open(path)}
                >
                  {connect
                    ? "Review connection"
                    : status === "disabled"
                      ? "Review enablement"
                      : status === "missing"
                        ? "Review installation"
                        : "Review update"}
                </Button>
              ) : (
                <p>Open plugin management in a compatible app.</p>
              ))}
            {status === "review" && connection && (
              <>
                {!scope.unattended &&
                  scope.operation !== "github.reviews.read" &&
                  !draftOperation(scope.operation) &&
                  !(
                    scope.operation === "github.diff.read" &&
                    scope.purpose === "private-pr-review"
                  ) && (
                    <Button
                      className={control}
                      disabled={busy}
                      onClick={() => void act("once")}
                    >
                      Allow once
                    </Button>
                  )}
                {connector && (
                  <label>
                    Access expires
                    <Input
                      type="datetime-local"
                      className="my-2 min-h-11 min-w-0"
                      ref={expiryField}
                      value={expires}
                      onChange={(event) => setExpires(event.target.value)}
                    />
                  </label>
                )}
                {scope.rule ? (
                  <Button
                    className={control}
                    variant={scope.unattended ? "default" : "outline"}
                    disabled={busy}
                    onClick={() => void act("rule")}
                  >
                    Allow for this rule
                  </Button>
                ) : (
                  <details>
                    <summary className="flex min-h-11 cursor-pointer items-center">
                      {scope.unattended
                        ? "Choose an expiry for background checks"
                        : draftOperation(scope.operation)
                          ? "Choose an expiry for publication access"
                          : scope.operation === "github.reviews.read"
                            ? "Choose an expiry for review access"
                            : "More access options"}
                    </summary>
                    <label>
                      Project access expires
                      <Input
                        type="datetime-local"
                        className="my-2 min-h-11 min-w-0"
                        ref={expiryField}
                        value={expires}
                        onChange={(event) => setExpires(event.target.value)}
                      />
                    </label>
                    <Button
                      className={control}
                      variant="outline"
                      disabled={busy}
                      onClick={() => void act("project")}
                    >
                      Allow until expiry
                    </Button>
                  </details>
                )}
              </>
            )}
            {status === "ready" && watch && viewChecks && (
              <Button
                className={control}
                disabled={busy}
                onClick={() =>
                  viewChecks("pulls/" + watch.repo + "/" + watch.number)
                }
              >
                View checks
              </Button>
            )}
            {status === "ready" &&
              !connector &&
              !draftOperation(scope.operation) && (
                <Button
                  className={control}
                  variant="outline"
                  disabled={busy}
                  onClick={() => void act("test")}
                >
                  Test read
                </Button>
              )}
            {grant?.state === "reconciling" && (
              <Button
                className={control}
                variant="outline"
                disabled={busy}
                onClick={() => void act("revoke")}
              >
                Check cancellation
              </Button>
            )}
            {grant &&
              (grant.state === "active" || grant.state === "reserved") && (
                <>
                  <p>
                    Revoking stops this {connector ? "permission" : "read"} in{" "}
                    {projectId} only.
                  </p>
                  <Button
                    className={control}
                    variant="outline"
                    disabled={busy}
                    onClick={() => void act("revoke")}
                  >
                    Revoke
                  </Button>
                </>
              )}
          </div>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {screen.kind !== "loading" && (
          <Button
            variant="outline"
            className={control}
            disabled={busy}
            onClick={() => void load()}
          >
            Check again
          </Button>
        )}
        <Button
          variant="ghost"
          className={control}
          disabled={busy}
          onClick={() => close(view?.request)}
        >
          {status === "ready" ? "Return to Bots" : "Cancel"}
        </Button>
      </div>
    </section>
  );
}

export function BotAccessPanel({
  draft,
  close,
}: {
  draft: AccessKey;
  close: () => void;
}) {
  const rpc = useRpc<typeof botAccessContract>();
  const navigate = experimental_useAppNavigate();

  return (
    <BotAccessReview
      draft={draft}
      close={(request) =>
        request
          ? navigate.toPluginPanel("automations", {
              subPath: [
                "profile",
                request.scope.profileId,
                request.projectId,
                request.scope.assignmentId,
                "access",
              ].join("/"),
            })
          : close()
      }
      select={({ projectId, operationId, revision }) =>
        navigate.toPluginPanel("automations", {
          subPath: accessPath({ projectId, operationId, revision }),
        })
      }
      viewChecks={(subPath) =>
        navigate.toPluginPanel("workspace-github", { subPath })
      }
      open={navigate.experimental_navigateToPath}
      actions={{
        save: (input) => rpc.call("bot_access_save", input),
        usedBy: (input) => rpc.call("bot_access_used_by", input),
        review: (input) => rpc.call("bot_access_review", input),
        allow: (input) => rpc.call("bot_access_allow", input),
        test: (input) => rpc.call("bot_access_test", input),
        revoke: (input) => rpc.call("bot_access_revoke", input),
      }}
    />
  );
}
