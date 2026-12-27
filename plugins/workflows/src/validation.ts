import Ajv, { type ValidateFunction } from "ajv";
import { z } from "zod";
import {
  assertBoundedJson,
  canonicalizeJson,
  SCHEMA_LIMITS,
  VALUE_LIMITS,
} from "./json-value.js";
import type {
  JsonObject,
  JsonSchema,
  JsonValue,
  WorkflowAgentOptions,
} from "./types.js";

export const MAX_WORKFLOW_SOURCE_BYTES = 512 * 1024;

export const AGENT_OPTION_KEYS = new Set([
  "environmentId",
  "provider",
  "model",
  "reasoningLevel",
  "outputSchema",
  "schema",
  "title",
  "label",
  "phase",
]);

const MAX_SCHEMA_PROPERTIES = 256;

const MAX_SCHEMA_ENUM_VALUES = 256;

const MAX_COMPILED_SCHEMA_CACHE = 256;

const validationAjv = new Ajv({ strict: false, allErrors: true });

const compiledValidationCache = new Map<string, ValidateFunction>();

function compileValidatedSchema(schema: JsonSchema): ValidateFunction {
  const key = canonicalizeJson(schema);
  const existing = compiledValidationCache.get(key);

  if (existing !== undefined) {
    compiledValidationCache.delete(key);
    compiledValidationCache.set(key, existing);

    return existing;
  }

  const validator = validationAjv.compile(schema);

  if (compiledValidationCache.size >= MAX_COMPILED_SCHEMA_CACHE) {
    const oldest = compiledValidationCache.keys().next();

    if (!oldest.done) compiledValidationCache.delete(oldest.value);
  }

  compiledValidationCache.set(key, validator);

  return validator;
}

