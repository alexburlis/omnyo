import { useEffect, useState } from "react";
import { experimental_useAppNavigate } from "@omnyo/plugin-sdk/app";
import { Button } from "@omnyo/shared-ui/button";
import { Notice } from "@omnyo/shared-ui/notice";
import { z } from "zod";

const teamMeSummarySchema = z.object({
  hasTeam: z.boolean().optional(),
});

const gitHubAppSummarySchema = z.object({
  connected: z.boolean(),
});

export function isGitHubAppConfigurationError(ghError: string | null): boolean {
  return (
    ghError === "Connect the workspace GitHub App" ||
    ghError === "Personal GitHub access is not authorized"
  );
}

export function useWorkspaceGitHubAppDisconnected(
  status: { ghOk: boolean; ghError: string | null } | null,
): boolean {
  const [teamAppDisconnected, setTeamAppDisconnected] = useState(false);

  const serverReportsDisconnected =
    status !== null && !status.ghOk && isGitHubAppConfigurationError(status.ghError);

  useEffect(() => {
    if (serverReportsDisconnected) return;
    const controller = new AbortController();

    void (async () => {
      try {
        const teamRes = await fetch("/api/v1/team/me", {
          credentials: "same-origin",
          signal: controller.signal,
        });

        if (!teamRes.ok) {
          if (!controller.signal.aborted) setTeamAppDisconnected(false);

          return;
        }

        const teamParsed = teamMeSummarySchema.safeParse(await teamRes.json());

        if (!teamParsed.success || teamParsed.data.hasTeam !== true) {
          if (!controller.signal.aborted) setTeamAppDisconnected(false);

          return;
        }

        const appRes = await fetch("/api/v1/github-app/status", {
          credentials: "same-origin",
          signal: controller.signal,
        });

        if (!appRes.ok) {
          if (!controller.signal.aborted) setTeamAppDisconnected(false);

          return;
        }

        const appParsed = gitHubAppSummarySchema.safeParse(await appRes.json());

        if (!controller.signal.aborted) {
          setTeamAppDisconnected(appParsed.success && appParsed.data.connected === false);
        }
      } catch {
        if (!controller.signal.aborted) setTeamAppDisconnected(false);
      }
    })();

    return () => controller.abort();
  }, [serverReportsDisconnected, status?.ghOk, status?.ghError]);

  return serverReportsDisconnected || teamAppDisconnected;
}

export function GitHubAppDisconnectedBanner() {
  const navigate = experimental_useAppNavigate();

  return (
    <Notice
      tone="warning"
      aria-label="Workspace GitHub App status"
      actions={
        <Button asChild variant="soft" size="xs">
          <a
            href="/settings/team"
            onClick={(event) => {
              if (navigate.experimental_navigateToPath) {
                event.preventDefault();
                navigate.experimental_navigateToPath("/settings/team");
              }
            }}
          >
            Team settings
          </a>
        </Button>
      }
    >
      Workspace GitHub App is not connected. Connect it in Team settings to sync repositories.
    </Notice>
  );
}
