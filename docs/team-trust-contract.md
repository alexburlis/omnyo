# Team trust contract

The server authenticates a caller before applying workspace capabilities or checking a resource. A user can administer a workspace without owning its content.

| Action                                                        | Owner | Admin | Member       |
| ------------------------------------------------------------- | ----- | ----- | ------------ |
| Change a member's role                                        | Yes   | No    | No           |
| Remove an admin                                               | Yes   | No    | No           |
| Invite or remove members                                      | Yes   | Yes   | No           |
| Configure providers and AI services                           | Yes   | Yes   | No           |
| Manage machine lifecycle across the workspace                 | Yes   | Yes   | Own machines |
| Rename the workspace or convert its server to direct access   | Yes   | No    | No           |
| Open someone else's private thread or board by virtue of role | No    | No    | No           |

The relay owns team membership. It forwards the authenticated user ID and role to the server through a proof-verified tunnel. Only the workspace owner maps to `local-owner`. Admins and members keep their relay user IDs. Team traffic requires tunnel protocol 3. An update to a role or membership takes effect on subsequent requests. The server disconnects the affected user's client sockets when processing a role change or removal.

## Resource sharing

Owners of individual resources can access their own content. A resource grant identifies one resource, one user or workspace, and one permission. The evaluator accepts `comment` for viewing or commenting and `edit` for viewing, commenting, or editing. The separate `use` permission authorizes use. A revoked grant stops authorizing access. User grants match the current membership generation, so rejoining does not restore an old grant. Workspace grants apply to current members.

Project sharing exposes project metadata. The server checks related resources independently, including the host and environment of a shared thread. Canvas checks each board’s visibility and sharing settings. Tasks are workspace-visible. Linked private threads and creator-only task actions retain their own access checks. Machine management grants no access to another user's files or commands.

## WebSockets and plugins

The notification hub requires a principal before registering a client. Owner-only notifications go to users with the owner role. Resource notifications check current access at delivery so revocation takes effect on connected clients.

Plugin handlers receive the host-resolved caller and caller surface. The surface identifies the app session, CLI, agent, or calling plugin. Plugins must check the user, the resource, and any surface restriction required by the operation. A caller-supplied app label carries no authority.

Team management actions and audited resource decisions record the actor, role, action, target, outcome, and timestamp in the append-only audit table. Request bodies and credentials do not belong in audit detail.
