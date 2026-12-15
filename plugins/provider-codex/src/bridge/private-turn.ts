import { once } from "node:events";
import { z } from "zod";
import {
  experimental_launchBotAttempt as launchBotAttempt,
  experimental_privateAskHostContract as contract,
} from "@omnyo/plugin-sdk/host";
import { launchIsolatedAsk, runConfinedAsk } from "./protected-ask.js";

const prompt = z.strictObject({
  role: z.string().max(22000),
  question: z.string().min(1).max(16384),
  excerpt: z.string().max(16384).nullable(),
});

export async function preparePrivateTurn(
  request: z.infer<typeof contract.preparePrivateTurn.input>,
  signal: AbortSignal,
) {
  const { id, intent, deadline, directory, text } = request;
  const { route } = intent;
  const { role, question, excerpt } = prompt.parse(JSON.parse(text));

  const scope = {
    kind: "private-ask" as const,
    operationId: intent.operationKey,
    manifestDigest: intent.contextDigest,
    investigation: intent.executionConfinement,
    hostId: route.hostId,
    identity: directory.identity,
  };

  function reviewedInvestigation() {
    const rule = intent.rule;
    const investigation = scope.investigation;

    if (
      !rule ||
      !investigation ||
      !/^event-[a-f0-9]{64}$/u.test(rule.id) ||
      investigation.intentDigest !== intent.contextDigest ||
      !z.uuid().safeParse(intent.operationKey).success ||
      intent.destination !== intent.operationKey ||
      intent.audience !== "private" ||
      intent.rootId ||
      intent.parentId
    )
      return false;
    const [ask, ...sources] = intent.grants;

    if (
      ask?.issuer !== "automations" ||
      ask.operation !== "private.ask" ||
      ask.resourceId !== intent.projectId ||
      sources.some((g) => g.issuer !== "workspace-github")
    )
      return false;

    if (
      investigation.kind === "approved-edit" &&
      sources.pop()?.operation !== "github.diff.read"
    )
      return false;

    return (
      !sources.length ||
      (sources.length === 1 && sources[0]?.operation === "github.logs.read")
    );
  }

  function verify(): true {
    signal.throwIfAborted();

    if (
      deadline <= Date.now() ||
      (scope.investigation &&
        (deadline > Date.now() + scope.investigation.wallMs ||
          scope.investigation.head !== JSON.parse(question).head ||
          excerpt !== null)) ||
      intent.purpose !== "private-ask" ||
      (intent.mode === "unattended" &&
        (!intent.rule ||
          (!!scope.investigation && !reviewedInvestigation()))) ||
      intent.kind !== "turn" ||
      intent.attemptId !== intent.operationKey ||
      route.providerId !== "codex" ||
      route.environment !== directory.path ||
      route.roots.length ||
      route.tools.length ||
      route.credentialRefs.length ||
      route.destinations.length
    )
      throw new Error("Unsupported private route.");

    return true;
  }

  verify();
  let output = "";
  let stop = () => {};

  const worker = await launchBotAttempt(
    {
      root: directory.path,
      ephemeral: true,
      hostId: route.hostId,
      hostIdentity: route.hostIdentity,
      verify,
      launch() {
        const controller = new AbortController();
        stop = () => controller.abort();
        const aborted = AbortSignal.any([signal, controller.signal]);

        const exited = runConfinedAsk(
          {
            verify,
            async start(params) {
              if (
                !params.ephemeral ||
                params.sandbox !== "read-only" ||
                params.approvalPolicy !== "never" ||
                params.dynamicTools?.length ||
                params.developerInstructions !== role
              )
                throw new Error("Private session changed.");

              return { threadId: id };
            },
            async turn(params) {
              if (
                params.threadId !== id ||
                !("sandboxPolicy" in params) ||
                params.sandboxPolicy?.type !== "readOnly" ||
                params.input.length !== 1
              )
                throw new Error("Private turn changed.");

              const child = await launchIsolatedAsk(
                "/bin/dash",
                directory.path,
                scope,
                [
                  "-c",
                  'IFS= read -r role && IFS= read -r input && printf \'{"instructions":%s,"input":%s}\' "$role" "$input"',
                ],
              );

              const closed = once(child, "close");
              const kill = () => child.kill("SIGKILL");
              aborted.addEventListener("abort", kill, { once: true });

              if (aborted.aborted) kill();
              let body = "";
              child.stdout.setEncoding("utf8");
              child.stdout.on("data", (chunk) => {
                body += chunk;
              });
              child.stderr.resume();
              child.stdin.on("error", kill);
              child.stdin.end(
                JSON.stringify(role) +
                  "\n" +
                  JSON.stringify(params.input[0]!.text) +
                  "\n",
              );
              const [code] = await closed;
              aborted.removeEventListener("abort", kill);
              aborted.throwIfAborted();

              if (code !== 0) throw new Error("Private turn unavailable.");

              return body;
            },
          },
          {
            role,
            question,
            model: route.model,
            executionConfinement: scope,
            control: { kind: "sandbox", workspaceNetworkAccess: false },
            sources:
              excerpt === null
                ? []
                : [
                    {
                      id: "excerpt",
                      revision: intent.contextDigest,
                      text: excerpt,
                    },
                  ],
          },
        ).then((value) => {
          output = value;

          return "completed" as const;
        });

        return { stop, exited };
      },
    },
    { id, deadline, intent, message: null },
    signal,
  );

  await worker.exited;
  verify();

  return contract.preparePrivateTurn.output.parse({
    ...JSON.parse(output),
    id,
  });
}
