import {
  USER_QUESTION_MAX_OPTIONS,
  USER_QUESTION_MAX_QUESTIONS,
  userQuestionPendingInteractionPayloadSchema,
  type PendingInteractionUserAnswer,
  type PendingInteractionUserQuestionQuestion,
  type UserQuestionPendingInteractionPayload,
  type UserQuestionPendingInteractionResolution,
} from "@omnyo/domain";
import { isJsonObject, readString } from "./session/decode.js";
import type { AcpJsonObject } from "./session/session-types.js";

export type AcpElicitationResponse =
  | { action: "accept"; content: Record<string, unknown> }
  | { action: "decline" }
  | { action: "cancel" };

export type AcpElicitationPlan =
  | {
      kind: "questions";
      payload: UserQuestionPendingInteractionPayload;
      toResponse(
        resolution: UserQuestionPendingInteractionResolution,
      ): AcpElicitationResponse;
    }
  | { kind: "unsupported"; reason: string };

interface AcpElicitationChoice {
  value: string;
  label: string;
  description?: string;
}

export interface AcpElicitationPresentation {
  descriptionIsHeading: boolean;
}

type AcpElicitationField =
  | { kind: "choice"; choices: AcpElicitationChoice[] }
  | { kind: "typedChoice"; choices: AcpElicitationChoice[] }
  | { kind: "multiChoice"; choices: AcpElicitationChoice[] }
  | { kind: "boolean" }
  | { kind: "text" }
  | { kind: "number"; integer: boolean };

interface PlannedField {
  name: string;
  otherName?: string;
  field: AcpElicitationField;
  question: PendingInteractionUserQuestionQuestion;
}

const CONFIRM_QUESTION_ID = "confirm";

const CONFIRM_ACCEPT_VALUE = "accept";

const CONFIRM_DECLINE_VALUE = "decline";

const GENERIC_QUESTION_COUNT_MESSAGE_PATTERN =
  /^The agent has (?:a question|\d+ questions)\.$/;

function supportsOtherCompanion(field: AcpElicitationField): boolean {
  return (
    field.kind === "choice" ||
    field.kind === "multiChoice" ||
    field.kind === "typedChoice"
  );
}

function isCompanionOtherSchema(schema: AcpJsonObject): boolean {
  if (planField(schema)?.kind !== "text") {
    return false;
  }

  const title = readString(schema, "title")?.trim().toLowerCase();

  if (title === "other") {
    return true;
  }

  const description = readString(schema, "description")?.trim().toLowerCase();

  return (
    description !== undefined &&
    description.startsWith("optional free-form answer to:")
  );
}

function readRequiredFields(schema: unknown): Set<string> {
  const rawRequired = isJsonObject(schema) ? schema["required"] : undefined;

  if (!Array.isArray(rawRequired)) {
    return new Set();
  }

  return new Set(
    rawRequired.filter((entry): entry is string => typeof entry === "string"),
  );
}

function readChoices(schema: AcpJsonObject): AcpElicitationChoice[] | null {
  const titled = schema["oneOf"] ?? schema["anyOf"];

  if (Array.isArray(titled)) {
    const choices: AcpElicitationChoice[] = [];

    for (const entry of titled) {
      if (!isJsonObject(entry) || typeof entry["const"] !== "string") {
        return null;
      }

      const description = readString(entry, "description")?.trim();

      choices.push({
        value: entry["const"],
        label: readString(entry, "title") ?? entry["const"],
        ...(description ? { description } : {}),
      });
    }

    return choices.length > 0 ? choices : null;
  }

  const values = schema["enum"];

  if (!Array.isArray(values)) {
    return null;
  }

  const names = Array.isArray(schema["enumNames"]) ? schema["enumNames"] : [];
  const choices: AcpElicitationChoice[] = [];
  values.forEach((value, index) => {
    if (typeof value !== "string" || value.trim() === "") {
      return;
    }

    const name = names[index];
    choices.push({
      value,
      label: typeof name === "string" && name.trim() !== "" ? name : value,
    });
  });

  return choices.length > 0 ? choices : null;
}

function planField(schema: AcpJsonObject): AcpElicitationField | null {
  const type = readString(schema, "type");

  if (type === "array") {
    const items = schema["items"];
    const choices = isJsonObject(items) ? readChoices(items) : null;

    return choices && choices.length <= USER_QUESTION_MAX_OPTIONS
      ? { kind: "multiChoice", choices }
      : null;
  }

  const choices = readChoices(schema);

  if (choices) {
    return choices.length <= USER_QUESTION_MAX_OPTIONS
      ? { kind: "choice", choices }
      : { kind: "typedChoice", choices };
  }

  switch (type) {
    case "boolean":
      return { kind: "boolean" };
    case "string":
      return { kind: "text" };
    case "number":
      return { kind: "number", integer: false };
    case "integer":
      return { kind: "number", integer: true };
    default:
      return null;
  }
}

