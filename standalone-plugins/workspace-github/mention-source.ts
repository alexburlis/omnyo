import { z } from "zod";
import type { MentionBinding } from "./mentions.js";

export class IncompleteRead extends Error {}

export function addresses(markdown: string, handle: string) {
  const plain = markdown
    .replace(/<!--[^]*?(?:-->|$)|<(blockquote|pre|code)\b[^>]*>[^]*?(?:<\/\1>|$)/giu, " ")
    .replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[^]*?(?:^ {0,3}\1[\t ]*$|(?![^]))/gmu, " ")
    .replace(/^(?:[ \t]*>| {4}|\t).*$/gmu, " ")
    .replace(/(`+)[^]*?\1/gu, " ");

  const names = new Set(
    [...plain.matchAll(/(?:^|[\s(,;:!])@([a-z0-9_-]+)(?![\p{L}\p{N}_/-])/giu)].map((match) =>
      match[1].toLowerCase(),
    ),
  );

  return names.size === 1 && names.has(handle);
}

const id = z.string().min(1).max(256);

const timestamp = z.iso.datetime({ offset: true });

const comment = z.object({
  id,
  url: z.url(),
  body: z.string().max(65536),
  updatedAt: timestamp,
  isMinimized: z.boolean(),
  author: z.object({ __typename: z.string(), id: id.optional(), login: id }).nullable(),
});

const review = comment.extend({ state: z.string(), submittedAt: timestamp.nullable() });

function connection<T extends z.ZodType>(node: T) {
  return z.object({
    pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().max(512).nullable() }),
    nodes: z.array(node).max(100),
  });
}

const threads = connection(
  z.object({ id, isResolved: z.boolean(), comments: connection(comment) }),
);

const snapshot = z.object({
  errors: z.array(z.unknown()).max(0).optional(),
  data: z.object({
    viewer: z.object({ id, databaseId: z.int().positive().optional() }).optional(),
    repository: z.object({
      databaseId: z.number().int().positive(),
      nameWithOwner: id,
      item: z.object({
        id,
        number: z.number().int().positive(),
        comments: connection(comment).optional(),
        reviews: connection(review).optional(),
        reviewThreads: threads.optional(),
      }),
    }),
  }),
});

export type MentionRead = (
  binding: MentionBinding,
  query: string,
) => Promise<z.infer<ReturnType<typeof z.json>>>;

export type MentionReaders = { app: MentionRead; personal: MentionRead };

export type MentionSource = {
  sourceId: string;
  kind: "comment" | "review" | "inline";
  anchor: string;
  authorId: string;
  author: string;
  revision: string;
  text: string;
  url: string;
};

const fields = "id url body updatedAt isMinimized author { __typename login ... on User { id } }";

const page = "pageInfo { hasNextPage endCursor }";

export async function readMentions(binding: MentionBinding, readers: MentionReaders) {
  const result: MentionSource[] = [];
  const { identity, repository, number, kind } = binding;
  const [owner, name] = repository.split("/");

  const expected = new URL(
    `https://github.com/${repository}/${kind === "pr" ? "pull" : "issues"}/${number}`,
  );

  const seen = new Set<string>();

  let viewerNode: string | undefined;

  function add(row: z.infer<typeof comment>, type: MentionSource["kind"], anchor: string) {
    const author = row.author;

    if (
      !author ||
      author.__typename !== "User" ||
      !author.id ||
      row.isMinimized ||
      !binding.authorIds.includes(author.id) ||
      (identity.mode === "personal" && viewerNode === author.id) ||
      !addresses(row.body, binding.handle)
    )
      return;
    const source = new URL(row.url);

    const fragment = {
      comment: /^#issuecomment-\d+$/u,
      review: /^#pullrequestreview-\d+$/u,
      inline: /^#discussion_r\d+$/u,
    }[type];

    if (
      !fragment.test(source.hash) ||
      source.origin !== expected.origin ||
      source.username ||
      source.password ||
      source.pathname.toLowerCase() !== expected.pathname.toLowerCase() ||
      source.search ||
      seen.has(row.id)
    )
      throw new IncompleteRead();
    seen.add(row.id);
    result.push({
      sourceId: row.id,
      kind: type,
      anchor,
      authorId: author.id,
      author: author.login,
      revision: row.updatedAt,
      text: row.body,
      url: source.href,
    });
  }

  type Field = "comments" | "reviews" | "reviewThreads";

  const cursors = new Map<Field, string | null>([["comments", null]]);

  if (kind === "pr") {
    cursors.set("reviews", null);
    cursors.set("reviewThreads", null);
  }

  const selection = {
    comments: fields,
    reviews: fields + " state submittedAt",
    reviewThreads: `id isResolved comments(first:50){ ${page} nodes { ${fields} } }`,
  };

  for (let turn = 0; turn < 5; turn++) {
    const parts = [...cursors].map(
      ([key, after]) =>
        `${key}(first:50, after:${JSON.stringify(after)}){ ${page} nodes { ${selection[key]} } }`,
    );

    const query = `query GitHubMentions {
      ${identity.mode === "personal" ? "viewer { id databaseId }" : ""}
      repository(owner:${JSON.stringify(owner)},name:${JSON.stringify(name)}){
        databaseId nameWithOwner
        item:${kind === "pr" ? "pullRequest" : "issue"}(number:${number}) { id number ${parts.join(" ")} }
      }
    }`;

    const parsed = snapshot.safeParse(await readers[identity.mode](binding, query));

    if (!parsed.success) throw new IncompleteRead();
    const { repository: repo, viewer } = parsed.data.data;
    const item = repo.item;
    viewerNode = viewer?.id;

    if (
      repo.databaseId !== binding.repositoryId ||
      repo.nameWithOwner.toLowerCase() !== repository.toLowerCase() ||
      item.id !== binding.objectId ||
      item.number !== number ||
      (identity.mode === "personal" &&
        (/^[0-9]+$/u.test(identity.viewerId) ? String(viewer?.databaseId) : viewer?.id) !==
          identity.viewerId)
    )
      throw new Error("GitHub source changed");

    for (const key of cursors.keys()) {
      const list = item[key];

      if (!list) throw new IncompleteRead();

      if (list.pageInfo.hasNextPage) {
        const next = list.pageInfo.endCursor;

        if (!next || next === cursors.get(key)) throw new IncompleteRead();
        cursors.set(key, next);
      } else cursors.delete(key);

      if (key === "comments") for (const row of item.comments!.nodes) add(row, "comment", item.id);

      if (key === "reviews")
        for (const row of item.reviews!.nodes)
          if (row.submittedAt && ["APPROVED", "CHANGES_REQUESTED", "COMMENTED"].includes(row.state))
            add(row, "review", item.id);

      if (key === "reviewThreads")
        for (const thread of item.reviewThreads!.nodes) {
          if (thread.isResolved) continue;

          if (thread.comments.pageInfo.hasNextPage) throw new IncompleteRead();

          for (const row of thread.comments.nodes) add(row, "inline", thread.id);
        }
    }

    if (!cursors.size) return result;
  }

  throw new IncompleteRead();
}

