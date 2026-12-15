// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { LinearRulePreview } from "./connector-fields.js";
import { AccessRequestEditor, BotAccessReview } from "./bot-access-review.js";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  BotSourceAdapter,
  BotSourceEvidence,
  BotSourceRegistration,
  ExperimentalPluginRpcHandlerContext,
} from "@omnyo/plugin-sdk";
import { proposedReads } from "./bot-operations.js";
import { createBotAccess, type BotAccessPolicy } from "./bot-access.js";
import { botAccessMigration, scopeFor } from "./bot-access-store.js";
import {
  accessView,
  type AccessRequest,
  type AccessView,
} from "./bot-access-contract.js";

it.each(["github.branch.push", "github.draft.open"])(
  "keeps %s out of proposed reads",
  (operation) => {
    const request = { operation, purpose: "review", required: true };
    expect(
      proposedReads.safeParse([{ ...request, operation: "github.checks.read" }])
        .success,
    ).toBe(true);
    expect(proposedReads.safeParse([request]).success).toBe(false);
  },
);

const owner: ExperimentalPluginRpcHandlerContext = {
  experimental_caller: { kind: "client" },
  callerSurface: "app",
  experimental_signal: new AbortController().signal,
  experimental_callerUser: { role: "owner", userId: "owner" },
  experimental_humanActionContext: {
    sessionId: "session",
    ownerKey: "workspace",
    ownerInteractive: true,
    ownerAdminInteractive: true,
    expiresAt: 5000,
  },
};

function request(projectId = "web", profileId = "reviewer"): AccessRequest {
  return {
    projectId,
    operationId: profileId + "-" + projectId,
    revision: 1,
    required: true,
    scope: {
      profileId,
      workspaceId: "workspace",
      assignmentId: profileId + "@" + projectId,
      generation: 1,
      assignmentRevision: 1,
      audience: "private",
      hostId: "host",
      operation: "github.checks.read",
      resourceId: "repo-14",
      accountId: "account",
      organizationId: "org",
      purpose: "Explain a failed check",
      unattended: false,
      rule: null,
    },
  };
}

function key({ projectId, operationId, revision }: AccessRequest) {
  return { projectId, operationId, revision };
}

function decision(view: AccessView) {
  return { ...key(view.request), reviewId: view.connection!.reviewId };
}

function target(view: AccessView) {
  return {
    ...key(view.request),
    grantId: view.grant!.id,
    grantRevision: view.grant!.revision,
  };
}

const databases = new Set<Database.Database>();

afterEach(() => {
  cleanup();

  for (const db of databases) if (db.open) db.close();
  databases.clear();
});