function questionFor(
  name: string,
  schema: AcpJsonObject,
  field: AcpElicitationField,
  message: string | undefined,
  presentation: AcpElicitationPresentation,
  hasOtherCompanion: boolean,
): PendingInteractionUserQuestionQuestion {
  const title = readString(schema, "title")?.trim();
  const label = title || name;
  const description = readString(schema, "description")?.trim() || undefined;
  const heading = presentation.descriptionIsHeading ? description : undefined;
  const detail = presentation.descriptionIsHeading ? undefined : description;

  const suppressBoilerplate =
    message !== undefined &&
    Boolean(title) &&
    GENERIC_QUESTION_COUNT_MESSAGE_PATTERN.test(message);

  const lead =
    !suppressBoilerplate && message !== undefined && message !== label
      ? message
      : undefined;

  const lines = [
    ...(lead ? [lead, ""] : []),
    label,
    ...(detail ? [detail] : []),
    ...(field.kind === "typedChoice"
      ? [
          hasOtherCompanion
            ? `One of: ${field.choices.map((choice) => choice.label).join(", ")} (or enter your own answer).`
            : `One of: ${field.choices.map((choice) => choice.label).join(", ")}`,
        ]
      : []),
    ...(field.kind === "number"
      ? [field.integer ? "Enter a whole number." : "Enter a number."]
      : []),
  ];

  const base = {
    id: name,
    prompt: lines.join("\n"),
    shortLabel: heading ?? label,
  };

  switch (field.kind) {
    case "choice":
      return {
        ...base,
        multiSelect: false,
        options: field.choices,
        allowFreeText: hasOtherCompanion,
      };
    case "multiChoice":
      return {
        ...base,
        multiSelect: true,
        options: field.choices,
        allowFreeText: hasOtherCompanion,
      };
    case "boolean":
      return {
        ...base,
        multiSelect: false,
        options: [
          { value: "true", label: "Yes" },
          { value: "false", label: "No" },
        ],
        allowFreeText: false,
      };
    case "typedChoice":
    case "text":
    case "number":
      return { ...base, multiSelect: false, allowFreeText: true };
  }
}

function encodeFieldAnswer(
  entry: PlannedField,
  answer: PendingInteractionUserAnswer | undefined,
): Record<string, unknown> | null {
  if (!answer) {
    return null;
  }

  const typed = answer.freeText?.trim();

  switch (entry.field.kind) {
    case "choice": {
      if (answer.selected.length > 1) {
        return null;
      }

      const selected = answer.selected[0];

      if (
        selected !== undefined &&
        !entry.field.choices.some((choice) => choice.value === selected)
      ) {
        return null;
      }

      if (entry.otherName === undefined) {
        return selected !== undefined ? { [entry.name]: selected } : null;
      }

      if (selected === undefined && !typed) {
        return null;
      }

      return {
        ...(selected !== undefined ? { [entry.name]: selected } : {}),
        ...(typed ? { [entry.otherName]: typed } : {}),
      };
    }

    case "multiChoice": {
      const allowed = new Set(
        entry.field.choices.map((choice) => choice.value),
      );

      if (!answer.selected.every((value) => allowed.has(value))) {
        return null;
      }

      if (entry.otherName === undefined) {
        return { [entry.name]: [...answer.selected] };
      }

      if (answer.selected.length === 0 && !typed) {
        return null;
      }

      return {
        ...(answer.selected.length > 0
          ? { [entry.name]: [...answer.selected] }
          : {}),
        ...(typed ? { [entry.otherName]: typed } : {}),
      };
    }

    case "boolean": {
      const selected = answer.selected[0];

      return selected === "true" || selected === "false"
        ? { [entry.name]: selected === "true" }
        : null;
    }

    case "typedChoice": {
      if (!typed) {
        return null;
      }

      const wanted = typed.toLowerCase();

      const match = entry.field.choices.find(
        (choice) =>
          choice.value.toLowerCase() === wanted ||
          choice.label.toLowerCase() === wanted,
      );

      if (match) {
        return { [entry.name]: match.value };
      }

      return entry.otherName !== undefined
        ? { [entry.otherName]: typed }
        : null;
    }

    case "text":
      return typed ? { [entry.name]: typed } : null;
    case "number": {
      if (!typed) {
        return null;
      }

      const parsed = Number(typed);

      if (!Number.isFinite(parsed)) {
        return null;
      }

      return entry.field.integer && !Number.isInteger(parsed)
        ? null
        : { [entry.name]: parsed };
    }
  }
}

