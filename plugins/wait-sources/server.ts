import { hasFreePercent } from "omnyo-environment-provider-host/storage-percent";
import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import type {
  PluginApi,
  PluginEventSourceFiring,
  PluginEventSourceProblem,
} from "@omnyo/plugin-sdk";
import { z } from "zod";
import {
  conditionRpc,
  conditionResult,
  COMMAND_TIMEOUT_MS,
  waitSourcesHostContract,
} from "./contract.js";
import {
  commandOutcome,
  describeHttp,
  fileResult,
  httpResult,
  isBlockedIpAddress,
  parseCapacityTarget,
  parseFileTarget,
  parseGitContainsTarget,
  parseHostTarget,
  parseHttpTarget,
  type HostTarget,
  type Parsed,
} from "./sources.js";

const HTTP_TIMEOUT_MS = 10_000;

const HTTP_BODY_MAX = 256 * 1024;

const POLL_MS = 60_000;

const COMMAND_POLL_MS = 120_000;

const HOST_CALL_SLACK_MS = 5_000;

const CONCURRENCY = 8;

type Outcome = PluginEventSourceFiring | PluginEventSourceProblem;

type MachineState = "connected" | "disconnected" | "unknown";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isNotFound(error: unknown): boolean {
  return error instanceof Error && "status" in error && error.status === 404;
}

function lastSegment(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
}

async function bounded<T, R>(
  items: readonly T[],
  run: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];

  for (let index = 0; index < items.length; index += CONCURRENCY)
    results.push(
      ...(await Promise.all(items.slice(index, index + CONCURRENCY).map(run))),
    );

  return results;
}

async function readCapped(
  response: Response,
  max: number,
  complete = false,
): Promise<string> {
  const reader = response.body?.getReader();

  if (reader === undefined) return "";

  const decoder = new TextDecoder();
  let text = "";
  let size = 0;

  while (complete || size < max) {
    const { done, value } = await reader.read();

    if (done) break;

    size += value.byteLength;

    if (complete && size > max) {
      await reader.cancel();
      throw new Error("The response exceeds the read limit.");
    }

    text += decoder.decode(value, { stream: true });
  }

  await reader.cancel();

  return complete ? text + decoder.decode() : text;
}

function validator<T>(parse: (target: string) => Parsed<T>) {
  return (target: string) => {
    const parsed = parse(target);

    return parsed.ok ? null : parsed.error;
  };
}

export type HostLookup = (
  hostname: string,
) => Promise<readonly { address: string }[]>;

export interface WaitSourcesPluginOptions {
  lookup?: HostLookup;
}

const defaultLookup: HostLookup = (hostname) =>
  dnsLookup(hostname, { all: true, verbatim: true });

