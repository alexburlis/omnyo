export interface EarlyLiveImage {
  key: string;
  kind: "pending" | "ready";
  url?: string;
}

export interface EarlyLiveImages {
  read(
    threadId: string | undefined,
    src: string | undefined,
    srcSet?: string,
    sizes?: string,
  ): EarlyLiveImage | null;
  retain(image: EarlyLiveImage): () => void;
}

declare global {
  interface Window {
    __omnyoPeekRouteRead?: (url: URL) => Promise<Response> | null;
    __omnyoEarlyLiveImages?: EarlyLiveImages;
  }
}

/** Serialized into the head independently of the workspace and its imports. */
export function installEarlyLiveRead(template: string): void {
  type Data = Record<string, unknown>;

  type Principal = { userId: string; role: string; hasExecutionHost: boolean };

  type Row = { id: string; role: string; text: string; attachments: Data };

  type Image = {
    snapshot: EarlyLiveImage;
    src: string;
    variant: string;
    refs: number;
    owner: boolean;
    blob?: Blob;
    rowIds: Set<string>;
    controller: AbortController;
  };

  type Surface =
    | { kind: "waiting" }
    | { kind: "mounted"; frame: HTMLIFrameElement; doc: Document | null }
    | { kind: "released" };

  const route =
    /^(?:\/projects\/([^/]+))?\/threads\/(thr_[a-zA-Z0-9_-]+)\/?$/.exec(
      location.pathname,
    );

  if (
    !route ||
    location.search ||
    location.hash ||
    window !== window.top ||
    typeof fetch !== "function"
  )
    return;
  const path = location.pathname;
  const threadId = route[2]!;
  let routeProject: string | null = null;

  try {
    routeProject = route[1] ? decodeURIComponent(route[1]) : null;
  } catch {
    return;
  }

  let surface: Surface = { kind: "waiting" };
  let started = false;
  let deadline = Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let bodyObserver: MutationObserver | undefined;
  let principal: Principal | null = null;
  let me: Data | null = null;
  let metadata: Data | null = null;
  let timeline: Data | null = null;
  let runtime: string | null = null;
  let catalog: Data | null = null;
  let preference: string | null = null;
  let configured = false;
  let serverIdentity: string | null = null;
  let renderedText = "";
  let renderedSidebar = "";
  let catalogVersion = 0;
  const failedImages = new WeakSet<HTMLImageElement>();

  const imageFailed = (event: Event) => {
    if (event.target instanceof HTMLImageElement)
      failedImages.add(event.target);
    retryHandoff();
  };

  let handoffRequested = false;

  const retryHandoff = () => {
    if (handoffRequested) handoff();
  };

  let offNative: (() => void) | undefined;
  const images = new Map<string, Image>();
  const attemptedImages = new Set<string>();
  let bytes = 0;

  const object = (value: unknown): Data =>
    value !== null && typeof value === "object" && !Array.isArray(value)
      ? (value as Data)
      : {};

  const current = () =>
    surface.kind !== "released" &&
    location.pathname === path &&
    !location.search &&
    !location.hash &&
    Date.now() < deadline;

  const notifyImages = () =>
    window.dispatchEvent(new Event("omnyo-early-live-images"));

  const variant = (src: string, srcSet?: string, sizes?: string) => {
    if (!srcSet) return src;

    const candidates = srcSet
      .split(/,\s*/u)
      .map((value) => {
        const match = /^(.*)\s+(\d+(?:\.\d+)?)([wx])$/u.exec(value);

        return match
          ? { src: match[1]!, size: Number(match[2]), unit: match[3] }
          : null;
      })
      .filter((value) => value !== null);

    const width = sizes ? (innerWidth <= 640 ? innerWidth : 720) : 1;
    const target = width * (devicePixelRatio || 1);

    return (
      (candidates.find((value) => value.size >= target) ?? candidates.at(-1))
        ?.src ?? src
    );
  };

  const removeImage = (key: string) => {
    const image = images.get(key);

    if (!image) return;
    image.controller.abort();

    if (image.snapshot.url) URL.revokeObjectURL(image.snapshot.url);
    bytes -= image.blob?.size ?? 0;
    images.delete(key);
  };

  const imageApi: EarlyLiveImages = {
    read(id, src, srcSet, sizes) {
      if (
        id !== threadId ||
        !src ||
        location.pathname !== path ||
        location.search ||
        location.hash ||
        Date.now() >= deadline
      )
        return null;
      const image = images.get(src);

      return image?.variant === variant(src, srcSet, sizes)
        ? image.snapshot
        : null;
    },
    retain(snapshot) {
      const image = [...images.values()].find(
        (value) => value.snapshot.key === snapshot.key,
      );

      if (!image) return () => {};

      image.refs++;

      return () => {
        image.refs--;

        if (!image.owner && image.refs === 0) {
          removeImage(image.src);
          notifyImages();
        }
      };
    },
  };

  window.__omnyoEarlyLiveImages = imageApi;

  const close = (preserveImages = false) => {
    if (surface.kind === "mounted") surface.frame.remove();
    surface = { kind: "released" };
    renderedText = "";
    renderedSidebar = "";
    metadata = null;
    timeline = null;
    catalog = null;
    me = null;
    principal = null;
    bodyObserver?.disconnect();

    for (const [key, image] of images) {
      image.owner = false;

      if (
        !preserveImages ||
        image.refs === 0 ||
        image.snapshot.kind !== "ready"
      )
        removeImage(key);
    }

    if (!preserveImages) {
      if (window.__omnyoEarlyLiveImages === imageApi)
        delete window.__omnyoEarlyLiveImages;

      if (timer !== undefined) clearTimeout(timer);
      offNative?.();
      window.removeEventListener("pagehide", revoke);
      window.removeEventListener("popstate", routeChanged);
      window.removeEventListener("hashchange", routeChanged);
      window.removeEventListener("omnyo-app-route", routeChanged);
      window.removeEventListener("omnyo-saved-read-revoked", revoke);
      window.removeEventListener("storage", storageChanged);
      document.removeEventListener("visibilitychange", hidden);
    }

    window.removeEventListener("omnyo-route-reads-ready", start);
    window.removeEventListener("omnyo-chat-read-painted", handoff);
    document.removeEventListener("load", retryHandoff, true);
    document.removeEventListener("error", imageFailed, true);
    notifyImages();
  };

  function revoke() {
    close();
  }

  function routeChanged() {
    if (location.pathname !== path || location.search || location.hash) close();
  }

  function storageChanged(event: StorageEvent) {
    if (event.key === null || event.key === "omnyo.sidebar.scope") close();
  }

  function hidden() {
    if (document.visibilityState === "hidden") close();
  }

  async function handoff(event?: Event) {
    if (event) {
      if (!(event instanceof CustomEvent) || event.detail?.path !== path)
        return;
      handoffRequested = true;
    }

    if (!handoffRequested || !current()) return;

    for (const root of document.querySelectorAll<HTMLElement>(
      "[data-chat-read-thread]",
    )) {
      if (
        root.dataset.chatReadThread !== threadId ||
        root.dataset.chatReadPainted !== path ||
        !root.querySelector("[data-message-column]")?.textContent?.trim()
      )
        continue;
      let hidden = false;

      for (
        let element: HTMLElement | null = root;
        element;
        element = element.parentElement
      ) {
        const style = getComputedStyle(element);

        if (
          element.hidden ||
          style.display === "none" ||
          style.visibility === "hidden" ||
          style.opacity === "0"
        )
          hidden = true;
      }

      if (hidden) continue;
      const rect = root.getBoundingClientRect();

      if (rect.width <= 0 || rect.height <= 0) continue;

      const visibleImages = [...root.querySelectorAll("img")].filter(
        (image) => {
          const bounds = image.getBoundingClientRect();

          if (
            bounds.width <= 0 ||
            bounds.height <= 0 ||
            bounds.bottom <= 0 ||
            bounds.top >= innerHeight ||
            failedImages.has(image)
          )
            return false;
          const rendered = image.currentSrc || image.src;

          return [...images.values()].some(
            (value) =>
              value.snapshot.kind === "ready" &&
              (rendered === value.snapshot.url ||
                rendered === new URL(value.variant, location.origin).href),
          );
        },
      );

      if (visibleImages.some((image) => !image.complete)) continue;
      await Promise.allSettled(
        visibleImages
          .filter((image) => image.naturalWidth > 0)
          .map((image) =>
            typeof image.decode === "function"
              ? image.decode()
              : Promise.resolve(),
          ),
      );

      if (
        !current() ||
        !root.isConnected ||
        root.dataset.chatReadPainted !== path
      )
        return;
      close(true);

      return;
    }
  }

  const readJson = async (
    response: Response,
    limit: number,
  ): Promise<unknown> => {
    if (response.status === 401 || response.status === 403) {
      close();
      throw new Error("Not authorized");
    }

    if (!response.ok || Number(response.headers.get("content-length")) > limit)
      throw new Error("Read unavailable");
    const reader = response.body?.getReader();

    if (!reader) return response.json();
    const decoder = new TextDecoder();

    let text = "",
      size = 0;

    try {
      for (;;) {
        const next = await reader.read();

        if (next.done) break;
        size += next.value.byteLength;

        if (size > limit || !current()) {
          await reader.cancel();
          throw new Error("Read expired");
        }

        text += decoder.decode(next.value, { stream: true });
      }

      return JSON.parse(text + decoder.decode());
    } finally {
      reader.releaseLock();
    }
  };

  const acceptPrincipal = (value: unknown) => {
    const data = object(value);

    if (
      typeof data.userId !== "string" ||
      !data.userId ||
      !["owner", "admin", "member"].includes(String(data.role)) ||
      typeof data.hasExecutionHost !== "boolean"
    )
      return;

    const next: Principal = {
      userId: data.userId,
      role: String(data.role),
      hasExecutionHost: data.hasExecutionHost,
    };

    if (
      principal &&
      (principal.userId !== next.userId || principal.role !== next.role)
    ) {
      close();

      return;
    }

    if (next.role !== "owner" && !next.hasExecutionHost) {
      close();

      return;
    }

    principal = next;
  };

  const rows = (): Row[] => {
    const result: Row[] = [];
    const pending = Array.isArray(timeline?.rows) ? [...timeline.rows] : [];
    let seen = 0;

    while (pending.length && result.length < 8 && seen++ < 1000) {
      const row = object(pending.pop());

      if (row.threadId !== threadId) continue;

      if (row.kind === "turn" && Array.isArray(row.children)) {
        pending.push(...row.children.slice(-1000));
        continue;
      }

      if (
        row.kind === "conversation" &&
        typeof row.id === "string" &&
        typeof row.text === "string" &&
        ["user", "assistant"].includes(String(row.role))
      )
        result.push({
          id: row.id,
          role: String(row.role),
          text: row.text.length > 8000 ? "…" + row.text.slice(-8000) : row.text,
          attachments: object(row.attachments),
        });
    }

    return result.reverse();
  };

  const source = (raw: string, attachment: boolean): string | null => {
    const projectId = String(metadata?.projectId ?? "");
    let url: URL;

    if (raw.startsWith("/api/v1/")) url = new URL(raw, location.origin);
    else {
      if (
        !/\.(?:png|jpe?g|webp|avif)$/iu.test(raw) ||
        /[\0\r\n?#]/u.test(raw) ||
        /^(?:https?:|data:|blob:|file:|\/\/)/iu.test(raw)
      )
        return null;
      const normalized = raw.replace(/\\/gu, "/");

      if (normalized.split("/").some((part) => part === "." || part === ".."))
        return null;

      if (
        attachment &&
        !normalized.startsWith("/") &&
        !/^[a-z]:/iu.test(normalized)
      ) {
        url = new URL(
          `/api/v1/projects/${encodeURIComponent(projectId)}/attachments/content`,
          location.origin,
        );
        url.searchParams.set("path", normalized);
      } else {
        const root = object(metadata?.environment).path;

        if (typeof root !== "string" || !root || /[\0\r\n?#]/u.test(root))
          return null;
        const base = root.replace(/\\/gu, "/").replace(/\/+$/u, "");

        const absolute =
          normalized.startsWith("/") || /^[a-z]:\//iu.test(normalized)
            ? normalized
            : base + "/" + normalized;

        if (!absolute.startsWith(base + "/")) return null;
        url = new URL(
          `/api/v1/threads/${encodeURIComponent(threadId)}/host-files/${absolute.replace(/^\/+/, "").split("/").map(encodeURIComponent).join("/")}`,
          location.origin,
        );
      }
    }

    if (url.origin !== location.origin) return null;

    const project =
      url.pathname ===
      `/api/v1/projects/${encodeURIComponent(projectId)}/attachments/content`;

    const host = url.pathname.startsWith(
      `/api/v1/threads/${encodeURIComponent(threadId)}/host-files/`,
    );

    const file = project ? url.searchParams.get("path") : url.pathname;

    if (
      (!project && !host) ||
      !file ||
      !/\.(?:png|jpe?g|webp|avif)$/iu.test(file) ||
      (project &&
        (file.startsWith("/") ||
          file.includes("\\") ||
          file.split("/").some((part) => part === "." || part === "..")))
    )
      return null;

    const allowed = project
      ? ["path", "threadId", "thumbnailWidth", "thumbnailMode"]
      : ["thumbnailWidth", "thumbnailMode"];

    for (const key of url.searchParams.keys())
      if (!allowed.includes(key) || url.searchParams.getAll(key).length !== 1)
        return null;

    if (
      url.searchParams.has("threadId") &&
      url.searchParams.get("threadId") !== threadId
    )
      return null;

    if (url.searchParams.has("thumbnailWidth")) {
      if (
        !["160", "320", "640", "960", "1280"].includes(
          url.searchParams.get("thumbnailWidth")!,
        ) ||
        url.searchParams.get("thumbnailMode") !== "fast"
      )
        return null;
    } else {
      url.searchParams.set("thumbnailWidth", "640");
      url.searchParams.set("thumbnailMode", "fast");
    }

    return url.pathname + url.search;
  };

  const startImage = (src: string, rowId: string, markdown: boolean) => {
    const existing = images.get(src);

    if (existing) {
      existing.rowIds.add(rowId);

      return;
    }

    if (attemptedImages.has(src) || images.size >= 4 || !principal || !runtime)
      return;
    attemptedImages.add(src);

    const selected = markdown
      ? variant(
          src,
          [320, 640, 960, 1280]
            .map(
              (width) =>
                src.replace(/thumbnailWidth=640/u, `thumbnailWidth=${width}`) +
                ` ${width}w`,
            )
            .join(", "),
          "(max-width: 640px) 100vw, 720px",
        )
      : variant(
          src,
          [160, 320, 640]
            .map(
              (width, index) =>
                src.replace(/thumbnailWidth=160/u, `thumbnailWidth=${width}`) +
                ` ${[1, 2, 4][index]}x`,
            )
            .join(", "),
        );

    const key = JSON.stringify([
      location.origin,
      serverIdentity,
      principal.userId,
      runtime,
      path,
      selected,
    ]);

    const image: Image = {
      snapshot: { key, kind: "pending" },
      src,
      variant: selected,
      refs: 0,
      owner: true,
      rowIds: new Set([rowId]),
      controller: new AbortController(),
    };

    images.set(src, image);
    notifyImages();
    void fetch(selected, {
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      signal: image.controller.signal,
    })
      .then(async (response) => {
        if (response.status === 401 || response.status === 403) close();

        const mime = response.headers
          .get("content-type")
          ?.split(";")[0]
          ?.toLowerCase();

        if (
          !response.ok ||
          !mime ||
          !["image/png", "image/jpeg", "image/webp", "image/avif"].includes(
            mime,
          ) ||
          Number(response.headers.get("content-length")) > 524288
        )
          throw new Error("Image unavailable");
        const reader = response.body?.getReader();

        if (!reader) throw new Error("Image unavailable");
        const parts: ArrayBuffer[] = [];
        let size = 0;

        try {
          for (;;) {
            const next = await reader.read();

            if (next.done) break;
            size += next.value.byteLength;

            if (size > 524288 || !current()) {
              await reader.cancel();
              throw new Error("Image expired");
            }

            parts.push(new Uint8Array(next.value).buffer);
          }
        } finally {
          reader.releaseLock();
        }

        if (!current() || bytes + size > 2097152 || images.get(src) !== image)
          return;
        image.blob = new Blob(parts, { type: mime });
        bytes += size;
        image.snapshot = {
          key,
          kind: "ready",
          url: URL.createObjectURL(image.blob),
        };
        notifyImages();
        paint();
      })
      .catch(() => {
        removeImage(src);
        notifyImages();
      });
  };

  const planImages = (row: Row) => {
    for (const raw of [
      ...(Array.isArray(row.attachments.localImagePaths)
        ? row.attachments.localImagePaths
        : []),
      ...(Array.isArray(row.attachments.imageUrls)
        ? row.attachments.imageUrls
        : []),
    ]) {
      if (typeof raw === "string") {
        const src = source(raw, true);

        if (src)
          startImage(
            src.replace(/thumbnailWidth=640/u, "thumbnailWidth=160"),
            row.id,
            false,
          );
      }
    }

    const text = row.text
      .replace(/```[\s\S]*?```/gu, "")
      .replace(/`[^`]*`/gu, "");

    for (const match of text.matchAll(/!\[[^\]]*\]\(([^\s)]+)\)/gu)) {
      const src = source(match[1]!, false);

      if (src) startImage(src, row.id, true);
    }
  };

  function paint() {
    if (
      !current() ||
      document.visibilityState === "hidden" ||
      !principal ||
      !serverIdentity ||
      (principal.role === "owner" && !configured) ||
      !metadata ||
      !runtime ||
      metadata.id !== threadId ||
      typeof metadata.projectId !== "string" ||
      (routeProject !== null && routeProject !== metadata.projectId) ||
      metadata.visibility !== "visible" ||
      metadata.deletedAt !== null ||
      metadata.archivedAt !== null
    )
      return;

    if (
      principal.role !== "owner" &&
      (me?.userId !== principal.userId ||
        typeof me.onboardingCompletedAt !== "number")
    )
      return;

    if (
      timeline &&
      (timeline.runtimeId !== runtime || timeline.delta !== undefined)
    ) {
      close();

      return;
    }

    const messages = rows();

    const sidebarAllowed =
      preference !== null &&
      [
        "__automatic__",
        "__builtin__",
        "thread-list/thread-list",
        "chat-topics/topics",
      ].includes(preference);

    if (!messages.length && !(catalog && sidebarAllowed)) return;

    if (surface.kind === "waiting") {
      const mount = () => {
        if (!current() || !document.body) return;
        const frame = document.createElement("iframe");
        frame.title = "Live chat first screen";
        frame.dataset.earlyLiveRead = "";
        frame.dataset.threadId = threadId;
        frame.setAttribute(
          "sandbox",
          "allow-same-origin allow-top-navigation-by-user-activation allow-popups allow-popups-to-escape-sandbox",
        );
        frame.style.cssText =
          "position:fixed;inset:0;width:100%;height:100%;border:0;z-index:2147482000;background:Canvas";
        surface = { kind: "mounted", frame, doc: null };
        frame.addEventListener("load", () => {
          if (surface.kind === "mounted" && surface.frame === frame) {
            surface.doc = frame.contentDocument;
            paint();
          }
        });
        frame.srcdoc = template;
        document.body.append(frame);
      };

      if (document.body) mount();
      else {
        bodyObserver ??= new MutationObserver(() => {
          if (document.body) {
            bodyObserver?.disconnect();
            mount();
          }
        });
        bodyObserver.observe(document.documentElement, { childList: true });
      }

      return;
    }

    if (surface.kind !== "mounted" || !surface.doc?.querySelector("main"))
      return;

    const doc = surface.doc,
      main = doc.querySelector("main")!,
      nav = doc.querySelector("nav")!;

    const text = (tag: string, value: string) => {
      const element = doc.createElement(tag);
      element.textContent = value;

      return element;
    };

    const title = doc.querySelector("h1");

    if (title)
      title.textContent =
        typeof metadata.title === "string" ? metadata.title : "Chat";
    const status = doc.querySelector("small");

    if (status) status.textContent = "Live first screen · Recent messages";
    const textKey = JSON.stringify(messages.map((row) => [row.id, row.text]));

    if (textKey !== renderedText) {
      const pinned =
        main.scrollHeight - main.clientHeight - main.scrollTop < 40;

      const oldScroll = main.scrollTop;
      main.replaceChildren();

      for (const row of messages) {
        const article = doc.createElement("article");
        article.dataset.timelineRowId = row.id;
        article.dataset.messageRole = row.role;
        article.dataset.timelineRowKind = row.role;
        article.append(text("p", row.text));
        main.append(article);
        planImages(row);
      }

      main.scrollTop = !renderedText || pinned ? main.scrollHeight : oldScroll;
      renderedText = textKey;
    }

    for (const image of images.values()) {
      if (image.snapshot.kind !== "ready") continue;

      for (const rowId of image.rowIds) {
        const article = [...main.querySelectorAll<HTMLElement>("article")].find(
          (row) => row.dataset.timelineRowId === rowId,
        );

        if (
          !article ||
          [...article.querySelectorAll<HTMLImageElement>("img")].some(
            (node) => node.src === image.snapshot.url,
          )
        )
          continue;
        const element = doc.createElement("img");
        element.src = image.snapshot.url!;
        element.alt = "Chat image";
        element.dataset.earlyLiveThumbnail = "";
        article.append(element);
      }
    }

    surface.frame.dataset.earlyLiveTextReady = messages.length
      ? "true"
      : "false";
    const sidebarKey = `${catalogVersion}:${sidebarAllowed}`;

    if (sidebarKey !== renderedSidebar) {
      nav.replaceChildren();
      nav.setAttribute("aria-label", "Chats");
      renderedSidebar = sidebarKey;

      if (catalog && sidebarAllowed) {
        const projects = [
          ...(Array.isArray(catalog.projects) ? catalog.projects : []),
          catalog.personalProject,
        ].map(object);

        let scoped: string | null = null;

        try {
          const saved = object(
            JSON.parse(localStorage.getItem("omnyo.sidebar.scope") ?? "null"),
          );

          if (
            saved.kind === "project" &&
            typeof saved.projectId === "string" &&
            projects.some((project) => project.id === saved.projectId)
          )
            scoped = routeProject ?? String(metadata.projectId);
        } catch {}

        let count = 0;

        for (const project of projects) {
          if (
            typeof project.id !== "string" ||
            (scoped !== null && project.id !== scoped) ||
            !Array.isArray(project.threads)
          )
            continue;
          const section = doc.createElement("section");
          section.append(
            text(
              "h2",
              typeof project.name === "string" ? project.name : "Chats",
            ),
          );

          for (const raw of project.threads) {
            const thread = object(raw);

            if (
              thread.projectId !== project.id ||
              typeof thread.id !== "string" ||
              thread.visibility !== "visible" ||
              thread.deletedAt !== null ||
              thread.archivedAt !== null ||
              thread.shelvedAt != null ||
              ++count > 500
            )
              continue;

            const link = text(
              "a",
              typeof thread.title === "string" ? thread.title : "Untitled chat",
            ) as HTMLAnchorElement;

            link.target = "_top";
            link.href = `/projects/${encodeURIComponent(project.id)}/threads/${encodeURIComponent(thread.id)}`;
            link.dataset.sidebarThreadId = thread.id;
            link.dataset.sidebarProjectId = project.id;

            if (thread.id === threadId)
              link.setAttribute("aria-current", "page");
            section.append(link);
          }

          if (section.childElementCount > 1) nav.append(section);
        }
      }
    }

    const button = doc.querySelector<HTMLButtonElement>(
      "button[aria-label='Chats']",
    );

    if (button) button.onclick = () => doc.body.classList.toggle("show-chats");
    retryHandoff();
  }

  function start() {
    if (started || !current()) return;
    const boot = object(Reflect.get(window, "__omnyoBootV1"));

    if (
      !(boot.promise instanceof Promise) ||
      typeof window.__omnyoPeekRouteRead !== "function"
    )
      return;
    started = true;
    deadline = Number(boot.startedAt) + 20000;

    if (!Number.isFinite(deadline) || deadline <= Date.now()) {
      close();

      return;
    }

    timer = setTimeout(revoke, deadline - Date.now());
    void boot.promise
      .then((raw) => {
        const result = object(raw);

        if (result.status === 401 || result.status === 403) {
          close();

          return;
        }

        if (
          result.status !== 200 ||
          typeof result.text !== "string" ||
          result.text.length > 1048576
        )
          return;
        const body = object(JSON.parse(result.text));
        const part = object(object(body.parts).systemConfig);
        const settings = object(object(part.body).generalSettings);

        if (
          typeof body.serverIdentity !== "string" ||
          !body.serverIdentity ||
          part.status !== 200
        )
          return;
        serverIdentity = body.serverIdentity;
        configured = typeof settings.onboardingCompletedAt === "string";
        paint();
      })
      .catch(revoke);

    const read = (
      url: string,
      max: number,
      accept: (value: unknown) => void,
    ) => {
      const response = window.__omnyoPeekRouteRead?.(
        new URL(url, location.origin),
      );

      if (response)
        void response
          .then((value) => readJson(value, max))
          .then((value) => {
            if (current()) {
              accept(value);
              paint();
            }
          })
          .catch(() => {});
    };

    const base = `/api/v1/threads/${threadId}`;
    read(base + "?include=environment,host", 131072, (value) => {
      metadata = object(value);
    });

    const timelineUrl =
      base +
      "/timeline?deferContent=false&deltaFormat=assistant-text-append-v1&runtimeIdentity=server-v1" +
      (matchMedia("(max-width: 767px)").matches ? "&segmentLimit=8" : "");

    read(timelineUrl, 4194304, (value) => {
      timeline = object(value);
    });
    read("/api/v1/server/runtime", 32768, (value) => {
      const data = object(value);

      if (typeof data.runtimeId === "string") runtime = data.runtimeId;
    });
    read("/api/v1/sidebar-bootstrap", 2097152, (value) => {
      catalog = object(value);
      catalogVersion++;
      acceptPrincipal(catalog.readPrincipal);
    });
    read("/api/v1/team/me", 32768, (value) => {
      me = object(value);
      acceptPrincipal(me);
    });
    read("/api/v1/preferences/ui", 131072, (value) => {
      const data = object(
        object(object(value).preferences)["sidebar.threadListProvider"],
      );

      if (typeof data.value === "string") preference = data.value;
    });
  }

  window.addEventListener("omnyo-route-reads-ready", start);
  window.addEventListener("pagehide", revoke);
  window.addEventListener("popstate", routeChanged);
  window.addEventListener("hashchange", routeChanged);
  window.addEventListener("omnyo-app-route", routeChanged);
  window.addEventListener("omnyo-saved-read-revoked", revoke);
  window.addEventListener("storage", storageChanged);
  window.addEventListener("omnyo-chat-read-painted", handoff);
  document.addEventListener("load", retryHandoff, true);
  document.addEventListener("error", imageFailed, true);
  document.addEventListener("visibilitychange", hidden);
  const desktop = object(Reflect.get(window, "omnyoDesktop"));

  if (typeof desktop.onReadReplicaScopeChange === "function")
    offNative = desktop.onReadReplicaScopeChange(revoke) as () => void;
  else {
    const native = object(object(Reflect.get(window, "omnyo")).native);

    if (typeof native.subscribe === "function")
      offNative = native.subscribe((event: unknown) => {
        if (object(event).type === "read-replica-scope-changed") revoke();
      }) as () => void;
  }

  start();
}