function planConfirmation(message: string | undefined): AcpElicitationPlan {
  const payload: UserQuestionPendingInteractionPayload = {
    kind: "user_question",
    questions: [
      {
        id: CONFIRM_QUESTION_ID,
        prompt: message ?? "The agent is asking you to confirm.",
        multiSelect: false,
        options: [
          { value: CONFIRM_ACCEPT_VALUE, label: "Accept" },
          { value: CONFIRM_DECLINE_VALUE, label: "Decline" },
        ],
        allowFreeText: false,
      },
    ],
  };

  return {
    kind: "questions",
    payload,
    toResponse(resolution) {
      return resolution.answers[CONFIRM_QUESTION_ID]?.selected[0] ===
        CONFIRM_ACCEPT_VALUE
        ? { action: "accept", content: {} }
        : { action: "decline" };
    },
  };
}

export function planAcpElicitation(
  params: unknown,
  presentation: AcpElicitationPresentation = { descriptionIsHeading: false },
): AcpElicitationPlan {
  if (!isJsonObject(params)) {
    return { kind: "unsupported", reason: "the request was malformed" };
  }

  const mode = readString(params, "mode");

  if (mode !== "form") {
    return {
      kind: "unsupported",
      reason: `Omnyo does not offer the "${mode ?? "unknown"}" elicitation mode`,
    };
  }

  const message = readString(params, "message")?.trim() || undefined;
  const schema = params["requestedSchema"];
  const properties = isJsonObject(schema) ? schema["properties"] : undefined;
  const entries = isJsonObject(properties) ? Object.entries(properties) : [];

  if (entries.length === 0) {
    return planConfirmation(message);
  }

  const requiredFields = readRequiredFields(schema);
  const propertyMap = new Map(entries);
  const companionOtherByPrimary = new Map<string, string>();
  const consumedOtherNames = new Set<string>();

  for (const [name, fieldSchema] of entries) {
    if (
      name.trim() === "" ||
      !isJsonObject(fieldSchema) ||
      requiredFields.has(name)
    ) {
      continue;
    }

    const field = planField(fieldSchema);

    if (!field || !supportsOtherCompanion(field)) {
      continue;
    }

    const otherName = `${name}_other`;
    const otherSchema = propertyMap.get(otherName);

    if (
      otherSchema === undefined ||
      !isJsonObject(otherSchema) ||
      requiredFields.has(otherName) ||
      !isCompanionOtherSchema(otherSchema)
    ) {
      continue;
    }

    companionOtherByPrimary.set(name, otherName);
    consumedOtherNames.add(otherName);
  }

  const visibleEntries = entries.filter(
    ([name]) => !consumedOtherNames.has(name),
  );

  if (visibleEntries.length > USER_QUESTION_MAX_QUESTIONS) {
    return {
      kind: "unsupported",
      reason: `the form has ${visibleEntries.length} fields and Omnyo shows at most ${USER_QUESTION_MAX_QUESTIONS}`,
    };
  }

  const planned: PlannedField[] = [];

  for (const [name, fieldSchema] of visibleEntries) {
    const field = isJsonObject(fieldSchema) ? planField(fieldSchema) : null;

    if (name.trim() === "" || !isJsonObject(fieldSchema) || !field) {
      return {
        kind: "unsupported",
        reason: `Omnyo cannot show the field "${name}"`,
      };
    }

    const otherName = companionOtherByPrimary.get(name);

    planned.push({
      name,
      ...(otherName !== undefined ? { otherName } : {}),
      field,
      question: questionFor(
        name,
        fieldSchema,
        field,
        planned.length === 0 ? message : undefined,
        presentation,
        otherName !== undefined,
      ),
    });
  }

  const payload = userQuestionPendingInteractionPayloadSchema.safeParse({
    kind: "user_question",
    questions: planned.map((entry) => entry.question),
  });

  if (!payload.success) {
    return { kind: "unsupported", reason: "the form could not be shown" };
  }

  return {
    kind: "questions",
    payload: payload.data,
    toResponse(resolution) {
      const content: Record<string, unknown> = {};

      for (const entry of planned) {
        const encoded = encodeFieldAnswer(
          entry,
          resolution.answers[entry.name],
        );

        if (!encoded) {
          return { action: "decline" };
        }

        Object.assign(content, encoded);
      }

      return { action: "accept", content };
    },
  };
}