export function createWaitSourcesPlugin(
  options: WaitSourcesPluginOptions = {},
) {
  const lookup = options.lookup ?? defaultLookup;

  return async function plugin(api: PluginApi): Promise<void> {
    const host = api.hosts.experimental_client({
      contract: waitSourcesHostContract,
    });

    function machines(signal: AbortSignal) {
      const known = new Map<string, Promise<MachineState>>();

      return (hostId: string): Promise<MachineState> => {
        const existing = known.get(hostId);

        if (existing !== undefined) return existing;

        const state = api.sdk.hosts.get({ hostId, signal }).then(
          (machine): MachineState => machine.status,
          (error: unknown): MachineState => {
            if (isNotFound(error)) return "unknown";

            throw error;
          },
        );

        known.set(hostId, state);

        return state;
      };
    }

    async function onMachine(
      target: string,
      parsed: HostTarget,
      machineOf: (hostId: string) => Promise<MachineState>,
      run: () => Promise<Outcome | null>,
    ): Promise<Outcome | null> {
      const state = await machineOf(parsed.hostId);

      if (state === "unknown")
        return { target, problem: `no machine ${parsed.hostId}` };

      if (state === "disconnected") return null;

      return run();
    }

    async function checkHttp(
      target: string,
      signal: AbortSignal,
      current?: () => Promise<boolean>,
    ): Promise<Outcome | null> {
      const parsed = parseHttpTarget(target);

      if (!parsed.ok) return { target, problem: parsed.error };

      const hostName = parsed.value.url.hostname.replace(/^\[|\]$/g, "");

      if (isIP(hostName) === 0) {
        let resolved: readonly { address: string }[];

        try {
          resolved = await lookup(hostName);
        } catch (error) {
          if (signal.aborted || current) throw error;

          return null;
        }

        if (current && !resolved.length)
          throw new Error("The read target is unavailable.");

        if (resolved.some((entry) => isBlockedIpAddress(entry.address))) {
          return {
            target,
            problem:
              "private, loopback, link-local, and metadata URLs are not allowed",
          };
        }
      }

      try {
        if (current && !(await current()))
          throw new Error("The condition changed.");

        const response = await fetch(parsed.value.url, {
          redirect: "error",
          signal: AbortSignal.any([
            signal,
            AbortSignal.timeout(HTTP_TIMEOUT_MS),
          ]),
          headers: { "user-agent": "omnyo-wait-sources" },
        });

        const body =
          parsed.value.text === null
            ? ""
            : await readCapped(response, HTTP_BODY_MAX, !!current);

        if (parsed.value.text === null) await response.body?.cancel();

        const result = httpResult(parsed.value, response.status, body);

        return result === null ? null : { target, result };
      } catch (error) {
        if (signal.aborted || current) throw error;

        return null;
      }
    }

    api.rpc.register(
      conditionRpc,
      {
        async bot_condition(request, ctx) {
          const caller = ctx.experimental_caller;

          if (
            caller.kind !== "plugin" ||
            caller.pluginId !== "automations" ||
            ctx.callerSurface !== "plugin" ||
            ctx.experimental_callerUser
          )
            throw new Error("A condition requires the Automations service.");
          const { condition, expires } = request;
          const signal = ctx.experimental_signal;

          const current = async () => {
            const authorized = await api.sdk.plugins.callRpc({
              pluginId: "automations",
              method: "bot_condition_current",
              input: request,
              outputSchema: z.boolean(),
              signal,
            });

            return authorized && Date.now() < expires;
          };

          try {
            if (Date.now() >= expires) return "expired";

            if (!(await current())) return "unavailable";

            if (condition.family === "http") {
              const outcome = await checkHttp(
                condition.target,
                signal,
                current,
              );

              if (Date.now() >= expires) return "expired";

              return outcome === null
                ? "false"
                : "problem" in outcome
                  ? "failed"
                  : "met";
            }

            if (condition.family === "host") {
              if (!/^[A-Za-z0-9_-]{1,64}$/u.test(condition.target))
                return "failed";
              const state = await machines(signal)(condition.target);

              return state === "unknown"
                ? "unavailable"
                : state === "connected"
                  ? "met"
                  : "false";
            }

            const parsed =
              condition.family === "file"
                ? parseFileTarget(condition.target)
                : null;

            if (parsed && !parsed.ok) return "failed";

            const hostId =
              condition.family === "command"
                ? condition.hostId
                : parsed?.value.hostId;

            if (!hostId || (await machines(signal)(hostId)) !== "connected")
              return "unavailable";

            if (!(await current())) return "unavailable";

            if (condition.family === "command")
              return await api.sdk.plugins.callRpc({
                pluginId: "automations",
                method: "bot_condition_run",
                input: request,
                outputSchema: conditionResult,
                signal,
              });

            if (!parsed) return "failed";

            const facts = await host.call(
              "stat",
              { path: parsed.value.value },
              { hostId, signal, timeoutMs: 15000 },
            );

            return fileResult(parsed.value, facts) === null ? "false" : "met";
          } catch (error) {
            if (signal.aborted) throw error;

            return Date.now() >= expires ? "expired" : "unavailable";
          }
        },
      },
      { experimental_discoverable: false },
    );

    api.experimental_eventSources.register({
      family: "http",
      label: "A URL answers, optionally with some text on the page",
      keyFormat: "http:<url>[#<text>]",
      examples: [
        "http:https://example.com/health",
        "http:https://example.com/status#ready",
      ],
      approval: "owner",
      validate: validator(parseHttpTarget),
      describe: (target) => {
        const parsed = parseHttpTarget(target);

        return parsed.ok ? describeHttp(parsed.value) : target;
      },
      poll: {
        everyMs: POLL_MS,
        async check(targets, { signal }) {
          const outcomes = await bounded(targets, (target) =>
            checkHttp(target, signal),
          );

          return outcomes.filter((outcome) => outcome !== null);
        },
      },
      proof: null,
    });

    api.experimental_eventSources.register({
      family: "file",
      label: "A file or folder exists on a machine",
      keyFormat: "file:<hostId>:<absolute path>",
      examples: ["file:host_j3eq7xguuw:/tmp/build-done"],
      approval: "owner",
      validate: validator(parseFileTarget),
      describe: (target) => {
        const parsed = parseFileTarget(target);

        return parsed.ok
          ? `${lastSegment(parsed.value.value)} exists on ${parsed.value.hostId}`
          : target;
      },
      poll: {
        everyMs: POLL_MS,
        async check(targets, { signal }) {
          const machineOf = machines(signal);

          const outcomes = await bounded(targets, async (target) => {
            const parsed = parseFileTarget(target);

            if (!parsed.ok) return { target, problem: parsed.error };

            return onMachine(target, parsed.value, machineOf, async () => {
              try {
                const facts = await host.call(
                  "stat",
                  { path: parsed.value.value },
                  { hostId: parsed.value.hostId, signal, timeoutMs: 15_000 },
                );

                const result = fileResult(parsed.value, facts);

                return result === null ? null : { target, result };
              } catch (error) {
                if (signal.aborted) throw error;

                return {
                  target,
                  problem: `${parsed.value.hostId} could not check: ${errorMessage(error)}`,
                };
              }
            });
          });

          return outcomes.filter((outcome) => outcome !== null);
        },
      },
      proof: null,
    });

    api.experimental_eventSources.register({
      family: "mac-capacity",
      label: "Mac has normal memory pressure and enough available disk space",
      keyFormat: "mac-capacity:<hostId>:<percent>:</absolute/path>",
      examples: ["mac-capacity:host_j3eq7xguuw:3:/Users"],
      approval: "owner",
      validate: validator(parseCapacityTarget),
      describe: (target) => {
        const parsed = parseCapacityTarget(target);

        return parsed.ok
          ? "Normal macOS memory pressure and at least " +
              parsed.value.percent +
              "% available on the volume containing " +
              parsed.value.value +
              " on " +
              parsed.value.hostId
          : target;
      },
      poll: {
        everyMs: POLL_MS,
        async check(targets, { signal }) {
          const machineOf = machines(signal);

          const outcomes = await bounded(targets, async (target) => {
            const parsed = parseCapacityTarget(target);

            if (!parsed.ok) return { target, problem: parsed.error };
            const { hostId, value: path, percent } = parsed.value;

            return onMachine(target, parsed.value, machineOf, async () => {
              try {
                const { pressure, availableBytes, totalBytes } =
                  await host.call(
                    "macCapacity",
                    { path },
                    { hostId, signal, timeoutMs: 15000 },
                  );

                if (
                  pressure !== "normal" ||
                  !hasFreePercent(
                    BigInt(availableBytes),
                    BigInt(totalBytes),
                    percent,
                  )
                )
                  return null;

                return {
                  target,
                  result:
                    hostId +
                    " reported normal memory pressure and " +
                    availableBytes +
                    " of " +
                    totalBytes +
                    " bytes available. Recheck admission before starting work.",
                };
              } catch (error) {
                if (signal.aborted) throw error;

                return {
                  target,
                  problem:
                    hostId +
                    " could not measure capacity: " +
                    errorMessage(error),
                };
              }
            });
          });

          return outcomes.filter((outcome) => outcome !== null);
        },
      },
      proof: null,
    });

    api.experimental_eventSources.register({
      family: "command",
      label: "A shell command succeeds on a machine",
      keyFormat: "command:<hostId>:<shell command>",
      examples: ["command:host_j3eq7xguuw:test -f /tmp/build-done"],
      approval: "owner",
      validate: validator((target) => parseHostTarget(target, "command")),
      describe: (target) => {
        const parsed = parseHostTarget(target, "command");

        return parsed.ok
          ? `\`${parsed.value.value}\` succeeds on ${parsed.value.hostId}`
          : target;
      },
      poll: {
        everyMs: COMMAND_POLL_MS,
        async check(targets, { signal }) {
          const machineOf = machines(signal);

          const outcomes = await bounded(targets, async (target) => {
            const parsed = parseHostTarget(target, "command");

            if (!parsed.ok) return { target, problem: parsed.error };

            return onMachine(target, parsed.value, machineOf, async () => {
              try {
                const run = await host.call(
                  "runCheck",
                  { command: parsed.value.value },
                  {
                    hostId: parsed.value.hostId,
                    signal,
                    timeoutMs: COMMAND_TIMEOUT_MS + HOST_CALL_SLACK_MS,
                  },
                );

                const outcome = commandOutcome(parsed.value, run);

                if (outcome.kind === "fired")
                  return { target, result: outcome.result };

                return outcome.kind === "problem"
                  ? { target, problem: outcome.problem }
                  : null;
              } catch (error) {
                if (signal.aborted) throw error;

                return {
                  target,
                  problem: `${parsed.value.hostId} could not run it: ${errorMessage(error)}`,
                };
              }
            });
          });

          return outcomes.filter((outcome) => outcome !== null);
        },
      },
      proof: null,
    });

    api.experimental_eventSources.register({
      family: "git-contains",
      label: "A git ref on a machine contains a commit",
      keyFormat:
        "git-contains:<hostId>:<40-char-sha>@<ref>:<absolute-repo-path>",
      examples: [
        "git-contains:host_j3eq7xguuw:1234567890abcdef1234567890abcdef12345678@origin/main:/Users/alex/projects/omnyo",
      ],
      approval: "owner",
      validate: validator(parseGitContainsTarget),
      describe: (target) => {
        const parsed = parseGitContainsTarget(target);

        return parsed.ok
          ? `${parsed.value.ref} on ${parsed.value.hostId} contains ${parsed.value.commit.slice(0, 12)}`
          : target;
      },
      poll: {
        everyMs: POLL_MS,
        async check(targets, { signal }) {
          const machineOf = machines(signal);

          const outcomes = await bounded(targets, async (target) => {
            const parsed = parseGitContainsTarget(target);

            if (!parsed.ok) return { target, problem: parsed.error };

            return onMachine(
              target,
              { hostId: parsed.value.hostId, value: parsed.value.repoPath },
              machineOf,
              async () => {
                try {
                  const res = await host.call(
                    "gitContains",
                    {
                      repoPath: parsed.value.repoPath,
                      ref: parsed.value.ref,
                      commit: parsed.value.commit,
                    },
                    {
                      hostId: parsed.value.hostId,
                      signal,
                      timeoutMs: COMMAND_TIMEOUT_MS + HOST_CALL_SLACK_MS,
                    },
                  );

                  if (res.status === "contained") {
                    return { target, result: res.detail };
                  }

                  if (res.status === "problem") {
                    return {
                      target,
                      problem: `${parsed.value.hostId} could not check git ancestry: ${res.detail}`,
                    };
                  }

                  return null;
                } catch (error) {
                  if (signal.aborted) throw error;

                  return {
                    target,
                    problem: `${parsed.value.hostId} could not check git ancestry: ${errorMessage(error)}`,
                  };
                }
              },
            );
          });

          return outcomes.filter((outcome) => outcome !== null);
        },
      },
      proof: null,
    });
  };
}

export default createWaitSourcesPlugin();
