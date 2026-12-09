import type { NativeReadGrant } from "@omnyo/domain/native-read-grant";

const readerScript = String.raw`(() => {
  const grant = JSON.parse(
    document.getElementById("saved-context").textContent,
  );
  const scope = JSON.stringify([
    JSON.stringify([grant.serverOrigin, grant.serverIdentity]),
    grant.memberId,
    grant.runtimeId,
  ]);
  const allowedProjects = new Set(grant.projectIds),
    allowedThreads = new Set(grant.threadIds);
  const root = document.querySelector("main"),
    list = document.querySelector("nav"),
    title = document.querySelector("h1"),
    status = document.querySelector("time");
  let generation = 0,
    closed = false,
    images = [],
    rowTimers = [],
    database;
  const valid = () =>
    !closed &&
    new URL(document.baseURI).origin === grant.serverOrigin &&
    Date.now() >= grant.issuedAt &&
    Date.now() < grant.expiresAt &&
    grant.expiresAt - grant.issuedAt <= 86400000;
  const fresh = (time) =>
    Number.isSafeInteger(time) &&
    time <= Date.now() &&
    Date.now() - time < 86400000;
  function clearImages() {
    for (const url of images) URL.revokeObjectURL(url);
    images = [];
    for (const timer of rowTimers) clearTimeout(timer);
    rowTimers = [];
  }
  function report(kind, path) {
    if (parent !== window)
      parent.postMessage(
        { type: "omnyo-saved-document", kind, path },
        grant.serverOrigin,
      );
    if (typeof window.ReactNativeWebView?.postMessage === "function") {
      window.ReactNativeWebView.postMessage(
        JSON.stringify({ type: "saved-read", kind, path }),
      );
    }
  }
  function close() {
    if (closed) return;
    closed = true;
    generation++;
    clearImages();
    document.body.replaceChildren();
    report("closed", null);
    if (database) database.close();
  }
  if (!valid()) {
    close();
    return;
  }
  setTimeout(close, grant.expiresAt - Date.now());
  window.addEventListener("pagehide", close, { once: true });
  document.addEventListener("visibilitychange", () => {
    if (!valid()) close();
  });
  window.addEventListener("omnyo-saved-read-revoked", close);
  status.textContent = new Date(grant.issuedAt).toLocaleString();
  function text(tag, value) {
    const node = document.createElement(tag);
    node.textContent = value;
    return node;
  }
  function route(projectId, threadId) {
    return (
      "/projects/" +
      encodeURIComponent(projectId) +
      "/threads/" +
      encodeURIComponent(threadId)
    );
  }
  function readList() {
    let saved;
    try {
      saved = JSON.parse(
        localStorage.getItem("omnyo.sidebar-bootstrap.2") || "null",
      );
    } catch {
      return;
    }
    if (
      !saved ||
      saved.scope !== scope ||
      !fresh(saved.savedAt) ||
      !saved.data ||
      !Array.isArray(saved.data.projects) ||
      !valid()
    )
      return;
    status.textContent = new Date(saved.savedAt).toLocaleString();
    for (const project of [
      saved.data.personalProject,
      ...(saved.data.projects || []),
    ]) {
      if (
        !project ||
        !allowedProjects.has(project.id) ||
        !Array.isArray(project.threads)
      )
        continue;
      const section = document.createElement("section");
      for (const thread of project.threads) {
        if (
          !allowedThreads.has(thread.id) ||
          thread.projectId !== project.id ||
          thread.archivedAt !== null ||
          thread.deletedAt !== null ||
          thread.visibility !== "visible"
        )
          continue;
        const link = text("a", thread.title || "Untitled chat");
        link.href = route(project.id, thread.id);
        link.dataset.sidebarThreadId = thread.id;
        link.onclick = (event) => {
          if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)
            return;
          event.preventDefault();
          if (!valid()) {
            close();
            return;
          }
          document.body.classList.remove("show-chats");
          const path = route(project.id, thread.id);
          report("navigate", path);
          void show(path);
        };
        section.append(link);
      }
      if (section.childElementCount) {
        section.prepend(text("h2", project.name || "Chats"));
        list.append(section);
      }
    }
  }
  function recordFor(id) {
    return new Promise((resolve, reject) => {
      const open = indexedDB.open("omnyo-thread-open-snapshots", 1);
      open.onupgradeneeded = () => open.transaction.abort();
      open.onblocked = () => reject(new Error("Chat storage unavailable"));
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        database = open.result;
        if (!valid() || !database.objectStoreNames.contains("snapshots")) {
          database.close();
          resolve(null);
          return;
        }
        const tx = database.transaction("snapshots");
        const request = tx
          .objectStore("snapshots")
          .get(grant.serverOrigin + "\0" + scope + "\0" + id);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
        tx.oncomplete = () => tx.db.close();
      };
    });
  }
  function validMedia(media) {
    const capturedAt = media?.capturedAt ?? media?.expiresAt - 86400000;
    return media && Number.isFinite(capturedAt) && capturedAt <= Date.now() && media.expiresAt <= capturedAt + 86400000 && media.expiresAt > Date.now() && media.blob instanceof Blob && /^image\/(?:png|jpeg|webp|avif)$/i.test(media.blob.type) && media.blob.size > 0 && media.blob.size <= 524288;
  }
  function thumb(media, box) {
    if (
      !validMedia(media) ||
      !/^image\/(?:png|jpeg|webp|avif)$/i.test(media.blob.type) ||
      media.blob.size === 0 ||
      media.blob.size > 524288 ||
      media.expiresAt <= Date.now()
    )
      return;
    const url = URL.createObjectURL(media.blob);
    images.push(url);
    const img = document.createElement("img");
    img.src = url;
    img.alt = "Chat image";
    box.append(img);
  }
  async function show(path) {
    const epoch = ++generation;
    clearImages();
    root.replaceChildren();
    title.textContent = "";
    if (!valid()) {
      close();
      return;
    }
    const match = /^(?:\/projects\/([\w-]+))?\/threads\/(thr_[\w-]+)\/?$/.exec(
      path,
    );
    if (!match) {
      document.body.classList.add("show-chats");
      if (list.childElementCount) report("sidebar", path);
      return;
    }
    const [, project, id] = match;
    if (!allowedThreads.has(id) || (project && !allowedProjects.has(project)))
      return;
    let record;
    try {
      record = await recordFor(id);
    } catch {
      record = null;
    }
    if (!valid() || epoch !== generation) return;
    const chat = record?.bootstrap,
      timeline = record?.timeline;
    if (
      !record ||
      record.schema !== 3 ||
      record.origin !== grant.serverOrigin ||
      record.scope !== scope ||
      record.threadId !== id ||
      record.runtimeId !== grant.runtimeId ||
      !fresh(record.savedAt) ||
      chat?.id !== id ||
      !allowedProjects.has(chat.projectId) ||
      (project && chat.projectId !== project) ||
      chat.archivedAt !== null ||
      chat.deletedAt !== null ||
      chat.visibility !== "visible" ||
      timeline?.runtimeId !== grant.runtimeId ||
      timeline.delta !== undefined ||
      !Array.isArray(timeline.rows)
    ) {
      root.append(text("p", "This chat is waiting to sync to this device."));
      report("missing", path);
      return;
    }
    title.textContent = chat.title || "Untitled chat";
    status.textContent = new Date(record.savedAt).toLocaleString();
    document.querySelector("[data-saved-coverage]").textContent =
      record.coverage === "first-screen" ? "Saved recent messages" : "Saved copy";
    const rows = [];
    const rowIds = new Set();
    function append(row) {
      if (!row || row.threadId !== id) return;
      if (row.kind === "turn" && Array.isArray(row.children)) {
        for (const child of row.children) append(child);
        return;
      }
      if (
        row.kind === "conversation" &&
        (row.role === "assistant" || row.role === "user") &&
        typeof row.text === "string" && !rowIds.has(row.id)
      ) {
        rowIds.add(row.id);
        rows.push(row);
      }
    }
    const media = Array.isArray(record.thumbnails) ? record.thumbnails.slice(0, 4).filter(validMedia) : [];
    // Separate partial history never expands the initial latest viewport.
    const recentRows = [];
    for (const row of timeline.rows) append(row);
    recentRows.push(...rows);
    const encounteredRows = Array.isArray(record.encounteredRows) ? record.encounteredRows.slice(0, 8) : [];
    if (JSON.stringify(encounteredRows).length * 2 <= 16 * 1024) for (const row of encounteredRows) if (media.some(item => item.rowIds?.includes(row.id))) append(row);
    const extraRows = rows.filter(row => !recentRows.includes(row));
    rows.length = 0;
    rows.push(...extraRows.sort((a, b) => a.sourceSeqStart - b.sourceSeqStart), ...recentRows);
    function body(row) {
      const article = document.createElement("article");
      if (extraRows.includes(row)) {
        const associated = media.filter(item => item.rowIds?.includes(row.id) && validMedia(item));
        if (!associated.length) return article;
        rowTimers.push(setTimeout(() => article.remove(), Math.max(...associated.map(item => item.expiresAt)) - Date.now()));
      }
      article.dataset.timelineRowKind = row.role;
      article.dataset.timelineRowId = row.id;
      article.dataset.messageRole = row.role;
      article.append(text("p", row.text));
      for (const item of media)
        if (item?.rowIds?.includes(row.id)) thumb(item, article);
      return article;
    }
    let start = extraRows.length + Math.max(0, recentRows.length - 8);
    if (start > 0) {
      const earlier = text("button", "Earlier messages");
      earlier.onclick = () => {
        if (!valid()) {
          close();
          return;
        }
        const end = start;
        start = Math.max(0, end - 25);
        earlier.after(...rows.slice(start, end).map(body));
        if (start === 0) earlier.remove();
      };
      root.append(earlier);
    }
    root.append(...rows.slice(start).map(body));
    const legacy = media.filter((item) => item && !item.rowIds);
    if (legacy.length) {
      const box = document.createElement("section");
      box.setAttribute("aria-label", "Saved chat images");
      for (const item of legacy) thumb(item, box);
      root.append(box);
    }
    const scrollLatest = () => {
      if (epoch === generation && valid()) root.scrollTop = root.scrollHeight;
    };
    scrollLatest();
    for (const img of root.querySelectorAll("img"))
      img.addEventListener("load", scrollLatest, { once: true });
    report("content", path);
    if (parent !== window) {
      const pendingImages = Array.from(root.querySelectorAll("img"), (img) => img.decode());
      void Promise.allSettled(pendingImages).then(() => {
        requestAnimationFrame(() => requestAnimationFrame(() => {
          if (epoch === generation && valid()) report("painted", path);
        }));
      });
    }
  }
  document.querySelector("button[aria-label='Chats']").onclick = () =>
    document.body.classList.toggle("show-chats");
  void show(grant.routePath);
  readList();
})();`;

