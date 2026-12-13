import { randomUUID } from "node:crypto";
import type { PluginApi } from "@omnyo/plugin-sdk";
import { botOperations } from "./bot-operation-catalog.js";
import type { createBotAccess } from "./bot-access.js";
import { createAccessStore } from "./bot-access-store.js";
import { verifiedBotOwner } from "./bot-profile.js";
import { emptyLocal, roleSchema } from "./bot-profile-contract.js";
import { listProfiles, applyProfile } from "./bot-profile-store.js";
import type { ProfileWorkspaceProvider } from "./profile-import.js";
import { publishAutomationChange } from "./realtime.js";

const unavailable = "Review the target project and profile again.";

export function profileWorkspace(
  api: PluginApi,
  access: Pick<ReturnType<typeof createBotAccess>, "supports">,
): ProfileWorkspaceProvider {
  return async (ctx) => {
    const { ownerKey: owner, sessionId } = verifiedBotOwner(ctx, true);
    const principal = ctx.experimental_callerUser!.userId;
    const projects = await api.sdk.projects.list({ includePersonal: true });
    const names = new Map(projects.map((p) => [p.id, p.name]));
    const allowed = new Set(names.keys());

    function verify(projectId: string) {
      const name = names.get(projectId);
      const live = verifiedBotOwner(ctx, true);

      if (
        name === undefined ||
        live.sessionId !== sessionId ||
        live.ownerKey !== owner ||
        ctx.experimental_callerUser?.userId !== principal
      )
        throw new Error(unavailable);

      return name;
    }

    return {
      read(db, _ctx, projectId) {
        const projectName = verify(projectId);

        const profiles = listProfiles(db, owner, allowed, null).map((p) => ({
          profileId: p.profileId,
          name: p.name,
          handle: p.handle,
          role: p.role,
          revision: p.revision,
          assignments: p.assignments.map(
            ({ projectId, assignmentId, revision, generation }) => ({
              projectId,
              projectName: names.get(projectId)!,
              assignmentId,
              revision,
              generation,
            }),
          ),
        }));

        return {
          workspaceId: owner,
          projectName,
          profiles,
          supportedCapabilities: Object.keys(botOperations).filter(
            access.supports,
          ),
        };
      },
      async installed(skill) {
        if (!skill.id.includes("/")) return false;

        return api.sdk
          .forCaller(ctx.experimental_callerUser!)
          .skills.registry.isInstalled({
            registrySkillId: skill.id,
            treeDigest: skill.sha256,
            signal: ctx.experimental_signal,
          });
      },
      saveDisabled(db, _ctx, { projectId, target, profile }) {
        verify(projectId);

        const current =
          target.kind === "update"
            ? listProfiles(db, owner, allowed, null).find(
                (p) => p.profileId === target.profileId,
              )
            : null;

        if (
          target.kind === "update" &&
          !current?.assignments.some(
            (a) =>
              a.projectId === projectId &&
              a.assignmentId === target.assignmentId &&
              a.generation === target.generation,
          )
        )
          throw new Error(unavailable);

        const role = roleSchema.parse({
          name: profile.name,
          handle: profile.handle,
          role: profile.role,
          playbook: current?.playbook ?? "",
          skills: current?.skills ?? [],
        });

        const result = applyProfile(
          db,
          owner,
          randomUUID(),
          current
            ? {
                action: "update",
                profileId: current.profileId,
                revision: current.revision,
                role,
              }
            : {
                action: "create",
                role,
                projectId,
                proposalId: null,
                local: emptyLocal(),
              },
          allowed,
        );

        if (!result.ok || !result.profileId) throw new Error(unavailable);
        const profileId = result.profileId;

        if (current) {
          const grants = createAccessStore(db);

          for (const assignment of current.assignments) {
            for (const request of grants.list(
              principal,
              owner,
              assignment.projectId,
              assignment.assignmentId,
            )) {
              const grant = grants.latest(principal, request);

              if (
                grant &&
                (grant.state === "active" || grant.state === "reserved")
              )
                grants.revoke(grant, "role-import", Date.now());
            }
          }

          db.prepare(
            "UPDATE bot_profiles SET state='draft' WHERE id=? AND owner=?",
          ).run(profileId, owner);
          db.prepare(
            "UPDATE bot_assignments SET revision=revision+1 WHERE profile_id=? AND state <> 'removed'",
          ).run(profileId);
        }

        const saved = listProfiles(db, owner, allowed, projectId).find(
          (p) => p.profileId === profileId,
        );

        const assignment = saved?.assignments[0];

        if (!saved || saved.state !== "draft" || !assignment)
          throw new Error(unavailable);

        return {
          profileId,
          revision: saved.revision,
          assignmentId: assignment.assignmentId,
          generation: assignment.generation,
        };
      },
      changed() {
        publishAutomationChange(api, "", "bot-profiles-changed");
        api.realtime.publish(
          "bot-suggestions-changed",
          {},
          { userIds: [principal] },
        );
      },
    };
  };
}
