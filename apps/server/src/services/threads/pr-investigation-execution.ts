import type {
  InvestigationAccess,
  InvestigationIssuer,
  InvestigationOwner,
  InvestigationWatch,
} from "@omnyo/plugin-sdk";
import { experimental_investigationHostContract as contract } from "@omnyo/plugin-sdk/host";
import {
  getEnvironment,
  getProjectSourceByHost,
  privateEnvironmentPrefix,
} from "@omnyo/db";
import { dirname } from "node:path";
import { z } from "zod";
import type { LoggedPendingInteractionWorkSessionDeps as Deps } from "../../types.js";
import { callPluginHostRpc } from "../plugins/plugin-host-rpc.js";
import type {
  createPrivateAskRuntime,
  ProtectedInvestigation,
} from "./private-ask.js";
import {
  hash,
  type Submission,
  type Terminal,
  type Investigation,
} from "./pr-investigation-contract.js";
import { botDigest } from "./bot-ledger.js";
import { createInvestigationReceipts } from "./pr-investigation-receipts.js";
import {
  investigationPrompt,
  runInvestigation,
  workInvestigationFence,
  type InvestigationWorker,
} from "./pr-investigation-runtime.js";

export type Runtime = ReturnType<typeof createPrivateAskRuntime>;

type Work = Extract<InvestigationOwner, { kind: "tasks" }>;

type EditPlan = z.infer<typeof contract.planPrivateEdit.input>;

export function hold(): never {
  throw new Error(
    "Review the selected failure, private access and host again.",
  );
}

export function editPlan(
  deps: Deps,
  w: InvestigationWatch,
  operationId: string,
  file: string,
): EditPlan {
  const { workspaceId, projectId, assignmentId, hostId, generation, audience } =
    w.scope;

  const source = getProjectSourceByHost(deps.db, projectId, hostId) ?? hold();

  return {
    key: {
      operationId,
      workspaceId,
      projectId,
      assignmentId,
      hostId,
      generation,
      audience,
    },
    head: w.head,
    repository: w.target.repo,
    sourcePath: source.path,
    file,
  };
}

export async function hostCall<K extends keyof typeof contract>(
  deps: Deps,
  method: K,
  input: EditPlan | z.infer<typeof contract.readPrivatePatch.input>,
  signal?: AbortSignal,
) {
  const pluginId = "workspace-github";
  const artifact = deps.pluginHostArtifacts.get(pluginId) ?? hold();

  const output = await callPluginHostRpc(deps, {
    pluginId,
    artifact,
    hostId: input.key.hostId,
    contract,
    method,
    input,
    signal,
    omitContributedEnvironment: true,
    timeoutMs: 120000,
  });

  return contract[method].output.parse(output) as z.infer<
    (typeof contract)[K]["output"]
  >;
}

export function operation(i: Investigation) {
  return i.reference.kind === "private"
    ? i.reference.requestId
    : i.reference.attemptId;
}