function fixture() {
  let db = new Database(":memory:");
  databases.add(db);
  db.exec(botAccessMigration);
  const receipts = new Map<string, string>();

  const state = {
    time: 1000,
    sessionActive: true,
    generation: 1,
    policy: "allowed" as ReturnType<BotAccessPolicy["check"]>,
    evidence: {
      kind: "connected",
      accountId: "account",
      organizationId: "org",
      accountLabel: "Maya",
      resourceLabel: "Web app",
      resourceId: "repo-14",
      connectionRevision: "c1",
      operations: ["github.checks.read", "sentry.issues.summary"],
      validatedAt: 900,
      validUntil: 3000,
    } as BotSourceEvidence,
    registration: "load-one",
    artifact: "digest",
    lost: false,
    source: null as BotSourceRegistration | null,
  };

  const cancel = vi.fn<BotSourceAdapter["cancel"]>(async () => {});

  const read = vi.fn<BotSourceAdapter["read"]>(async (call, authorize) => {
    authorize();
    receipts.set(call.operationKey, "result-" + call.operationKey);

    if (state.lost) throw new Error("Lost response");

    return { receiptId: receipts.get(call.operationKey)! };
  });

  const test = vi.fn<BotSourceAdapter["test"]>(
    async (_scope, _revision, authorize) => authorize(),
  );

  const describe = vi.fn<BotSourceAdapter["describe"]>(
    async () => state.evidence,
  );

  const reconcile = vi.fn<BotSourceAdapter["reconcile"]>(async (call) => {
    const receiptId = receipts.get(call.operationKey);

    return receiptId ? { receiptId } : "unknown";
  });

  const adapter: BotSourceAdapter = {
    contract: "scoped-read-v1",
    describe,
    read,
    test,
    cancel,
    reconcile,
  };

  function open() {
    return createBotAccess({
      db,
      now: () => state.time,
      policy: {
        check: (scope) =>
          scope.generation === state.generation
            ? state.policy
            : "assignment-changed",
      },
      directory: {
        checkScope: () => "allowed",
        activeGrantSession: () => state.sessionActive,
        registerReader: () => {
          throw new Error("Not a registry");
        },
        read: async () => {
          throw new Error("Not an issuer");
        },
        register: () => {
          throw new Error("Not an issuer");
        },
        inspect: (pluginId) =>
          state.source ?? {
            kind: "active",
            pluginId,
            publisher: "Omnyo",
            version: "0.3.10",
            registrationId: state.registration,
            artifact: state.artifact,
            adapter,
          },
      },
    });
  }

  let access = open();

  function reopen() {
    const bytes = db.serialize();
    db.close();
    db = new Database(bytes);
    databases.add(db);
    access = open();
  }

  async function draft(input = request()) {
    const id = await access.handlers.bot_access_save(input, owner);

    return accessView.parse(await access.handlers.bot_access_review(id, owner));
  }

  async function grant(input = request()) {
    const view = await draft(input);

    return accessView.parse(
      await access.handlers.bot_access_allow(
        { ...decision(view), duration: "once", expiresAt: null },
        owner,
      ),
    );
  }

  function call(view: AccessView, operationKey: string) {
    return access.prepare(
      view.grant!.id,
      view.grant!.revision,
      scopeFor("owner", view.request),
      operationKey,
    );
  }

  return {
    get db() {
      return db;
    },
    get access() {
      return access;
    },
    get rpc() {
      return access.handlers;
    },
    state,
    receipts,
    adapter,
    read,
    test,
    cancel,
    describe,
    reconcile,
    reopen,
    draft,
    grant,
    call,
  };
}

