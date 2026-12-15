import type {
  RouteResult,
  RouteScope,
  RoutingAuthority,
} from "./luna-routing-contract.js";

type Recipient = RoutingAuthority["recipients"][number];

type Binding = {
  projectId: string;
  obligation: string;
  assignmentId: string;
  generation: number;
  audienceId: string;
  audienceEpoch: number;
};

type Room = {
  channelId: string;
  generation: number;
  membershipEpoch: string;
  membershipGeneration: number;
  principalId: string;
  fields: string[];
  readPolicy: string;
};

export type RoutingSource = Binding & {
  ref: string;
  revision: string;
  grantRevision: string;
  expiresAt: number;
  label: string;
  path: string;
  link: "exact" | "possible" | "human-review";
  claim?: "ready" | "not-ready";
  question?: string;
  source:
    | { kind: "github" | "work" | "jobs" | "questions" | "excerpt" }
    | { kind: "canvas"; sectionId: string; sectionRevision: string }
    | { kind: "room"; room: Room; subscription: Room | null };
};

export type RoutingPeer = Recipient & {
  projectId: string;
  generation: number;
  assignmentRevision: number;
  grantRevision: number;
  expiresAt: number;
  audienceId: string;
  audienceEpoch: number;
  operation: string;
  actions: string[];
  available: boolean;
  verified: boolean;
  remaining: number;
  maxCharacters: number;
  deadline: number;
};

export type RoutingFrame = Binding & {
  schedule?: {
    id: string;
    version: number;
    receipt: string;
    evidence: string;
    expiresAt: number;
  };
  workspaceId: string;
  ownerId: string;
  profileId: string;
  project: string;
  reference: string;
  coverageRevision: number;
  mandateRevision: string;
  grantId: string;
  grantRevision: number;
  expiresAt: number;
  authority: RoutingAuthority;
  evidence: RoutingSource[];
  requiredRefs: string[];
  selection: Binding & {
    ref: string;
    revision: string;
    id: string;
    text: string;
  };
  ownership:
    | { kind: "active"; actor: string; path: string }
    | { kind: "unknown" | "free" | "resolved" };
  root: {
    kind: "root" | "child";
    correlation: string;
    budgetId: string;
    startedAt: number;
    deadline: number;
    remaining: number;
    privateDestination: string;
  };
  peers: RoutingPeer[];
  rule:
    | (NonNullable<RoutingAuthority["rule"]> & {
        target: string;
        generation: number;
        principal: string;
        audience: string;
        privateThreadId: string;
        projectId: string;
        operation: string;
        approvalId: string;
        checks: "passed" | "held";
        expiresAt: number;
      })
    | null;
};

export type RoutingOrigin = "interactive" | "event" | "scheduled";

export type Proposal = {
  kind: "propose";
  peer: RoutingPeer;
  rule: RoutingFrame["rule"];
  deadline: number;
  remaining: number;
  skipped: string[];
};

type Choice =
  | Exclude<RouteResult, { kind: "preview" | "authority" | "progress" }>
  | Proposal;

function currentRoom(room: Room, subscription: Room | null) {
  return (
    subscription !== null &&
    room.principalId === subscription.principalId &&
    room.membershipGeneration === subscription.membershipGeneration &&
    room.channelId === subscription.channelId &&
    room.generation === subscription.generation &&
    !!room.membershipEpoch &&
    room.membershipEpoch === subscription.membershipEpoch &&
    !!room.readPolicy &&
    room.readPolicy === subscription.readPolicy &&
    room.fields.length > 0 &&
    room.fields.every((field) => subscription.fields.includes(field))
  );
}

