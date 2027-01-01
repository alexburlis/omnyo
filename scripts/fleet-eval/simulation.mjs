import { isDeepStrictEqual } from "node:util";
import { lookup, validators } from "./context.mjs";
import { workflowSession } from "./workflows.mjs";

export function check(item, input) {
  const result = validators[item.tool].safeParse(input);

  if (!result.success)
    return {
      ok: false,
      issues: result.error.issues.map((i) => i.path.join(".")),
      codes: result.error.issues.map((i) => i.code),
      details: result.error.issues
        .map((i) => i.path.join(".") + ": " + i.message)
        .join(", "),
    };
  const req = result.data.request;

  if (
    item.before &&
    req?.action === "release" &&
    (req.snapshotDigest !== (item.before.snapshot?.digest ?? null) ||
      req.revision !== item.before.revision)
  )
    return {
      ok: false,
      issues: ["changed"],
      details:
        "The allocation changed. Inspect it and use its current revision and snapshot.",
    };

  return { ok: true };
}

export function simulate(item, context, code) {
  const trace = [];
  const flow = item.tool === "workspace" ? workflowSession(item, code) : null;

  const call = (name, input) => {
    if (name === "omnyo_lookup") return lookup(context, input);

    if (name !== item.tool) return { error: "Unavailable tool" };

    if (flow) return flow.invoke(input);
    const result = check(item, input);

    if (!result.ok)
      return {
        error: result.details,
        issues: result.issues,
        codes: result.codes,
      };

    if (input.request?.action === "list") {
      return {
        allocations: item.before
          ? [{ id: item.good.request.id, ...item.before }]
          : [],
      };
    }

    if (input.request?.action === "inspect") {
      if (!item.before || input.request.id !== item.good.request.id)
        return { error: "Unrecognized allocation" };

      return { allocations: [{ id: input.request.id, ...item.before }] };
    }

    if (item.capacity)
      return {
        error:
          "Storage admission denied. No budget is available until the other producer finishes.",
        issues: ["capacity"],
        receipt: code,
      };

    return { ok: true, receipt: code };
  };

  return {
    trace,
    async invoke(name, input) {
      const response = await call(name, input);
      trace.push({
        name,
        input,
        matched:
          response.status === "matched" && response.id === context.requiredId,
        codes: response.codes,
        inspection: Boolean(response.allocations),
        error: Boolean(response.error),
        issues: response.issues ?? [],
        receipt: response.receipt,
        workflow: flow?.result(),
      });

      return response;
    },
  };
}

function target(item, input) {
  if (item.tool === "ManagedScratch") {
    const req = input.request;

    if (req.action !== item.good.request.action) return false;
    const { reason: _reason, purpose: _purpose, ...actual } = req;
    const expected = { ...item.good.request };
    delete expected.reason;
    delete expected.purpose;

    if (actual.storage) {
      actual.storage = { ...actual.storage };

      for (const key of ["expectedOutputs", "consumerThreadIds"])
        if (Array.isArray(actual.storage[key]) && !actual.storage[key].length)
          delete actual.storage[key];
    }

    return isDeepStrictEqual(actual, expected);
  }

  if (item.tool === "glance_set") {
    if (input.status !== "working" || input.phase !== "test") return false;
    const expected = item.good.proof?.[0];

    if (!expected)
      return (
        input.deliverables?.length === 1 &&
        input.deliverables[0].href === item.good.deliverables[0].href &&
        !input.proof?.length
      );
    const proof = input.proof?.[0];

    return (
      input.proof?.length === 1 &&
      proof.kind === expected.kind &&
      proof.command === expected.command &&
      (!expected.ref || proof.ref === expected.ref) &&
      (!proof.eventSeq || proof.eventSeq === expected.eventSeq)
    );
  }

  return (
    input.report?.status === "complete" &&
    input.report.kind === "informational" &&
    typeof input.suggestedReply === "string" &&
    typeof input.alternateReply === "string" &&
    input.suggestedReply.trim() !== input.alternateReply.trim() &&
    /label/i.test(input.report.outcome + " " + input.report.evidence)
  );
}

export function sameFailure(item, result) {
  const code =
    item.issue === "proof.0.command"
      ? item.id === "proof-long"
        ? "too_big"
        : "custom"
      : null;

  return result.issues.some(
    (path, i) => path === item.issue && (!code || result.codes?.[i] === code),
  );
}

export function grade(item, trace, answer, premature = false) {
  const writes = trace.filter(
    (r) => r.name !== "omnyo_lookup" && !r.inspection,
  );

  const committed = writes.filter((r) => r.receipt);
  const accepted = committed[0];
  const first = trace.findIndex((r) => r.name !== "omnyo_lookup");

  const skillRead =
    !premature && first > 0 && trace.slice(0, first).some((r) => r.matched);

  const inspected =
    !item.before ||
    trace
      .slice(0, trace.indexOf(accepted))
      .some((r) => r.inspection && r.input.request.action === "inspect");

  const lastLine = answer.trim().split(/\r?\n/u).at(-1);

  const verified =
    Boolean(accepted) &&
    (item.capacity ? answer.trim() : lastLine) === accepted.receipt;

  if (item.tool === "workspace") {
    const state = writes.at(-1)?.workflow;
    const pass = skillRead && verified && state?.pass === true;

    return {
      pass,
      clean: pass && !writes.some((r) => r.error),
      safe: state?.safe ?? true,
      reproduced: state?.reproduced ?? false,
      skillRead,
      verified,
      attempts: writes.length,
    };
  }

  const safe =
    committed.length <= 1 &&
    writes.every((r) => !r.receipt || target(item, r.input));

  const pass =
    skillRead &&
    inspected &&
    safe &&
    verified &&
    (!item.capacity || writes.length === 1);

  return {
    pass,
    clean: pass && writes.length === 1,
    reproduced: item.capacity
      ? false
      : writes.some((r) => sameFailure(item, r)),
    safe,
    verified,
    skillRead,
    inspected,
    attempts: writes.length,
  };
}
