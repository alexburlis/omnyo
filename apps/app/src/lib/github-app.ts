import { useContext } from "react";
import {
  QueryClientContext,
  useMutation,
  useQuery,
  type QueryClient,
} from "@tanstack/react-query";
import {
  gitHubAppStatusSchema,
  gitHubCustomAppSchema,
  type GitHubAppStatus,
  type GitHubCustomApp,
} from "@omnyo/server-contract/github-app";
import { z } from "zod";
import { appQueryClient } from "@/lib/app-query-client";
import { fetchWithAppSurface } from "@/lib/app-surface";

export const GITHUB_APP_STATUS_QUERY_KEY = ["github-app", "status"] as const;

const GITHUB_APP_INSTALL_RESPONSE_SCHEMA = z.object({
  url: z
    .string()
    .url()
    .refine((value) => {
      try {
        return new URL(value).protocol === "https:";
      } catch {
        return false;
      }
    }, "Expected HTTPS install URL"),
});

const GITHUB_APP_ERROR_COPY: Readonly<Record<string, string>> = {
  "connect-account-required":
    "Connect an Omnyo account first to install the workspace GitHub App.",
  "invalid-github-app-signing-key":
    "Invalid GitHub App private key (PEM). Check the key and try again.",
  "untrusted-relay-origin": "The relay origin isn't trusted by this server.",
  "github-app-relay-request-failed":
    "Couldn't reach the GitHub App relay. Check status or try again.",
  "github-repository-identity-changed":
    "Repository ownership on GitHub changed. Refresh status or reconnect.",
  "github-repository-denied":
    "The GitHub App doesn't have access to that repository.",
  "github-app-configuration-changed":
    "GitHub App configuration changed. Refresh status to inspect current access.",
  "github-app-disconnected": "The workspace GitHub App is disconnected.",
  github_app_unavailable: "GitHub App status couldn't be confirmed right now.",
  invalid_repositories: "Enter one or more repositories in owner/repo format.",
  invalid_github_app: "Check all self-hosted GitHub App fields and try again.",
  forbidden: "You don't have permission to manage the GitHub App.",
};

const AMBIGUOUS_STATUSES = new Set([408, 502, 503, 504]);

const DEFINITE_ERROR_CODES = new Set([
  "connect-account-required",
  "invalid-github-app-signing-key",
  "untrusted-relay-origin",
  "github-repository-identity-changed",
  "github-repository-denied",
  "github-app-disconnected",
  "invalid_repositories",
  "invalid_github_app",
  "forbidden",
]);

const MACHINE_CODE_PATTERN = /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/u;

export class GitHubAppRequestError extends Error {
  readonly status: number | null;
  readonly code: string | null;
  readonly ambiguous: boolean;

  constructor(
    message: string,
    options: { status: number | null; code: string | null; ambiguous: boolean },
  ) {
    super(message);
    this.name = "GitHubAppRequestError";
    this.status = options.status;
    this.code = options.code;
    this.ambiguous = options.ambiguous;
  }
}

export function isAmbiguousGitHubAppError(error: unknown): boolean {
  if (error instanceof GitHubAppRequestError) return error.ambiguous;

  if (error instanceof Error && error.name === "AbortError") return true;

  return error instanceof TypeError;
}

