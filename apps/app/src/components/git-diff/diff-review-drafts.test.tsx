// @vitest-environment jsdom
import { webcrypto } from "node:crypto";
import { createRef } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import type {
  DiffFileEntry,
  SubmissionReceipt,
  SubmitRequest,
} from "@omnyo/server-contract";
import { isWebInterfaceRefreshBlocked } from "@/lib/web-interface-refresh-blockers";
import {
  acknowledgeReview,
  anchorRange,
  readReview,
  resolveAnchor,
  reviewKey,
  reviewPatch,
  prepareReview,
  type ReviewBook,
  type ReviewScope,
} from "./diff-review-drafts";
import {
  checkoutIdentity,
  deliverReview,
  loadBook,
  saveBook,
} from "./diff-review-delivery";
import { DiffReview, type DraftSelection } from "./DiffReview";

const mocks = vi.hoisted(() => ({
  patch: vi.fn(),
  submit: vi.fn(),
  contract: vi.fn(),
  status: vi.fn(),
  grants: vi.fn(),
  get: vi.fn(),
  me: vi.fn(),
}));

vi.mock("@/lib/sdk", () => ({
  sdk: {
    threads: {
      submissions: { submit: mocks.submit, contract: mocks.contract },
    },
    environments: {
      diffPatch: mocks.patch,
      status: mocks.status,
      get: mocks.get,
    },
  },
}));

vi.mock("@/hooks/queries/thread-queries", () => ({
  useThreads: () => ({
    data: [
      {
        id: "thread",
        title: "Reviewer",
        providerId: "fixture",
        visibility: "visible",
        environmentId: "env",
      },
    ],
  }),
}));

vi.mock("@/lib/team", () => ({ useTeamMe: mocks.me }));

vi.mock("@/lib/sharing", () => ({ fetchResourceGrants: mocks.grants }));

const scope: ReviewScope = {
  reviewer: { authorId: "me", relayUserId: null, membershipGeneration: 0 },
  projectId: "web",
  environmentId: "env",
  hostId: "mac",
  repository: "/web",
  branch: "branch:work",
  target: { type: "uncommitted" },
  storeId: "store",
};

const target = {
  threadId: "thread",
  title: "Reviewer",
  providerId: "fixture",
  grantIds: [],
  audience: "Only you",
};

const file: DiffFileEntry = {
  path: "new.ts",
  previousPath: "old.ts",
  changeKind: "renamed",
  loadMode: "auto",
  additions: 1,
  deletions: 1,
  binary: false,
  origin: "tracked",
};

const second: DiffFileEntry = {
  ...file,
  path: "two.ts",
  previousPath: null,
  changeKind: "modified",
};

function patch(entry: DiffFileEntry, starts = [2], after = "after") {
  const old = entry.previousPath ?? entry.path;

  return [
    "diff --git a/" + old + " b/" + entry.path,
    "index 1111111..2222222 100644",
    "--- a/" + old,
    "+++ b/" + entry.path,
    ...starts.flatMap((n) => [
      "@@ -" + (n - 1) + ",3 +" + (n - 1) + ",3 @@",
      " before",
      "-old",
      "+new",
      " " + after,
    ]),
    "",
  ].join("\n");
}

async function note(entry: DiffFileEntry, id: string) {
  const source = await reviewPatch(entry, patch(entry), "base");

  return {
    id,
    authorId: "me",
    revision: 1,
    text: "Note " + id,
    anchor: anchorRange(source, { start: 2, end: 2, side: "additions" }),
  };
}

const blank: ReviewBook = { notes: [], sent: [], pending: null };

function receipt(request: SubmitRequest): SubmissionReceipt {
  return {
    threadId: "thread",
    version: 1,
    action: "thread-message",
    storeId: scope.storeId,
    submissionId: request.submissionId,
    queuedMessageId: "message",
    acceptedAt: 3,
    replayed: false,
  };
}

function open() {
  const ref = createRef<DraftSelection>();

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  const content = (filesUpdatedAt: number) => (
    <QueryClientProvider client={client}>
      <DiffReview
        ref={ref}
        environmentId={scope.environmentId}
        target={scope.target}
        files={[file, second]}
        mergeBaseRef={null}
        filesUpdatedAt={filesUpdatedAt}
        jump={() => true}
      />
    </QueryClientProvider>
  );

  const view = render(content(1));

  return { ref, refresh: (at: number) => view.rerender(content(at)), ...view };
}

