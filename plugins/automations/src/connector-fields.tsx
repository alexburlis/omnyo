import type { AccessRequest } from "./bot-access-contract.js";
import { Input } from "@/components/ui/input";

type Config = NonNullable<AccessRequest["scope"]["connector"]>;

type Field = keyof Config["details"];

type Spec = {
  single?: boolean;
  help: string;
  accounts: Record<"accountId" | "organizationId" | "resourceId", string>;
  events: readonly string[];
  details: Partial<
    Record<
      Field,
      { label: string; optional?: boolean; options?: readonly string[] }
    >
  >;
};

const slack: Spec = {
  single: true,
  help: "Choose one DM or one channel for this installation. Use the same app, connection and credential name for related channels. Add reply access separately. Socket Mode works without a public URL.",
  accounts: {
    accountId: "Slack bot user ID",
    organizationId: "Slack workspace ID",
    resourceId: "DM or channel ID",
  },
  events: ["dm", "mention"],
  details: {
    appId: { label: "Slack app ID" },
    enterpriseId: { label: "Enterprise ID", optional: true },
    transport: {
      label: "Receive through",
      options: ["socket", "http", "overlap"],
    },
  },
};

export const connectorSpecs: Readonly<Record<string, Spec>> = {
  "slack.events.receive": slack,
  "slack.replies.send": {
    ...slack,
    help: "Use the same installation, account, channel and event as the incoming grant. Each exact reply still needs approval.",
  },
};

export function connectorSpecsFor({
  scope,
}: AccessRequest): Readonly<Record<string, Spec>> {
  if (!scope.connector || connectorSpecs[scope.operation])
    return connectorSpecs;
  const details: Spec["details"] = {};

  for (const field of Object.keys(scope.connector.details) as Field[]) {
    details[field] = {
      label: field.replace(/[A-Z]/gu, (letter) => " " + letter.toLowerCase()),
    };
  }

  return {
    ...connectorSpecs,
    [scope.operation]: {
      help: "Review the existing filters. Changing them requires a new access review.",
      accounts: {
        accountId: "Account ID",
        organizationId: "Organization ID",
        resourceId: "Resource ID",
      },
      events: scope.connector.events,
      details,
    },
  };
}

const value = (form: FormData, name: string) =>
  String(form.get(name) ?? "").trim();

export function readInstallation(spec: Spec, form: FormData, revision: number) {
  const details: Config["details"] = {};

  for (const id of Object.keys(spec.details) as Field[]) {
    const entry = value(form, id);

    if (entry) details[id] = entry;
  }

  const events = [...new Set(form.getAll("events").map(String))].filter(
    (event) => spec.events.includes(event),
  );

  const actors = [
    ...new Set(
      value(form, "actors")
        .split(/[\s,]+/u)
        .filter(Boolean),
    ),
  ];

  if (!actors.length || !events.length) return;

  const connector: Config = {
    actors,
    events,
    details,
    connectionId: value(form, "connectionId"),
    installationId: value(form, "installationId"),
    credentialKey: value(form, "credentialKey"),
  };

  return {
    connector,
    rule: { id: "installation-" + connector.installationId, revision },
    unattended: true,
    audience: "private",
  };
}

export function ConnectorFields({
  spec,
  current,
}: {
  spec: Spec;
  current?: Config | undefined;
}) {
  return (
    <fieldset className="space-y-2">
      <legend className="font-medium">Connection scope</legend>
      <p>{spec.help}</p>
      <p>
        Access starts paused. Use the credential name from the integration.
        Never paste a token here.
      </p>
      {(
        ["installationId", "connectionId", "credentialKey", "actors"] as const
      ).map((field) => (
        <label key={field} className="block">
          {
            {
              installationId: "Installation ID",
              connectionId: "Connection ID",
              credentialKey: "Credential name",
              actors: "Allowed sender IDs, separated by commas",
            }[field]
          }
          <Input
            name={field}
            className="min-h-11"
            required
            maxLength={
              field === "actors" ? 4096 : field === "credentialKey" ? 64 : 128
            }
            pattern={
              field === "actors" ? "[a-zA-Z0-9_,: @\\-]+" : "[a-zA-Z0-9_\\-]+"
            }
            defaultValue={
              field === "actors" ? current?.actors.join(", ") : current?.[field]
            }
          />
        </label>
      ))}
      <fieldset>
        <legend>Events to receive</legend>
        {spec.events.map((event) => (
          <label key={event} className="flex min-h-11 items-center gap-2">
            <input
              type={spec.single ? "radio" : "checkbox"}
              name="events"
              value={event}
              defaultChecked={
                current?.events.includes(event) ?? spec.events.length === 1
              }
            />
            {event}
          </label>
        ))}
      </fieldset>
      {(Object.keys(spec.details) as Field[]).map((field) => {
        const option = spec.details[field]!;

        return (
          <label key={field} className="block">
            {option.label}
            {option.optional ? " (optional)" : ""}
            {option.options ? (
              <select
                className="block min-h-11 w-full rounded-md border border-input bg-background"
                name={field}
                defaultValue={current?.details[field]}
                required={!option.optional}
              >
                {option.options.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </select>
            ) : (
              <Input
                className="min-h-11"
                maxLength={512}
                required={!option.optional}
                name={field}
                defaultValue={current?.details[field]}
              />
            )}
          </label>
        );
      })}
    </fieldset>
  );
}
