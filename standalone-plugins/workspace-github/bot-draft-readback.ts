import { z } from "zod";
import type { DraftJob, DraftReply } from "./bot-draft-contract.js";
import { hasRunMarker } from "./git-auto-solve.js";

const repository = z.object({ id: z.int().positive(), full_name: z.string() });

const sha = z.string().regex(/^[a-f0-9]{40}$/u);

const ref = z.object({ repo: repository, ref: z.string(), sha });

const source = z.object({ state: z.literal("open"), draft: z.literal(false), head: ref });

const draft = z.object({
  number: z.int().positive(),
  html_url: z.url(),
  state: z.literal("open"),
  draft: z.literal(true),
  title: z.string(),
  body: z.string(),
  user: z.object({ id: z.int().positive(), login: z.string() }),
  head: ref,
  base: ref,
});

const branchRef = z.object({
  ref: z.string(),
  object: z.object({ type: z.literal("commit"), sha }),
});

type Read = (
  path: string,
  operation: "clone" | "pr-read",
) => Promise<z.infer<ReturnType<typeof z.json>>>;

export async function inspectDraft(job: DraftJob, read: Read): Promise<DraftReply> {
  const intent = job.kind === "preview" ? job.seed : job.intent;
  const { repo, repositoryId, number, branch, baseBranch, baseSha } = intent;

  const matches = (value: z.infer<typeof repository>) =>
    value.id === repositoryId && value.full_name === repo;

  const conflict = { kind: "conflict" } as const;
  const missing = { kind: "missing" } as const;

  const [target, refs] = await Promise.all([
    read("", "clone").then((value) =>
      repository.extend({ fork: z.literal(false) }).safeParse(value),
    ),
    read("/git/matching-refs/heads/" + branch, "clone").then((value) =>
      z.array(branchRef).parse(value),
    ),
  ]);

  if (!target.success || !matches(target.data)) return conflict;
  const refName = "refs/heads/" + branch;
  const current = refs.find((item) => item.ref === refName);

  if (job.kind === "push" || job.kind === "preview") {
    if (refs.length) return conflict;
  } else {
    if (!current) return missing;

    if (current.object.sha !== job.intent.publishedHead) return conflict;

    // A later base advance leaves the exact new branch intact.
    if (job.kind === "read" && job.effect === "push")
      return { kind: "push", head: current.object.sha };
  }

  const [pr, base, pulls] = await Promise.all([
    read("/pulls/" + number, "pr-read").then((value) => source.safeParse(value)),
    read("/git/ref/heads/" + baseBranch, "clone").then((value) =>
      z.object({ ref: z.string(), object: z.object({ sha }) }).parse(value),
    ),
    read(
      "/pulls?state=all&head=" + encodeURIComponent(repo.split("/")[0] + ":" + branch),
      "pr-read",
    ).then((value) => z.array(z.unknown()).parse(value)),
  ]);

  if (
    !pr.success ||
    !matches(pr.data.head.repo) ||
    pr.data.head.ref !== baseBranch ||
    pr.data.head.sha !== baseSha ||
    base.ref !== "refs/heads/" + baseBranch ||
    base.object.sha !== baseSha
  )
    return conflict;

  if (job.kind === "preview" || job.kind === "push") return pulls.length ? conflict : missing;

  if (job.kind === "draft")
    return pulls.length ? conflict : { kind: "push", head: job.intent.publishedHead };

  if (!pulls.length) return missing;
  const parsed = draft.safeParse(pulls[0]);

  if (pulls.length !== 1 || !parsed.success) return conflict;
  const pull = parsed.data;

  if (
    !matches(pull.head.repo) ||
    !matches(pull.base.repo) ||
    pull.head.sha !== job.intent.publishedHead ||
    pull.head.ref !== branch ||
    pull.base.ref !== baseBranch ||
    pull.base.sha !== baseSha ||
    pull.title !== intent.title ||
    pull.body !== intent.body ||
    !hasRunMarker(pull.body, intent.runId) ||
    pull.user.login !== intent.identity.login ||
    pull.user.id !== intent.identity.actorId ||
    pull.html_url !== "https://github.com/" + repo + "/pull/" + pull.number
  )
    return conflict;

  return { kind: "draft", head: pull.head.sha, number: pull.number };
}