describe("bot access", () => {
  it("separates installation, identity, scope, testing, grant and use", async () => {
    const f = fixture();
    const web = await f.draft();
    expect(web.status).toBe("review");
    const sentry = request("mobile");
    sentry.required = false;
    sentry.scope.operation = "sentry.issues.summary";
    sentry.scope.rule = { id: "rule", revision: 2 };
    sentry.scope.unattended = true;
    const archive = request("archive");
    archive.scope.operation = "archive.read";
    archive.required = false;
    expect((await f.draft(archive)).status).toBe("unsupported");

    for (const kind of [
      "missing",
      "disabled",
      "incompatible",
      "unavailable",
    ] as const) {
      f.state.source = { kind, publisher: "Omnyo" };
      expect((await f.draft(sentry)).status).toBe(kind);
      f.reopen();
    }

    f.state.source = null;
    const evidence = f.state.evidence;

    if (evidence.kind !== "connected") throw new Error();

    for (const kind of ["disconnected", "expired", "denied"] as const) {
      f.state.evidence = { kind };
      expect((await f.draft(sentry)).status).toBe(kind);
    }

    f.state.evidence = { ...evidence, organizationId: "other" };
    expect((await f.draft(sentry)).status).toBe("wrong-account");
    f.state.evidence = { ...evidence, accountId: "other" };
    expect((await f.draft(sentry)).status).toBe("wrong-account");
    f.state.evidence = evidence;
    const review = await f.draft(sentry);
    expect(review.grant).toBeNull();

    const ready = await f.rpc.bot_access_allow(
      { ...decision(review), duration: "rule", expiresAt: 1800 },
      owner,
    );

    expect(ready.status).toBe("ready");
    expect(
      await f.access.resolveJob([key(sentry), key(archive)], owner),
    ).toMatchObject({
      ready: true,
      omitted: [{ status: "unsupported" }],
    });
    const once = await f.grant();
    expect(
      (await f.rpc.bot_access_test(decision(once), owner)).grant?.state,
    ).toBe("active");
    expect(f.test).toHaveBeenCalledOnce();
    expect(f.read).not.toHaveBeenCalled();
    const old = f.call(ready, "later");
    f.state.time = 1800;
    await expect(f.access.read(old)).rejects.toThrow();
    expect((await f.draft(sentry)).grant?.state).toBe("expired");
  });

  it("checks admin on each return and refuses a changed draft, missing policy and old host", async () => {
    const f = fixture();
    const admin = owner.experimental_humanActionContext!;

    for (const context of [
      { ...owner, callerSurface: "agent" as const },
      { ...owner, experimental_humanActionContext: null },
      {
        ...owner,
        experimental_humanActionContext: {
          ...admin,
          ownerAdminInteractive: false,
        },
      },
    ]) {
      expect(() => f.rpc.bot_access_save(request(), context)).toThrow();
    }

    await f.draft();
    expect(() =>
      f.rpc.bot_access_save({ ...request(), required: false }, owner),
    ).toThrow();

    for (const opts of [{}, { policy: { check: () => "allowed" as const } }]) {
      const closed = createBotAccess({ db: f.db, now: () => 1000, ...opts });
      expect(
        (await closed.handlers.bot_access_review(key(request()), owner)).status,
      ).toBe("host-unavailable");
    }

    const session = { ...owner };
    const review = await f.draft();
    f.describe.mockImplementationOnce(async () => {
      session.experimental_humanActionContext = null;

      return f.state.evidence;
    });
    await expect(
      f.rpc.bot_access_allow(
        { ...decision(review), duration: "once", expiresAt: null },
        session,
      ),
    ).rejects.toThrow();
    expect((await f.draft()).grant).toBeNull();
  });

  it("never dispatches a post, changed scope, expired evidence or superseded approval", async () => {
    const f = fixture();
    const web = await f.grant();
    const call = f.call(web, "A");

    for (const override of [
      { operation: "github.post" },
      { projectId: "mobile" },
      { profileId: "other" },
      { hostId: "replacement" },
      { resourceId: "other" },
      { generation: 2 },
      { audience: "team" },
      { unattended: true },
      { accountId: "other" },
    ]) {
      await expect(
        f.access.read({ ...call, scope: { ...call.scope, ...override } }),
      ).rejects.toThrow();
    }

    f.state.sessionActive = false;
    await expect(f.access.read(call)).rejects.toThrow();
    f.state.sessionActive = true;
    f.state.policy = "host-policy";
    await expect(f.access.read(call)).rejects.toThrow();
    f.state.policy = "allowed";
    const original = f.state.evidence;

    if (original.kind !== "connected") throw new Error();
    f.state.evidence = { ...original, connectionRevision: "c2" };
    await expect(f.access.read(call)).rejects.toThrow();
    f.state.evidence = { ...original, validUntil: 1000 };
    await expect(f.access.read(call)).rejects.toThrow();
    f.state.evidence = original;
    f.describe.mockImplementationOnce(async () => {
      await f.rpc.bot_access_revoke(target(web), owner);

      return original;
    });
    await expect(f.access.read(call)).rejects.toThrow();
    expect(f.read).not.toHaveBeenCalled();
    f.reopen();
    expect((await f.draft()).grant?.state).toBe("revoked");
    f.state.generation++;
    expect(
      (
        await f.draft({
          ...request(),
          revision: 2,
          scope: { ...request().scope, generation: 2 },
        })
      ).grant,
    ).toBeNull();
  });

  it.each([
    ["A", "B"],
    ["B", "A"],
  ])(
    "reserves only %s, holds %s and recovers the first receipt after reopen",
    async (winner, loser) => {
      const f = fixture();
      const web = await f.grant();
      f.state.lost = true;
      const first = f.call(web, winner);
      const second = f.call(web, loser);

      const both = await Promise.allSettled([
        f.access.read(first),
        f.access.read(second),
      ]);

      expect(both).toMatchObject([
        { status: "fulfilled", value: { state: "held" } },
        { status: "rejected" },
      ]);
      expect(f.read).toHaveBeenCalledOnce();
      f.reopen();
      expect((await f.draft()).status).toBe("reserved");
      f.reconcile.mockResolvedValueOnce("unknown");
      expect(await f.access.read(first)).toEqual({ state: "held" });
      await expect(f.access.read(second)).rejects.toThrow();
      expect(await f.access.read(first)).toEqual({
        state: "completed",
        receiptId: "result-" + winner,
      });
      f.reopen();
      expect(await f.access.read(first)).toMatchObject({
        receiptId: "result-" + winner,
      });
      expect(f.read).toHaveBeenCalledOnce();
      f.state.registration = "deferred-replacement";
      f.state.artifact = "different";
      await expect(f.access.read(first)).rejects.toThrow();
      f.state.registration = "rolled-back";
      f.state.artifact = "digest";
      f.reopen();
      expect(await f.access.read(first)).toEqual({
        state: "completed",
        receiptId: "result-" + winner,
      });
      expect(f.read).toHaveBeenCalledOnce();
      expect((await f.draft()).grant?.state).toBe("consumed");
      expect((await f.grant()).grant?.id).not.toBe(web.grant?.id);
    },
  );

  it("fences an in-flight call, requests cancellation, and keeps other projects and bots independent", async () => {
    const f = fixture();

    const web = await f.grant(),
      mobile = await f.grant(request("mobile")),
      other = await f.grant(request("web", "helper"));

    let release!: () => void;
    let announce!: () => void;

    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });

    const started = new Promise<void>((resolve) => {
      announce = resolve;
    });

    f.read.mockImplementationOnce(async (_, authorize) => {
      authorize();
      announce();
      await pending;

      return { receiptId: "late" };
    });
    const active = f.access.read(f.call(web, "key"));
    await started;
    expect(await f.rpc.bot_access_revoke(target(web), owner)).toEqual({
      state: "reconciling",
    });
    expect(f.cancel).toHaveBeenCalledOnce();
    expect((await f.draft()).grant?.state).toBe("reconciling");
    release();
    await expect(active).rejects.toThrow();
    f.reopen();

    const usage = await f.rpc.bot_access_used_by(
      {
        workspaceId: "workspace",
        organizationId: "org",
        pluginId: "workspace-github",
        accountId: "account",
      },
      owner,
    );

    expect(usage.map((item) => item.grant.id).sort()).toEqual(
      [mobile.grant!.id, other.grant!.id].sort(),
    );

    for (const view of [mobile, other])
      expect(
        await f.access.read(f.call(view, view.request.operationId)),
      ).toMatchObject({ state: "completed" });
  });

  it("rejects a stale grant version at handoff and a retired issuer even without a version bump", async () => {
    const f = fixture();
    const web = await f.grant();
    const before = f.call(web, "A");
    f.describe.mockImplementationOnce(async () => {
      f.db
        .prepare("UPDATE bot_grants SET revision=revision+1 WHERE id=?")
        .run(web.grant!.id);

      return f.state.evidence;
    });
    await expect(f.access.read(before)).rejects.toThrow();
    expect(f.read).not.toHaveBeenCalled();
    const current = await f.draft();
    expect(current.grant?.revision).toBe(2);
    f.state.source = {
      kind: "active",
      pluginId: "workspace-github",
      registrationId: "old",
      version: "0.3.10",
      publisher: "Omnyo",
      artifact: "digest",
      adapter: null,
    };
    expect((await f.draft()).status).toBe("unavailable");
    await expect(
      f.rpc.bot_access_test(decision(current), owner),
    ).rejects.toThrow();
    expect(f.test).not.toHaveBeenCalled();
    f.state.source = null;
    expect((await f.draft()).status).toBe("ready");
  });

  it("discards a late test and a pending allow across same-version replacement and rollback", async () => {
    const f = fixture();
    const review = await f.draft();
    f.describe.mockImplementationOnce(async () => {
      f.state.registration = "load-two";

      return f.state.evidence;
    });
    await expect(
      f.rpc.bot_access_allow(
        { ...decision(review), duration: "once", expiresAt: null },
        owner,
      ),
    ).rejects.toThrow();
    expect((await f.draft()).grant).toBeNull();
    const web = await f.grant();
    f.test.mockImplementationOnce(async (_, __, authorize) => {
      authorize();
      f.state.registration = "load-three";
    });
    await expect(f.rpc.bot_access_test(decision(web), owner)).rejects.toThrow();
    expect((await f.draft()).grant?.state).toBe("active");
    f.state.artifact = "changed";
    expect((await f.draft()).status).toBe("review");
    await f.rpc.bot_access_revoke(target(web), owner);
    f.state.artifact = "digest";
    f.reopen();
    expect((await f.draft()).grant?.state).toBe("revoked");
  });
});

