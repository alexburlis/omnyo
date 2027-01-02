import type { ThreadWorkSummary } from "@omnyo/domain";

type Tasks = NonNullable<ThreadWorkSummary["archive"]["commitments"]>;

export interface ArchiveEvent {
  seq: number;
  type: string;
  command: string | null;
  output: string | null;
  ok: number;
  paths?: string | null;
}

function subject(value: string) {
  return value
    .trim()
    .toLowerCase()
    .replace(/^(?:the |our )/, "")
    .replace(/\bshipping\b/g, "ship")
    .replace(/\bdeploy(?:ing|ment)\b/g, "deploy")
    .replace(/\bpublishing\b/g, "publish")
    .replace(/\btesting\b/g, "test")
    .replace(/\b(?:changes|changed)\b/g, "change");
}

export function dropped(message: string, quote: string, task: string) {
  if (!message.split(/(?<=[.!?])\s+|\n+/).some((line) => line.trim() === quote))
    return false;

  const target =
    /^(?:please )?(?:skip|cancel|drop|abandon|stop) ([\p{L}\p{N} _-]+)[.!]?$/iu.exec(
      quote,
    )?.[1];

  return (
    !!target &&
    subject(target) === subject(task) &&
    !/\b(?:if|unless|until|temporarily|for now)\b/i.test(target)
  );
}

export const correction =
  /\b(?:actually|instead|correction|regress\w*|revert\w*|undo|wrong|broken|broke|fails?|failed|failing|missing|forgot|incomplete|still|again|not (?:done|fixed|working|correct)|(?:didn|doesn|isn|wasn)['’]?t|does not|did not|try again)\b/i;

function clauses(text: string) {
  const segments = text.split(
    /(?:\b(?:and(?: then)?|then|also|plus)\s+|[+&;,]|\n+|[.!?]\s+|\s\d+[.)]\s+)/i,
    65,
  );

  if (segments.length > 64) return segments;

  return segments
    .map((part) =>
      part
        .trim()
        .replace(/^(?:[-*•]|\d+[.)])\s+|[.!?]+$/g, "")
        .trim(),
    )
    .filter((part) => part && !/^(?:and|then|also)$/i.test(part));
}

export function coversRequest(
  text: string,
  tasks: Tasks,
  all: Tasks,
  seq: number,
) {
  const original = clauses(text);

  if (original.length > 64) return false;

  const parts = original.filter(
    (part) =>
      !all.some(
        (t) =>
          t.status === "cancelled" &&
          t.referenceSeq === seq &&
          t.evidence.replace(/[.!]$/, "") === part,
      ),
  );

  if (!tasks.length || !text.trim() || parts.length > tasks.length)
    return false;

  const count =
    /\b(both|two|three|four|five|\d+)\s+(?:tasks?|steps?|things?|changes?|fixes?|items?|parts?|targets?|platforms?)\b/i
      .exec(text)?.[1]
      ?.toLowerCase();

  if (
    count &&
    tasks.length <
      (Number(count) ||
        ({ both: 2, two: 2, three: 3, four: 4, five: 5 }[count] ?? 0))
  )
    return false;

  if (original.length < 2 && tasks.length < 2) return true;

  if (new Set(tasks.map((t) => subject(t.evidence))).size !== tasks.length)
    return false;

  const refs = tasks
    .filter((t) => t.status === "verified" && t.referenceSeq !== null)
    .map((t) => t.referenceSeq);

  if (new Set(refs).size !== refs.length) return false;
  const remaining = new Set(tasks);

  for (const part of parts) {
    const words = subject(part)
      .match(/[\p{L}\p{N}]+/gu)
      ?.filter(
        (w) =>
          !/^(?:and|the|for|to|please|in|a|an|on|my|it|also|then|with)$/i.test(
            w,
          ),
      );

    const distinctive = words?.filter(
      (w) =>
        !/^(?:explain|review|describe|what|how|fix|add|update|change|implement|compare|check|test|build|deploy|ship|run)$/.test(
          w,
        ),
    );

    const needed = distinctive?.length ? distinctive : words;

    const match = [...remaining].find(
      (t) =>
        (!operation(part) || operation(part) === operation(t.task)) &&
        subject(t.task)
          .match(/[\p{L}\p{N}]+/gu)
          ?.some((w) => needed?.includes(w)),
    );

    if (!match) return false;
    remaining.delete(match);
  }

  return true;
}

const external =
  /\b(?:deploy\w*|ship(?:ping)?|publish\w*|releas\w*|push|merge|upload|send|submit|post|install|roll out|go live|production)\b/i;

function operation(text: string) {
  if (external.test(text)) return "external";

  if (
    /\b(?:fix|implement|edit|update|change|add|remove|delete|create|patch|write|modify|refactor|repair|rename)\b/i.test(
      text,
    )
  )
    return "edit";

  if (/\bbuild\b/i.test(text)) return "build";

  if (/\b(?:test|tests|retest)\b/i.test(text)) return "test";

  return null;
}

function released(event: ArchiveEvent, request: string) {
  const match = /^gh release create ([\w.-]+) --repo ([\w.-]+\/[\w.-]+)$/.exec(
    event.command ?? "",
  );

  if (!match) return false;
  const [, tag, repo] = match;

  return (
    !!tag &&
    !!repo &&
    /\brelease\b/i.test(request) &&
    !/\b(?:deploy|install|send|submit|merge|upload|production)\b/i.test(
      request,
    ) &&
    request.split(/\s+/).includes(tag) &&
    request.split(/\s+/).includes(repo) &&
    event.output?.trim() ===
      "https://github.com/" + repo + "/releases/tag/" + tag
  );
}

export function actionProof(
  events: ArchiveEvent[],
  request: string,
  task: Tasks[number],
  after: number,
) {
  if (
    /^(?:done|ok|yes|success|complete[d]?|verified|fixed|passed|all good)[.!]?$/i.test(
      task.evidence.trim(),
    )
  )
    return false;
  const parts = clauses(request);
  const own = operation(task.task);

  const required =
    parts.length === 1 &&
    !/^(?:explain|why|what|how|where|when|who|is|was|review|describe)\b/i.test(
      request.trim(),
    )
      ? operation(request)
      : null;

  const kind = required ?? own;

  if (required && own && required !== own) return false;

  if (!kind)
    return task.referenceSeq === null && after === task.requestSeq
      ? null
      : false;

  const files =
    kind === "edit"
      ? request.match(
          /\b[\w-]+\.(?:tsx?|jsx?|mjs|css|py|rs|go|swift|json|md)\b/gi,
        )
      : null;

  const latest = events.find((event) => {
    if (event.seq <= after) return false;

    if (kind === "edit")
      return (
        event.type === "fileChange" &&
        (!files ||
          files.every((file) =>
            event.paths
              ?.split("\n")
              .some((path) => path === file || path.endsWith("/" + file)),
          ))
      );

    if (event.type !== "commandExecution") return false;

    if (kind === "external") return released(event, request);

    return (
      /^(?:npm|pnpm|yarn|bun) (?:run )?(build|test)$/.exec(
        event.command ?? "",
      )?.[1] === kind
    );
  });

  return latest?.ok &&
    (task.referenceSeq === null || task.referenceSeq === latest.seq)
    ? latest.seq
    : false;
}
