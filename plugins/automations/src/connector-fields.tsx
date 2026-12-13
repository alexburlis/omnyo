import type { AccessRequest } from "./bot-access-contract.js";
import { Input } from "@/components/ui/input";

type Config = NonNullable<AccessRequest["scope"]["connector"]>;

type Field = keyof Config["details"];

type Spec = {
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

const mentions: Spec = {
  help: "Draft private responses to explicit mentions. Requires background Ask access. Nothing gets posted.",
  accounts: {
    accountId: "Account (app:7 or personal:9)",
    organizationId: "Repository owner ID",
    resourceId: "Repository and issue or PR (github:37:acme/web#84)",
  },
  events: ["mention"],
  details: {
    objectKind: { label: "Source", options: ["pr", "issue"] },
    objectId: { label: "GitHub issue or PR node ID" },
  },
};

export const connectorSpecs: Readonly<Record<string, Spec>> = {
  "github.events.receive": mentions,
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
    connectionId: value(
      form,
      spec === mentions ? "installationId" : "connectionId",
    ),
    installationId: value(form, "installationId"),
    credentialKey:
      spec === mentions ? "workspace-github" : value(form, "credentialKey"),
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
        {spec === mentions
          ? "Access starts paused. Use app:7:501 for an app and installation or personal:9 for a user ID."
          : "Access starts paused. Use the credential name from the integration. Never paste a token here."}
      </p>
      {(["installationId", "connectionId", "credentialKey", "actors"] as const)
        .filter(
          (field) =>
            spec !== mentions ||
            field === "installationId" ||
            field === "actors",
        )
        .map((field) => (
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
                field === "actors"
                  ? "[a-zA-Z0-9_,: @\\-]+"
                  : spec === mentions
                    ? "(app:[1-9][0-9]*:[1-9][0-9]*|personal:[1-9][0-9]*)"
                    : "[a-zA-Z0-9_\\-]+"
              }
              defaultValue={
                field === "actors"
                  ? current?.actors.join(", ")
                  : current?.[field]
              }
            />
          </label>
        ))}
      <fieldset>
        <legend>Events to receive</legend>
        {spec.events.map((event) => (
          <label key={event} className="flex min-h-11 items-center gap-2">
            <input
              type="checkbox"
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
