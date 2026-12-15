import { createHash, randomUUID } from "node:crypto";
import type {
  ExperimentalPluginRpcHandlerContext as Context,
  ExperimentalPluginRpcHandlersWithContext,
} from "@omnyo/plugin-sdk";
import { z } from "zod";
import type { Db } from "./data.js";
import {
  inspectProfileSource,
  profileManifest,
  type ProfileManifest,
} from "./profile-package.js";
import {
  profileFields,
  type profileRpcContract,
  type ProfileIdentity,
  type ProfileInstall,
  type ProfilePreview,
  type ProfileProposal,
  type ProfileReceipt,
} from "./profile-contract.js";
import { validateScheduleDefinition } from "./schedule-helpers.js";
import { canonical } from "./workflow-package.js";
import { verifiedBotOwner } from "./bot-profile.js";
import { checkProfileData } from "./profile-source.js";

type Profile = ProfileIdentity & { role: string };

type WorkspaceView = {
  workspaceId: string;
  projectName: string;
  profiles: Profile[];
  supportedCapabilities: string[];
};

type Scope = WorkspaceView & { ownerKey: string };

export interface ProfileWorkspace {
  changed(): void;
  installed(
    skill: ProfileManifest["profile"]["skills"][number],
  ): Promise<boolean>;
  read(db: Db, context: Context, projectId: string): WorkspaceView;
  saveDisabled(
    db: Db,
    context: Context,
    draft: {
      projectId: string;
      target: ProfileProposal["target"];
      profile: ProfileManifest["profile"] & { name: string; handle: string };
    },
  ): Pick<
    ProfileReceipt,
    "profileId" | "assignmentId" | "generation" | "revision"
  >;
}

export const profileImportMigration = `CREATE TABLE profile_import_revisions(
  seq INTEGER PRIMARY KEY,
  owner_key TEXT NOT NULL, request_id TEXT NOT NULL, receipt_id TEXT NOT NULL UNIQUE,
  project_id TEXT NOT NULL, profile_id TEXT NOT NULL, assignment_id TEXT NOT NULL,
  generation INTEGER NOT NULL, revision INTEGER NOT NULL, handle TEXT NOT NULL,
  operation TEXT NOT NULL, origin TEXT NOT NULL, restored_from TEXT,
  package_id TEXT NOT NULL, package_digest TEXT NOT NULL, source_digest TEXT NOT NULL,
  intent_digest TEXT NOT NULL, review_digest TEXT NOT NULL, component_digests TEXT NOT NULL,
  incoming TEXT NOT NULL, applied TEXT NOT NULL, recorded_at INTEGER NOT NULL,
  UNIQUE(owner_key,request_id), UNIQUE(owner_key,profile_id,revision)
);
CREATE INDEX profile_package_lookup ON profile_import_revisions(owner_key,project_id,package_id,package_digest);`;

const revisionRow = z
  .object({
    receipt_id: z.string(),
    profile_id: z.string(),
    project_id: z.string(),
    assignment_id: z.string(),
    generation: z.number(),
    revision: z.number(),
    handle: z.string(),
    package_digest: z.string(),
    intent_digest: z.string(),
    review_digest: z.string(),
    incoming: z.string(),
    applied: z.string(),
  })
  .optional();

type Row = NonNullable<z.infer<typeof revisionRow>>;

function receipt(row: Row): ProfileReceipt {
  return {
    kind: "profile",
    receiptId: row.receipt_id,
    profileId: row.profile_id,
    assignmentId: row.assignment_id,
    projectId: row.project_id,
    generation: row.generation,
    revision: row.revision,
    handle: row.handle,
    packageDigest: row.package_digest,
    disabled: true,
  };
}

export function authorizeProfile(context: Context) {
  const current = verifiedBotOwner(context, true);

  if (
    !context.experimental_callerUser?.userId ||
    !current.sessionId ||
    !Number.isFinite(current.expiresAt)
  )
    throw new Error("Open a verified owner app to manage bot profiles.");

  return current.sessionId;
}

const digest = (value: unknown) =>
  createHash("sha256").update(canonical(value)).digest("hex");

const changed =
  "Review the profile again. The source, destination or access changed.";

function selected(
  scope: Scope,
  projectId: string,
  target: Pick<ProfileReceipt, "profileId" | "assignmentId" | "generation">,
) {
  const profile = scope.profiles.find((p) => p.profileId === target.profileId);

  if (
    !profile?.assignments.some(
      (a) =>
        a.projectId === projectId &&
        a.assignmentId === target.assignmentId &&
        a.generation === target.generation,
    )
  )
    throw new Error(changed);

  return profile;
}

function identity({
  profileId,
  name,
  handle,
  revision,
  assignments,
}: Profile): ProfileIdentity {
  return { profileId, name, handle, revision, assignments };
}

