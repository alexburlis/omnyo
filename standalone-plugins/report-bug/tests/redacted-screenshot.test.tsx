// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import {
  buildRedactedSvgMarkup,
  prepareRedactedDomSnapshot,
  redactClonedTree,
} from "../src/redacted-screenshot.ts";

describe("redacted viewport screenshot capture", () => {
  it("masks chat text, thread titles, breadcrumbs, drafts, and terminals while preserving UI chrome labels", () => {
    document.body.innerHTML = `
      <div data-testid="app-layout-root">
        <aside data-sidebar="sidebar">
          <div data-testid="sidebar-project-title">Secret Project</div>
          <div data-attention-deck="">
            <span>Private Repo Alpha</span>
            <p>Asks about the secret acquisition</p>
          </div>
          <div data-feed-row="thr_2">
            <p>Recapped the secret roadmap</p>
          </div>
          <a data-sidebar-thread-id="thr_1" title="Fix production auth secret">
            <span>Fix production auth secret</span>
          </a>
          <div data-sidebar-rename-row="">Refactor secret billing flow</div>
          <button type="button" id="settings-btn">Settings</button>
        </aside>
        <main>
          <section data-thread-window="">
            <div data-testid="thread-title-bar-title">Top Secret Chat Title</div>
            <div data-testid="thread-header-meta">Hidden Chat</div>
            <div data-thread-header-pane-actions="">
              <button type="button">Split</button>
            </div>
            <div data-timeline-row-list="">
              <div data-timeline-row-id="row-1">
                <div data-message-column="">Please rotate token sk-live-998877665544</div>
              </div>
              <div data-timeline-row-id="row-2">
                <article>Assistant secret response about customer records</article>
                <img src="data:image/png;base64,AAAA" alt="Secret attached diagram" />
              </div>
            </div>
            <form data-promptbox="">
              <div data-promptbox-input-region="">
                <textarea placeholder="Reply in secret chat">Draft prompt text must vanish</textarea>
              </div>
            </form>
          </section>
          <div data-testid="settings-panel">
            <h2>General</h2>
            <p>Fade inactive splits</p>
          </div>
          <div data-testid="terminal-panel" class="xterm">
            <div>$ cat ~/.ssh/id_ed25519</div>
          </div>
        </main>
        <div data-report-bug-overlay="">Report a bug modal text</div>
      </div>
    `;

    const prepared = prepareRedactedDomSnapshot(document, window);
    const svg = buildRedactedSvgMarkup(prepared);
    const textContent = prepared.cloneRoot.textContent ?? "";

    const forbiddenSecrets = [
      "Private Repo Alpha",
      "secret acquisition",
      "secret roadmap",
      "Fix production auth secret",
      "Refactor secret billing flow",
      "Secret Project",
      "Hidden Chat",
      "Top Secret Chat Title",
      "sk-live-998877665544",
      "Assistant secret response",
      "Secret attached diagram",
      "Reply in secret chat",
      "Draft prompt text must vanish",
      "id_ed25519",
      "Report a bug modal text",
    ];

    for (const secret of forbiddenSecrets) {
      expect(textContent).not.toContain(secret);
      expect(svg).not.toContain(secret);
    }

    // Non-chat UI chrome remains readable for visual bug context.
    expect(textContent).toContain("Settings");
    expect(textContent).toContain("Split");
    expect(textContent).toContain("General");
    expect(textContent).toContain("Fade inactive splits");

    expect(prepared.redaction.redactedRegionCount).toBeGreaterThanOrEqual(8);
    expect(prepared.redaction.redactedTextCount).toBeGreaterThanOrEqual(8);
    expect(prepared.cloneRoot.querySelectorAll("[data-redacted-bar]").length).toBeGreaterThan(0);
    expect(prepared.cloneRoot.querySelectorAll("[data-redacted-media]").length).toBe(1);
    expect(prepared.cloneRoot.querySelectorAll("[data-report-bug-overlay]").length).toBe(0);
  });

  it("redacts loose prose inside [data-thread-window] and text input values", () => {
    document.body.innerHTML = `
      <div data-thread-window="">
        <div>Direct loose chat sentence inside thread window</div>
        <input type="text" value="Confidential user input value" placeholder="Enter token" />
      </div>
    `;

    const root = document.body.cloneNode(true);

    if (!(root instanceof HTMLElement)) {
      throw new Error("Expected cloned body element.");
    }

    const summary = redactClonedTree(root, document);

    expect(summary.redactedTextCount).toBeGreaterThanOrEqual(1);
    expect(root.textContent).not.toContain("Direct loose chat sentence");
    expect(root.innerHTML).not.toContain("Confidential user input value");
    expect(root.innerHTML).not.toContain("Enter token");
  });

  it("strips XML 1.0 disallowed characters from serialized SVG markup", () => {
    const nul = String.fromCharCode(0);

    document.body.innerHTML = `<div role="group" data-favorite-group="codex${nul}model"><span>Chrome Label</span></div>`;

    const prepared = prepareRedactedDomSnapshot(document, window);
    const svg = buildRedactedSvgMarkup(prepared);

    expect(svg).not.toContain(nul);
    expect(svg).toContain("Chrome Label");
  });

  it("removes dialog overlay and backdrop nodes when cloning", () => {
    document.body.innerHTML = `
      <div>
        <div data-slot="dialog-overlay">Dimmed Backdrop</div>
        <div data-report-bug-overlay="">Bug Modal</div>
        <main><p>Visible Workspace Chrome</p></main>
      </div>
    `;

    const prepared = prepareRedactedDomSnapshot(document, window);

    expect(prepared.cloneRoot.querySelector('[data-slot="dialog-overlay"]')).toBeNull();
    expect(prepared.cloneRoot.querySelector("[data-report-bug-overlay]")).toBeNull();
    expect(prepared.cloneRoot.textContent).toContain("Visible Workspace Chrome");
  });
});
