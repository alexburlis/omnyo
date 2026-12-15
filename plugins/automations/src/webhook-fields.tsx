import { useEffect, useState } from "react";
import { useRpc, experimental_useAppNavigate } from "@omnyo/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { readWebhookDefinition } from "./bot-webhook-model.js";
import type {
  webhookSetup,
  WebhookDefinition,
} from "./bot-webhook-contract.js";
import type {
  scheduleContract,
  ScheduleStatus,
} from "./bot-schedule-contract.js";

const selectClass =
  "block min-h-11 w-full rounded-md border border-input bg-background";

export function WebhookFields({
  projectId,
  assignmentId,
}: {
  projectId: string;
  assignmentId: string;
}) {
  const rpc = useRpc<typeof scheduleContract>();
  const [rows, update] = useState<ScheduleStatus[] | null>(null);
  const [selected, choose] = useState("");
  const [count, resize] = useState(1);
  useEffect(() => {
    let active = true;
    void rpc.call("bot_schedule_list", { projectId, assignmentId }).then(
      ({ schedules }) => {
        if (active)
          update(
            schedules.filter(
              ({ phase, review }) =>
                phase === "active" &&
                review.mode === "agent" &&
                review.trigger.triggerType === "schedule" &&
                review.draft.source.kind === "job" &&
                review.draft.target.assignmentId === assignmentId,
            ),
          );
      },
      () => {
        if (active) update([]);
      },
    );

    return () => {
      active = false;
    };
  }, [rpc, projectId, assignmentId]);
  const action = rows?.find((row) => row.automationId === selected);

  return (
    <fieldset className="space-y-2">
      <legend className="font-medium">Signed webhook</legend>
      <p>
        Each new event can run the selected private automation once. Only mapped
        fields become evidence. Its prompt, account, limits and destination stay
        fixed.
      </p>
      <p>
        Only active, reviewed recurring agent automations are supported. Scripts
        and State Machines cannot receive these events.
      </p>
      <label className="block">
        Automation
        <select
          required
          className={selectClass}
          value={selected}
          onChange={(event) => choose(event.target.value)}
        >
          <option value="">
            {rows
              ? rows.length
                ? "Choose a reviewed automation"
                : "Review a recurring agent automation first"
              : "Checking automations…"}
          </option>
          {rows?.map((row) => (
            <option key={row.automationId} value={row.automationId}>
              {row.review.name}
            </option>
          ))}
        </select>
      </label>
      {action && (
        <>
          <p>{action.review.summary}</p>
          <p>
            {action.review.access.destination} · {action.review.access.hostId} ·{" "}
            {action.review.access.model?.model} ·{" "}
            {action.review.access.model?.cap} starts per day
          </p>
          <input type="hidden" name="automation" value={action.automationId} />
          <input
            type="hidden"
            name="actionRevision"
            value={action.review.access.ruleRevision}
          />
          <input type="hidden" name="pinned" value={action.review.revision} />
        </>
      )}
      <input type="hidden" name="organizationId" value={projectId} />
      <label className="block">
        Connection ID
        <Input
          className="min-h-11"
          name="connectionId"
          required
          maxLength={128}
          pattern="[a-zA-Z0-9_\-]+"
        />
      </label>
      <label className="block">
        Signing credential name
        <Input
          className="min-h-11"
          name="credentialKey"
          required
          maxLength={64}
          pattern="[a-zA-Z0-9_\-]+"
        />
      </label>
      <p>
        Choose a unique credential name. Enter the signing key in Automations
        settings, then return to this connection to confirm it.
      </p>
      <label className="block">
        Event type
        <Input
          className="min-h-11"
          required
          maxLength={128}
          name="eventType"
          placeholder="release.failed"
        />
      </label>
      <label className="block">
        Schema version
        <Input
          className="min-h-11"
          name="schemaVersion"
          required
          type="number"
          min={1}
          defaultValue={1}
        />
      </label>
      {Array.from({ length: count }, (_, index) => (
        <fieldset key={index} className="space-y-1">
          <legend>Field {index + 1}</legend>
          <label className="block">
            Incoming field
            <Input name="field" className="min-h-11" maxLength={64} required />
          </label>
          <label>
            Type
            <select className={selectClass} name="fieldType">
              <option>text</option>
              <option>integer</option>
              <option>boolean</option>
            </select>
          </label>
          <label className="block">
            Automation parameter
            <Input
              name="parameter"
              className="min-h-11"
              maxLength={64}
              required
            />
          </label>
        </fieldset>
      ))}
      <Button
        type="button"
        variant="outline"
        disabled={count >= 32}
        onClick={() => resize((n) => n + 1)}
      >
        Add field
      </Button>
      <Button
        type="button"
        variant="ghost"
        disabled={count <= 1}
        onClick={() => resize((n) => n - 1)}
      >
        Remove last field
      </Button>
    </fieldset>
  );
}

