import { assertJsonLimits } from "./workflow-package-data.js";

export const webhookMaxBytes = 64 * 1024;

export const webhookToleranceSeconds = 300;

export const webhookPath = "/api/v1/plugins/automations/http/webhooks/";

export const hookIdPattern = /^[A-Za-z0-9_-]{1,128}$/u;

const values = ["text", "integer", "boolean"] as const;

type ValueType = (typeof values)[number];

export interface WebhookDefinition {
  hookId: string;
  eventType: string;
  version: number;
  fields: { field: string; type: ValueType; parameter: string }[];
  action: {
    kind: "automation" | "state-machine";
    id: string;
    revision: number;
  };
}

function name(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[A-Za-z][A-Za-z0-9_-]{0,63}$/u.test(value) &&
    !/^(?:prototype|constructor|host(?:id)?|command|executable|(?:task)?owner(?:id)?|reply(?:to|destination)?|destination|principal(?:id)?|action|script|shell|argv)$/iu.test(
      value.replaceAll(/[-_]/gu, ""),
    )
  );
}

function positive(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function object(
  value: unknown,
  keys: string[],
): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((k) => Object.hasOwn(value, k))
  );
}

function valueType(v: unknown): v is ValueType {
  return values.some((type) => type === v);
}

export function readWebhookDefinition(
  value: unknown,
): WebhookDefinition | undefined {
  if (!object(value, ["hookId", "eventType", "version", "fields", "action"]))
    return;
  const { hookId, eventType, version, fields, action } = value;

  if (
    typeof hookId !== "string" ||
    !hookIdPattern.test(hookId) ||
    typeof eventType !== "string" ||
    !/^[A-Za-z][A-Za-z0-9._-]{0,127}$/u.test(eventType) ||
    !positive(version) ||
    !Array.isArray(fields) ||
    fields.length === 0 ||
    fields.length > 32 ||
    !object(action, ["kind", "id", "revision"]) ||
    (action.kind !== "automation" && action.kind !== "state-machine") ||
    typeof action.id !== "string" ||
    action.id.length === 0 ||
    action.id.length > 256 ||
    !positive(action.revision)
  )
    return;
  const mappings: WebhookDefinition["fields"] = [];

  for (const item of fields) {
    if (!object(item, ["field", "type", "parameter"])) return;
    const { field, type, parameter } = item;

    if (
      !name(field) ||
      !name(parameter) ||
      !valueType(type) ||
      mappings.some((m) => m.field === field || m.parameter === parameter)
    )
      return;
    mappings.push({ field, type, parameter });
  }

  return {
    hookId,
    eventType,
    version,
    fields: mappings,
    action: { kind: action.kind, id: action.id, revision: action.revision },
  };
}

function validValue(
  type: ValueType,
  v: unknown,
): v is string | number | boolean {
  switch (type) {
    case "integer":
      return Number.isSafeInteger(v);
    case "boolean":
      return typeof v === "boolean";
    case "text":
      return (
        typeof v === "string" &&
        v.length <= 1024 &&
        v.trim().length > 0 &&
        !/[\u0000-\u001f\ud800-\udfff]/u.test(v)
      );
  }
}

const examples = { text: "example", integer: 1, boolean: true };

export function webhookExample(definition: WebhookDefinition) {
  return JSON.stringify(
    Object.fromEntries(
      definition.fields.map((f) => [f.field, examples[f.type]]),
    ),
    null,
    2,
  );
}

export type WebhookInputs = Record<string, string | number | boolean>;

type Validation =
  | { ok: true; inputs: WebhookInputs }
  | { ok: false; error: string };

export function validateWebhookSample(
  definition: WebhookDefinition,
  text: string,
): Validation {
  if (
    text.length > webhookMaxBytes ||
    new TextEncoder().encode(text).length > webhookMaxBytes
  )
    return { ok: false, error: "Keep the sample within 64 KiB." };

  let payload: unknown;

  try {
    payload = JSON.parse(text);
    assertJsonLimits(text);
  } catch {
    return { ok: false, error: "Enter a JSON object with the mapped fields." };
  }

  if (!payload || typeof payload !== "object" || Array.isArray(payload))
    return { ok: false, error: "Use one JSON object." };

  const inputs: WebhookInputs = {};

  for (const { field, parameter, type } of definition.fields) {
    if (!Object.hasOwn(payload, field))
      return {
        ok: false,
        error:
          "Missing " + field + ". Provide " + type + " for " + parameter + ".",
      };

    const value: unknown = Reflect.get(payload, field);

    if (!validValue(type, value))
      return { ok: false, error: "Use " + type + " for " + field + "." };
    inputs[parameter] = value;
  }

  if (Object.keys(payload).length !== definition.fields.length)
    return { ok: false, error: "Remove fields outside the mapping." };

  if (
    JSON.stringify({ kind: "webhook", eventType: definition.eventType, inputs })
      .length > 16384
  )
    return {
      ok: false,
      error: "Keep mapped evidence within 16,384 characters.",
    };

  return { ok: true, inputs };
}