function portable(profile: Profile, last?: Row): ProfileManifest {
  const saved = last && profileManifest.parse(JSON.parse(last.applied));
  const { name, handle } = profile;

  const role =
    saved?.profile.role.trim() === profile.role
      ? saved.profile.role
      : profile.role;

  const skills = saved?.profile.skills ?? [];

  return {
    kind: "omnyo-profile",
    schemaVersion: 1,
    packageId:
      saved?.packageId ?? "profile-" + digest({ name, handle, role, skills }),
    revision:
      saved &&
      saved.profile.name === name &&
      saved.profile.handle === handle &&
      saved.profile.role === role
        ? saved.revision
        : profile.revision,
    profile: {
      name,
      handle,
      role,
      skills,
      capabilities: saved?.profile.capabilities ?? [],
      schedules: saved?.profile.schedules ?? [],
    },
    ...(saved?.workflow && { workflow: saved.workflow }),
  };
}

function merge(
  proposal: ProfileProposal,
  incoming: ProfileManifest,
  local?: ProfileManifest,
  base?: ProfileManifest,
) {
  const changes: ProfilePreview["changes"] = [];

  const roleOnly =
    proposal.source.kind === "markdown" || proposal.source.kind === "orca";

  const profile = { ...incoming.profile };
  const proposed = { ...incoming, profile };

  if (proposal.target.kind !== "update") {
    profile.name = proposal.target.name;
    profile.handle = proposal.target.handle;
  } else if (local) {
    const value = (
      m: ProfileManifest | undefined,
      key: (typeof profileFields)[number],
    ) => (key === "workflow" ? m?.workflow : m?.profile[key]);

    const display = (v: unknown) =>
      v === undefined ? null : typeof v === "string" ? v : canonical(v);

    for (const field of profileFields) {
      const prior = display(value(base, field));
      const here = display(value(local, field));
      const next = display(value(incoming, field));

      const preserve =
        (roleOnly && field !== "role") ||
        ((field === "name" || field === "handle") && next === null);

      const conflict =
        !preserve &&
        here !== next &&
        (field === "handle" ||
          !base ||
          (here !== prior &&
            (next !== prior || proposal.source.kind === "rollback")));

      const choice = conflict
        ? (proposal.choices[field] ?? null)
        : preserve || (here !== next && next === prior)
          ? "local"
          : "incoming";

      if (choice !== "incoming") {
        const current = value(local, field);
        const object = field === "workflow" ? proposed : profile;

        if (current === undefined) Reflect.deleteProperty(object, field);
        else Object.assign(object, { [field]: current });
      }

      if (here !== next || field === "role")
        changes.push({
          field,
          base: prior,
          local: here,
          incoming: next,
          conflict,
          selected: choice,
        });
    }
  }

  if (
    Object.keys(proposal.choices).some(
      (key) => !changes.some((c) => c.field === key && c.conflict),
    )
  )
    throw new Error(changed);

  return { changes, proposed };
}

type Handlers = ExperimentalPluginRpcHandlersWithContext<
  typeof profileRpcContract
>;

export type ProfileWorkspaceProvider = (
  context: Context,
) => Promise<ProfileWorkspace>;

