import assert from "node:assert/strict";
import { createRequire, registerHooks } from "node:module";
import { pathToFileURL } from "node:url";
import { catalog, response, skill, workflow } from "./marketplace-fixture.mjs";

const [testingLibraryPath, jsdomPath] = process.argv.slice(2);

assert.ok(
  testingLibraryPath && jsdomPath,
  "Pass installed @testing-library/react and jsdom module paths.",
);

const require = createRequire(import.meta.url);

const sharedReact = new Map(
  [
    "react",
    "react/jsx-runtime",
    "react/jsx-dev-runtime",
    "react-dom",
    "react-dom/client",
    "react-dom/test-utils",
  ].map((specifier) => [specifier, pathToFileURL(require.resolve(specifier)).href]),
);

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@testing-library/react")
      return { url: pathToFileURL(testingLibraryPath).href, shortCircuit: true };
    const shared = sharedReact.get(specifier);

    if (shared) return { url: shared, shortCircuit: true };

    return nextResolve(specifier, context);
  },
});

const { JSDOM } = await import(pathToFileURL(jsdomPath).href);

const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "https://app.example.test/",
});

for (const name of [
  "window",
  "document",
  "navigator",
  "Element",
  "HTMLElement",
  "HTMLInputElement",
  "HTMLButtonElement",
  "Node",
  "MutationObserver",
  "EventTarget",
  "NodeFilter",
  "Event",
  "CustomEvent",
  "KeyboardEvent",
  "getComputedStyle",
])
  Object.defineProperty(globalThis, name, { configurable: true, value: dom.window[name] });

window.HTMLElement.prototype.scrollIntoView = () => {};

globalThis.requestAnimationFrame = (callback) => setTimeout(callback, 0);

globalThis.cancelAnimationFrame = clearTimeout;

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const { loadPluginApp, renderSlot } = await import("@omnyo/plugin-sdk/testing/app");

const { act, fireEvent } = await import(pathToFileURL(testingLibraryPath).href);

const reactMod = await import("react");

const reactDomMod = await import("react-dom");

globalThis.__omnyoPluginRuntime = {
  react: reactMod,
  clsx: await import("clsx"),
  tailwindMerge: await import("tailwind-merge"),
  classVarianceAuthority: await import("class-variance-authority"),
  radixContextMenu: await import("@radix-ui/react-context-menu"),
  radixDialog: await import("@radix-ui/react-dialog"),
  radixDropdownMenu: await import("@radix-ui/react-dropdown-menu"),
  radixPopover: await import("@radix-ui/react-popover"),
  radixTooltip: await import("@radix-ui/react-tooltip"),
  sharedUiIcon: { Icon: () => null },
  nativeContextMenu: {
    NativeMenuBridgeContext: reactMod.createContext(null),
    NativeMenuRootContext: reactMod.createContext(null),
  },
  nativePresentation: { useNativePresentation: () => ({ haptic: () => {} }) },
  reactDom: {
    ...reactDomMod,
    default: reactDomMod.default ?? reactDomMod,
    createPortal: reactDomMod.createPortal,
  },
  jsxRuntime: await import("react/jsx-runtime"),
  sonner: await import("sonner"),
  zod: await import("zod"),
};

const app = await loadPluginApp(() => import("../dist/app.js"));

const panel = app.navPanels.find((item) => item.path === "browse");

assert.ok(panel, "The actual built plugin registers Skills.");

assert.deepEqual(
  app.navPanels.map(({ title }) => title),
  ["Skills"],
);

function render(value = response, enabled = true, handler = () => value) {
  dom.window.localStorage.clear();

  const personal = {
    id: "proj_personal",
    name: "Personal",
    kind: "personal",
    sources: [],
  };

  const slot = renderSlot(
    panel,
    { subPath: "" },
    {
      rpc: {
        marketplaceGet: handler,
        libraryGet: () => ({ revision: 0, collections: [], links: [], prompts: [] }),
        packReview: (input) => ({
          ...input,
          scope: input.scope ?? "global",
          reviewId: "84d391db-e26c-4dbe-94a9-92fbb92478ac",
          digest: "a".repeat(64),
          destination: "available",
          receipt: null,
          workspacePath: "/omnyo-data/skills",
          pack: {
            schemaVersion: 1,
            publisher: "omnyo",
            slug: skill.slug,
            version: "1.0.0",
            title: skill.title,
            description: skill.summary,
            license: skill.license,
            skills: [
              {
                id: skill.slug,
                files: [
                  {
                    path: "SKILL.md",
                    content: `---\nname: ${skill.slug}\ndescription: ${skill.summary}\n---\n`,
                  },
                ],
              },
            ],
            prompts: [],
          },
        }),
        catalogGet: () => ({
          generation: "a".repeat(64),
          entries: [
            {
              id: response.reviewedSkills[skill.slug],
              name: skill.slug,
              publisher: skill.publisher,
              description: skill.summary,
              sourceUrl: skill.sourceUrl,
              license: skill.license,
              useOnce: false,
            },
          ],
        }),
      },
      sdk: {
        plugins: {
          list: async () => ({ plugins: [{ id: "workspace-github", enabled, hasSettings: true }] }),
        },
        projects: { list: async () => [personal] },
        environments: { list: async () => [] },
        skills: { list: async () => ({ skills: [] }) },
      },
    },
  );

  fireEvent.mouseDown(slot.getByRole("tab", { name: "Marketplace" }), { button: 0 });
  assert.equal(
    slot.getByRole("tab", { name: "Marketplace", selected: true }).getAttribute("aria-controls"),
    slot.getByRole("tabpanel", { name: "Marketplace" }).id,
  );

  return slot;
}

