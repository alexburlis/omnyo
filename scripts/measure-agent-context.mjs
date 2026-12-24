import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs, promisify } from "node:util";

const execFileAsync = promisify(execFile);

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));

const CORE_SCRIPT_PATH = path.join(
  SCRIPT_DIR,
  "lib",
  "measure-agent-context-core.ts",
);

const DEFAULT_TIMEOUT_MS = 280_000;

const MAX_BUFFER_BYTES = 32 * 1024 * 1024;

const FORBIDDEN_PATH_PATTERNS = [
  /\/Users\/[^\s"'`]+/u,
  /\/home\/[^\s"'`]+/u,
  /[A-Za-z]:\\Users\\[^\s"'`]+/u,
];

const FORBIDDEN_SECRET_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{16,}\b/u,
  /\bghp_[A-Za-z0-9]{20,}\b/u,
  /\bxoxb-[A-Za-z0-9-]{16,}\b/u,
  /\bBearer\s+[A-Za-z0-9._-]{16,}\b/u,
];

const FORBIDDEN_KEYS = new Set([
  "promptBody",
  "promptText",
  "rawPrompt",
  "userPrompt",
  "authorization",
  "apiKey",
  "secret",
  "token",
]);

export function computeDualLimit(baselineTokens) {
  if (!Number.isSafeInteger(baselineTokens) || baselineTokens < 0) {
    throw new Error(
      `baselineTokens must be a non-negative integer, received ${String(baselineTokens)}`,
    );
  }

  const ceilingAbs = 500;
  const ceilingPct = Math.floor(0.05 * baselineTokens);
  const dualLimit = baselineTokens === 0 ? 0 : Math.min(ceilingAbs, ceilingPct);

  return { ceilingAbs, ceilingPct, dualLimit };
}

export function evaluateFloor({ baselineTokens, floorTokens }) {
  if (!Number.isSafeInteger(floorTokens) || floorTokens < 0) {
    throw new Error(
      `floorTokens must be a non-negative integer, received ${String(floorTokens)}`,
    );
  }

  const { ceilingAbs, ceilingPct, dualLimit } =
    computeDualLimit(baselineTokens);

  const passesFloor =
    baselineTokens === 0 ? floorTokens === 0 : floorTokens <= dualLimit;

  const shortfallTokens = Math.max(0, floorTokens - dualLimit);

  const savingsPct =
    baselineTokens === 0
      ? floorTokens === 0
        ? 100
        : null
      : Number(
          (((baselineTokens - floorTokens) / baselineTokens) * 100).toFixed(2),
        );

  return {
    baselineTokens,
    floorTokens,
    ceilingAbs,
    ceilingPct,
    dualLimit,
    passesFloor,
    shortfallTokens,
    savingsPct,
  };
}

function scanValue(value, currentPath) {
  if (value === null || value === undefined) {
    return;
  }

  if (typeof value === "string") {
    for (const pattern of FORBIDDEN_PATH_PATTERNS) {
      if (pattern.test(value)) {
        throw new Error(`Receipt contains private host path at ${currentPath}`);
      }
    }

    for (const pattern of FORBIDDEN_SECRET_PATTERNS) {
      if (pattern.test(value)) {
        throw new Error(`Receipt contains secret-like value at ${currentPath}`);
      }
    }

    return;
  }

  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      scanValue(value[index], `${currentPath}[${index}]`);
    }

    return;
  }

  if (typeof value === "object") {
    for (const [key, entry] of Object.entries(value)) {
      if (FORBIDDEN_KEYS.has(key)) {
        throw new Error(
          `Receipt contains forbidden key "${key}" at ${currentPath}`,
        );
      }

      scanValue(entry, `${currentPath}.${key}`);
    }
  }
}

export function sanitizeReceipt(receipt) {
  if (
    receipt === null ||
    typeof receipt !== "object" ||
    Array.isArray(receipt)
  ) {
    throw new Error("Receipt must be a JSON object");
  }

  scanValue(receipt, "$");

  return receipt;
}

export function normalizeReceiptForDeterminism(receipt) {
  const clone = structuredClone(receipt);
  delete clone.generatedAt;

  return clone;
}

function rowKey(row) {
  return `${row.provider}\0${row.fixture}\0${row.transport}`;
}

export function compareReceipts(baselineReceipt, candidateReceipt) {
  const baselineByKey = new Map();

  for (const row of baselineReceipt.rows ?? []) {
    baselineByKey.set(rowKey(row), row);
  }

  const comparisons = [];

  for (const candidate of candidateReceipt.rows ?? []) {
    const key = rowKey(candidate);
    const baseline = baselineByKey.get(key);

    if (!baseline) {
      throw new Error(
        `Candidate row missing from baseline: ${candidate.provider}/${candidate.fixture}/${candidate.transport}`,
      );
    }

    const evaluation = evaluateFloor({
      baselineTokens: baseline.tokens.productStartupTokens,
      floorTokens: candidate.tokens.productStartupTokens,
    });

    comparisons.push({
      provider: candidate.provider,
      fixture: candidate.fixture,
      transport: candidate.transport,
      ...evaluation,
      deltaTokens:
        candidate.tokens.productStartupTokens -
        baseline.tokens.productStartupTokens,
      wholeTaskInputTokens: candidate.live?.wholeTaskInputTokens ?? null,
      uncachedInputTokens: candidate.live?.uncachedInputTokens ?? null,
      billedCostUsd: candidate.live?.billedCostUsd ?? null,
    });
  }

  return comparisons;
}