const readerStyle = String.raw`:root {
  color-scheme: light dark;
  font:
    15px/1.5 system-ui,
    sans-serif;
  background: Canvas;
  color: CanvasText;
}
* {
  box-sizing: border-box;
}
body {
  margin: 0;
  height: 100dvh;
  display: grid;
  grid-template-columns: clamp(195px, 22vw, 300px) 1fr;
  grid-template-rows: auto 1fr;
}
nav {
  grid-row: 1/3;
  min-width: 0;
  padding: 16px 10px;
  overflow: auto;
  border-right: 1px solid color-mix(in srgb, CanvasText 15%, transparent);
}
h2 {
  font-size: 13px;
  margin: 12px 8px 4px;
}
a {
  display: block;
  color: inherit;
  text-decoration: none;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  border-radius: 6px;
  padding: 5px 8px;
}
a:hover,
a:focus-visible {
  background: color-mix(in srgb, CanvasText 8%, transparent);
}
header {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 18px;
  border-bottom: 1px solid color-mix(in srgb, CanvasText 15%, transparent);
}
h1 {
  font-size: 16px;
  margin: 0;
}
small {
  font-size: 12px;
  opacity: 0.73;
}
main {
  overflow: auto;
  min-width: 0;
  padding: 12px max(16px, calc((100% - 880px) /2)) 20px;
}
article {
  padding: 8px 0;
}
article p {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  margin: 0;
}
article[data-message-role="user"] {
  background: color-mix(in srgb, CanvasText 5%, transparent);
  border-radius: 8px;
  padding: 8px 12px;
}
img {
  display: block;
  max-width: 100%;
  max-height: 56vh;
  object-fit: contain;
  object-position: left;
  margin-top: 8px;
}
button {
  font: inherit;
  background: Canvas;
  color: inherit;
  border: 1px solid color-mix(in srgb, CanvasText 25%, transparent);
  border-radius: 6px;
  padding: 4px 10px;
  cursor: pointer;
}
header button {
  display: none;
}
@media (max-width: 767px) {
  body {
    grid-template-columns: 1fr;
  }
  nav {
    display: none;
  }
  header button {
    display: block;
  }
  body.show-chats nav {
    display: block;
    grid-column: 1;
    grid-row: 2;
  }
  body.show-chats main {
    display: none;
  }
  header {
    grid-row: 1;
    grid-column: 1;
  }
  main {
    grid-row: 2;
  }
  header small {
    display: block;
  }
  header {
    padding-top: max(8px, env(safe-area-inset-top));
  }
  main {
    padding-bottom: max(12px, env(safe-area-inset-bottom));
  }
}`;

export const publicNativeReadDocumentTemplate = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-ldwgyQHu3ROpHoGTewZV4u0xlwzqPg6z/R8BeLzF6ao='; style-src 'unsafe-inline'; img-src blob:; connect-src 'none'; base-uri 'none'; form-action 'none'">
<style>${readerStyle}</style>
</head>
<body>
<nav aria-label="Saved chats">
</nav>
<header>
<button aria-label="Chats">Chats</button>
<div>
<h1>
</h1>
<small><span data-saved-coverage>Saved copy</span> · Last synced <time>
</time>
</small>
</div>
</header>
<main aria-label="Saved conversation">
</main>
<script type="application/json" id="saved-context"></script>
<script>${readerScript}</script>
</body>
</html>`;

export function buildNativeReadDocument(
  grant: NativeReadGrant,
  routePath: string,
): string {
  const context = JSON.stringify({ ...grant, routePath }).replace(
    /</gu,
    "\\u003c",
  );

  return publicNativeReadDocumentTemplate.replace(
    'id="saved-context">',
    () => 'id="saved-context">' + context,
  );
}
