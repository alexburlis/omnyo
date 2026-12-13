import type { BotSourceDirectory } from "@omnyo/plugin-sdk";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type { Db } from "./data.js";
import { eligibleRoute } from "./bot-connector-access.js";
import { sourceEvent, type SourceEvent } from "./bot-connector-contract.js";
import {
  createConnectorIntake,
  digest,
  type ConnectorIntake,
} from "./bot-connector-intake.js";

export type GitHubMentions = NonNullable<
  NonNullable<BotSourceDirectory["githubWatch"]>["mentions"]
>;

type VerifiedMention = Parameters<GitHubMentions["receive"]>[0];

type Binding = VerifiedMention["binding"];

export interface GitHubIntakeOwners {
  access: ConnectorIntake;

  active(): {
    artifact: string;
    version: string;
    registrationId: string;
    bindings: readonly Binding[];
  } | null;

  readPrivate(
    requestId: string,
    receipt: string,
    verify: () => void,
  ): Promise<string>;
}

const unavailable = () => new Error("GitHub mention intake unavailable.");

export function createGitHubMentionReceiver(
  db: Db,
  owners: GitHubIntakeOwners,
  now = Date.now,
) {
  const registration = owners.active()?.registrationId;

  const live = () => {
    const owner = owners.active();

    return owner && registration && owner.registrationId === registration
      ? owner
      : null;
  };

  const access = owners.access;
  const intake = createConnectorIntake(db, access, () => Boolean(live()), now);

  function verify(event: SourceEvent, binding: Binding) {
    const owner = live();
    const installation = access.verifiedInstallation(event);

    if (
      !owner ||
      owner.bindings.filter((other) => isDeepStrictEqual(binding, other))
        .length !== 1 ||
      installation?.routes.length !== 1
    )
      throw unavailable();
    const route = installation.routes[0]!;
    const current = eligibleRoute(access, event, now(), route);

    const account =
      binding.identity.mode === "app"
        ? "app:" + binding.identity.appId
        : "personal:" + binding.identity.viewerId;

    if (
      !current ||
      current.execution !== "read-only" ||
      !isDeepStrictEqual(current.route, route) ||
      route.workspaceId !== binding.workspaceId ||
      route.profileId !== binding.profileId ||
      route.projectId !== binding.projectId ||
      route.audience !== binding.audience ||
      route.assignmentId !== binding.assignmentId ||
      route.generation !== binding.generation ||
      route.principalId !== binding.principal ||
      route.accountId !== account ||
      route.actorId !== event.actorId ||
      String(route.roleRevision) !== binding.roleRevision ||
      route.bindingRevision !== binding.bindingRevision ||
      route.connectionRevision !== binding.accountRevision ||
      route.intake.resourceId.toLowerCase() !==
        "github:" +
          binding.repositoryId +
          ":" +
          binding.repository.toLowerCase() +
          "#" +
          binding.number ||
      route.intake.artifact !== owner.artifact ||
      route.intake.version !== owner.version
    )
      throw unavailable();

    return route;
  }

  return async function receive(input: VerifiedMention) {
    const { binding, source, conversation, eventId } = input;

    if (
      !binding.authorIds.includes(source.authorId) ||
      digest(source) !== input.digest ||
      eventId !==
        digest([conversation, source.kind, source.sourceId, source.revision])
    )
      throw unavailable();
    const identity = binding.identity;

    const event = sourceEvent.parse({
      connector: "github",
      installationId:
        identity.mode === "app"
          ? "app:" + identity.appId + ":" + identity.installationId
          : "personal:" + identity.viewerId,
      workspaceId: String(binding.repositoryId),
      connectionId: binding.connectionId,
      eventId,
      objectId: source.sourceId,
      kind: "mention",
      revision: source.revision,
      actorId: source.authorId,
      conversation,
      reference: binding.objectId,
      digest: input.digest,
      expiresAt: Number.MAX_SAFE_INTEGER,
    });

    const { request, receipt, route } = db
      .transaction(() => {
        const route = verify(event, binding);
        event.expiresAt = route.intake.expiresAt ?? Number.MAX_SAFE_INTEGER;
        const receipt = intake.stage(event);

        const records = db
          .prepare<[string], { request: string }>(
            "SELECT request FROM bot_connector_requests WHERE receipt=?",
          )
          .all(receipt);

        if (records.length !== 1) throw unavailable();
        const { request } = records[0]!;
        const saved = intake.request(request);

        if (
          !isDeepStrictEqual(saved.route, route) ||
          !isDeepStrictEqual(saved.source, event) ||
          intake.dispatch(request) !== "admitted"
        )
          throw unavailable();

        return { request, receipt, route: saved.route };
      })
      .immediate();

    function current() {
      if (
        !isDeepStrictEqual(verify(event, binding), route) ||
        intake.request(request).phase !== "admitted"
      )
        throw unavailable();
    }

    const result = await owners.readPrivate(request, receipt, current);
    current();

    return { privateResponse: z.string().min(1).max(65536).parse(result) };
  };
}