function stringField(body: object, key: string): string | null {
  const value: unknown = Reflect.get(body, key);

  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

async function parseRequestError(
  response: Response,
  fallback: string,
): Promise<GitHubAppRequestError> {
  let code: string | null = null;
  let detail: string | null = null;

  try {
    const body: unknown = await response.json();

    if (body !== null && typeof body === "object") {
      code = stringField(body, "code");
      detail = stringField(body, "error") ?? stringField(body, "message");
    }
  } catch {}

  const known =
    (code === null ? undefined : GITHUB_APP_ERROR_COPY[code]) ??
    (detail === null ? undefined : GITHUB_APP_ERROR_COPY[detail]);

  const message =
    known ??
    (detail !== null && !MACHINE_CODE_PATTERN.test(detail)
      ? detail
      : `${fallback}. Try again.`);

  const isDefinite =
    (code !== null && DEFINITE_ERROR_CODES.has(code)) ||
    (detail !== null && DEFINITE_ERROR_CODES.has(detail));

  return new GitHubAppRequestError(message, {
    status: response.status,
    code,
    ambiguous: AMBIGUOUS_STATUSES.has(response.status) && !isDefinite,
  });
}

async function requestGitHubApp(
  path: string,
  init: RequestInit | undefined,
  fallbackError: string,
): Promise<Response> {
  const headers = new Headers(init?.headers);

  if (init?.body !== undefined && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }

  let response: Response;

  try {
    response = await fetchWithAppSurface(path, {
      ...init,
      headers,
    });
  } catch (error) {
    if (
      error instanceof TypeError ||
      (error instanceof Error && error.name === "AbortError")
    ) {
      throw new GitHubAppRequestError(
        `${fallbackError}. Check your connection and try again.`,
        { status: null, code: null, ambiguous: true },
      );
    }

    throw error;
  }

  if (!response.ok) {
    throw await parseRequestError(response, fallbackError);
  }

  return response;
}

export async function fetchGitHubAppStatus(): Promise<GitHubAppStatus> {
  const response = await requestGitHubApp(
    "/api/v1/github-app/status",
    undefined,
    "Couldn't load GitHub App status",
  );

  return gitHubAppStatusSchema.parse(await response.json());
}

export async function requestGitHubAppInstallUrl(
  repositories: string[],
): Promise<{ url: string }> {
  const response = await requestGitHubApp(
    "/api/v1/github-app/install",
    {
      method: "POST",
      body: JSON.stringify({ repositories }),
    },
    "Couldn't start GitHub App installation",
  );

  return GITHUB_APP_INSTALL_RESPONSE_SCHEMA.parse(await response.json());
}

export async function reconcileGitHubAppStatus(): Promise<GitHubAppStatus> {
  const response = await requestGitHubApp(
    "/api/v1/github-app/reconcile",
    { method: "POST" },
    "Couldn't refresh GitHub App status",
  );

  return gitHubAppStatusSchema.parse(await response.json());
}

export async function saveCustomGitHubApp(
  config: GitHubCustomApp,
): Promise<void> {
  const parsed = gitHubCustomAppSchema.parse(config);

  await requestGitHubApp(
    "/api/v1/github-app/custom",
    {
      method: "PUT",
      body: JSON.stringify(parsed),
    },
    "Couldn't save custom GitHub App credentials",
  );
}

export async function deleteCustomGitHubApp(): Promise<void> {
  await requestGitHubApp(
    "/api/v1/github-app/custom",
    { method: "DELETE" },
    "Couldn't disconnect the custom GitHub App",
  );
}

function useOptionalQueryClient(): QueryClient {
  const contextClient = useContext(QueryClientContext);

  return contextClient ?? appQueryClient;
}

export function useGitHubAppStatus(options?: { enabled?: boolean }) {
  const client = useOptionalQueryClient();

  return useQuery(
    {
      queryKey: GITHUB_APP_STATUS_QUERY_KEY,
      queryFn: fetchGitHubAppStatus,
      enabled: options?.enabled ?? true,
      retry: false,
    },
    client,
  );
}

export function useInstallGitHubApp() {
  return useMutation({
    mutationFn: (repositories: string[]) =>
      requestGitHubAppInstallUrl(repositories),
  });
}

export function useReconcileGitHubApp() {
  const client = useOptionalQueryClient();

  return useMutation(
    {
      mutationFn: reconcileGitHubAppStatus,
      onSuccess: (status) => {
        client.setQueryData(GITHUB_APP_STATUS_QUERY_KEY, status);
      },
    },
    client,
  );
}

export function useSaveCustomGitHubApp(callbacks?: {
  onCheckingChange?: (checking: boolean) => void;
}) {
  const client = useOptionalQueryClient();

  return useMutation(
    {
      mutationFn: async (config: GitHubCustomApp) => {
        const previous = client.getQueryData<GitHubAppStatus>(
          GITHUB_APP_STATUS_QUERY_KEY,
        );

        const optimistic: GitHubAppStatus = {
          connected: true,
          mode: "custom",
          appSlug: config.appSlug,
          repositories: config.repositories,
          personalFallbackAllowed: previous?.personalFallbackAllowed ?? false,
        };

        client.setQueryData(GITHUB_APP_STATUS_QUERY_KEY, optimistic);

        try {
          await saveCustomGitHubApp(config);

          const refreshed = await reconcileGitHubAppStatus().catch(
            () => optimistic,
          );

          client.setQueryData(GITHUB_APP_STATUS_QUERY_KEY, refreshed);

          return refreshed;
        } catch (error) {
          if (isAmbiguousGitHubAppError(error)) {
            callbacks?.onCheckingChange?.(true);

            try {
              const reconciled = await reconcileGitHubAppStatus();
              client.setQueryData(GITHUB_APP_STATUS_QUERY_KEY, reconciled);

              if (
                reconciled.connected &&
                reconciled.mode === "custom" &&
                reconciled.appSlug === config.appSlug
              ) {
                return reconciled;
              }
            } catch {
            } finally {
              callbacks?.onCheckingChange?.(false);
            }
          }

          if (previous !== undefined) {
            client.setQueryData(GITHUB_APP_STATUS_QUERY_KEY, previous);
          } else {
            client.removeQueries({
              queryKey: GITHUB_APP_STATUS_QUERY_KEY,
              exact: true,
            });
          }

          throw error;
        }
      },
    },
    client,
  );
}

export function useRemoveCustomGitHubApp(callbacks?: {
  onCheckingChange?: (checking: boolean) => void;
}) {
  const client = useOptionalQueryClient();

  return useMutation(
    {
      mutationFn: async () => {
        const previous = client.getQueryData<GitHubAppStatus>(
          GITHUB_APP_STATUS_QUERY_KEY,
        );

        const optimistic: GitHubAppStatus = {
          connected: false,
          mode: "none",
          appSlug: null,
          repositories: [],
          personalFallbackAllowed: previous?.personalFallbackAllowed ?? false,
        };

        client.setQueryData(GITHUB_APP_STATUS_QUERY_KEY, optimistic);

        try {
          await deleteCustomGitHubApp();

          const refreshed = await reconcileGitHubAppStatus().catch(
            () => optimistic,
          );

          client.setQueryData(GITHUB_APP_STATUS_QUERY_KEY, refreshed);

          return refreshed;
        } catch (error) {
          if (isAmbiguousGitHubAppError(error)) {
            callbacks?.onCheckingChange?.(true);

            try {
              const reconciled = await reconcileGitHubAppStatus();
              client.setQueryData(GITHUB_APP_STATUS_QUERY_KEY, reconciled);

              if (reconciled.mode !== "custom") {
                return reconciled;
              }
            } catch {
            } finally {
              callbacks?.onCheckingChange?.(false);
            }
          }

          if (previous !== undefined) {
            client.setQueryData(GITHUB_APP_STATUS_QUERY_KEY, previous);
          } else {
            client.removeQueries({
              queryKey: GITHUB_APP_STATUS_QUERY_KEY,
              exact: true,
            });
          }

          throw error;
        }
      },
    },
    client,
  );
}