export function checkRateLimit(status: number, headers: Headers) {
  if (status !== 429 && headers.get("x-ratelimit-remaining") !== "0" && !headers.has("retry-after"))
    return;
  const wait = headers.get("retry-after");

  const until =
    wait && !Number.isFinite(Number(wait)) ? Date.parse(wait) : Date.now() + Number(wait) * 1000;

  const reset = Number(headers.get("x-ratelimit-reset")) * 1000;

  const retryAt = Math.max(
    Number.isSafeInteger(until) && until > Date.now() ? until : Date.now() + 60000,
    Number.isSafeInteger(reset) ? reset : 0,
  );

  throw Object.assign(new Error("GitHub rate limit reached"), { retryAt });
}

export function personalResponse(output: string) {
  const match = /^HTTP\/\S+ (\d+) [^\n]*\n([^]*?)\r?\n\r?\n/u.exec(output);

  if (!match) throw new IncompleteRead();
  const headers = new Headers();

  for (const line of match[2].split(/\r?\n/u)) {
    const index = line.indexOf(":");

    if (index > 0) headers.set(line.slice(0, index), line.slice(index + 1).trim());
  }

  checkRateLimit(Number(match[1]), headers);

  if (match[1] !== "200") throw new Error("GitHub personal read failed");

  return z.json().parse(JSON.parse(output.slice(match[0].length)));
}
