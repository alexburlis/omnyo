import {
  NATIVE_READ_GRANT_LIFETIME_MS,
  usableNativeReadGrant,
  type NativeReadGrant,
} from "@omnyo/domain/native-read-grant";
import { z } from "zod";
import { sidebarReadPrincipalSchema } from "./api/projects.js";
import { serverRuntimeIdentitySchema } from "./api/server-maintenance.js";

const project = z.object({
  id: z.string(),
  threads: z.array(
    z.object({
      id: z.string(),
      visibility: z.enum(["visible", "hidden"]),
      archivedAt: z.number().nullable(),
      deletedAt: z.number().nullable(),
    }),
  ),
});

const catalogSchema = z.object({
  readPrincipal: sidebarReadPrincipalSchema.optional(),
  projects: z.array(project),
  personalProject: project,
});

export type NativeReadGrantResult =
  | { kind: "authorized"; grant: NativeReadGrant }
  | { kind: "revoked" }
  | { kind: "unavailable" };

export async function fetchNativeReadGrant(args: {
  serverOrigin: string;
  serverIdentity: string;
  fetchImpl: typeof fetch;
  now?: () => number;
  requireOwner?: boolean;
}): Promise<NativeReadGrantResult> {
  const now = args.now ?? Date.now;
  const issuedAt = now();

  const read = (path: string) =>
    args.fetchImpl(new URL(path, args.serverOrigin).href, {
      redirect: "error",
      cache: "no-store",
      credentials: "include",
    });

  const denied = (response: Response) =>
    response.status === 401 || response.status === 403;

  try {
    const [catalog, runtime] = await Promise.allSettled([
      read("/api/v1/sidebar-bootstrap"),
      read("/api/v1/server/runtime"),
    ]);

    if (
      [catalog, runtime].some(
        (reply) => reply.status === "fulfilled" && denied(reply.value),
      )
    )
      return { kind: "revoked" };

    if (
      catalog.status !== "fulfilled" ||
      runtime.status !== "fulfilled" ||
      !catalog.value.ok ||
      !runtime.value.ok
    )
      return { kind: "unavailable" };

    const [list, server] = await Promise.all([
      catalog.value.json().then((value) => catalogSchema.parse(value)),
      runtime.value
        .json()
        .then((value) => serverRuntimeIdentitySchema.parse(value)),
    ]);

    let member = list.readPrincipal;

    if (!member) {
      const me = await read("/api/v1/team/me");

      if (denied(me)) return { kind: "revoked" };

      if (!me.ok) return { kind: "unavailable" };
      member = sidebarReadPrincipalSchema.parse(await me.json());
    }

    if (
      member.role !== "owner" &&
      (args.requireOwner || !member.hasExecutionHost)
    )
      return { kind: "revoked" };
    const projects = [...list.projects, list.personalProject];

    const grant = usableNativeReadGrant(
      {
        serverOrigin: args.serverOrigin,
        serverIdentity: args.serverIdentity,
        memberId: member.userId,
        runtimeId: server.runtimeId,
        projectIds: [...new Set(projects.map((item) => item.id))],
        threadIds: [
          ...new Set(
            projects.flatMap((item) =>
              item.threads
                .filter(
                  (thread) =>
                    thread.archivedAt === null &&
                    thread.deletedAt === null &&
                    thread.visibility === "visible",
                )
                .map((thread) => thread.id),
            ),
          ),
        ],
        issuedAt,
        expiresAt: issuedAt + NATIVE_READ_GRANT_LIFETIME_MS,
      },
      now(),
    );

    return grant ? { kind: "authorized", grant } : { kind: "unavailable" };
  } catch {
    return { kind: "unavailable" };
  }
}
