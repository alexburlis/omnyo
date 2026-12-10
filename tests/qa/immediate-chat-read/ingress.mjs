export function fixtureIngressStatus({
  method,
  path,
  clientIp,
  allowedIps,
  threadId,
  threadIds,
  projectId,
  projectIds,
  thumbnailPath,
  hostIds = [],
  environmentIds = [],
  search,
}) {
  const peer = clientIp?.replace(/^::ffff:/, "");
  const ownedThreads = threadIds ?? [threadId];
  const ownedProjects = projectIds ?? [projectId];

  if (!allowedIps.includes(peer)) return 403;

  if (method === "POST" && path === "/qa/phone-result") return 200;

  if (
    method === "POST" &&
    [
      "/api/v1/plugins/chat-topics/rpc/tags.list",
      "/api/v1/plugins/chat-topics/rpc/inbox.preferences.get",
    ].includes(path)
  )
    return 200;

  if (!["GET", "HEAD"].includes(method)) return 405;

  if (
    /^\/(?:assets\/|fonts\/|icons\/)/.test(path) ||
    (/\.(?:ico|png|svg|woff2?|webmanifest)$/.test(path) &&
      !path.startsWith("/api/"))
  )
    return 200;

  if (
    path === "/ws" ||
    path === "/qa/phone-script.js" ||
    path === "/" ||
    path.startsWith("/settings") ||
    ownedProjects.some((id) =>
      ownedThreads.some(
        (thread) => path === `/projects/${id}/threads/${thread}`,
      ),
    )
  )
    return 200;

  const fixed = new Set([
    "/api/v1/boot",
    "/api/v1/submissions/contract",
    "/api/v1/system/usage",
    "/api/v1/inbox",
    "/api/v1/system/environment-providers",
    "/api/v1/system/providers/catalog",
    "/api/v1/system/machine-providers",
    "/api/v1/system/execution-options",
    "/api/v1/plugins/contributions",
    "/api/v1/team/me",
    "/api/v1/server/runtime",
    "/api/v1/system/config",
    "/api/v1/system/version",
    "/api/v1/system/providers",
    "/api/v1/system/app-update",
    "/api/v1/preferences/ui",
    "/api/v1/server/move",
    "/api/v1/hosts",
    "/api/v1/sidebar-bootstrap",
    "/api/v1/plugins",
    "/api/v1/plugins/chat-topics/settings",
    "/api/v1/plugins/install-jobs",
    "/api/v1/plugins/update-jobs",
    "/api/v1/plugins/safe-mode",
    "/api/v1/thread-attention",
    "/api/v1/threads",
    "/api/v1/ws",
    "/api/v1/events",
    "/api/v1/realtime",
  ]);

  if (
    fixed.has(path) ||
    ownedProjects.some((id) => path === `/api/v1/projects/${id}`)
  )
    return 200;

  if (hostIds.some((id) => path === `/api/v1/hosts/${id}/provider-clis/status`))
    return 200;

  if (
    environmentIds.some(
      (id) =>
        path === `/api/v1/environments/${id}` ||
        path === `/api/v1/environments/${id}/status` ||
        path === `/api/v1/environments/${id}/pull-request`,
    )
  )
    return 200;

  if (
    path === `/api/v1/projects/${projectId}/attachments/content` &&
    search.get("path") === thumbnailPath
  )
    return 200;

  if (path.startsWith("/api/v1/plugin-app-assets/")) return 200;

  if (
    ownedThreads.some(
      (id) =>
        path === `/api/v1/threads/${id}` ||
        path.startsWith(`/api/v1/threads/${id}/`),
    ) &&
    !/\/(?:host-files|files|terminals|command|send|stop|execute)(?:\/|$)/.test(
      path,
    )
  )
    return 200;

  return 403;
}