async function accessPanel(intake = false) {
  const f = fixture();
  const input = request();
  input.scope.operation = "sentry.issues.summary";

  if (intake) {
    input.scope.operation = "github.events.receive";
    input.scope.unattended = true;
    input.scope.rule = { id: "investigate", revision: 2 };

    if (f.state.evidence.kind === "connected")
      f.state.evidence = {
        ...f.state.evidence,
        operations: [input.scope.operation],
      };
  }

  await f.draft(input);

  const close = vi.fn(),
    open = vi.fn();

  const review = vi.fn(async (data: ReturnType<typeof key>) =>
    f.rpc.bot_access_review(data, owner),
  );

  const show = () =>
    render(
      <BotAccessReview
        draft={key(input)}
        open={open}
        select={vi.fn()}
        close={close}
        actions={{
          save: async (input) => f.rpc.bot_access_save(input, owner),
          usedBy: async (input) => f.rpc.bot_access_used_by(input, owner),
          review,
          allow: async (data) => f.rpc.bot_access_allow(data, owner),
          test: async (data) => f.rpc.bot_access_test(data, owner),
          revoke: async (data) => f.rpc.bot_access_revoke(data, owner),
        }}
      />,
    );

  const click = async (name: string) =>
    fireEvent.click(await screen.findByRole("button", { name }));

  return { f, input, show, review, open, close, click };
}