beforeEach(() => {
  vi.stubGlobal("crypto", webcrypto);
  mocks.me.mockReturnValue({ data: { userId: "me", relayUserId: null } });
  mocks.get.mockResolvedValue({
    hostId: scope.hostId,
    path: scope.repository,
    projectId: scope.projectId,
  });
  mocks.grants.mockResolvedValue({ grants: [] });
  mocks.contract.mockResolvedValue({
    storeId: "store",
    reviewer: scope.reviewer,
  });
  mocks.status.mockResolvedValue({
    outcome: "available",
    workspace: {
      checkout: { kind: "branch", branchName: "work", headSha: "base" },
    },
  });
  mocks.patch.mockImplementation(async ({ paths }: { paths: string[] }) => ({
    outcome: "available",
    patches: paths.map((path) => ({
      path,
      truncated: false,
      patch: patch(path === file.path ? file : second),
    })),
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  localStorage.clear();
});

describe("diff note anchors", () => {
  it("binds both sides of a rename and contiguous ranges to one loaded hunk", async () => {
    const p = await reviewPatch(file, patch(file), "base");
    expect(
      anchorRange(p, { start: 2, end: 1, side: "deletions" }),
    ).toMatchObject({
      previousPath: "old.ts",
      path: "new.ts",
      start: 1,
      end: 2,
      lines: ["before", "old"],
      baseRef: "base",
      previousObject: "1111111",
      newObject: "2222222",
    });
    expect(anchorRange(p, { start: 2, end: 3 })).toMatchObject({
      lines: ["new", "after"],
    });
    expect(() =>
      anchorRange(p, {
        start: 2,
        end: 2,
        side: "deletions",
        endSide: "additions",
      }),
    ).toThrow();
    expect(() => anchorRange(p, { start: 1, end: 4 })).toThrow();
    await expect(
      reviewPatch({ ...file, binary: true }, patch(file), null),
    ).rejects.toThrow();
  });
  it("only follows one identical context and retains explicit choices", async () => {
    const { anchor } = await note(file, "one");
    const p = await reviewPatch(file, patch(file, [21, 47]), "base");
    const { current, candidates } = resolveAnchor(anchor, p);
    expect(current).toBeNull();
    expect(candidates.map((a) => a.start)).toEqual([21, 47]);
    expect(candidates.map((a) => resolveAnchor(a, p).current?.start)).toEqual([
      21, 47,
    ]);
    expect(
      resolveAnchor(anchor, await reviewPatch(file, patch(file, [21]), "base"))
        .current?.start,
    ).toBe(21);
    expect(
      resolveAnchor(
        anchor,
        await reviewPatch(file, patch(file, [2], "changed"), "base"),
      ).current,
    ).toBeNull();
  });
  it("isolates accounts, installations, repositories and comparisons across reload", async () => {
    const notes = await Promise.all([note(file, "a"), note(second, "b")]);
    expect(saveBook(scope, { ...blank, notes })).toBe(true);

    for (const changed of [
      { reviewer: { ...scope.reviewer, authorId: "other" } },
      { reviewer: { ...scope.reviewer, membershipGeneration: 2 } },
      { storeId: "other" },
      { repository: "/other" },
      { hostId: "new" },
      { projectId: "other" },
      { environmentId: "new" },
      { branch: "branch:other" },
      { target: { type: "commit" as const, sha: "aaaa" } },
    ]) {
      expect(readReview({ ...scope, ...changed })).toEqual(blank);
    }

    expect(readReview(scope).notes).toEqual(notes);
    expect(
      checkoutIdentity(
        { kind: "branch", branchName: "work", headSha: "abc" },
        { type: "commit", sha: "abcd" },
        null,
      )?.baseRef,
    ).toBe("abcd^1");
  });
});

describe("diff note delivery", () => {
  it("reserves one immutable subset, excludes revisions edited during delivery and verifies the receipt", async () => {
    const a = await note(file, "a"),
      b = await note(second, "b"),
      c = await note(second, "c");

    const request = await prepareReview(scope, target, [b, a]);
    expect(
      request.action.kind === "thread-message" &&
        request.action.diffReview?.notes.map((n) => n.id),
    ).toEqual(["a", "b"]);
    saveBook(scope, { ...blank, notes: [a, b, c] });

    const send = {
      notes: [a, b],
      files: [file, second],
      target,
      stillCurrent: () => true,
    };

    let accept!: (receipt: SubmissionReceipt) => void;
    mocks.submit.mockReturnValue(
      new Promise<SubmissionReceipt>((resolve) => {
        accept = resolve;
      }),
    );
    const one = deliverReview(scope, request, send);
    expect(isWebInterfaceRefreshBlocked()).toBe(true);
    await expect(deliverReview(scope, request, send)).rejects.toThrow();
    await waitFor(() => expect(mocks.submit).toHaveBeenCalledTimes(1));
    const pending = readReview(scope);
    expect(pending.pending?.request.submissionId).toBe(request.submissionId);
    expect(() =>
      acknowledgeReview(pending, { ...receipt(request), threadId: "another" }),
    ).toThrow();
    saveBook(scope, {
      ...pending,
      notes: [{ ...a, text: "later", revision: 2 }, b, c],
    });
    accept(receipt(request));
    await one;
    expect(readReview(scope).notes.map((n) => n.text)).toEqual([
      "later",
      "Note c",
    ]);
    expect(readReview(scope).sent.map((n) => n.id)).toEqual(["b"]);
    expect(isWebInterfaceRefreshBlocked()).toBe(false);
  });
  it("does not deliver after a branch change or a patch change", async () => {
    const a = await note(file, "a");
    saveBook(scope, { ...blank, notes: [a] });
    const request = await prepareReview(scope, target, [a]);

    const send = {
      notes: [a],
      files: [file],
      target,
      stillCurrent: () => true,
    };

    mocks.status.mockResolvedValueOnce({
      outcome: "available",
      workspace: {
        checkout: { kind: "branch", branchName: "another", headSha: "base" },
      },
    });
    await expect(deliverReview(scope, request, send)).rejects.toThrow(
      "branch changed",
    );
    mocks.patch.mockResolvedValueOnce({
      outcome: "available",
      patches: [{ path: file.path, patch: patch(file, [47]) }],
    });
    await expect(deliverReview(scope, request, send)).rejects.toThrow(
      "diff changed",
    );
    expect(mocks.submit).not.toHaveBeenCalled();
    expect(readReview(scope).notes).toEqual([a]);
  });
  it("checks the live comparison base before sending branch notes", async () => {
    const branch = {
      ...scope,
      target: { type: "branch_committed" as const, mergeBaseBranch: "main" },
    };

    const a = await note(file, "a");
    const request = await prepareReview(branch, target, [a]);

    saveBook(branch, { ...blank, notes: [a] });
    mocks.status.mockResolvedValueOnce({
      outcome: "available",
      workspace: {
        checkout: { kind: "branch", branchName: "work", headSha: "head" },
        mergeBase: { baseRef: "advanced" },
      },
    });
    await expect(
      deliverReview(branch, request, {
        notes: [a],
        files: [file],
        target,
        stillCurrent: () => true,
      }),
    ).rejects.toThrow("diff changed");
    expect(mocks.status).toHaveBeenCalledWith({
      environmentId: scope.environmentId,
      mergeBaseBranch: "main",
    });
    expect(mocks.submit).not.toHaveBeenCalled();
    expect(readReview(branch).notes).toEqual([a]);
  });

  it("keeps a stale note while delivering the unaffected file and resolves its discussion separately", async () => {
    const a = await note(file, "stale");
    const b = await note(second, "current");

    saveBook(scope, { ...blank, notes: [a, b] });
    mocks.patch.mockImplementation(async ({ paths }: { paths: string[] }) => ({
      outcome: "available",
      patches: paths.map((path) => ({
        path,
        patch: path === file.path ? patch(file, [21, 47]) : patch(second),
      })),
    }));
    mocks.submit.mockImplementation(async (request: SubmitRequest) =>
      receipt(request),
    );
    open();
    fireEvent.click(await screen.findByText(/Review notes · 2/));
    await screen.findByText(/Several lines match/);
    await screen.findByText("1 included · 1 excluded");
    fireEvent.click(screen.getByText("Review selected notes"));
    const destination = screen.getByLabelText(/Destination chat/);

    expect(document.activeElement).toBe(destination);
    fireEvent.change(destination, { target: { value: "thread" } });
    fireEvent.click(screen.getByText("Review selected notes"));
    await screen.findByText(/Excluded · old.ts/);
    fireEvent.click(screen.getByText("Send to chat"));
    await waitFor(() => expect(readReview(scope).notes).toEqual([a]));
    expect(
      mocks.submit.mock.calls[0]?.[0].action.diffReview.notes.map(
        (n: { id: string }) => n.id,
      ),
    ).toEqual(["current"]);
    fireEvent.click(screen.getByText(/Received · 1/));
    fireEvent.click(screen.getByText("Resolve"));
    expect(readReview(scope).sent[0]?.resolved).toBe(true);
    fireEvent.click(screen.getByText("Reopen"));
    expect(readReview(scope).sent[0]?.resolved).toBe(false);
    expect(mocks.submit).toHaveBeenCalledTimes(1);
  });

  it("recovers a lost acknowledgment using only a receipt lookup after remount", async () => {
    const a = await note(file, "a");
    saveBook(scope, { ...blank, notes: [a] });
    const request = await prepareReview(scope, target, [a]);
    mocks.submit
      .mockRejectedValueOnce(new Error("lost"))
      .mockResolvedValueOnce(receipt(request));
    await expect(
      deliverReview(scope, request, {
        notes: [a],
        files: [file],
        target,
        stillCurrent: () => true,
      }),
    ).rejects.toThrow();
    expect(loadBook(scope).notes).toEqual([a]);
    expect(
      JSON.parse(localStorage.getItem(reviewKey(scope))!).pending.request
        .submissionId,
    ).toBe(request.submissionId);
    open();
    await waitFor(() => expect(mocks.submit).toHaveBeenCalledTimes(2));
    expect(mocks.submit.mock.calls[1]?.[0]).toEqual({
      ...request,
      receiptOnly: true,
    });
    expect(readReview(scope).sent[0]?.receipt.queuedMessageId).toBe("message");
    expect(readReview(scope).notes).toEqual([]);
  });
  it("retries the same reviewed payload after a receipt miss without deleting later edits", async () => {
    const a = await note(file, "first");
    const request = await prepareReview(scope, target, [a]);

    saveBook(scope, {
      ...blank,
      notes: [{ ...a, text: "edited while offline", revision: 2 }],
      pending: { request, target, notes: [a] },
    });

    mocks.submit
      .mockRejectedValueOnce(
        Object.assign(new Error("No receipt"), {
          code: "submission_not_received",
        }),
      )
      .mockResolvedValueOnce(receipt(request));
    open();
    fireEvent.click(await screen.findByText(/Review notes · 1/));
    const retry = await screen.findByText("Retry same batch");

    expect(screen.getByText(/Note first/)).toBeTruthy();
    expect(mocks.submit.mock.calls[0]?.[0]).toEqual({
      ...request,
      receiptOnly: true,
    });
    fireEvent.click(retry);
    await waitFor(() => expect(readReview(scope).pending).toBeNull());
    expect(mocks.submit.mock.calls[1]?.[0]).toEqual(request);
    expect(readReview(scope).notes[0]?.text).toBe("edited while offline");
  });

  it("keeps an uncertain result pending when access changes during lookup", async () => {
    const a = await note(file, "a");
    const request = await prepareReview(scope, target, [a]);

    saveBook(scope, {
      ...blank,
      notes: [a],
      pending: { request, target, notes: [a] },
    });
    mocks.submit.mockRejectedValueOnce(
      Object.assign(new Error("Access changed"), {
        code: "review_target_changed",
      }),
    );
    await expect(deliverReview(scope, request)).rejects.toThrow(
      "Access changed",
    );
    expect(readReview(scope).pending?.request).toEqual(request);
    expect(mocks.submit.mock.calls[0]?.[0]?.receiptOnly).toBe(true);
  });

  it("keeps exclusions during a refresh and hides old drafts on account switch", async () => {
    const a = await note(file, "a");
    const b = await note(second, "b");

    saveBook(scope, { ...blank, notes: [a, b] });
    const view = open();

    fireEvent.click(await screen.findByText(/Review notes · 2/));
    fireEvent.click(
      await screen.findByRole("checkbox", { name: /two.ts.*Current/ }),
    );
    expect(screen.getByText("1 included · 1 excluded")).toBeTruthy();
    view.refresh(2);
    await screen.findByRole("checkbox", { name: /two.ts.*Current/ });
    expect(screen.getByText("1 included · 1 excluded")).toBeTruthy();
    mocks.me.mockReturnValue({ data: { userId: "second", relayUserId: null } });
    mocks.contract.mockResolvedValue({
      storeId: "store",
      reviewer: { ...scope.reviewer, authorId: "second" },
    });
    view.refresh(3);
    expect(screen.queryByDisplayValue("Note a")).toBeNull();
    await screen.findByText("Review notes · 0");
    expect(readReview(scope).notes).toEqual([a, b]);
    expect(mocks.submit).not.toHaveBeenCalled();
  });

  it("holds idle refresh when local persistence fails until the save succeeds", async () => {
    const a = await note(file, "a");
    const book = { ...blank, notes: [a] };

    vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => {
      throw new Error("quota");
    });
    expect(saveBook(scope, book)).toBe(false);
    expect(isWebInterfaceRefreshBlocked()).toBe(true);
    expect(loadBook(scope)).toEqual(book);
    expect(saveBook(scope, book)).toBe(true);
    expect(isWebInterfaceRefreshBlocked()).toBe(false);
    expect(readReview(scope)).toEqual(book);
  });

  it("drafts by selection, closes, reopens and sends one reviewed chat message", async () => {
    const view = open();
    await screen.findByText(/Review notes/);
    act(() =>
      view.ref.current?.open(
        file,
        { start: 2, end: 2, side: "deletions" },
        { status: "loaded", patch: patch(file) },
      ),
    );

    const text = await screen.findByRole("textbox", {
      name: /Note on old.ts → new.ts · old 2/,
    });

    expect(document.activeElement).toBe(text);
    fireEvent.change(text, { target: { value: "A line note" } });
    fireEvent.keyDown(text, { key: "Escape" });
    expect(document.activeElement).toBe(screen.getByText("Review notes · 1"));
    expect(readReview(scope).notes[0]?.text).toBe("A line note");
    view.unmount();
    open();
    fireEvent.click(await screen.findByText(/Review notes · 1/));
    const current = await screen.findByRole("checkbox", { name: /Current/ });
    fireEvent.click(current);
    fireEvent.click(screen.getByText("Review selected notes"));
    expect(screen.getByRole("status").textContent).toContain("Select at least");
    fireEvent.click(current);
    fireEvent.change(screen.getByLabelText(/Destination chat/), {
      target: { value: "thread" },
    });
    fireEvent.click(screen.getByText("Review selected notes"));
    await screen.findByRole("heading", { name: "Send 1 to Reviewer?" });
    expect(screen.getByText(/Nothing goes to GitHub/)).toBeTruthy();
    fireEvent.click(screen.getByText("Back to notes"));
    expect(mocks.submit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Review selected notes"));
    mocks.submit.mockImplementation(async (request: SubmitRequest) =>
      receipt(request),
    );
    fireEvent.click(await screen.findByText("Send to chat"));
    await waitFor(() => expect(readReview(scope).notes).toHaveLength(0));
    expect(mocks.submit).toHaveBeenCalledTimes(1);
  });
  it.each([21, 47])(
    "keeps ambiguous notes out of the preview until a reviewer chooses line %s",
    async (line) => {
      const a = await note(file, "a");
      saveBook(scope, { ...blank, notes: [a] });
      mocks.patch.mockResolvedValue({
        outcome: "available",
        patches: [{ path: file.path, patch: patch(file, [21, 47]) }],
      });
      open();
      fireEvent.click(await screen.findByText(/Review notes/));
      await screen.findByText(/Several lines match/);
      fireEvent.click(screen.getByText("Move"));
      expect(document.activeElement).toBe(screen.getByText("Move to line 21"));
      fireEvent.keyDown(screen.getByText("Move to line 21"), { key: "Escape" });
      expect(document.activeElement).toBe(screen.getByText("Move"));
      expect(readReview(scope).notes[0]?.anchor.start).toBe(2);
      fireEvent.click(screen.getByText("Move"));
      fireEvent.click(screen.getByText("Move to line " + line));
      expect(readReview(scope).notes[0]?.anchor.start).toBe(line);
    },
  );
});