const slot = render();

try {
  await slot.findByText("1 result");
  fireEvent.click(slot.getByRole("button", { name: "Curated skills" }));
  assert.ok(slot.getByRole("tab", { name: "Marketplace", selected: true }));
  fireEvent.click(slot.getByRole("button", { name: "Back to Marketplace" }));
  await slot.findByText("1 result");
  fireEvent.change(slot.getByLabelText("Type"), { target: { value: "" } });
  await slot.findByText("3 results");
  assert.equal(
    slot.getByRole("link", { name: "Review workflow" }).getAttribute("href"),
    `/plugins/automations/automations/import/${workflow.sha256.slice(0, 32)}`,
  );
  assert.equal(
    slot.getByRole("link", { name: "Configure" }).getAttribute("href"),
    "/settings/plugins/workspace-github",
  );
  fireEvent.change(slot.getByLabelText("Search"), { target: { value: "review writing" } });
  await slot.findByText("1 result");
  assert.equal(slot.queryByText("Weekly Review"), null);
  fireEvent.click(slot.getByRole("button", { name: "Review package" }));
  await slot.findByRole("button", { name: "Install skill globally" });
  const reviewCall = slot.inspection.rpcCalls.find((call) => call.method === "packReview");
  assert.equal(reviewCall.input.projectId, "proj_personal");
  assert.equal(reviewCall.input.scope, "global");
  assert.equal(
    slot.inspection.rpcCalls.some((call) => call.method === "packConfirm"),
    false,
  );
  assert.equal(
    slot.inspection.sdkCalls.some((call) => /install|update|create|enable/u.test(call.method)),
    false,
  );
} finally {
  slot.lifecycle.unmount();
}

const disabled = render(response, false);

try {
  fireEvent.change(disabled.getByLabelText("Type"), { target: { value: "connector" } });
  await disabled.findByText("Disabled", { exact: false });
  assert.equal(disabled.queryByRole("link", { name: "Configure" }), null);
  assert.ok(disabled.getByRole("link", { name: "View connector" }));
} finally {
  disabled.lifecycle.unmount();
}

let attempt = 0;

const retry = render(response, true, () => {
  if (attempt++ === 0) throw new Error("Catalog unavailable");

  return response;
});

try {
  await retry.findByText("The marketplace could not load.");
  fireEvent.click(retry.getByRole("button", { name: "Retry" }));
  await retry.findByText("1 result");
  assert.equal(attempt, 2);
} finally {
  retry.lifecycle.unmount();
}

const many = render({
  ...response,
  catalog: {
    ...catalog,
    items: Array.from({ length: 50 }, (_, index) => ({
      ...skill,
      slug: `skill-${index}`,
      title: `Skill ${index}`,
      detailPath: `/explore/skills/source/skill-${index}`,
    })),
  },
  reviewedSkills: {},
});

try {
  await many.findByText("50 results");
  assert.equal(many.container.querySelectorAll("article").length, 36);
  fireEvent.click(many.getByRole("button", { name: "Show more" }));
  assert.equal(many.container.querySelectorAll("article").length, 50);
} finally {
  many.lifecycle.unmount();
}

const markdown = "# Example notes\n\nInspect the evidence.\n";

const file = new File([markdown], "example-notes.md", { type: "text/markdown" });

const personalProject = {
  id: "proj_personal",
  name: "Personal",
  kind: "personal",
  sources: [],
};

const checkoutProject = {
  id: "project",
  name: "Test workspace",
  kind: "standard",
  sources: [{ isDefault: true, path: "/work", hostId: "test-host" }],
};