it("requires a dated connector grant and never exposes it as a read", async () => {
  const { f, show, input, click } = await accessPanel(true);
  show();
  await click("Allow for this rule");
  const field = screen.getByLabelText("Access expires");
  expect(document.activeElement).toBe(field);
  expect((await f.draft(input)).grant).toBeNull();
  fireEvent.change(field, { target: { value: "2040-01-01T10:00" } });
  await click("Allow for this rule");
  await screen.findByText(/Grant · active/);
  const granted = await f.draft(input);
  expect(granted.grant?.duration).toBe("rule");
  expect(screen.queryByText("Test read")).toBeNull();
  expect(() => f.call(granted, "read")).toThrow();
  await expect(
    f.rpc.bot_access_test(decision(granted), owner),
  ).rejects.toThrow();
  expect(f.test).not.toHaveBeenCalled();
  await click("Revoke");
  await screen.findByText(/Grant · revoked/);
  f.reopen();
  expect((await f.draft(input)).grant?.state).toBe("revoked");
});

it("preserves the draft when the owner cancels installation or connection and rejects the wrong organization", async () => {
  const { f, input, show, open, close, click } = await accessPanel();
  f.state.source = { kind: "missing", publisher: "Omnyo" };
  const missing = show();
  expect(await screen.findByText(/whole workspace/u)).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByRole("heading"));
  await click("Review installation");
  expect(open).toHaveBeenCalledWith(
    expect.stringContaining(
      "/plugins/sentry?botProject=web&botOperation=reviewer-web&botRevision=1&listing=omnyo-official",
    ),
  );
  await click("Cancel");
  missing.unmount();
  f.reopen();
  f.state.source = null;
  const connected = f.state.evidence;
  f.state.evidence = { kind: "disconnected" };
  const signingIn = show();
  await click("Review connection");
  expect(open).toHaveBeenLastCalledWith(
    expect.stringContaining("configure=sentry"),
  );
  await click("Cancel");
  signingIn.unmount();
  f.state.evidence = connected;

  if (connected.kind !== "connected") throw new Error("Missing account");
  f.state.evidence = { ...connected, organizationId: "other" };
  const wrong = show();
  expect(
    await screen.findByText(/account or organization changed/),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Allow once" })).toBeNull();
  wrong.unmount();
  f.state.evidence = connected;
  expect(close).toHaveBeenCalledTimes(2);
  expect((await f.draft(input)).grant).toBeNull();
  expect(f.read).not.toHaveBeenCalled();
});

