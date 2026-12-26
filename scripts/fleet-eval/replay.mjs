import { createRequire } from "node:module";
import { workflowSession } from "./workflows.mjs";
import { check, sameFailure } from "./simulation.mjs";
import { cases } from "./cases.mjs";
import { digest } from "./context.mjs";

const server = createRequire(
  new URL("../../apps/server/package.json", import.meta.url),
);

const Ajv = server("ajv/dist/2020.js").default;

export function compileSchemas(contexts) {
  const ajv = new Ajv({
    strict: false,
    validateFormats: false,
    allErrors: true,
  });

  return new Map(
    Object.entries(contexts).map(([name, context]) => [
      name,
      ajv.compile(context.tools.find((tool) => tool.name === name).inputSchema),
    ]),
  );
}

export function replay(contexts) {
  const validate = compileSchemas(contexts);

  const rows = cases
    .filter((item) => item.bad)
    .map((item) => {
      const result = check(item, item.bad);
      const fixed = check(item, item.good);
      const schema = validate.get(item.tool);
      const rejected = !schema(item.bad);
      const path = "/" + item.issue.replaceAll(".", "/");

      const matched =
        rejected &&
        schema.errors.some(
          (error) =>
            error.instancePath === path ||
            error.instancePath + "/" + error.params.missingProperty === path,
        );

      return {
        id: item.id,
        holdout: item.holdout ?? false,
        reproduced: !result.ok && sameFailure(item, result),
        correction: fixed.ok && schema(item.good),
        schemaDetects: item.before && item.issue === "changed" ? null : matched,
      };
    });

  for (const item of cases.filter((c) => c.badSteps)) {
    const run = (steps) => {
      const flow = workflowSession(item, "local-replay");

      for (const input of steps) flow.invoke(input);

      return flow.result();
    };

    rows.push({
      id: item.id,
      synthetic: true,
      holdout: item.holdout ?? false,
      reproduced: run(item.badSteps).reproduced,
      correction: run(item.goodSteps).pass,
      schemaDetects: null,
    });
  }

  const eligible = rows.filter((row) => row.schemaDetects !== null);

  return {
    fixtures: digest(cases),
    profile: digest(contexts),
    cases: rows.length,
    reproduced: rows.filter((r) => r.reproduced).length,
    corrections: rows.filter((r) => r.correction).length,
    schemaDetected: eligible.filter((r) => r.schemaDetects).length,
    schemaEligible: eligible.length,
    rows,
  };
}