const installed = {
  id: "skill_example",
  name: "example-notes",
  description: "Inspect the evidence.",
  scope: "omnyo-project",
  provider: null,
  filePath: "/work/.omnyo/skills/example-notes/SKILL.md",
  manageable: true,
  pluginId: null,
};

function renderLibrary(subPath = "") {
  return renderSlot(
    panel,
    { subPath },
    {
      rpc: {
        libraryGet: () => ({ revision: 0, collections: [], links: [], prompts: [] }),
        packReview: (input) => ({
          ...input,
          scope: input.scope ?? "global",
          reviewId: "84d391db-e26c-4dbe-94a9-92fbb92478ac",
          digest: "a".repeat(64),
          destination: "available",
          receipt: null,
          workspacePath: input.scope === "project" ? "/work" : "/omnyo-data/skills",
          pack: {
            schemaVersion: 1,
            title: "Example notes",
            description: installed.description,
            publisher: "local",
            slug: "example-notes",
            version: "1.0.0",
            license: "Unspecified",
            skills: [{ id: installed.name, files: [{ path: "SKILL.md", content: markdown }] }],
            prompts: [],
          },
        }),
      },
      sdk: {
        projects: { list: async () => [personalProject, checkoutProject] },
        environments: { list: async () => [] },
        skills: {
          list: async () => ({ skills: [installed] }),
          listFiles: async () => ({ files: ["SKILL.md"], truncated: false }),
          getContent: async () => ({ content: markdown, revision: "r1" }),
        },
      },
    },
  );
}

for (const input of ["picker", "drop"]) {
  dom.window.localStorage.clear();
  const library = renderLibrary();

  try {
    await library.findByRole("button", { name: /Example Notes/iu });

    if (input === "picker") {
      const installedTab = library.getByRole("tab", { name: "Installed", selected: true });
      fireEvent.keyDown(installedTab, { key: "/" });

      const search = library.getByRole("searchbox", {
        name: "Search installed skills and prompts",
      });

      assert.equal(document.activeElement, search);
      fireEvent.change(search, { target: { value: "nonexistent" } });
      assert.equal(library.queryByRole("button", { name: /Example Notes/iu }), null);
      fireEvent.keyDown(search, { key: "Escape" });
      assert.equal(search.value, "");
      assert.ok(library.getByRole("button", { name: /Example Notes/iu }));
      fireEvent.keyDown(library.getByRole("tab", { name: "Import" }), { key: "Enter" });
      assert.ok(library.getByRole("button", { name: "Choose file" }));
      fireEvent.change(library.getByLabelText("Import Markdown or skill pack"), {
        target: { files: [file] },
      });
    } else {
      fireEvent.drop(library.container.querySelector(".sd-page"), {
        dataTransfer: { types: ["Files"], files: [file] },
      });
    }

    await library.findByRole("button", { name: "Install skill globally" });
    assert.ok(library.getByRole("tab", { name: "Import", selected: true }));
    const review = library.inspection.rpcCalls.find((call) => call.method === "packReview");
    assert.deepEqual(review.input, {
      projectId: "proj_personal",
      environmentId: null,
      scope: "global",
      source: { kind: "markdown", filename: file.name, text: markdown },
    });

    fireEvent.click(library.getByRole("radio", { name: /^Project\b/iu }));
    await library.findByRole("button", { name: "Install skill in Test workspace" });

    const projectReview = library.inspection.rpcCalls
      .filter((call) => call.method === "packReview")
      .at(-1);

    assert.deepEqual(projectReview.input, {
      projectId: "project",
      environmentId: null,
      scope: "project",
      source: { kind: "markdown", filename: file.name, text: markdown },
    });

    fireEvent.click(library.getByRole("radio", { name: /^Global\b/iu }));
    await library.findByRole("button", { name: "Install skill globally" });

    fireEvent.click(library.getByRole("button", { name: "Cancel" }));
    assert.equal(
      library.inspection.rpcCalls.some((call) => call.method === "packConfirm"),
      false,
    );
    await library.findByRole("heading", { name: "All skills" });
  } finally {
    library.lifecycle.unmount();
  }
}

dom.window.localStorage.clear();

const directPack = renderLibrary(`import/seo-skills/${"a".repeat(64)}`);

try {
  await directPack.findByRole("button", { name: "Install skill globally" });
  assert.equal(
    directPack.inspection.sdkCalls.some((call) => call.method === "skills.list"),
    false,
  );
} finally {
  directPack.lifecycle.unmount();
}

const library = renderLibrary(`installed/${installed.id}`);

const createObjectURL = URL.createObjectURL;

const revokeObjectURL = URL.revokeObjectURL;

