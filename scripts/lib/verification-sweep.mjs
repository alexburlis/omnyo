import { readFile } from "node:fs/promises";
import { sha256Hex } from "./build-cache.mjs";
import { fingerprint } from "./verification-inputs.mjs";

/** A unit owns the full warm-up and comparison. Its caller owns the sweep's
 * receipts and artifacts. Never use these records to skip verification checks. */
export async function runSweep(units, { load, save, admit, measure }) {
  const ids = new Set();
  const paths = new Set();

  for (const { id, candidate, conditions, outputs } of units) {
    if (
      !id ||
      ids.has(id) ||
      !candidate ||
      !conditions ||
      !Array.isArray(outputs) ||
      !outputs.length
    )
      throw new Error(
        "Every sweep unit needs a unique identity, conditions and outputs.",
      );
    ids.add(id);

    for (const path of outputs) {
      if (!path || paths.has(path))
        throw new Error("Independent sweep units need distinct outputs.");
      paths.add(path);
    }
  }

  const results = new Map(units.map(({ id }) => [id, "missing"]));

  for (const unit of units) {
    const { id, candidate, conditions, outputs } = unit;
    const identity = fingerprint(id, candidate, conditions, outputs);
    const previous = await load(id);

    if (
      previous?.identity === identity &&
      previous.digests?.length === outputs.length
    ) {
      const current = await outputDigests(outputs);

      if (
        current &&
        current.every((value, i) => value === previous.digests[i])
      ) {
        results.set(id, "retained");
        continue;
      }
    }

    try {
      const digests = await admit(async (ticket) => {
        const measured = await measure(unit, ticket);
        const current = await outputDigests(outputs);

        if (
          !current ||
          measured?.length !== current.length ||
          !current.every((value, i) => measured[i] === value)
        )
          throw new Error("Missing or incomplete sweep output.");

        return current;
      });

      if (!digests) throw new Error("Sweep unit not admitted.");
      await save({ id, identity, candidate, conditions, outputs, digests });
      results.set(id, "completed");
    } catch (error) {
      results.set(id, "interrupted");
      throw Object.assign(error, { units: Object.fromEntries(results) });
    }
  }

  return Object.fromEntries(results);
}

async function outputDigests(outputs) {
  try {
    const contents = await Promise.all(outputs.map((path) => readFile(path)));

    return contents.every((data) => data.length)
      ? contents.map(sha256Hex)
      : null;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;

    return null;
  }
}