export async function runMeasurement(options = {}) {
  const profile = options.profile ?? "baseline";

  if (profile !== "baseline" && profile !== "candidate") {
    throw new Error(`Unsupported profile "${profile}"`);
  }

  const args = [
    "--conditions=source",
    "--import",
    "tsx",
    CORE_SCRIPT_PATH,
    "--profile",
    profile,
  ];

  if (options.providers) {
    args.push("--providers", options.providers);
  }

  if (options.fixtures) {
    args.push("--fixtures", options.fixtures);
  }

  if (options.verifySensitivity === false) {
    args.push("--no-sensitivity");
  }

  const { stdout } = await execFileAsync(process.execPath, args, {
    cwd: options.cwd ?? path.resolve(SCRIPT_DIR, ".."),
    timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    maxBuffer: MAX_BUFFER_BYTES,
    env: {
      ...process.env,
      NODE_NO_WARNINGS: "1",
    },
  });

  const receipt = sanitizeReceipt(JSON.parse(stdout));

  if (options.out) {
    const outPath = path.resolve(options.out);
    await mkdir(path.dirname(outPath), { recursive: true });
    await writeFile(outPath, `${JSON.stringify(receipt, null, 2)}\n`, "utf8");
  }

  return receipt;
}

function formatSummary(receipt) {
  const lines = [
    `Profile: ${receipt.profile} | Git: ${receipt.gitSha} | Tokenizer: ${receipt.tokenizer}`,
    `Sensitivity: ${receipt.sensitivityCheck?.passed ? `PASS (instr +${receipt.sensitivityCheck.deltaInstructionTokens}, tool +${receipt.sensitivityCheck.deltaToolTokens})` : "SKIPPED/FAIL"}`,
    "",
    "| Fixture | Provider | Transport | Instr | Tools | Skills | Product Total | User Content | Dual Limit |",
    "|---|---|---|---:|---:|---:|---:|---:|---:|",
  ];

  for (const row of receipt.rows) {
    const { dualLimit } = computeDualLimit(row.tokens.productStartupTokens);

    lines.push(
      `| ${row.fixture} | ${row.provider} | ${row.transport} | ${row.tokens.productInstructionsTokens} | ${row.tokens.renderedToolsTokens} | ${row.tokens.productSkillsTokens} | ${row.tokens.productStartupTokens} | ${row.tokens.userContentTokens} | ${dualLimit} |`,
    );
  }

  if (
    Array.isArray(receipt.floorAnalysis) &&
    receipt.floorAnalysis.length > 0
  ) {
    lines.push("");
    lines.push(
      "| Fixture | Variant | Baseline | Limit | Floor | Shortfall | Passes |",
    );
    lines.push("|---|---|---:|---:|---:|---:|---|");

    for (const item of receipt.floorAnalysis) {
      lines.push(
        `| ${item.fixture} | ${item.variant} | ${item.baselineTokens} | ${item.dualLimit} | ${item.floorTokens} | ${item.shortfallTokens} | ${item.passesFloor ? "yes" : "NO"} |`,
      );
    }
  }

  if (
    Array.isArray(receipt.pluginLoadFailures) &&
    receipt.pluginLoadFailures.length > 0
  ) {
    lines.push("");
    lines.push("Plugin load failures:");

    for (const failure of receipt.pluginLoadFailures) {
      lines.push(
        `- ${failure.pluginId} (${failure.status}): ${failure.detail ?? "unknown"}`,
      );
    }
  }

  return lines.join("\n");
}

async function main() {
  const { values } = parseArgs({
    options: {
      profile: { type: "string", default: "baseline" },
      out: { type: "string" },
      providers: { type: "string" },
      fixtures: { type: "string" },
      json: { type: "boolean", default: false },
      "no-sensitivity": { type: "boolean", default: false },
    },
  });

  const receipt = await runMeasurement({
    profile: values.profile,
    out: values.out,
    providers: values.providers,
    fixtures: values.fixtures,
    verifySensitivity: !values["no-sensitivity"],
  });

  if (values.json) {
    process.stdout.write(`${JSON.stringify(receipt, null, 2)}\n`);
  } else {
    process.stdout.write(`${formatSummary(receipt)}\n`);
  }
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntrypoint) {
  main().catch((error) => {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exit(1);
  });
}