const originalClick = window.HTMLAnchorElement.prototype.click;

let exported;

let filename;

try {
  URL.createObjectURL = (blob) => {
    exported = blob;

    return "blob:skill";
  };

  URL.revokeObjectURL = () => {};

  window.HTMLAnchorElement.prototype.click = function () {
    filename = this.download;
  };

  await library.findByRole("tab", { name: "Overview", selected: true });
  fireEvent.keyDown(library.getByRole("tab", { name: "Files" }), { key: "Enter" });
  await library.findByLabelText("Package file");
  assert.ok(library.getByRole("tabpanel", { name: "Files" }));
  fireEvent.keyDown(library.getByRole("tab", { name: "Overview" }), { key: "Enter" });
  fireEvent.click(await library.findByRole("button", { name: "Export Markdown" }));
  assert.equal(filename, "example-notes.md");
  assert.equal(await exported.text(), markdown);
} finally {
  URL.createObjectURL = createObjectURL;
  URL.revokeObjectURL = revokeObjectURL;
  window.HTMLAnchorElement.prototype.click = originalClick;
  library.lifecycle.unmount();
}

const overlayRegistration = app.appOverlays.find((entry) => entry.id === "skill-pack-import");

assert.ok(
  overlayRegistration,
  "The actual built plugin registers the skill-pack-import app overlay.",
);

let desktopListener = null;

window.omnyoDesktop = {
  onOpenSkillPackImport(listener) {
    desktopListener = listener;

    return () => {
      if (desktopListener === listener) desktopListener = null;
    };
  },
};

const overlaySlot = renderSlot(
  overlayRegistration,
  {},
  {
    rpc: {
      packReview: (input) => ({
        ...input,
        scope: input.scope ?? "global",
        reviewId: "84d391db-e26c-4dbe-94a9-92fbb92478ac",
        digest: "b".repeat(64),
        destination: "available",
        receipt: null,
        workspacePath: input.scope === "project" ? "/work" : "/omnyo-data/skills",
        pack: {
          schemaVersion: 1,
          title: "SEO Skills",
          description: "All 32 SEO skills from Illyism/seo-skills.",
          publisher: "omnyo",
          slug: "seo-skills",
          version: "1.0.0",
          license: "MIT",
          skills: [{ id: "seo-audit", files: [{ path: "SKILL.md", content: markdown }] }],
          prompts: [],
        },
      }),
    },
    sdk: {
      projects: { list: async () => [personalProject, checkoutProject] },
      environments: { list: async () => [] },
      skills: { list: async () => ({ skills: [] }) },
    },
  },
);

try {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  assert.ok(desktopListener, "Overlay subscribes to desktop skill pack import IPC.");
  assert.equal(dom.window.document.querySelector('[role="dialog"]'), null);

  await act(async () => {
    desktopListener({ kind: "import", slug: "seo-skills", digest: "b".repeat(64) });
  });

  const dialog = await overlaySlot.findByRole("dialog");
  assert.equal(dialog.getAttribute("aria-modal"), "true");
  const portalBackdrop = document.querySelector(".sd-modal-backdrop");
  assert.ok(portalBackdrop);

  for (const layer of [dialog, portalBackdrop]) {
    assert.equal(overlaySlot.container.contains(layer), false);
    assert.equal(layer.hasAttribute("data-omnyo-portaled-overlay"), true);
    assert.equal(layer.getAttribute("data-omnyo-plugin"), "skill-discovery");
  }

  assert.equal(window[Symbol.for("omnyo.browser-dimming-modal-count.v1")], 1);

  await overlaySlot.findByRole("button", { name: "Install skill globally" });

  const overlayReview = overlaySlot.inspection.rpcCalls.find(
    (call) => call.method === "packReview",
  );

  assert.equal(overlayReview.input.projectId, "proj_personal");
  assert.equal(overlayReview.input.scope, "global");

  fireEvent.click(overlaySlot.getByRole("radio", { name: /^Project\b/iu }));
  await overlaySlot.findByRole("button", { name: "Install skill in Test workspace" });

  fireEvent.keyDown(dialog, { key: "Escape" });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(dom.window.document.querySelector('[role="dialog"]'), null);
  assert.equal(window[Symbol.for("omnyo.browser-dimming-modal-count.v1")], 0);
  assert.equal(overlaySlot.inspection.navigateCalls.length, 0);
} finally {
  delete window.omnyoDesktop;
  overlaySlot.lifecycle.unmount();
}

dom.window.close();

console.log(
  "Built plugin SDK fixture passed: native links, exact review handoff, filtering, pagination, unavailable/retry, and disabled connector state; no installation or execution.",
);
