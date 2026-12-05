import {
  defineRoute,
  getRoute,
  jsonRequest,
  jsonResponse,
  postRoute,
} from "@omnyo/host-daemon-contract/hono-typed-routes";
import {
  createTeamInviteRequestSchema,
  revokeTeamInviteRequestSchema,
  revokeTeamMemberRequestSchema,
  retryTeamMemberRemovalRequestSchema,
  updateTeamMemberRoleRequestSchema,
  updateTeamMeRequestSchema,
  updateWorkspaceNameRequestSchema,
  type CreateTeamInviteResponse,
  type CreateTeamMobileCodeResponse,
  type TeamMeResponse,
  type TeamMembersResponse,
  type TeamMemberRemovalResponse,
  type TeamWorkspaceResponse,
} from "../api/team.js";

export const teamRoutes = {
  me: getRoute("/team/me", jsonResponse<TeamMeResponse>()),
  updateMe: defineRoute({
    path: "/team/me",
    method: "put",
    request: jsonRequest(updateTeamMeRequestSchema),
    response: jsonResponse<TeamMeResponse>(),
  }),
  members: getRoute("/team/members", jsonResponse<TeamMembersResponse>()),
  createInvite: postRoute(
    "/team/invites",
    jsonRequest(createTeamInviteRequestSchema),
    jsonResponse<CreateTeamInviteResponse>(),
  ),
  revokeInvite: postRoute(
    "/team/invites/revoke",
    jsonRequest(revokeTeamInviteRequestSchema),
    jsonResponse<{ ok: true }>(),
  ),
  updateMemberRole: postRoute(
    "/team/members/role",
    jsonRequest(updateTeamMemberRoleRequestSchema),
    jsonResponse<{ ok: true }>(),
  ),
  revokeMember: postRoute(
    "/team/members/revoke",
    jsonRequest(revokeTeamMemberRequestSchema),
    jsonResponse<TeamMemberRemovalResponse>(),
  ),
  retryRemoval: postRoute(
    "/team/members/revoke",
    jsonRequest(retryTeamMemberRemovalRequestSchema),
    jsonResponse<TeamMemberRemovalResponse>(),
  ),
  updateWorkspace: defineRoute({
    path: "/team/workspace",
    method: "put",
    request: jsonRequest(updateWorkspaceNameRequestSchema),
    response: jsonResponse<TeamWorkspaceResponse>(),
  }),
  createMobileCode: postRoute(
    "/team/mobile-code",
    jsonResponse<CreateTeamMobileCodeResponse>(),
  ),
};
