import { inspectProfileSource } from "./profile-package.js";
import golden from "../workflow-fixtures/weekly-content-feed.json" with { type: "json" };
import { describe, expect, it } from "vitest";
import { assertJsonLimits } from "./workflow-package-data.js";
import { inspectWorkflowPackage } from "./workflow-package.js";

const pkg = {
  schemaVersion: 1,
  revision: 1,
  title: "Mosslight Workshop",
  description: "Fictional setup",
  inputs: [
    {
      id: "startup",
      label: "Startup",
      type: "text",
      default: "Mosslight Workshop",
    },
  ],
  trigger: { kind: "manual" },
  flow: {
    kind: "graph",
    engine: "restricted",
    startStepId: "draft",
    steps: [
      {
        kind: "model",
        id: "draft",
        prompt: "Use supplied evidence.",
        nextStepId: "export",
      },
      { kind: "export", id: "export" },
    ],
  },
  skills: [
    {
      id: "mosslight.draft",
      title: "Draft",
      body: "Use only the supplied facts.",
    },
  ],
  layout: [{ stepId: "draft", x: 10, y: 20 }],
};

const encode = (input: string) => new TextEncoder().encode(input);

const inspect = (input: unknown) =>
  inspectWorkflowPackage(encode(JSON.stringify(input)));

describe("portable workflow package", () => {
  it("shares the Weekly Content Feed digests with the execution owner", async () => {
    const result = await inspect(golden);
    expect(result.packageDigest).toBe(
      "95c025bcf1ad32734e69fd000ca17abcba70b5508a8a57c760456d566133e5c5",
    );
    expect(result.executionDigest).toBe(
      "db57516adbc126d4a0817f6e056975d2a9417668d146bfd8cd340cff83260725",
    );
  });

  it("pins canonical and executable digests separately", async () => {
    const original = await inspect(pkg);

    const res = await inspect({
      ...pkg,
      layout: [{ stepId: "draft", x: 11, y: 20 }],
      senderLabel: "Unverified",
    });

    expect(res.packageDigest).not.toBe(original.packageDigest);
    expect(res.executionDigest).toBe(original.executionDigest);
    expect(
      (await inspectWorkflowPackage(original.canonicalBytes)).packageDigest,
    ).toBe(original.packageDigest);
    expect(
      (
        await inspect({
          ...pkg,
          skills: [{ ...pkg.skills[0], body: "Changed rules." }],
        })
      ).executionDigest,
    ).not.toBe(original.executionDigest);
  });

  it.each([
    { ...pkg, shell: "unexpected" },
    { ...pkg, flow: { kind: "command", path: "/tmp/task" } },
    {
      ...pkg,
      skills: [{ ...pkg.skills[0], body: "---\nallowed-tools: Bash\n---" }],
    },
    { ...pkg, skills: [{ ...pkg.skills[0], body: "Run $(anything)" }] },
    { ...pkg, skills: [{ ...pkg.skills[0], id: "../draft" }] },
    { ...pkg, skills: [...pkg.skills, ...pkg.skills] },
    { ...pkg, layout: [{ stepId: "absent", x: 0, y: 0 }] },
    { ...pkg, inputs: [{ ...pkg.inputs[0], default: "\ud800" }] },
  ])("rejects a malformed or unsafe portable document", async (input) => {
    await expect(inspect(input)).rejects.toThrow();
  });

  it("preserves quoted text and literal backslashes in package values", async () => {
    const value = 'Read "draft" from C:\\notes\\{weekly}[0].';

    const result = await inspect({
      ...pkg,
      inputs: [{ ...pkg.inputs[0], default: value }],
    });

    expect(result.package.inputs[0]?.default).toBe(value);
  });

  it("accepts 16 JSON levels and rejects a 17th", () => {
    const text =
      '{"entries":' + "[".repeat(15) + '"draft"' + "]".repeat(15) + "}";

    expect(() => assertJsonLimits(text)).not.toThrow();
    expect(() => assertJsonLimits("[" + text + "]")).toThrow(
      "nesting exceeds 16 levels",
    );
  });

  it("rejects duplicate escaped JSON keys before canonicalization", async () => {
    const text = JSON.stringify(pkg).replace(
      '"revision":1',
      '"revision":1,"revi\\u0073ion":2',
    );

    await expect(inspectWorkflowPackage(encode(text))).rejects.toThrow(
      "duplicate JSON key",
    );
  });
});