export function evidenceFor(
  frame: RoutingFrame,
  scope: RouteScope,
  origin: RoutingOrigin,
  now: number,
) {
  if (
    frame.projectId !== scope.projectId ||
    frame.reference !== scope.reference ||
    !frame.workspaceId ||
    !frame.ownerId ||
    !frame.profileId ||
    !frame.obligation ||
    !frame.assignmentId ||
    !(frame.generation > 0) ||
    !frame.audienceId ||
    !Number.isSafeInteger(frame.audienceEpoch) ||
    frame.audienceEpoch < 0 ||
    !(frame.coverageRevision > 0) ||
    !frame.mandateRevision ||
    !frame.grantId ||
    !(frame.grantRevision > 0) ||
    !(frame.expiresAt > now)
  )
    throw new Error("Refresh Luna’s coverage.");

  return frame.evidence.filter((item) => {
    if (
      item.projectId !== frame.projectId ||
      item.assignmentId !== frame.assignmentId ||
      item.generation !== frame.generation ||
      item.obligation !== frame.obligation ||
      item.audienceId !== frame.audienceId ||
      item.audienceEpoch !== frame.audienceEpoch ||
      item.link !== "exact" ||
      !item.grantRevision ||
      !item.revision ||
      !item.ref ||
      !(item.expiresAt > now)
    )
      return false;

    const source = item.source;

    switch (source.kind) {
      case "canvas":
        return !!source.sectionId && !!source.sectionRevision;
      case "room":
        return (
          source.room.principalId === frame.ownerId &&
          typeof source.room.membershipEpoch === "string" &&
          /^[a-f0-9]{32}$/u.test(source.room.membershipEpoch) &&
          !!source.room.channelId &&
          !!source.room.readPolicy &&
          source.room.fields.length > 0 &&
          Number.isSafeInteger(source.room.generation) &&
          Number.isSafeInteger(source.room.membershipGeneration) &&
          source.room.generation > 0 &&
          source.room.membershipGeneration >= 0 &&
          (origin === "interactive" ||
            currentRoom(source.room, source.subscription))
        );
      case "github":
      case "work":
      case "questions":
      case "jobs":
      case "excerpt":
        return true;
      default:
        return false;
    }
  });
}

function eligible(frame: RoutingFrame, peer: RoutingPeer, now: number) {
  const { authority, selection } = frame;

  return (
    peer.projectId === frame.projectId &&
    peer.audienceId === frame.audienceId &&
    peer.audienceEpoch === frame.audienceEpoch &&
    peer.id !== frame.assignmentId &&
    peer.generation > 0 &&
    peer.assignmentRevision > 0 &&
    peer.grantRevision > 0 &&
    peer.expiresAt > now &&
    peer.deadline > now &&
    peer.available === true &&
    peer.verified === true &&
    peer.remaining >= 1 &&
    peer.operation === authority.responsibility &&
    peer.actions.length === 1 &&
    peer.actions[0] === "read" &&
    Array.from(selection.text).length <= Math.min(peer.maxCharacters, 4000) &&
    authority.recipients.some(
      (item) =>
        item.id === peer.id &&
        item.name === peer.name &&
        item.hostId === peer.hostId &&
        item.model === peer.model,
    )
  );
}

export function recipient({ id, name, hostId, model }: Recipient): Recipient {
  return { id, name, hostId, model };
}

function hold(reason: string): Choice {
  return { kind: "hold", reason };
}

