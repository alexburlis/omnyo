export const VIEWPORT_NO_ZOOM_CONTENT =
  "width=device-width, initial-scale=1.0, minimum-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover, interactive-widget=resizes-content";

export function buildDisableZoomScript(): string {
  const content = JSON.stringify(VIEWPORT_NO_ZOOM_CONTENT);

  return `
(function () {
  if (typeof document === "undefined" || window.__omnyoDisableZoomInstalled) return;
  window.__omnyoDisableZoomInstalled = true;

  var VIEWPORT_CONTENT = ${content};

  function lockViewport() {
    var head = document.head || document.getElementsByTagName("head")[0];
    if (!head) return;
    var meta = document.querySelector('meta[name="viewport"]');
    if (!meta) {
      meta = document.createElement("meta");
      meta.setAttribute("name", "viewport");
      meta.setAttribute("content", VIEWPORT_CONTENT);
      head.appendChild(meta);
      return;
    }
    var current = meta.getAttribute("content") || "";
    var hasMinScale = /(?:^|,)\\s*minimum-scale\\s*=\\s*1(?:\\.0+)?\\s*(?:,|$)/i.test(current);
    var hasMaxScale = /(?:^|,)\\s*maximum-scale\\s*=\\s*1(?:\\.0+)?\\s*(?:,|$)/i.test(current);
    var hasNoScale = /(?:^|,)\\s*user-scalable\\s*=\\s*(?:no|0)\\s*(?:,|$)/i.test(current);
    if (!hasMinScale || !hasMaxScale || !hasNoScale) {
      meta.setAttribute("content", VIEWPORT_CONTENT);
    }
  }

  lockViewport();
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", lockViewport, { once: true });
  }

  function preventDefaultIfUnhandled(event) {
    if (!event.defaultPrevented && event.cancelable) {
      event.preventDefault();
    }
  }

  document.addEventListener("gesturestart", preventDefaultIfUnhandled, { passive: false });
  document.addEventListener("gesturechange", preventDefaultIfUnhandled, { passive: false });
  document.addEventListener("gestureend", preventDefaultIfUnhandled, { passive: false });

  var touchMoveActive = false;

  function handleTouchMove(event) {
    if (event.touches.length > 1) {
      preventDefaultIfUnhandled(event);
    }
  }

  function setTouchMoveActive(active) {
    if (active === touchMoveActive) return;
    touchMoveActive = active;
    if (active) {
      document.addEventListener("touchmove", handleTouchMove, { passive: false });
    } else {
      document.removeEventListener("touchmove", handleTouchMove);
    }
  }

  document.addEventListener(
    "touchstart",
    function (event) {
      if (event.touches.length > 1) {
        setTouchMoveActive(true);
      }
    },
    { passive: true },
  );

  function handleTouchEnd(event) {
    if (event.touches.length < 2) {
      setTouchMoveActive(false);
    }
  }

  document.addEventListener("touchend", handleTouchEnd, { passive: true });
  document.addEventListener("touchcancel", handleTouchEnd, { passive: true });
})();
true;
`;
}
