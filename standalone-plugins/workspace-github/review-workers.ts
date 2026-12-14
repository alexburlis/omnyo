import { isDeepStrictEqual } from "node:util";
import type {
  ExperimentalPluginRpcHandlerContext as Context,
  InvestigationApi,
} from "@omnyo/plugin-sdk";
import type { createPrWatches } from "./bot-watch.js";
import type { LaunchCoordinator } from "./launch-coordinator.js";
import type { ReviewAuthority } from "./review-watch.js";
import { reviewPrincipal } from "./review-follow-up.js";

type Receipt = Awaited<ReturnType<ReviewAuthority["submit"]>>;

type Snapshot = ReturnType<ReviewAuthority["current"]>[number];

type Args = Parameters<ReviewAuthority["current"]>;

export function withReviewWorkers(
  owner: ReviewAuthority,
  watches: Pick<
    ReturnType<typeof createPrWatches>,
    "verifyWatch" | "prepareReview" | "reviewEvidence"
  >,
  api: InvestigationApi | undefined,
  launches: LaunchCoordinator,
  context: Context,
  args: Args,
): ReviewAuthority {
  const [principal, repo, number, workspace] = args;
  const live = () => owner.current(...args);

  const candidates = (s: Snapshot) => {
    const { watchId, head, grantId, issuerRevision, watchEpoch: epoch } = s;
    const evidence = watches.reviewEvidence(principal, watchId);

    if (!grantId || !s.complete || s.state !== "open" || !evidence?.ready || !api?.reviewWorkers)
      return [];

    const current = () =>
      live().includes(s) &&
      !api.reviewWork?.(watchId, head, context) &&
      isDeepStrictEqual(
        evidence.attempts.map((a) => a.check),
        watches.reviewEvidence(principal, watchId)?.attempts.map((a) => a.check),
      );

    const verify = async () => {
      reviewPrincipal(context, Date.now());

      if (!current()) throw new Error("Refresh the private watch.");

      const [, fresh] = await Promise.all([
        watches.verifyWatch(principal, watchId, head, epoch),
        watches.prepareReview(
          principal,
          workspace,
          repo,
          number,
          context.experimental_signal,
          watchId,
        ),
      ]);

      const now = fresh.current(...args).find((x) => x.watchId === watchId);

      if (
        !current() ||
        !now?.complete ||
        now.watchEpoch !== epoch ||
        now.head !== head ||
        now.state !== "open" ||
        now.grantId !== grantId ||
        now.issuerRevision !== issuerRevision ||
        !isDeepStrictEqual(s.threads, now.threads) ||
        !isDeepStrictEqual(s.selfLogins, now.selfLogins) ||
        !isDeepStrictEqual(s.failures, now.failures)
      )
        throw new Error("Feedback changed. Refresh the watch.");
    };

    return api.reviewWorkers(
      { watchId, head, epoch, grantId, issuerRevision, current, verify },
      context,
    );
  };

  const { claims } = launches;

  function settle(operationId: string, receipt: Receipt): Receipt {
    const claim = claims.operation("review:" + operationId);

    if (!claim || receipt.state === "unknown") return { state: "unknown" };

    if (claim.state === "declined") return { state: "verified-nonstart", id: claim.token };

    if (claim.state === "settled") return receipt;

    if (receipt.state === "admitted" && !claims.attach(claim, null, null))
      return { state: "unknown" };

    return claims.settle(claim, receipt.state === "admitted" ? "settled" : "verified-nonstart")
      ? receipt
      : { state: "unknown" };
  }

  return {
    current(...selection) {
      return owner.current(...selection).map((s) => {
        const workers = candidates(s).map(({ id, label }) => ({ id, label }));

        return workers.length ? { ...s, workers } : s;
      });
    },
    async submit(intent, ctx) {
      if (intent.kind !== "continue") return owner.submit(intent, ctx);
      const { watchId, operationId, workerId, head, repositoryId, prNumber, repo } = intent;
      const snapshot = live().find((s) => s.watchId === watchId);
      const worker = snapshot && candidates(snapshot).find((w) => w.id === workerId);

      if (!snapshot || !worker) return { state: "verified-nonstart", id: operationId };

      const claim = await launches
        .reserveReview(
          { repo, repositoryId, prNumber, head },
          snapshot.projectId,
          operationId,
          workerId,
        )
        .catch((error) => {
          if (claims.operation("review:" + operationId)) throw error;

          return null;
        });

      if (!claim) return { state: "verified-nonstart", id: operationId };

      if (claim.state === "declined") return { state: "verified-nonstart", id: claim.token };

      if (!claims.issue(claim, null)) return { state: "unknown" };
      const outcome = await worker.run(operationId, intent.events);

      return settle(operationId, outcome);
    },
    async receipt(operationId, ctx) {
      const claim = claims.operation("review:" + operationId);

      if (!claim) return owner.receipt(operationId, ctx);

      if (claim.state === "declined") return { state: "verified-nonstart", id: claim.token };

      for (const snapshot of live()) {
        const worker = candidates(snapshot).find((w) => w.id === claim.intent);

        if (worker) return settle(operationId, worker.receipt(operationId));
      }

      return { state: "unknown" };
    },
  };
}
