import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { COARSE_POINTER_TEXT_BASE_CLASS } from "@omnyo/shared-ui/coarse-pointer-sizing";

const REPO_ROOT = resolve(__dirname, "../../../../..");

describe("coarse-pointer >=16px input font-size guardrails (ENG-07)", () => {
  it("applies pointer-coarse:text-base at all viewport widths without max-md cap", () => {
    expect(COARSE_POINTER_TEXT_BASE_CLASS).toContain(
      "pointer-coarse:text-base",
    );
    expect(COARSE_POINTER_TEXT_BASE_CLASS).not.toContain("max-md:");
  });

  it("defines un-width-capped @media (pointer: coarse) --text-base and xterm 16px rules in theme.css", () => {
    const css = readFileSync(
      resolve(REPO_ROOT, "apps/app/src/components/ui/theme.css"),
      "utf8",
    );

    expect(css).toMatch(
      /@media\s*\(pointer:\s*coarse\)\s*\{[^}]*--text-base:\s*1rem;/u,
    );
    expect(css).toMatch(
      /@media\s*\(pointer:\s*coarse\)\s*\{[\s\S]*\.xterm-helper-textarea\s*\{[^}]*font-size:\s*16px\s*!important;/u,
    );
  });

  it("applies pointer-coarse:text-base to question-form, branch prefix, and speed-allowance controls", () => {
    const questionForm = readFileSync(
      resolve(
        REPO_ROOT,
        "packages/shared-ui/src/components/ui/question-form.tsx",
      ),
      "utf8",
    );

    const generalSettings = readFileSync(
      resolve(
        REPO_ROOT,
        "apps/app/src/components/settings/GeneralSettingsPage.tsx",
      ),
      "utf8",
    );

    const speedAllowance = readFileSync(
      resolve(
        REPO_ROOT,
        "plugins/account-usage/components/speed-allowance.tsx",
      ),
      "utf8",
    );

    expect(questionForm).toContain("COARSE_POINTER_TEXT_BASE_CLASS");
    expect(generalSettings).toContain("pointer-coarse:text-base");
    expect(speedAllowance).toContain("pointer-coarse:text-base");
  });
});
