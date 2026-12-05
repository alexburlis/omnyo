import { compile } from "tailwindcss";
import { expect, it } from "vitest";
import { CONTROL_PRESS_FEEDBACK } from "@omnyo/shared-ui/motion";
import { buttonVariants } from "@omnyo/shared-ui/button";
import { cn } from "@omnyo/shared-ui/lib/utils";

it("compiles press feedback into fine-pointer paint and coarse-pointer scale", async () => {
  const compiled = await compile("@tailwind utilities;");

  const fine = CONTROL_PRESS_FEEDBACK.split(" ").filter((token) =>
    token.startsWith("pointer-fine:"),
  );

  const coarse = CONTROL_PRESS_FEEDBACK.split(" ").filter((token) =>
    token.startsWith("pointer-coarse:"),
  );

  expect(fine).toHaveLength(1);
  expect(coarse).toHaveLength(1);
  const fineCss = compiled.build(fine);
  expect(fineCss).toContain("@media (pointer: fine)");
  expect(fineCss).toContain("background-image:");
  expect(fineCss).not.toContain("background-color:");
  expect(fineCss).not.toMatch(/\bscale:/u);
  const coarseCompiled = await compile("@tailwind utilities;");
  const coarseCss = coarseCompiled.build(coarse);
  expect(coarseCss).toContain("@media (pointer: coarse)");
  expect(coarseCss).toContain("scale:");
  expect(coarseCss).not.toContain("background-image:");
  const merged = cn(buttonVariants()).split(" ");
  expect(merged).toContain("bg-control-primary");
  expect(merged).toContain(fine[0]);
});
