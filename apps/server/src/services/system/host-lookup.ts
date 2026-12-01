import { listHosts, LOCAL_OWNER_USER_ID } from "@omnyo/db";
import type { SystemProvidersQuery } from "@omnyo/server-contract";
import { ApiError } from "../../errors.js";
import type { WorkSessionDeps } from "../../types.js";
import { requireEnvironment } from "../lib/entity-lookup.js";
import {
  assertUsableHostId,
  requireConnectedPrimaryHostId,
} from "../hosts/primary-host.js";

type SystemHostLookupQuery = Pick<
  SystemProvidersQuery,
  "environmentId" | "hostId"
>;

export function resolveSystemLookupHostId(
  deps: WorkSessionDeps,
  query: SystemHostLookupQuery,
  ownerUserId?: string,
): string {
  if (query.environmentId) {
    const environment = requireEnvironment(
      deps.db,
      query.environmentId,
      ownerUserId,
    );

    assertUsableHostId(deps, { hostId: environment.hostId, ownerUserId });

    return environment.hostId;
  }

  if (query.hostId) {
    assertUsableHostId(deps, { hostId: query.hostId, ownerUserId });

    return query.hostId;
  }

  if (ownerUserId !== undefined && ownerUserId !== LOCAL_OWNER_USER_ID) {
    const connectedMemberHost = listHosts(deps.db).find(
      (host) =>
        host.ownerUserId === ownerUserId &&
        host.destroyedAt === null &&
        host.type === "persistent" &&
        host.executionEnabled === 1 &&
        deps.hub.getDaemonSessionIdForHost(host.id) !== null,
    );

    if (!connectedMemberHost) {
      throw new ApiError(
        502,
        "host_unavailable",
        "No connected computer available",
      );
    }

    return connectedMemberHost.id;
  }

  return requireConnectedPrimaryHostId(deps);
}
