import type { PluginApi } from "@omnyo/plugin-sdk";

export type CallbackWaitView = Awaited<
  ReturnType<PluginApi["sdk"]["experimental_attention"]["snapshot"]>
>["callbacks"][number];

export type LinkWait = Pick<
  CallbackWaitView,
  "threadId" | "sourceThreadId" | "sourceState" | "reason"
>;

export type LinkEdge = {
  consumer: string;
  source: string;
  sourceState: CallbackWaitView["sourceState"];
  blocked: boolean;
  reason: string;
};

/**
 * Callback waits as a directed graph: a consumer chat waits on one or more
 * source chats, and a source owes a callback to one or more consumers.
 */
export type LinkGraph = {
  linked: ReadonlySet<string>;
  sourcesOf: ReadonlyMap<string, readonly LinkEdge[]>;
  consumersOf: ReadonlyMap<string, readonly LinkEdge[]>;
};

export const EMPTY_LINK_GRAPH: LinkGraph = {
  linked: new Set(),
  sourcesOf: new Map(),
  consumersOf: new Map(),
};

function append(
  map: Map<string, LinkEdge[]>,
  key: string,
  edge: LinkEdge,
): void {
  const list = map.get(key);

  if (list === undefined) map.set(key, [edge]);
  else list.push(edge);
}

export function buildLinkGraph(waits: readonly LinkWait[]): LinkGraph {
  const sourcesOf = new Map<string, LinkEdge[]>();
  const consumersOf = new Map<string, LinkEdge[]>();
  const linked = new Set<string>();
  const seen = new Set<string>();

  for (const wait of waits) {
    if (wait.sourceThreadId === null || wait.sourceThreadId === wait.threadId)
      continue;

    const key = `${wait.threadId}\u0000${wait.sourceThreadId}`;

    if (seen.has(key)) continue;
    seen.add(key);

    const edge: LinkEdge = {
      consumer: wait.threadId,
      source: wait.sourceThreadId,
      sourceState: wait.sourceState,
      blocked: wait.sourceState !== "working" && wait.sourceState !== "waiting",
      reason: wait.reason,
    };

    append(sourcesOf, edge.consumer, edge);
    append(consumersOf, edge.source, edge);
    linked.add(edge.consumer);
    linked.add(edge.source);
  }

  if (linked.size === 0) return EMPTY_LINK_GRAPH;

  return { linked, sourcesOf, consumersOf };
}

export type LinkRelation = "self" | "upstream" | "downstream";

export type LinkTraceNode = {
  relation: LinkRelation;
  depth: number;
  /** The edge that reached this node from the side nearer the subject. */
  via: LinkEdge | null;
};

export type LinkTrace = {
  nodes: ReadonlyMap<string, LinkTraceNode>;
  edges: readonly LinkEdge[];
};

/**
 * Everything the subject waits on (upstream) and everything waiting on it
 * (downstream), breadth first. Siblings that share a source are not included.
 */
export function traceLinks(graph: LinkGraph, id: string): LinkTrace | null {
  if (!graph.linked.has(id)) return null;

  const nodes = new Map<string, LinkTraceNode>([
    [id, { relation: "self", depth: 0, via: null }],
  ]);

  const edges: LinkEdge[] = [];

  const walk = (
    relation: LinkRelation,
    next: (node: string) => readonly LinkEdge[],
    far: (edge: LinkEdge) => string,
  ) => {
    let frontier = [id];

    for (let depth = 1; frontier.length > 0; depth += 1) {
      const following: string[] = [];

      for (const current of frontier) {
        for (const edge of next(current)) {
          const other = far(edge);

          if (nodes.has(other)) continue;
          nodes.set(other, { relation, depth, via: edge });
          edges.push(edge);
          following.push(other);
        }
      }

      frontier = following;
    }
  };

  walk(
    "upstream",
    (node) => graph.sourcesOf.get(node) ?? [],
    (edge) => edge.source,
  );
  walk(
    "downstream",
    (node) => graph.consumersOf.get(node) ?? [],
    (edge) => edge.consumer,
  );

  return { nodes, edges };
}