export function createProfileImports(
  db: Db,
  provider: ProfileWorkspaceProvider,
) {
  async function current(context: Context, projectId: string) {
    const session = authorizeProfile(context);

    const workspace = await provider(context);

    if (session !== authorizeProfile(context)) throw new Error(changed);

    return { workspace, scope: scopeFor(workspace, context, projectId) };
  }

  const reviews = new Map<
    string,
    { session: string; digest: string; expires: number }
  >();

  const row = (where: string, ...params: string[]) =>
    revisionRow.parse(
      db
        .prepare(
          "SELECT * FROM profile_import_revisions WHERE " +
            where +
            " ORDER BY seq DESC LIMIT 1",
        )
        .get(...params),
    );

  const latest = (scope: Scope, p: Profile) =>
    row("owner_key=? AND profile_id=?", scope.ownerKey, p.profileId);

  const scopeFor = (
    workspace: ProfileWorkspace,
    context: Context,
    projectId: string,
  ) => {
    authorizeProfile(context);

    const view = workspace.read(db, context, projectId);
    const live = context.experimental_humanActionContext;

    if (
      !live ||
      !("ownerKey" in live) ||
      !view.workspaceId ||
      live.ownerKey !== view.workspaceId
    )
      throw new Error(changed);

    return {
      ...view,
      ownerKey: digest([
        view.workspaceId,
        context.experimental_callerUser?.userId,
      ]),
    };
  };

  const options: Handlers["workflow_profile_options"] = async (
    { projectId },
    context,
  ) => {
    const { scope } = await current(context, projectId);

    return scope.profiles
      .filter((profile) =>
        profile.assignments.some((a) => a.projectId === projectId),
      )
      .map((profile) => ({
        ...identity(profile),
        history: z
          .array(z.object({ receiptId: z.string(), revision: z.number() }))
          .parse(
            db
              .prepare(
                "SELECT receipt_id AS receiptId,revision FROM profile_import_revisions WHERE owner_key=? AND profile_id=? ORDER BY seq DESC",
              )
              .all(scope.ownerKey, profile.profileId),
          ),
      }));
  };

  const exportProfile: Handlers["workflow_profile_export"] = async (
    input,
    context,
  ) => {
    const { scope } = await current(context, input.projectId);
    const profile = selected(scope, input.projectId, input);

    const { text, packageDigest } = await inspectProfileSource({
      kind: "package",
      text: canonical(portable(profile, latest(scope, profile))),
    });

    if (
      digest((await current(context, input.projectId)).scope) !== digest(scope)
    )
      throw new Error(changed);

    return { text, packageDigest };
  };

  async function prepare(
    input: ProfileProposal,
    scope: Scope,
    workspace: ProfileWorkspace,
  ) {
    const { source, target, projectId } = input;

    const current =
      target.kind === "update" ? selected(scope, projectId, target) : undefined;

    const last = current && latest(scope, current);

    const restore =
      source.kind === "rollback" && current
        ? row(
            "owner_key=? AND profile_id=? AND receipt_id=?",
            scope.ownerKey,
            current.profileId,
            source.receiptId,
          )
        : undefined;

    if (
      source.kind === "rollback" &&
      (!restore || restore.receipt_id === last?.receipt_id)
    )
      throw new Error(changed);

    const checked = await inspectProfileSource(
      source.kind === "rollback"
        ? { kind: "package", text: restore?.applied ?? "" }
        : source,
    );

    const { manifest, packageDigest } = checked;

    const previous =
      current &&
      last &&
      source.kind !== "rollback" &&
      last.package_digest === packageDigest &&
      last.project_id === projectId &&
      last.revision === current.revision
        ? last
        : target.kind === "new"
          ? row(
              "owner_key=? AND project_id=? AND package_id=? AND package_digest=? AND operation='new'",
              scope.ownerKey,
              projectId,
              manifest.packageId,
              packageDigest,
            )
          : undefined;

    if (previous) selected(scope, projectId, receipt(previous));
    const local = current && portable(current, last);
    const base = last && profileManifest.parse(JSON.parse(last.incoming));
    const { changes, proposed } = merge(input, manifest, local, base);

    const applied = await inspectProfileSource({
      kind: "package",
      text: canonical(proposed),
    });

    const collision = scope.profiles.find(
      (p) =>
        p.handle === proposed.profile.handle &&
        p.profileId !== current?.profileId,
    );

    if (collision) checkProfileData({ kind: "markdown", text: collision.role });

    if (local) checkProfileData({ kind: "package", text: canonical(local) });

    for (const candidate of [manifest, proposed]) {
      for (const { trigger } of candidate.profile.schedules)
        if (trigger.kind === "schedule") validateScheduleDefinition(trigger);
      const trigger = candidate.workflow?.trigger;

      if (trigger?.kind === "schedule") validateScheduleDefinition(trigger);
    }

    const requirements = new Set([
      ...proposed.profile.capabilities,
      ...applied.workflowCapabilities,
    ]);

    const installed = await Promise.all(
      proposed.profile.skills.map(workspace.installed),
    );

    const preview = {
      source: source.kind,
      projectName: scope.projectName,
      manifest,
      packageDigest,
      proposed,
      changes,
      current: current ? identity(current) : null,
      collision: collision
        ? { ...identity(collision), role: collision.role }
        : null,
      previous: previous ? receipt(previous) : null,
      workflowCapabilities: applied.workflowCapabilities,
      unavailable: [...requirements].filter(
        (id) => !scope.supportedCapabilities.includes(id),
      ),
      missingSkills: proposed.profile.skills
        .filter((_, index) => !installed[index])
        .map((skill) => skill.id),
    };

    const intent = digest(input);

    return {
      preview,
      checked,
      applied,
      intent,
      hash: digest({
        intent,
        preview,
        owner: scope.ownerKey,
        last: last?.receipt_id ?? null,
      }),
    };
  }

  const review: Handlers["workflow_profile_review"] = async (
    input,
    context,
  ) => {
    const { scope, workspace } = await current(context, input.projectId);
    const { preview, hash } = await prepare(input, scope, workspace);
    const session = authorizeProfile(context);

    if (
      digest((await current(context, input.projectId)).scope) !== digest(scope)
    )
      throw new Error(changed);
    const now = Date.now();

    for (const [key, pending] of reviews)
      if (pending.expires <= now) reviews.delete(key);

    if (reviews.size >= 256)
      throw new Error(
        "Too many pending reviews. Wait for an earlier review to expire.",
      );
    const reviewId = randomUUID();
    reviews.set(reviewId, { session, digest: hash, expires: now + 600000 });

    return { ...preview, reviewId, digest: hash };
  };

  async function install(
    request: ProfileInstall,
    context: Context,
  ): Promise<ProfileReceipt> {
    const { kind: _, reviewId, digest: expected, ...input } = request;
    const { projectId, target, requestId } = input;
    const { scope, workspace: reviewed } = await current(context, projectId);

    function replay(live: Scope) {
      const recorded = row(
        "owner_key=? AND request_id=?",
        live.ownerKey,
        requestId,
      );

      if (!recorded) return;

      if (
        recorded.intent_digest !== digest(input) ||
        recorded.review_digest !== expected
      )
        throw new Error(changed);
      const result = receipt(recorded);
      selected(live, projectId, result);

      return result;
    }

    const existing = replay(scope);

    if (existing) return existing;
    const pending = reviews.get(reviewId);

    if (
      !pending ||
      pending.digest !== expected ||
      pending.session !== authorizeProfile(context)
    )
      throw new Error(changed);

    const { preview, hash, checked, applied, intent } = await prepare(
      input,
      scope,
      reviewed,
    );

    const { workspace } = await current(context, projectId);

    const result = db
      .transaction(() => {
        const live = scopeFor(workspace, context, projectId);
        const duplicate = replay(live);

        if (duplicate) return { receipt: duplicate, created: false };

        if (
          pending.session !== authorizeProfile(context) ||
          pending.expires <= Date.now() ||
          expected !== hash ||
          digest(live) !== digest(scope)
        )
          throw new Error(changed);

        if (preview.previous)
          return { receipt: preview.previous, created: false };

        if (preview.changes.some((c) => !c.selected) || preview.collision)
          throw new Error("Resolve each conflict before saving.");
        const { profile } = applied.manifest;
        const { name, handle } = profile;

        if (!name || !handle)
          throw new Error("Choose a profile name and handle.");

        const saved = workspace.saveDisabled(db, context, {
          projectId,
          target,
          profile: { ...profile, name, handle },
        });

        if (target.kind === "update") {
          if (
            saved.profileId !== target.profileId ||
            saved.assignmentId !== target.assignmentId ||
            saved.generation !== target.generation ||
            saved.revision <= (preview.current?.revision ?? 0)
          )
            throw new Error(changed);
        } else if (
          scope.profiles.some(
            (p) =>
              p.profileId === saved.profileId ||
              p.assignments.some((a) => a.assignmentId === saved.assignmentId),
          )
        )
          throw new Error(changed);
        const receiptId = randomUUID();
        db.prepare(`INSERT INTO profile_import_revisions
        (owner_key,request_id,receipt_id,project_id,profile_id,assignment_id,generation,revision,handle,
        operation,origin,restored_from,package_id,package_digest,source_digest,intent_digest,
        review_digest,component_digests,incoming,applied,recorded_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
          scope.ownerKey,
          requestId,
          receiptId,
          projectId,
          saved.profileId,
          saved.assignmentId,
          saved.generation,
          saved.revision,
          handle,
          target.kind,
          input.source.kind,
          input.source.kind === "rollback" ? input.source.receiptId : null,
          checked.manifest.packageId,
          checked.packageDigest,
          checked.sourceDigest,
          intent,
          hash,
          canonical(applied.components),
          checked.text,
          applied.text,
          Date.now(),
        );

        if (
          authorizeProfile(context) !== pending.session ||
          scopeFor(workspace, context, projectId).ownerKey !== scope.ownerKey
        )
          throw new Error(changed);

        return {
          created: true,
          receipt: {
            kind: "profile" as const,
            receiptId,
            ...saved,
            projectId,
            handle,
            packageDigest: checked.packageDigest,
            disabled: true as const,
          },
        };
      })
      .immediate();

    reviews.delete(reviewId);

    if (result.created) workspace.changed();

    return result.receipt;
  }

  const status: Handlers["workflow_profile_status"] = async (
    input,
    context,
  ) => {
    const { scope } = await current(context, input.projectId);

    const record = row(
      "owner_key=? AND request_id=?",
      scope.ownerKey,
      input.requestId,
    );

    if (!record) return null;

    if (record.review_digest !== input.digest) throw new Error(changed);
    const result = receipt(record);
    selected(scope, input.projectId, result);

    return result;
  };

  return { options, review, install, exportProfile, status };
}
