import type { ExperimentalPluginRpcHandlerContext as Caller } from "@omnyo/plugin-sdk";
import type { Destination, MemoryTarget } from "./bot-memory-contract.js";
import {
  requireMemory,
  targetMatches,
  type MemoryAccess,
} from "./bot-memory-data.js";

export type MemoryOwner = Readonly<{
  ownerKey: string;
  ownerUserId: string;
  admin?: true;
}>;

export interface MemoryOwnerPorts<T extends { access: MemoryAccess }> {
  ready(): boolean;
  owner(owner: MemoryOwner, target: MemoryTarget): T | null;
}

function identity(c: Caller) {
  const user = c.experimental_callerUser;
  const session = c.experimental_humanActionContext;
  const key = session && "ownerKey" in session ? session.ownerKey : undefined;
  requireMemory(
    c.experimental_caller.kind === "client" &&
      c.callerSurface === "app" &&
      user?.role === "owner" &&
      user.userId &&
      session?.ownerInteractive === true &&
      session.sessionId &&
      typeof key === "string" &&
      key &&
      key === key.trim() &&
      session.expiresAt > Date.now() &&
      !c.experimental_signal.aborted,
  );

  return {
    owner: Object.freeze({
      ownerKey: key,
      ownerUserId: user.userId,
      ...(session.ownerAdminInteractive === true && { admin: true as const }),
    }),
    sessionId: session.sessionId,
    admin: session.ownerAdminInteractive === true,
  };
}

function unchanged(c: Caller, original: ReturnType<typeof identity>) {
  const live = identity(c);

  return (
    live.owner.ownerKey === original.owner.ownerKey &&
    live.owner.ownerUserId === original.owner.ownerUserId &&
    live.sessionId === original.sessionId &&
    live.admin === original.admin
  );
}

export interface MemoryAssignmentPorts extends MemoryOwnerPorts<{
  access: MemoryAccess;
  name: string;
  project: string;
}> {
  destinations(owner: MemoryOwner): MemoryTarget[];
}

function ownerResolver<T extends { access: MemoryAccess }>(
  c: Caller,
  ports: MemoryOwnerPorts<T>,
) {
  const session = identity(c);
  const live = () => ports.ready() && unchanged(c, session);
  requireMemory(ports.ready());

  function resolve(target: MemoryTarget) {
    const resolved = ports.owner(session.owner, target);
    requireMemory(resolved);
    const a = resolved.access;

    const current = () =>
      !!a.revision &&
      a.actor === session.owner.ownerUserId &&
      a.scope.workspaceId === session.owner.ownerKey &&
      targetMatches(a.scope, target) &&
      a.scope.audienceKind === "owner" &&
      (a.authority === "owner" || (a.authority === "admin" && session.admin)) &&
      a.current() &&
      live();

    requireMemory(current());

    return { ...resolved, access: { ...a, current } };
  }

  return { owner: session.owner, resolve, live };
}

export function resolveMemoryOwner<T extends { access: MemoryAccess }>(
  c: Caller,
  target: MemoryTarget,
  ports: MemoryOwnerPorts<T>,
) {
  return ownerResolver(c, ports).resolve(target);
}

export function memoryDestinations(
  c: Caller,
  ports: MemoryAssignmentPorts,
): Destination[] {
  const { owner, resolve, live } = ownerResolver(c, ports);

  const destinations = ports.destinations(owner).map((target) => {
    const { name, project } = resolve(target);

    return { target, name, project };
  });

  requireMemory(live());

  return destinations;
}
