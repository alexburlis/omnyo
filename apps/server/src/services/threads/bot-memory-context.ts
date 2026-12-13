type Source = { id: string; revision: string; text: string };

type Binding = {
  threadId: string;
  requestId: string;
  turnId: string;
  contextId: string;
  scopeDigest: string;
};

type Block = { text: string; batch?: string };

type Space = {
  remaining: number;
  instructionSpace: number;
  observations: number;
  reply: number;
};

export interface TurnMemory {
  current(batch?: string): boolean;
  recorded(): boolean;
  prepare(input: { kind: "start" | "symptom" }, space: Space): Block;
  provided(batch: string): void;
}

export type ProtectedEnvelope = {
  requestId: string;
  contextId: string;
  question: string;
  role: string;
  sources: Source[];
  nativeMemory: false;
  resume: boolean;
};

type Route =
  | { kind: "fresh" }
  | { kind: "resume"; scopeDigest: string; memoryRequired: boolean }
  | { kind: "unknown" };

type ActiveMemory =
  | { kind: "ready"; service: TurnMemory }
  | { kind: "missing" | "disabled" | "unsupported" | "unavailable" };

export type MemoryBoundary = {
  binding: Binding;
  memory: ActiveMemory;
  route: Route;
  requiresKnowledge: boolean;
  isolated: boolean;
  nativeMemoryDisabled: boolean;
  current(): boolean;
};

export interface ProtectedDelivery {
  resolve(): MemoryBoundary;
  interrupt(binding: Binding, reason: string): void;
  clear(binding: Binding): boolean;
  freshInputs(binding: Binding): {
    role: string;
    question: string;
    evidence: Source[];
    checkpoint?: {
      objective: string;
      revision: string;
      result: string;
      openQuestion: string | null;
      nextCheck: string;
      artifacts: { reference: string; revision: string }[];
    };
    space: Space;
  };
  send(
    envelope: ProtectedEnvelope,
  ): Promise<{ requestId: string; contextId: string; accepted: boolean }>;
}

const changed = "Knowledge changed. Start a clean context before continuing.";

const unavailable =
  "Check Memory access and the protected provider before continuing.";

function valid(b: MemoryBoundary, batch?: string) {
  if (
    !b.isolated ||
    !b.nativeMemoryDisabled ||
    !b.current() ||
    b.route.kind === "unknown"
  )
    return false;

  if (
    b.route.kind === "resume" &&
    b.route.scopeDigest !== b.binding.scopeDigest
  )
    return false;

  if (b.memory.kind !== "ready")
    return !b.requiresKnowledge && b.route.kind === "fresh" && !batch;

  if (
    b.route.kind === "resume" &&
    b.route.memoryRequired &&
    !b.memory.service.recorded()
  )
    return false;

  return b.memory.service.current(batch);
}

function same(a: Binding, b: Binding) {
  return (
    a.requestId === b.requestId &&
    a.threadId === b.threadId &&
    a.turnId === b.turnId &&
    a.scopeDigest === b.scopeDigest
  );
}

export function requireCurrentContext(
  b: MemoryBoundary,
  interrupt: ProtectedDelivery["interrupt"],
  batch?: string,
) {
  let allowed = false;

  try {
    allowed = valid(b, batch);
  } finally {
    if (!allowed) interrupt(b.binding, changed);
  }

  if (!allowed) throw new Error(changed);
}

export async function dispatchWithMemory(
  owners: ProtectedDelivery,
  event: "start" | "symptom" = "start",
) {
  let boundary = owners.resolve();
  const prior = boundary.binding;
  let cleared = false;
  let ready: boolean;

  try {
    ready = valid(boundary);
  } catch {
    owners.interrupt(prior, unavailable);

    return { kind: "held", reason: unavailable } as const;
  }

  if (!ready) {
    owners.interrupt(prior, changed);

    if (!boundary.current() || !owners.clear(prior))
      return { kind: "held", reason: changed } as const;
    boundary = owners.resolve();

    if (
      boundary.route.kind !== "fresh" ||
      prior.contextId === boundary.binding.contextId ||
      !same(prior, boundary.binding) ||
      !valid(boundary)
    )
      return { kind: "held", reason: unavailable } as const;
    cleared = true;
  }

  const { binding, memory } = boundary;

  const { role, question, evidence, checkpoint, space } =
    owners.freshInputs(binding);

  const sources = evidence.map(({ id, revision, text }) => ({
    id,
    revision,
    text,
  }));

  if (checkpoint && !cleared) {
    const { objective, revision, result, openQuestion, nextCheck, artifacts } =
      checkpoint;

    const text = JSON.stringify({
      objective,
      revision,
      result,
      openQuestion,
      nextCheck,
      artifacts: artifacts.map(({ reference, revision }) => ({
        reference,
        revision,
      })),
    });

    if (Array.from(text).length > 8192)
      return {
        kind: "held",
        reason: "Review the current checkpoint.",
      } as const;
    sources.push({ id: "checkpoint", revision, text });
  }

  const read =
    memory.kind === "ready"
      ? memory.service.prepare({ kind: event }, space)
      : { text: "" };

  if (read.batch)
    sources.push({
      id: "prior-knowledge",
      revision: read.batch,
      text: read.text,
    });
  requireCurrentContext(boundary, (b, r) => owners.interrupt(b, r), read.batch);

  const receipt = await owners.send({
    requestId: binding.requestId,
    contextId: binding.contextId,
    question,
    role,
    sources,
    nativeMemory: false,
    resume: boundary.route.kind === "resume",
  });

  if (
    !receipt.accepted ||
    receipt.requestId !== binding.requestId ||
    receipt.contextId !== binding.contextId
  ) {
    owners.interrupt(binding, changed);

    return {
      kind: "held",
      reason: "Confirm receipt before retrying.",
    } as const;
  }

  requireCurrentContext(boundary, (b, r) => owners.interrupt(b, r), read.batch);

  if (read.batch && memory.kind === "ready")
    memory.service.provided(read.batch);

  return { kind: "sent", cleared, memory: memory.kind } as const;
}