export function readWebhook(form: FormData, revision: number) {
  const value = (field: string) => String(form.get(field) ?? "").trim();
  const types = form.getAll("fieldType");
  const parameters = form.getAll("parameter");

  const parsed = readWebhookDefinition({
    hookId: value("resourceId"),
    eventType: value("eventType"),
    version: Number(value("schemaVersion")),
    action: {
      kind: "automation",
      id: value("automation"),
      revision: Number(value("actionRevision")),
    },
    fields: form.getAll("field").map((field, index) => ({
      field,
      type: types[index],
      parameter: parameters[index],
    })),
  });

  if (!parsed) return;
  const connectionId = value("connectionId");

  return {
    connector: {
      installationId: connectionId,
      connectionId,
      actors: [value("accountId")],
      events: [parsed.eventType],
      credentialKey: value("credentialKey"),
      details: {
        definition: JSON.stringify(parsed),
        version: value("pinned"),
      },
    },
    rule: { id: "installation-" + connectionId, revision },
    audience: "private",
    unattended: true,
  };
}

export function WebhookReview({
  definition,
  credentialKey,
}: {
  definition: string;
  credentialKey: string;
}) {
  let value: WebhookDefinition | undefined;

  try {
    value = readWebhookDefinition(JSON.parse(definition));
  } catch {
    value = undefined;
  }

  if (!value) return <p role="status">Review the webhook mapping again.</p>;

  return (
    <div className="space-y-1">
      <p>
        Run private automation {value.action.id} · revision{" "}
        {value.action.revision}
      </p>
      <p>
        Schema v{value.version} · signing credential {credentialKey}
      </p>
      {value.fields.map((f) => (
        <p key={f.field}>
          {f.field} ({f.type}) → {f.parameter}
        </p>
      ))}
      <p>
        Only these fields become evidence. Each new event can start one included
        run under the existing limits. No reply is sent.
      </p>
    </div>
  );
}

export function WebhookControl({
  grantId,
  hookId,
}: {
  grantId: string;
  hookId: string;
}) {
  const rpc = useRpc<typeof webhookSetup>();
  const nav = experimental_useAppNavigate();
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [version, setVersion] = useState(1);
  const [minutes, setMinutes] = useState(0);

  async function configure() {
    if (
      busy ||
      !Number.isSafeInteger(version) ||
      version < 1 ||
      !Number.isSafeInteger(minutes) ||
      minutes < 0
    )
      return;
    setBusy(true);

    try {
      const result = await rpc.call("bot_webhook_configure", {
        grantId,
        hookId,
        version,
        overlapUntil:
          version > 1 && minutes ? Date.now() + minutes * 60000 : null,
      });

      setNotice("Signing version " + result.version + " configured.");
    } catch {
      setNotice(
        "Check the installed signing version and review the current automation again.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2">
      <p>
        Confirm the signing version before the first delivery. For rotation,
        enter the same credential name and next protected key in Automations
        settings, then confirm the new version here.
      </p>
      <label className="block">
        Signing version
        <Input
          type="number"
          min={1}
          className="min-h-11"
          value={version}
          onChange={(e) => setVersion(e.target.valueAsNumber)}
        />
      </label>
      {version > 1 && (
        <label className="block">
          Keep the prior key for how many minutes?
          <Input
            type="number"
            min={0}
            className="min-h-11"
            value={minutes}
            onChange={(e) => setMinutes(e.target.valueAsNumber)}
          />
        </label>
      )}
      <Button
        type="button"
        variant="outline"
        disabled={busy}
        onClick={() => void configure()}
      >
        {version > 1 ? "Rotate signing key" : "Confirm signing key"}
      </Button>
      <Button
        type="button"
        variant="outline"
        onClick={() =>
          nav.toPluginPanel("automations", { subPath: "webhooks/" + hookId })
        }
      >
        Check sample and delivery
      </Button>
      <p role="status">{notice}</p>
    </div>
  );
}