export async function executeInvestigation(
  deps: Deps,
  runtime: Runtime,
  input: Submission,
  verify: () => Promise<void>,
  bind: (worker: string) => void,
  context: {
    rule?: { id: string; revision: number };
    caller: () => { userId: string; actor: string };
    current: () => boolean;
    watch: InvestigationWatch;
    access: InvestigationAccess;
    issuer: InvestigationIssuer;
    tasks: Work | undefined;
    consume: () => void;
  },
) {
  const { intent: i, operationId, intentDigest } = input;
  const { watch, access, issuer, tasks } = context;

  const {
    workspaceId,
    projectId,
    assignmentId,
    generation,
    assignmentRevision,
    audience,
    hostId,
    model,
    confinement,
  } = i;

  const operationKey = operation(i);
  const receipts = createInvestigationReceipts(deps.db.$client);
  const edit = confinement.kind === "approved-edit" ? confinement : null;

  const plan = edit
    ? editPlan(deps, watch, operationKey, edit.files[0]!)
    : null;

  const fresh = async () => {
    await issuer.verify(
      i.ownerId,
      i.watchId,
      i.head,
      i.epoch,
      i.checks.map((c) => c.revision),
    );
    await verify();

    if (!context.current()) hold();
  };

  await fresh();

  const slices = await Promise.all(
    i.slices.map(async (s) => {
      const text = await issuer.read(
        i.ownerId,
        i.watchId,
        s.checkRevision,
        s.kind,
        plan?.file,
      );

      if (!text.trim() || text.length > 9000 || hash(text) !== s.revision)
        hold();

      return { ...s, head: i.head, text };
    }),
  );

  const read: InvestigationWorker["read"] = async (_, s) =>
    slices.find((v) => v.id === s.id) ?? hold();

  const question = JSON.stringify(await investigationPrompt(input, { read }));

  if (question.length > 16384) hold();
  const text = JSON.stringify({ role: access.role, question, excerpt: null });
  let fence: ReturnType<typeof workInvestigationFence> | undefined;
  let terminal: Terminal | undefined;

  const executionConfinement = {
    kind: confinement.kind,
    operationId,
    intentDigest,
    head: i.head,
    wallMs: i.limits.wallMs,
  };

  const hooks: ProtectedInvestigation = {
    accept: bind,
    async beforeHandoff(thread) {
      if (i.reference.kind === "work") {
        fence = workInvestigationFence(
          input,
          thread,
          access.profileId,
          tasks ?? hold(),
        );
        fence.bind();
      }

      await fresh();
      fence?.beforeEffect();
    },
    async run(thread, respond, signal) {
      const effect = async <T>(
        name: "checkout" | "edit",
        run: () => Promise<
          | { effectId: string; kind: "failed" }
          | { effectId: string; kind: "completed"; value: T }
        >,
      ) => {
        const id = operationId + "/" + name;
        receipts.registerEffect(input, thread, id);

        const receipt = await run();

        if (receipt.effectId !== id) hold();
        receipts.settleEffect(input, thread, id, receipt.kind);

        if (receipt.kind === "failed") return hold();

        return receipt.value;
      };

      const directory = z
        .object({
          directory: z.strictObject({ identity: z.string(), path: z.string() }),
        })
        .parse(
          getEnvironment(deps.db, privateEnvironmentPrefix + operationKey)
            ?.resource,
        ).directory;

      const deadline = Date.now() + i.limits.wallMs;

      let checkout:
        | z.infer<typeof contract.applyPrivateEdit.input>["checkout"]
        | undefined;

      const check = async () => {
        signal.throwIfAborted();
        await fresh();
        fence?.beforeEffect();
      };

      terminal = await runInvestigation(input, {
        verifyDispatch: check,
        issueWorker: () => receipts.issueWorker(input, thread),
        read,
        async respond(request) {
          if (
            request.text !== question ||
            request.executionConfinement.intentDigest !== intentDigest
          )
            hold();

          if (plan && edit) {
            const verified = await hostCall(
              deps,
              "planPrivateEdit",
              plan,
              signal,
            );

            if (
              verified.identity !== edit.checkout.identity ||
              verified.path !== edit.checkout.path ||
              dirname(verified.path) !== directory.path
            )
              hold();
            await check();
            const args = { ...plan, parent: directory, executionConfinement };
            checkout = await effect("checkout", () =>
              hostCall(deps, "preparePrivateEdit", args, signal),
            );

            if (checkout.path !== verified.path) hold();
            await check();
          }

          return respond();
        },
        async reproduce() {
          return {
            kind: "skipped",
            reason: "No read-only reproduction command was approved.",
          };
        },
        async applyAndRetain(_, proposal) {
          if (
            !plan ||
            !checkout ||
            !edit ||
            proposal.changes.length !== 1 ||
            proposal.changes[0]?.file !== plan.file
          )
            hold();

          const args = {
            ...plan,
            executionConfinement,
            parent: directory,
            checkout,
            deadline,
            content: proposal.changes[0].content,
            test: edit.tests[0],
          };

          return effect("edit", () =>
            hostCall(deps, "applyPrivateEdit", args, signal),
          );
        },
      });

      return terminal.outcome;
    },
    settle(thread, id, outcome) {
      receipts.finish(
        input,
        thread,
        id,
        terminal ?? {
          result: null,
          outcome: outcome === "stopped" ? "stopped" : "failed",
        },
      );
    },
  };

  const core = runtime.bind(context.caller, hooks, undefined, !!context.rule);
  const home = core.privateAsk ?? hold();

  const intent = await home.prepare(
    {
      operationKey,
      attemptId: operationKey,
      workspaceId,
      botId: access.profileId,
      projectId,
      assignmentId,
      generation,
      assignmentRevision,
      roleRevision: access.roleRevision,
      policyRevision: 3,
      executionRevision: assignmentRevision,
      audience,
      destination: i.destination.id,
      contextDigest: input.intentDigest,
      operationDigest: botDigest({ text, threadId: null }),
      executionConfinement,
      purpose: "private-ask",
      kind: "turn",
      mode: context.rule ? "unattended" : "interactive",
      rule: context.rule ?? null,
      parentId: null,
      rootId: null,
      grants: access.grants,
    },
    {
      threadId: null,
      hostId,
      model,
      reasoningLevel: access.reasoning,
      recordHost(identity) {
        if (identity !== i.hostIdentity) hold();
      },
    },
    context.current,
    () => hold(),
  );

  try {
    await fresh();
    const receipt = await core.submit({ intent, text, threadId: null });

    if (receipt.state.phase === "terminal") {
      if (receipt.state.outcome !== "unstarted") context.consume();
      fence?.settle(receipts);
    }
  } finally {
    const result = receipts.lookup(input);

    if (!result || (result.kind === "terminal" && !edit))
      await home.release(intent);
  }
}
