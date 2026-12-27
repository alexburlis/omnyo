import { describe, expect, it } from "vitest";
import {
  isCuratedSkillMentionResource,
  promptMentionIconName,
  promptMentionPillClassName,
  promptMentionPillParts,
  promptMentionPillVariant,
} from "./prompt-mention-display";

describe("promptMentionIconName", () => {
  it("uses distinct icons for threads, projects, and sections", () => {
    expect(
      promptMentionIconName({
        kind: "thread",
        threadId: "thr_test",
        label: "Test thread",
      }),
    ).toBe("UserRound");
    expect(
      promptMentionIconName({
        kind: "project",
        projectId: "proj_test",
        label: "Test project",
      }),
    ).toBe("Folder");
    expect(
      promptMentionIconName({
        kind: "section",
        sectionId: "sec_test",
        label: "Test section",
      }),
    ).toBe("SectionAdd");
  });
});

describe("command and skill pill display helpers", () => {
  const slashCommand = {
    kind: "command" as const,
    trigger: "/" as const,
    name: "deploy",
    source: "command" as const,
    origin: "user" as const,
    label: "deploy",
    argumentHint: null,
  };

  const dollarSkill = {
    kind: "command" as const,
    trigger: "$" as const,
    name: "seo-roast",
    source: "skill" as const,
    origin: "user" as const,
    label: "seo-roast",
    argumentHint: null,
  };

  const slashSkill = {
    kind: "command" as const,
    trigger: "/" as const,
    name: "review",
    source: "skill" as const,
    origin: "project" as const,
    label: "review",
    argumentHint: null,
  };

  const curatedOnceSkill = {
    kind: "plugin" as const,
    pluginId: "skill-discovery",
    itemId: "curated-skill:abc123",
    label: "Use once: pdf",
  };

  const threadResource = {
    kind: "thread" as const,
    threadId: "thr_1",
    label: "Thread",
  };

  const pathResource = {
    kind: "path" as const,
    source: "workspace" as const,
    entryKind: "file" as const,
    path: "src/index.ts",
    label: "index.ts",
  };

  const projectResource = {
    kind: "project" as const,
    projectId: "proj_1",
    label: "Omnyo",
  };

  it("classifies variants and curated skills accurately", () => {
    expect(promptMentionPillVariant(slashCommand)).toBe("command");
    expect(promptMentionPillVariant(dollarSkill)).toBe("skill");
    expect(promptMentionPillVariant(slashSkill)).toBe("skill");
    expect(promptMentionPillVariant(curatedOnceSkill)).toBe("skill");
    expect(isCuratedSkillMentionResource(curatedOnceSkill)).toBe(true);
    expect(isCuratedSkillMentionResource(slashSkill)).toBe(false);
    expect(promptMentionPillVariant(threadResource)).toBe("default");
    expect(promptMentionPillVariant(pathResource)).toBe("default");
    expect(promptMentionPillVariant(projectResource)).toBe("default");
  });

  it("returns distinct pill classes with rounded-md and monospace for commands and skills", () => {
    const cmdClass = promptMentionPillClassName(slashCommand);
    const skillClass = promptMentionPillClassName(dollarSkill);
    const defaultClass = promptMentionPillClassName(threadResource);

    expect(cmdClass).toContain("prompt-mention-pill--command");
    expect(cmdClass).toContain("rounded-md");
    expect(cmdClass).toContain("font-mono");
    expect(cmdClass).not.toContain("rounded-full");

    expect(skillClass).toContain("prompt-mention-pill--skill");
    expect(skillClass).toContain("rounded-md");
    expect(skillClass).toContain("font-mono");
    expect(skillClass).not.toContain("rounded-full");

    expect(defaultClass).toContain("rounded-full");
    expect(defaultClass).not.toContain("prompt-mention-pill--command");
    expect(defaultClass).not.toContain("prompt-mention-pill--skill");
  });

  it("splits trigger, label, and kindTag cleanly", () => {
    expect(promptMentionPillParts(slashCommand)).toEqual({
      trigger: "/",
      label: "deploy",
      kindTag: "Command",
    });
    expect(promptMentionPillParts(dollarSkill)).toEqual({
      trigger: "$",
      label: "seo-roast",
      kindTag: "Skill",
    });
    expect(promptMentionPillParts(slashSkill)).toEqual({
      trigger: "/",
      label: "review",
      kindTag: "Skill",
    });
    expect(
      promptMentionPillParts({ ...slashCommand, label: "/deploy" }),
    ).toEqual({
      trigger: null,
      label: "/deploy",
      kindTag: "Command",
    });
    expect(promptMentionPillParts(curatedOnceSkill)).toEqual({
      trigger: null,
      label: "pdf",
      kindTag: "Skill · once",
    });
    expect(
      promptMentionPillParts({ ...curatedOnceSkill, label: "pdf" }),
    ).toEqual({
      trigger: null,
      label: "pdf",
      kindTag: "Skill",
    });
    expect(promptMentionPillParts(pathResource)).toEqual({
      trigger: null,
      label: "index.ts",
      kindTag: null,
    });
  });
});