const envelope = {
  kind: "omnyo-profile",
  schemaVersion: 1,
  packageId: "triage",
  revision: 3,
  profile: {
    role: "Sort reports.\n",
    name: "Triage",
    handle: "triage",
    capabilities: ["issues.read"],
    skills: [
      {
        id: "issues.group",
        version: "1.0.0",
        sha256: "ab".repeat(32),
        required: true,
      },
    ],
    schedules: [
      {
        id: "morning",
        hostTarget: "local",
        trigger: {
          kind: "weekly",
          weekday: 1,
          time: "09:00",
          timezone: "Europe/Berlin",
        },
      },
    ],
  },
  workflow: { ...pkg, skills: [], inputs: [] },
};

const portable = (value: unknown) =>
  inspectProfileSource({ kind: "package", text: JSON.stringify(value) });

describe("portable profiles", () => {
  it("preserves profile IDs with hyphens, dots and colons", async () => {
    const packageId = "triage--:ops._read-";
    const result = await portable({ ...envelope, packageId });

    expect(result.manifest.packageId).toBe(packageId);
    await expect(
      portable({ ...envelope, packageId: "triage:" }),
    ).rejects.toThrow();
  });

  it("pins components independently and leaves v1 strict", async () => {
    const first = await portable(envelope);
    const again = await portable(JSON.parse(first.text));
    expect(again).toEqual({ ...first, sourceDigest: first.packageDigest });
    expect(again.sourceDigest).not.toBe(first.sourceDigest);
    expect(await portable(envelope)).toEqual(first);

    const edit = await portable({
      ...envelope,
      profile: { ...envelope.profile, role: "Group reports." },
    });

    expect(edit.packageDigest).not.toBe(first.packageDigest);
    expect(edit.components.workflow).toBe(first.components.workflow);
    expect(edit.components.role).not.toBe(first.components.role);
    await expect(
      inspect({ ...pkg, profile: envelope.profile }),
    ).rejects.toThrow();
    await expect(inspect(envelope)).rejects.toThrow();
  });

  it.each([
    { ...envelope, command: "ignored" },
    { ...envelope, workflow: pkg },
    {
      ...envelope,
      workflow: {
        ...pkg,
        skills: [],
        flow: { kind: "script-requirement", description: "script" },
      },
    },
    {
      ...envelope,
      workflow: {
        ...pkg,
        skills: [],
        flow: { ...pkg.flow, startStepId: "absent" },
      },
    },
    ...[
      { handle: "luna" },
      { name: "Luna" },
      { grants: [] },
      { memory: "private" },
      { pluginUrl: "example" },
      { role: "password = private-marker" },
      { role: "\ud800" },
      { role: "command: private-marker" },
      { skills: [{ ...envelope.profile.skills[0], version: "latest" }] },
      { skills: [{ ...envelope.profile.skills[0], id: "../foo" }] },
      { schedules: [{ ...envelope.profile.schedules[0], enabled: true }] },
      {
        schedules: [
          { ...envelope.profile.schedules[0], trigger: { kind: "monthly" } },
        ],
      },
    ].map((fields) => ({
      ...envelope,
      profile: { ...envelope.profile, ...fields },
    })),
  ])("rejects unsafe data without echoing any source", async (value) => {
    await expect(portable(value)).rejects.toThrow(
      /^Unsupported or sensitive profile/,
    );
  });
  it.each(["markdown", "orca"] as const)(
    "reads only the exact %s role",
    async (kind) => {
      const text = "  Sort reports.\r\n";
      const result = await inspectProfileSource({ kind, text });
      expect(result.manifest.profile).toEqual({
        role: text,
        skills: [],
        capabilities: [],
        schedules: [],
      });
      await expect(
        inspectProfileSource({ kind, text: "é".repeat(131073) }),
      ).rejects.toThrow("256 KiB");
      await expect(
        inspectProfileSource({ kind, text: "---\nhooks: unsafe\n---" }),
      ).rejects.toThrow();
    },
  );
  it("rejects duplicate keys and invalid UTF-8 before parsing", async () => {
    const text = JSON.stringify(envelope).replace(
      '"revision":3',
      '"revision":3,"revi\\u0073ion":4',
    );

    await expect(
      inspectProfileSource({ kind: "package", text }),
    ).rejects.toThrow();
    await expect(
      inspectProfileSource({ kind: "markdown", text: "\ud800" }),
    ).rejects.toThrow();
  });
});