export function chooseRoute(
  frame: RoutingFrame,
  evidence: RoutingSource[],
  target: string | null,
  now: number,
): Choice {
  const { ownership, authority, selection, root, rule } = frame;

  if (
    !frame.requiredRefs.length ||
    frame.requiredRefs.some(
      (ref) => evidence.filter((item) => item.ref === ref).length !== 1,
    )
  )
    return hold("A required source is missing or stale. Refresh access.");

  if (ownership.kind === "active")
    return { kind: "follow", actor: ownership.actor, path: ownership.path };

  if (ownership.kind === "resolved") return { kind: "resolved" };

  if (ownership.kind !== "free")
    return hold(
      "Ownership is uncertain. Check the original worker before retrying.",
    );

  if (authority.level === "observe") return { kind: "observe" };

  if (evidence.some((item) => item.question))
    return hold("Open the existing decision before assigning work.");

  if (authority.level === "advise")
    return {
      kind: "advise",
      suggestion: "Inspect the linked evidence before asking a specialist.",
    };

  if (
    root.kind !== "root" ||
    !root.correlation ||
    !root.budgetId ||
    root.privateDestination !== authority.destination ||
    !root.privateDestination ||
    !(root.startedAt <= now) ||
    !(root.remaining >= 1)
  )
    return hold(
      "Check the original request, private destination and remaining allowance.",
    );

  const selected = evidence.find(
    (item) =>
      item.ref === selection.ref && item.revision === selection.revision,
  );

  if (
    !selected ||
    selection.projectId !== selected.projectId ||
    selection.assignmentId !== selected.assignmentId ||
    selection.generation !== selected.generation ||
    selection.audienceId !== selected.audienceId ||
    selection.audienceEpoch !== selected.audienceEpoch ||
    selection.obligation !== selected.obligation ||
    !frame.requiredRefs.includes(selection.ref) ||
    !selection.id ||
    !selection.text.trim() ||
    !["github", "work", "excerpt"].includes(selected.source.kind)
  )
    return hold(
      "Review a current excerpt from this project. Room history and portfolio briefs stay private.",
    );

  const peers = frame.peers
    .filter((peer) => eligible(frame, peer, now))
    .sort((a, b) => a.id.localeCompare(b.id));

  if (
    !peers.length ||
    new Set(peers.map((peer) => peer.id)).size !== peers.length
  )
    return hold(
      "Check the specialist’s read access, host, excerpt size and allowance. Another project needs a separate sanitized review.",
    );

  let requested = target;

  if (authority.level === "act") {
    const approved = authority.rule;

    if (
      !approved ||
      !rule ||
      rule.ceiling !== "investigate" ||
      rule.privateThreadId !== root.privateDestination ||
      rule.principal !== frame.ownerId ||
      rule.audience !== frame.audienceId ||
      rule.actionId !== approved.actionId ||
      rule.actionRevision !== approved.actionRevision ||
      !rule.approvalId ||
      rule.id !== approved.id ||
      rule.revision !== approved.revision ||
      rule.ceiling !== approved.ceiling ||
      rule.projectId !== frame.projectId ||
      rule.operation !== authority.responsibility ||
      rule.checks !== "passed" ||
      !(rule.expiresAt > now) ||
      (target !== null && target !== rule.target)
    )
      return hold("Review the exact rule revision, checks and action limit.");

    requested = rule.target;
  } else if (authority.level === "coordinate") {
    requested ??= authority.preferred;
  } else return hold("Review Luna’s authority.");

  if (requested === null && peers.length > 1)
    return { kind: "choose", recipients: peers.map(recipient) };

  const peer =
    requested === null ? peers[0] : peers.find((item) => item.id === requested);

  if (
    !peer ||
    (authority.level === "act" && rule?.generation !== peer.generation)
  )
    return hold(
      "The selected specialist is unavailable. Review the recipient again.",
    );

  const deadline = Math.min(
    root.deadline,
    root.startedAt + Math.min(15, authority.maxMinutes) * 60_000,
    peer.deadline,
    peer.expiresAt,
    frame.expiresAt,
    ...evidence.map((item) => item.expiresAt),
    authority.level === "act" ? rule!.expiresAt : Infinity,
  );

  if (!(deadline > now))
    return hold("The original deadline passed. Review the request.");

  return {
    kind: "propose",
    peer,
    deadline,
    remaining: Math.min(root.remaining, peer.remaining),
    rule: authority.level === "act" ? rule : null,
    skipped: authority.recipients.flatMap((item) =>
      item.id === peer.id
        ? []
        : [
            item.name +
              (peers.some((p) => p.id === item.id)
                ? " · Not selected"
                : " · Access, availability or limit mismatch"),
          ],
    ),
  };
}
