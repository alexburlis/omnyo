import { z } from "zod";

export const REPLY_LANGUAGE = "omnyo-ui";

const name = z
  .string()
  .regex(/^[a-z][a-zA-Z0-9_-]{0,39}$/)
  .refine(
    (key) => key !== "constructor" && key !== "prototype",
    "Use a non-reserved identifier",
  );

const label = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[^\p{Cc}\p{Cf}]+$/u);

const unit = label.max(16).optional();

const numeric = z.number().min(-1e9).max(1e9);

const color = z.string().regex(/^#[\da-fA-F]{6}$/);

const base = { id: name, label };

const limits = {
  ...base,
  min: numeric,
  max: numeric,
  step: numeric.positive().default(1),
  value: numeric,
  unit,
};

const controlSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("range"), ...limits }),
  z.strictObject({ type: z.literal("number"), ...limits }),
  z.strictObject({ type: z.literal("toggle"), ...base, value: z.boolean() }),
  z.strictObject({ type: z.literal("color"), ...base, value: color }),
  z.strictObject({
    type: z.literal("choice"),
    ...base,
    options: z.array(label).min(2).max(12),
    value: label,
  }),
]);

const scalar = z.union([numeric, name]);

const expression = z.union([
  scalar,
  z.tuple([z.enum(["+", "-", "*", "/"]), scalar, scalar]),
]);

const measurement = { label, value: expression, unit };

const viewSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("metric"), ...measurement }),
  z.strictObject({ type: z.literal("bars"), ...measurement }),
  z.strictObject({
    type: z.literal("diagram"),
    label,
    width: expression,
    height: expression,
    unit,
    fill: name.optional(),
  }),
  z.strictObject({
    type: z.literal("table"),
    by: name,
    columns: z.array(label).min(2).max(6),
    outputs: z.array(name).min(1).max(5).optional(),
    rows: z
      .array(
        z
          .array(z.union([numeric, label]))
          .min(2)
          .max(6),
      )
      .min(2)
      .max(32),
  }),
  z.strictObject({
    type: z.literal("chat"),
    darken: name,
    ink: name,
    message: label,
    reply: label,
  }),
]);

const specSchema = z.strictObject({
  version: z.literal(1),
  id: name,
  title: label,
  controls: z.array(controlSchema).min(1).max(12),
  views: z.array(viewSchema).max(8).default([]),
  values: z.record(name, z.union([numeric, z.boolean(), label])).optional(),
});

export type ReplySpec = z.infer<typeof specSchema>;

export type Control = ReplySpec["controls"][number];

export type View = ReplySpec["views"][number];

export type Values = NonNullable<ReplySpec["values"]>;

type Expr = z.infer<typeof expression>;

export function defaults(spec: ReplySpec): Values {
  return Object.fromEntries(spec.controls.map((c) => [c.id, c.value]));
}

export function accepts(c: Control, v: Values[string]): boolean {
  switch (c.type) {
    case "toggle":
      return typeof v === "boolean";
    case "color":
      return color.safeParse(v).success;
    case "choice":
      return typeof v === "string" && c.options.includes(v);
    case "number":
    case "range": {
      if (typeof v !== "number" || v < c.min || v > c.max) return false;
      const steps = (v - c.min) / c.step;

      return Math.abs(steps - Math.round(steps)) < 1e-7;
    }
  }
}

export function validValues(spec: ReplySpec, values: Values) {
  return Object.entries(values).every(([key, v]) =>
    spec.controls.some((c) => c.id === key && accepts(c, v)),
  );
}

