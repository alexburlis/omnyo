import { getHost, upsertHost } from "@omnyo/db";
import { isLoopbackAddress } from "@omnyo/config/loopback";
import {
  hostDaemonEnrollKeyRequestSchema,
  hostDaemonEnrollRequestSchema,
  typedRoutes,
  type HostDaemonInternalSchema,
} from "@omnyo/host-daemon-contract";
import type { Hono } from "hono";
import type { AppDeps } from "../types.js";
import { ApiError } from "../errors.js";
import {
  getGateAuthKind,
  getGateMachineId,
  getRequestPrincipal,
  getTrustedRemoteAddress,
  LOCAL_OWNER_USER_ID,
  requireOwnerRole,
  type GateAuthHeaderReader,
} from "../request-context.js";
import { issueHostEnrollKey } from "../services/hosts/host-enrollment.js";
import { requireBearerToken } from "./auth.js";

function assertLoopbackRequest(remoteAddress: string | undefined): void {
  if (remoteAddress && isLoopbackAddress(remoteAddress)) {
    return;
  }

  throw new ApiError(
    400,
    "unsupported_host",
    "This enrollment route is available only from the server machine",
  );
}

export function resolveReportedConnectMachineId(
  context: GateAuthHeaderReader,
): string | undefined {
  if (getGateAuthKind(context) !== "machine") return undefined;
  const gateMachineId = getGateMachineId(context);

  if (gateMachineId === null) {
    throw new ApiError(
      403,
      "connect_machine_id_mismatch",
      "Connect machine identity does not match the authenticated credential",
    );
  }

  return gateMachineId;
}

export function registerInternalHostRoutes(app: Hono, deps: AppDeps): void {
  const { post } = typedRoutes<HostDaemonInternalSchema>(app, {
    onValidationError: (message) =>
      new ApiError(400, "invalid_request", message),
  });

  post(
    "/hosts/enroll-key",
    hostDaemonEnrollKeyRequestSchema,
    async (context, payload) => {
      const gateAuthKind = getGateAuthKind(context);

      if (gateAuthKind === "machine") {
        throw new ApiError(
          403,
          "machine_host_management_forbidden",
          "Machine credentials cannot mint host enrollment keys",
        );
      }

      if (gateAuthKind !== null) {
        throw new ApiError(
          403,
          "loopback_only",
          "This enrollment route is available only from the server machine",
        );
      }

      assertLoopbackRequest(getTrustedRemoteAddress(context));
      requireOwnerRole(context, "mint host enrollment keys");

      const issued = await issueHostEnrollKey(deps, {
        enrollSource: "loopback",
        ownerUserId: LOCAL_OWNER_USER_ID,
        ...(payload.hostId ? { hostId: payload.hostId } : {}),
      });

      return context.json(
        {
          enrollKey: issued.enrollKey.key,
          expiresAt: issued.enrollKey.expiresAt,
          hostId: issued.hostId,
        },
        201,
      );
    },
  );

  post(
    "/hosts/enroll",
    hostDaemonEnrollRequestSchema,
    async (context, payload) => {
      const connectMachineId = resolveReportedConnectMachineId(context);
      const token = requireBearerToken(context.req.header("authorization"));

      const enrollment = await deps.machineAuth.enrollHost({
        hostId: payload.hostId,
        token,
      });

      if (!enrollment) {
        throw new ApiError(401, "unauthorized", "Unauthorized");
      }

      const expectedOwnerUserId =
        enrollment.metadata.ownerUserId ?? LOCAL_OWNER_USER_ID;

      if (
        getGateAuthKind(context) !== null &&
        getRequestPrincipal(context).userId !== expectedOwnerUserId
      ) {
        throw new ApiError(
          403,
          "host_ownership_mismatch",
          "Host enrollment owner does not match the authenticated user",
        );
      }

      const existingHost = getHost(deps.db, enrollment.metadata.hostId);

      if (
        existingHost !== null &&
        existingHost.ownerUserId !== expectedOwnerUserId
      ) {
        throw new ApiError(
          403,
          "host_ownership_mismatch",
          "Host belongs to a different user",
        );
      }

      upsertHost(deps.db, deps.hub, {
        ...(connectMachineId !== undefined ? { connectMachineId } : {}),
        id: enrollment.metadata.hostId,
        name: payload.hostName,
        ownerUserId: expectedOwnerUserId,
      });

      return context.json(
        {
          hostId: enrollment.metadata.hostId,
          hostKey: enrollment.hostKey,
        },
        201,
      );
    },
  );
}
