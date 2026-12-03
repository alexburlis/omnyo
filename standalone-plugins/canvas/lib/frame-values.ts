export const frameValuesScript = `
(function () {
  const values = new Map();

  function report() {
    const marked = [...document.querySelectorAll("[data-canvas-value], .canvas-value")].slice(0, 64);

    marked.forEach((element, index) => {
      const label = element.getAttribute("data-canvas-value")?.trim();
      const key = label ? "key:" + label.slice(0, 80) : "index:" + index;

      if (values.has(key)) return;
      values.set(key, element);
      element.addEventListener("pointerenter", () => element.removeAttribute("data-canvas-value-changed"));
    });

    parent.postMessage({
      canvasFrameValues: [...values].map(([key, element]) => [key, element.textContent.trim().slice(0, 200)]),
    }, "*");
  }

  addEventListener("load", () => requestAnimationFrame(report), { once: true });
  addEventListener("message", (event) => {
    if (event.source !== parent || !Array.isArray(event.data?.canvasChangedValues)) return;

    for (const key of event.data.canvasChangedValues)
      values.get(key)?.setAttribute("data-canvas-value-changed", "");
  });
})();
`;