function assertValid(spec: ReplySpec) {
  const ids = new Map(spec.controls.map((c) => [c.id, c]));

  if (ids.size !== spec.controls.length)
    throw Error("Control IDs must be unique.");

  for (const c of spec.controls) {
    if (c.type === "range" || c.type === "number") {
      if (
        c.min >= c.max ||
        (c.max - c.min) / c.step > 100000 ||
        !accepts(c, c.max)
      )
        throw Error(
          c.id + " needs increasing bounds and at most 100,000 whole steps.",
        );
    }

    if (c.type === "choice" && new Set(c.options).size !== c.options.length)
      throw Error(c.id + " needs distinct choices.");

    if (!accepts(c, c.value))
      throw Error(c.id + " has an invalid starting value.");
  }

  if (spec.values && !validValues(spec, spec.values))
    throw Error("Every override must match a control and its allowed values.");

  const outputs = new Set<string>();

  for (const view of spec.views) {
    if (view.type !== "table" || !view.outputs) continue;

    if (
      view.outputs.length !== view.columns.length - 1 ||
      view.rows.some((row) =>
        row.slice(1).some((value) => typeof value !== "number"),
      )
    )
      throw Error(
        "Provide an output ID for each numeric column after the key.",
      );

    for (const key of view.outputs) {
      if (ids.has(key) || outputs.has(key))
        throw Error("Output IDs must be unique and separate from controls.");
      outputs.add(key);
    }
  }

  function numberBinding(input: Expr) {
    const parts = Array.isArray(input) ? input.slice(1) : [input];

    for (const ref of parts) {
      if (typeof ref === "number" || outputs.has(ref)) continue;
      const control = ids.get(ref);

      if (
        control?.type !== "range" &&
        control?.type !== "number" &&
        control?.type !== "toggle"
      )
        throw Error("Expected a numeric control for " + ref + ".");
    }
  }

  for (const view of spec.views) {
    switch (view.type) {
      case "metric":
      case "bars":
        numberBinding(view.value);
        break;
      case "diagram":
        numberBinding(view.width);
        numberBinding(view.height);

        if (view.fill && ids.get(view.fill)?.type !== "color")
          throw Error("Diagram fill needs a color control.");
        break;
      case "chat":
        for (const ref of [view.ink, view.darken]) {
          const c = ids.get(ref);

          if (
            !c ||
            (c.type !== "number" && c.type !== "range") ||
            c.min < 0 ||
            c.max > 100
          )
            throw Error(
              "Chat colors need percentage controls between 0 and 100.",
            );
        }

        break;
      case "table": {
        const control = ids.get(view.by);

        if (!control || control.type === "toggle" || control.type === "color")
          throw Error("Bind the table to a range, number or choice.");
        const keys = new Set(view.rows.map((row) => row[0]));

        const count =
          control.type === "choice"
            ? control.options.length
            : Math.round((control.max - control.min) / control.step) + 1;

        if (
          keys.size !== count ||
          keys.size !== view.rows.length ||
          view.rows.some(
            (row) =>
              row.length !== view.columns.length || !accepts(control, row[0]),
          )
        )
          throw Error(
            "Provide one complete row per allowed value, keyed by the first column.",
          );
        break;
      }
    }
  }
}

export function bindings(spec: ReplySpec, values: Values) {
  const result = { ...values };

  for (const view of spec.views) {
    if (view.type !== "table" || !view.outputs) continue;
    const row = view.rows.find((r) => r[0] === values[view.by]);

    if (!row) continue;
    view.outputs.forEach((key, i) => {
      result[key] = row[i + 1];
    });
  }

  return result;
}

export function parseReply(
  code: string,
): { ok: true; spec: ReplySpec } | { ok: false; error: string } {
  if (code.length > 16384)
    return {
      ok: false,
      error: "Keep an omnyo-ui block within 16,384 characters.",
    };

  try {
    const result = specSchema.safeParse(JSON.parse(code));

    if (!result.success) {
      const issue = result.error.issues[0];

      return {
        ok: false,
        error:
          (issue.path.join(".") || REPLY_LANGUAGE) +
          ": " +
          issue.message.slice(0, 200),
      };
    }

    assertValid(result.data);

    return { ok: true, spec: result.data };
  } catch (error) {
    return {
      ok: false,
      error:
        error instanceof SyntaxError
          ? "Expected a JSON object in omnyo-ui."
          : error instanceof Error
            ? error.message.slice(0, 200)
            : "Invalid interactive reply.",
    };
  }
}

export function evaluate(expr: Expr, values: Values): number | null {
  const resolve = (key: string | number) =>
    typeof key === "number" ? key : Number(values[key]);

  if (!Array.isArray(expr)) {
    const value = resolve(expr);

    return Number.isFinite(value) ? value : null;
  }

  const [op, a, b] = expr;

  const left = resolve(a),
    right = resolve(b);

  const result =
    op === "+"
      ? left + right
      : op === "-"
        ? left - right
        : op === "*"
          ? left * right
          : left / right;

  return Number.isFinite(result) ? result : null;
}