export function validateValue(
  schema: JsonSchema,
  value: JsonValue,
): { valid: true } | { valid: false; error: string } {
  try {
    assertBoundedJson(schema, "JSON Schema", SCHEMA_LIMITS);
    assertBoundedJson(value, "JSON value", VALUE_LIMITS);
    const validate = compileValidatedSchema(schema);

    if (validate(value)) return { valid: true };

    return {
      valid: false,
      error: validationAjv.errorsText(validate.errors, {
        separator: "; ",
        dataVar: "value",
      }),
    };
  } catch (error) {
    return {
      valid: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

const SUPPORTED_SCHEMA_KEYWORDS = new Set([
  "$comment",
  "additionalProperties",
  "const",
  "default",
  "deprecated",
  "description",
  "enum",
  "examples",
  "exclusiveMaximum",
  "exclusiveMinimum",
  "items",
  "maxItems",
  "maxLength",
  "maxProperties",
  "maximum",
  "minItems",
  "minLength",
  "minProperties",
  "minimum",
  "multipleOf",
  "nullable",
  "properties",
  "readOnly",
  "required",
  "title",
  "type",
  "writeOnly",
]);

const UNSAFE_SCHEMA_KEYWORD_REASONS: Readonly<Record<string, string>> = {
  $dynamicRef: "dynamic references can create unbounded recursive validation",
  $recursiveRef: "recursive references can create unbounded validation",
  $ref: "references can create recursive or disproportionately repeated validation",
  allOf: "schema combinators can multiply validation work",
  anyOf: "schema combinators can multiply validation work",
  contains:
    "contains may scan an unbounded array and evaluate nested schemas repeatedly",
  dependentSchemas: "dependent schemas can multiply validation work",
  dependencies: "dependencies can multiply validation work",
  else: "conditional schema combinators can multiply validation work",
  format: "format validators may execute unbounded host-side validation code",
  if: "conditional schema combinators can multiply validation work",
  not: "schema combinators can multiply validation work",
  oneOf: "schema combinators can multiply validation work",
  pattern: "regular expressions can exhibit catastrophic backtracking",
  patternProperties:
    "regular expressions can exhibit catastrophic backtracking",
  propertyNames:
    "property-name schemas may apply validation to an unbounded set of keys",
  then: "conditional schema combinators can multiply validation work",
  unevaluatedItems: "unevaluated-item tracking can multiply validation work",
  unevaluatedProperties:
    "unevaluated-property tracking can multiply validation work",
  uniqueItems: "uniqueness checks can grow superlinearly with array size",
};

const HIDDEN_CONTROL_CHARACTER =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u061C\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/u;

export function assertValidWorkflowSourceText(source: string): void {
  const sizeBytes = new TextEncoder().encode(source).byteLength;

  if (sizeBytes > MAX_WORKFLOW_SOURCE_BYTES) {
    throw new Error(
      `Workflow source exceeds ${MAX_WORKFLOW_SOURCE_BYTES} bytes (${sizeBytes} bytes)`,
    );
  }

  const match = HIDDEN_CONTROL_CHARACTER.exec(source);

  if (match !== null) {
    const codePoint = match[0]!.codePointAt(0)!;
    const before = source.slice(0, match.index);
    const line = before.split("\n").length;
    const column = before.length - before.lastIndexOf("\n");
    throw new Error(
      `Workflow source contains hidden control character U+${codePoint
        .toString(16)
        .toUpperCase()
        .padStart(4, "0")} at ${line}:${column}`,
    );
  }
}

function isObject(value: JsonValue): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const jsonSchemaValueSchema = z.union([
  z.boolean(),
  z.record(z.string(), z.json()),
]);

const storedAgentOptionsSchema = z
  .object({
    environmentId: z.string().trim().min(1).nullable().default(null),
    selection: z
      .object({
        provider: z.string().min(1),
        model: z.string().min(1),
        reasoningLevel: z.string().min(1),
      })
      .strict()
      .nullable(),
    outputSchema: jsonSchemaValueSchema.nullable(),
    title: z.string().min(1).nullable(),
    phase: z.string().min(1).nullable().default(null),
  })
  .strict();

export function parseStoredAgentOptions(value: unknown): WorkflowAgentOptions {
  const options = storedAgentOptionsSchema.parse(value) as WorkflowAgentOptions;

  if (options.outputSchema !== null) {
    assertSafeJsonSchema(options.outputSchema, "stored agent outputSchema");
  }

  return options;
}

function optionalNonEmptyString(
  object: JsonObject,
  key: string,
): string | null {
  const value = object[key];

  if (value === undefined) return null;

  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`agent options.${key} must be a non-empty string`);
  }

  return value;
}

function assertSafeJsonSchema(
  schema: JsonValue,
  path: string,
): asserts schema is JsonSchema {
  if (typeof schema !== "boolean" && !isObject(schema)) {
    throw new Error(`${path} must be a JSON Schema object or boolean`);
  }

  assertBoundedJson(schema, path, SCHEMA_LIMITS);
  assertSupportedSchema(schema, path);
}

export function assertValidJsonSchema(
  schema: JsonValue,
  path: string,
): asserts schema is JsonSchema {
  assertSafeJsonSchema(schema, path);

  try {
    compileValidatedSchema(schema);
  } catch (error) {
    throw new Error(
      `${path} is not a valid JSON Schema: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function assertSupportedSchema(schema: JsonSchema, path: string): void {
  if (typeof schema === "boolean") return;

  for (const keyword of Object.keys(schema)) {
    if (SUPPORTED_SCHEMA_KEYWORDS.has(keyword)) continue;
    const reason = UNSAFE_SCHEMA_KEYWORD_REASONS[keyword];

    if (reason !== undefined) {
      throw new Error(
        `${path}.${keyword} is not supported by the safe workflow schema subset: ${reason}; schema validation runs in the Node host, outside the QuickJS deadline`,
      );
    }

    throw new Error(
      `${path}.${keyword} is not supported by the safe workflow schema subset`,
    );
  }

  const properties = schema.properties;

  if (properties !== undefined) {
    if (!isObject(properties)) {
      throw new Error(`${path}.properties must be an object`);
    }

    const entries = Object.entries(properties);

    if (entries.length > MAX_SCHEMA_PROPERTIES) {
      throw new Error(
        `${path}.properties exceeds the ${MAX_SCHEMA_PROPERTIES}-property limit`,
      );
    }

    for (const [name, child] of entries) {
      if (typeof child !== "boolean" && !isObject(child)) {
        throw new Error(`${path}.properties.${name} must be a schema`);
      }

      assertSupportedSchema(child, `${path}.properties.${name}`);
    }
  }

  const items = schema.items;

  if (items !== undefined) {
    if (typeof items !== "boolean" && !isObject(items)) {
      throw new Error(`${path}.items must be a single schema`);
    }

    assertSupportedSchema(items, `${path}.items`);
  }

  const additionalProperties = schema.additionalProperties;

  if (
    additionalProperties !== undefined &&
    typeof additionalProperties !== "boolean"
  ) {
    if (!isObject(additionalProperties)) {
      throw new Error(
        `${path}.additionalProperties must be a boolean or schema`,
      );
    }

    assertSupportedSchema(additionalProperties, `${path}.additionalProperties`);
  }

  const enumValues = schema.enum;

  if (enumValues !== undefined) {
    if (!Array.isArray(enumValues)) {
      throw new Error(`${path}.enum must be an array`);
    }

    if (enumValues.length > MAX_SCHEMA_ENUM_VALUES) {
      throw new Error(
        `${path}.enum exceeds the ${MAX_SCHEMA_ENUM_VALUES}-value limit`,
      );
    }

    if (
      enumValues.some((value) => value !== null && typeof value === "object")
    ) {
      throw new Error(
        `${path}.enum supports only scalar values in the safe workflow schema subset`,
      );
    }
  }
}

export function parseAgentOptions(
  input: JsonValue | undefined,
): WorkflowAgentOptions {
  const value = input === undefined ? {} : input;

  if (!isObject(value)) throw new Error("agent options must be an object");

  for (const key of Object.keys(value)) {
    if (!AGENT_OPTION_KEYS.has(key))
      throw new Error(`Unknown agent option ${JSON.stringify(key)}`);
  }

  const provider = optionalNonEmptyString(value, "provider");
  const model = optionalNonEmptyString(value, "model");
  const reasoningLevel = optionalNonEmptyString(value, "reasoningLevel");

  const selectionCount = [provider, model, reasoningLevel].filter(
    (item) => item !== null,
  ).length;

  if (selectionCount !== 0 && selectionCount !== 3) {
    throw new Error(
      "agent options must provide provider, model, and reasoningLevel together, or omit all three",
    );
  }

  const hasOutputSchema = Object.hasOwn(value, "outputSchema");
  const hasSchema = Object.hasOwn(value, "schema");
  const outputSchemaAlias = hasOutputSchema ? value.outputSchema! : null;
  const schemaAlias = hasSchema ? value.schema! : null;

  if (outputSchemaAlias !== null) {
    assertValidJsonSchema(outputSchemaAlias, "agent options.outputSchema");
  }

  if (schemaAlias !== null) {
    assertValidJsonSchema(schemaAlias, "agent options.schema");
  }

  if (
    hasOutputSchema &&
    hasSchema &&
    canonicalizeJson(outputSchemaAlias) !== canonicalizeJson(schemaAlias)
  ) {
    throw new Error(
      "agent options.outputSchema and agent options.schema must be structurally identical when both are provided",
    );
  }

  const outputSchema = hasOutputSchema ? outputSchemaAlias : schemaAlias;

  const title = optionalNonEmptyString(value, "title");
  const label = optionalNonEmptyString(value, "label");

  if (title !== null && label !== null && title !== label) {
    throw new Error(
      "agent options.title and agent options.label must match when both are provided",
    );
  }

  return {
    environmentId: optionalNonEmptyString(value, "environmentId"),
    selection:
      provider !== null && model !== null && reasoningLevel !== null
        ? { provider, model, reasoningLevel }
        : null,
    outputSchema,
    title: title ?? label,
    phase: optionalNonEmptyString(value, "phase"),
  };
}
