export type McpUrlElicitationShortCircuitReason =
  | "declined-in-scope"
  | "accept-limit-reached";

export type McpUrlElicitationDecision = "accept" | "decline" | "cancel";

export interface McpUrlElicitationDispatchArgs<TResponse> {
  scopeKey: string;
  serverName: string;
  url: string;
  requestPrompt: () => Promise<TResponse>;
  buildDecline: () => TResponse;
  classifyResponse: (response: TResponse) => McpUrlElicitationDecision;
  onCoalesced?: (waiterCount: number) => void;
  onShortCircuited?: (reason: McpUrlElicitationShortCircuitReason) => void;
}

export interface McpUrlElicitationCoordinator<TResponse> {
  dispatch(args: McpUrlElicitationDispatchArgs<TResponse>): Promise<TResponse>;
  clearScope(scopeKey: string): void;
  clearAll(): void;
}

type UrlElicitationEntry<TResponse> =
  | {
      phase: "in_flight";
      promise: Promise<TResponse>;
      waiters: number;
      priorAcceptCount: number;
    }
  | {
      phase: "declined";
      response: TResponse;
    }
  | {
      phase: "accepted";
      acceptCount: number;
    };

const DEFAULT_MAX_ACCEPT_ATTEMPTS_PER_SCOPE = 2;

export function canonicalMcpUrlElicitationKey(args: {
  scopeKey: string;
  serverName: string;
  url: string;
}): string {
  let normalizedUrl = args.url.trim();

  try {
    const parsed = new URL(normalizedUrl);
    parsed.hash = "";
    normalizedUrl = parsed.toString();
  } catch {
    // Preserve trimmed input when URL parsing fails.
  }

  return `${args.scopeKey}\0${args.serverName}\0${normalizedUrl}`;
}

/**
 * Coalesces concurrent identical MCP URL elicitations into one prompt and
 * latches per-scope declines (plus repeated post-accept loops) so parallel or
 * retrying tool calls cannot spam the user.
 */
export function createMcpUrlElicitationCoordinator<TResponse>(options?: {
  maxAcceptAttemptsPerScope?: number;
}): McpUrlElicitationCoordinator<TResponse> {
  const maxAcceptAttemptsPerScope = Math.max(
    1,
    options?.maxAcceptAttemptsPerScope ?? DEFAULT_MAX_ACCEPT_ATTEMPTS_PER_SCOPE,
  );

  const entries = new Map<string, UrlElicitationEntry<TResponse>>();

  return {
    dispatch(args) {
      const key = canonicalMcpUrlElicitationKey(args);
      const current = entries.get(key);

      if (current?.phase === "declined") {
        args.onShortCircuited?.("declined-in-scope");

        return Promise.resolve(current.response);
      }

      if (current?.phase === "in_flight") {
        current.waiters += 1;
        args.onCoalesced?.(current.waiters);

        return current.promise;
      }

      if (
        current?.phase === "accepted" &&
        current.acceptCount >= maxAcceptAttemptsPerScope
      ) {
        const declinedResponse = args.buildDecline();
        entries.set(key, { phase: "declined", response: declinedResponse });
        args.onShortCircuited?.("accept-limit-reached");

        return Promise.resolve(declinedResponse);
      }

      const priorAcceptCount =
        current?.phase === "accepted" ? current.acceptCount : 0;

      let resolvePromise!: (value: TResponse) => void;
      let rejectPromise!: (reason: unknown) => void;

      const promise = new Promise<TResponse>((resolve, reject) => {
        resolvePromise = resolve;
        rejectPromise = reject;
      });

      const entry: UrlElicitationEntry<TResponse> = {
        phase: "in_flight",
        promise,
        waiters: 1,
        priorAcceptCount,
      };

      entries.set(key, entry);

      void (async () => {
        try {
          const response = await args.requestPrompt();

          if (entries.get(key) === entry) {
            const decision = args.classifyResponse(response);

            if (decision === "decline") {
              entries.set(key, {
                phase: "declined",
                response: args.buildDecline(),
              });
            } else if (decision === "accept") {
              entries.set(key, {
                phase: "accepted",
                acceptCount: priorAcceptCount + 1,
              });
            } else {
              entries.delete(key);
            }
          }

          resolvePromise(response);
        } catch (error) {
          if (entries.get(key) === entry) {
            entries.delete(key);
          }

          rejectPromise(error);
        }
      })();

      return promise;
    },

    clearScope(scopeKey) {
      const prefix = `${scopeKey}\0`;

      for (const key of entries.keys()) {
        if (key.startsWith(prefix)) {
          entries.delete(key);
        }
      }
    },

    clearAll() {
      entries.clear();
    },
  };
}