it("blocks an unknown response version and recovers the saved review without granting on Escape", async () => {
  const { f, input, review, show, close, click } = await accessPanel();
  const nextVersion = await f.draft(input);
  review.mockResolvedValueOnce(Object.assign({}, nextVersion, { version: 2 }));
  const reviewing = show();
  await screen.findByText(/Cannot verify this request/u);
  expect(screen.queryByRole("button", { name: "Allow once" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Test read" })).toBeNull();
  await click("Check again");
  await screen.findByText(/Maya/u);
  expect(screen.getByText(/Web app/u)).toBeTruthy();
  fireEvent.keyDown(screen.getByRole("heading"), { key: "Escape" });
  expect(close).toHaveBeenCalledOnce();
  reviewing.unmount();
  expect((await f.draft(input)).grant).toBeNull();
});

it("withholds actions for a newer operation or incomplete connection proof", async () => {
  const { f, input, review, show, click } = await accessPanel();
  const current = await f.draft(input);
  const scope = { ...input.scope, operation: "sentry.new.read" };

  review.mockResolvedValueOnce({
    ...current,
    request: { ...input, scope },
  });
  review.mockResolvedValueOnce({
    ...current,
    connection: { ...current.connection!, reviewId: "" },
  });
  show();

  for (const reason of ["unknown operation", "missing review id"]) {
    await screen.findByText(/Cannot verify this request/u);
    expect(
      screen.queryByRole("button", { name: "Allow once" }),
      reason,
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Test read" }),
      reason,
    ).toBeNull();
    await click("Check again");
  }

  expect(
    await screen.findByRole("button", { name: "Allow once" }),
  ).toBeTruthy();
  expect((await f.draft(input)).grant).toBeNull();
  expect(f.test).not.toHaveBeenCalled();
  expect(f.read).not.toHaveBeenCalled();
});

it("retries a failed test without consuming the one-time grant and revokes only the reviewed read", async () => {
  const { f, input, show, click } = await accessPanel();
  show();
  await click("Allow once");
  f.test.mockRejectedValueOnce(new Error("Connection changed"));
  await click("Test read");
  expect(
    await screen.findByText(/Read test could not be verified/),
  ).toBeTruthy();
  await click("Check again");
  await click("Test read");
  await waitFor(() =>
    expect(screen.getByRole("status").textContent).toContain(
      "Read test passed",
    ),
  );
  expect((await f.draft(input)).grant?.state).toBe("active");
  await click("Revoke");
  await waitFor(() =>
    expect(screen.getByRole("status").textContent).toContain("Access revoked"),
  );
  expect(f.read).not.toHaveBeenCalled();
});

it("requires a specific pull before saving a background check request and keeps watching separate", async () => {
  const input = request();
  const save = vi.fn(async (value: AccessRequest) => key(value));
  const select = vi.fn();
  render(<AccessRequestEditor request={input} save={save} select={select} />);

  const toggle = screen.getByRole("checkbox", {
    name: /Allow background checks/,
  });

  expect(toggle).toHaveProperty("checked", false);
  fireEvent.click(toggle);
  const submit = screen.getByRole("button", { name: "Review request" });
  fireEvent.click(submit);
  const resource = screen.getByLabelText("Resource ID");
  expect(document.activeElement).toBe(resource);
  expect(screen.getByRole("status").textContent).toContain(
    "github:37:acme/web#84",
  );
  expect(save).not.toHaveBeenCalled();
  fireEvent.change(resource, { target: { value: "github:37:acme/web#84" } });
  fireEvent.click(submit);
  await waitFor(() => expect(select).toHaveBeenCalledOnce());
  expect(save.mock.calls[0]?.[0].scope).not.toHaveProperty("connector");
  expect(save).toHaveBeenCalledWith({
    ...input,
    scope: {
      ...input.scope,
      unattended: true,
      resourceId: "github:37:acme/web#84",
    },
  });
});

it("requires a manual PR review grant distinct from private Ask or event access", async () => {
  const input = request();
  const save = vi.fn(async (value: AccessRequest) => key(value));
  render(<AccessRequestEditor request={input} save={save} select={vi.fn()} />);
  fireEvent.change(screen.getByLabelText("Read operation"), {
    target: { value: "github.diff.read" },
  });
  fireEvent.click(
    screen.getByLabelText("Allow this read for reviewed event rules"),
  );
  fireEvent.click(screen.getByLabelText("Use only for manual PR review"));
  expect(
    screen.queryByLabelText("Allow this read for reviewed event rules"),
  ).toBeNull();

  for (const [label, value] of [
    ["Account ID", "personal:9"],
    ["Organization ID", "42"],
    ["Resource ID", "github:37:acme/web#84"],
  ] as const)
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  fireEvent.click(screen.getByRole("button", { name: "Review request" }));
  await waitFor(() => expect(save).toHaveBeenCalledOnce());
  expect(save.mock.calls[0]?.[0].scope).toMatchObject({
    operation: "github.diff.read",
    purpose: "private-pr-review",
    unattended: false,
    rule: null,
  });
});

it.each(["github.diff.read", "github.logs.read", "github.reviews.read"])(
  "binds %s to a separate interactive investigation",
  async (operation) => {
    const input = request();
    const save = vi.fn(async (value: AccessRequest) => key(value));
    const select = vi.fn();
    render(<AccessRequestEditor request={input} save={save} select={select} />);
    fireEvent.change(screen.getByLabelText("Read operation"), {
      target: { value: operation },
    });

    for (const [label, value] of [
      ["Account ID", "personal:9"],
      ["Organization ID", "42"],
      ["Resource ID", "github:37:acme/web#84"],
    ] as const) {
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    }

    expect(screen.queryByLabelText("Purpose")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Review request" }));
    await waitFor(() => expect(select).toHaveBeenCalledOnce());
    expect(save.mock.calls[0]?.[0].scope).toMatchObject({
      operation,
      purpose:
        operation === "github.reviews.read" ? "private-review" : "private-ask",
      unattended: false,
      rule: null,
    });
  },
);

it.each(["private.ask", "schedule.input"])(
  "keeps %s background access scoped to the chosen resource",
  async (operation) => {
    const input = request();
    const save = vi.fn(async (value: AccessRequest) => key(value));
    const select = vi.fn();
    render(<AccessRequestEditor request={input} save={save} select={select} />);
    fireEvent.change(screen.getByLabelText("Read operation"), {
      target: { value: operation },
    });

    if (operation === "private.ask") {
      const toggle = screen.getByRole("checkbox", {
        name: /Scheduled questions/,
      });

      expect(toggle).toHaveProperty("checked", false);
      fireEvent.click(toggle);
      fireEvent.change(screen.getByLabelText("Account ID"), {
        target: { value: "included" },
      });
    } else {
      fireEvent.change(screen.getByLabelText("Resource ID"), {
        target: { value: "thread#msg=2" },
      });
    }

    fireEvent.click(screen.getByRole("button", { name: "Review request" }));
    await waitFor(() => expect(select).toHaveBeenCalledOnce());
    expect(save.mock.calls[0]?.[0].scope).toMatchObject({
      operation,
      unattended: true,
      rule: null,
      ...(operation === "private.ask"
        ? {
            purpose: "private-ask",
            accountId: "included",
            organizationId: "account-pool",
            resourceId: input.projectId,
          }
        : {
            purpose: "source-read",
            accountId: "workspace",
            organizationId: input.projectId,
            resourceId: "thread#msg=2",
          }),
    });
  },
);

it("never silently broadens a linked Sentry permission to an event rule", async () => {
  const input = request();
  const save = vi.fn(async (value: AccessRequest) => key(value));
  const select = vi.fn();
  render(
    <AccessRequestEditor
      rules={[{ id: "job", name: "Daily", revision: 1 }]}
      request={input}
      save={save}
      select={select}
    />,
  );
  fireEvent.change(screen.getByLabelText("Read operation"), {
    target: { value: "sentry.issues.summary" },
  });

  for (const [label, value] of [
    ["Account ID", "acme"],
    ["Organization ID", "acme"],
    ["Resource ID", "42"],
  ] as const) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  }

  const rule = screen.getByRole("combobox", { name: "Limit to a linked rule" });
  fireEvent.change(rule, { target: { value: "job" } });
  fireEvent.click(screen.getByRole("checkbox", { name: /event rules/ }));
  const review = screen.getByRole("button", { name: "Review request" });
  fireEvent.click(review);
  expect(save).not.toHaveBeenCalled();
  expect(screen.getByRole("status").textContent).toMatch(/linked schedule/);
  fireEvent.change(rule, { target: { value: "" } });
  fireEvent.click(review);
  await waitFor(() => expect(select).toHaveBeenCalledOnce());
  expect(save.mock.calls[0]?.[0].scope).toMatchObject({
    operation: "sentry.issues.summary",
    rule: null,
    unattended: true,
    resourceId: "42",
  });
});

it("previews only the selected Linear triggers in the access editor before enabling", async () => {
  const input = request();
  input.scope.operation = "linear.events.receive";
  input.scope.connector = {
    installationId: "install",
    connectionId: "inbox",
    credentialKey: "reader",
    actors: ["mia"],
    events: ["entered"],
    details: {
      transport: "poll",
      assigneeId: "alex",
      statusIds: "review",
      clientId: "client",
    },
  };
  const save = vi.fn(async (value: AccessRequest) => key(value));
  const select = vi.fn();

  const { rerender } = render(
    <AccessRequestEditor request={input} save={save} select={select} />,
  );

  expect(screen.getByLabelText("Enters a selected status")).toHaveProperty(
    "checked",
    true,
  );
  fireEvent.click(screen.getByLabelText("Issue created"));
  fireEvent.click(screen.getByLabelText("Direct mention of the app"));
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Review request" }));
  await waitFor(() => expect(select).toHaveBeenCalledOnce());
  const scope = save.mock.calls[0]![0].scope;
  expect(scope.connector?.events).toEqual(["created", "mentioned", "entered"]);
  rerender(<LinearRulePreview scope={scope} />);
  expect(screen.getByText(/The first sync sets a baseline/)).toBeTruthy();
  expect(screen.getByText(/already in a selected status/)).toBeTruthy();
  expect(screen.getByText("Enters a selected status · review")).toBeTruthy();
  expect(screen.queryByText("Assigned to the selected user")).toBeNull();
});
