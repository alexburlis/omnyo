import type { ReadReplicaScope } from "./read-replica-scope.js";
import type { NativeShellHandshake } from "./handshake.js";
import { NATIVE_BRIDGE_GLOBAL } from "./version.js";

export interface NativeShellApi extends NativeShellHandshake {
  getReadReplicaScope?(): Promise<ReadReplicaScope | null>;
  post(message: unknown): void;
  request(kind: string, payload: unknown): Promise<unknown>;
  copyTextAndImage?(text: string, imageUrl: string): Promise<unknown>;
  copyRichText?(text: string, html: string): Promise<unknown>;
  subscribe(listener: (event: unknown) => void): () => void;
}

function encodeForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</gu, "\\u003c")
    .replace(/\u2028/gu, "\\u2028")
    .replace(/\u2029/gu, "\\u2029");
}

export function buildBridgeInjectionScript(
  handshake: NativeShellHandshake,
  trustedServerUrl?: string,
): string {
  const encodedHandshake = encodeForScript(handshake);

  return `
(function () {
  try {
    var root = window.${NATIVE_BRIDGE_GLOBAL} = window.${NATIVE_BRIDGE_GLOBAL} || {};
    if (root.native && root.native.__installed) {
      root.native.__apply(${encodedHandshake});
      return;
    }
    var handshake = ${encodedHandshake};
    var readReplicaGeneration = 0;
    var trustedServerUrl = ${encodeForScript(trustedServerUrl ?? null)};
    var trustedDocument = function () {
      if (!trustedServerUrl) return false;
      try {
        var target = new URL(window.location.href);
        var server = new URL(trustedServerUrl);
        var prefix = server.pathname.replace(/\\/+$/, "");
        return target.origin === server.origin &&
          (!prefix || target.pathname === prefix || target.pathname.indexOf(prefix + "/") === 0);
      } catch (error) { return false; }
    };
    var listeners = [];
    var pending = {};
    var nextId = 0;
    var imagePastes = {};

    var discardImagePaste = function (id) {
      var entry = imagePastes[id];
      if (!entry) return;
      delete imagePastes[id];
      clearTimeout(entry.timer);
      entry.controller.abort();
    };

    var deliverImagePaste = function (id) {
      var entry = imagePastes[id];
      if (!entry || !entry.blob || !entry.image) return;
      var blob = entry.blob;
      var image = entry.image;
      discardImagePaste(id);
      if (!entry.target.isConnected || entry.href !== window.location.href
          || blob.size === 0 || blob.size > 35 * 1024 * 1024) return;
      var clipboard = new DataTransfer();
      clipboard.items.add(new File([blob], image.name, { type: image.type }));
      entry.target.dispatchEvent(new ClipboardEvent("paste", {
        bubbles: true, cancelable: true, clipboardData: clipboard
      }));
    };

    var send = function (message) {
      window.ReactNativeWebView.postMessage(JSON.stringify(message));
    };

    var post = function (message) {
      try {
        send(message);
      } catch (error) {
        // A navigation can tear the bridge down mid-call. Losing a haptic is
        // never worth an exception in the page.
      }
    };

    var native = {
      __installed: true,
      getReadReplicaScope: function () {
        if (!trustedDocument()) return Promise.resolve(null);
        var generation = readReplicaGeneration;
        return native.request("read-replica-scope", {}).then(function (scope) {
          if (generation !== readReplicaGeneration || !trustedDocument() || !scope || typeof scope.serverIdentity !== "string" || !scope.serverIdentity || scope.serverOrigin !== new URL(window.location.href).origin) return null;
          return scope;
        });
      },
      __beginImagePaste: function (id, url) {
        var target = document.activeElement;
        if (!target || !target.isContentEditable || !target.closest("[data-promptbox]")) return false;
        var controller = new AbortController();
        var timer = setTimeout(function () { discardImagePaste(id); }, 30000);
        imagePastes[id] = { target: target, timer: timer, href: window.location.href, controller: controller };
        fetch(url, { signal: controller.signal, credentials: "omit", cache: "no-store" })
          .then(function (response) {
            if (!response.ok) throw new Error("Keyboard image unavailable");
            return response.blob();
          })
          .then(function (blob) {
            var entry = imagePastes[id];
            if (!entry) return;
            entry.blob = blob;
            deliverImagePaste(id);
          })
          .catch(function () { discardImagePaste(id); });
        return true;
      },
      __finishImagePaste: function (id, image) {
        var entry = imagePastes[id];
        if (!entry) return;
        if (!image) { discardImagePaste(id); return; }
        entry.image = image;
        deliverImagePaste(id);
      },
      __apply: function (next) {
        for (var key in next) {
          if (Object.prototype.hasOwnProperty.call(next, key)) {
            native[key] = next[key];
          }
        }
      },
      __receive: function (event) {
        if (event && event.type === "read-replica-scope-changed") readReplicaGeneration += 1;
        if (event && event.type === "read-replica-scope-changed" && !trustedDocument()) {
          event = { type: "read-replica-scope-changed", scope: null };
        }
        if (event && event.type === "response") {
          var entry = pending[event.id];
          if (entry) {
            delete pending[event.id];
            clearTimeout(entry.timer);
            if (entry.enrolled && (entry.generation !== readReplicaGeneration || !trustedDocument())) {
              entry.resolve(null);
            } else if (event.response && event.response.ok) {
              entry.resolve(event.response.result);
            } else {
              entry.reject(new Error((event.response && event.response.error) || "native request failed"));
            }
          }
          return;
        }
        if (event && event.type === "safe-area" && event.safeArea) {
          native.safeArea = event.safeArea;
        }
        if (event && event.type === "font-scale") {
          native.fontScale = event.scale;
        }
        for (var i = 0; i < listeners.length; i += 1) {
          try {
            listeners[i](event);
          } catch (error) {
            // One bad listener must not stop the others.
          }
        }
      },
      post: post,
      copyTextAndImage: handshake.platform === "android" ? function (text, imageUrl) {
        return native.request("clipboard", { text: text, imageUrl: imageUrl });
      } : undefined,
      copyRichText: handshake.platform === "android" ? function (text, html) {
        return native.request("clipboard-html", { text: text, html: html });
      } : undefined,
      request: function (kind, payload) {
        return new Promise(function (resolve, reject) {
          var enrolled = kind === "read-replica-scope" || kind === "read-replica-grant";
          if (enrolled && (!trustedDocument() || (window.top && window.top !== window))) { resolve(null); return; }
          var id = "r" + String(nextId++) + "-" + String(Date.now());
          var timer = kind === "confirm" || kind === "prompt" ? undefined : setTimeout(function () {
            delete pending[id];
            reject(new Error("native request timed out"));
          }, kind === "clipboard" || kind === "share-file" || kind === "refresh-auth" ? 30000 : 10000);
          pending[id] = { resolve: resolve, reject: reject, timer: timer, enrolled: enrolled, generation: readReplicaGeneration };
          try {
            send({ type: "request", id: id, request: { kind: kind, payload: payload } });
          } catch (error) {
            delete pending[id];
            clearTimeout(timer);
            reject(new Error("native bridge unavailable"));
          }
        });
      },
      subscribe: function (listener) {
        listeners.push(listener);
        return function () {
          var index = listeners.indexOf(listener);
          if (index >= 0) listeners.splice(index, 1);
        };
      },
    };
    native.__apply(handshake);
    root.native = native;
  } catch (error) {
    // No bridge is a supported state. Leave the page alone.
  }
})();
true;
`;
}

export function buildBridgeEventScript(event: unknown): string {
  return `
(function () {
  try {
    var native = window.${NATIVE_BRIDGE_GLOBAL} && window.${NATIVE_BRIDGE_GLOBAL}.native;
    if (native && native.__receive) native.__receive(${encodeForScript(event)});
  } catch (error) {}
})();
true;
`;
}
