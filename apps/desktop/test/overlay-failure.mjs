import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { nativeImage } from "electron";

async function annotate(mosaic, report) {
  const img = new Image();
  img.src = mosaic;
  await img.decode();
  const canvas = document.createElement("canvas");
  canvas.width = report.viewport.width;
  canvas.height = report.viewport.height;
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  ctx.lineWidth = 3;

  function outline(element, color) {
    if (!element) return;
    const { left, right, top, bottom } = element.bounds;
    ctx.strokeStyle = color;
    ctx.strokeRect(left, top, right - left, bottom - top);
  }

  outline(report.target, "#00dcff");
  outline(report.cover ?? report.hit, "#ff4572");
  ctx.fillStyle = "#15151f";
  ctx.fillRect(0, canvas.height - 25, 260, 25);
  ctx.font = "bold 13px sans-serif";
  ctx.fillStyle = "#00dcff";
  ctx.fillText("Target", 8, canvas.height - 8);
  ctx.fillStyle = "#ff4572";
  ctx.fillText(report.cover ? "Paint cover" : "Hit", 80, canvas.height - 8);
  ctx.fillStyle = "#ffdf00";
  ctx.fillText("Probe", 192, canvas.height - 8);
  ctx.beginPath();
  ctx.arc(report.point.x, report.point.y, 5, 0, Math.PI * 2);
  ctx.fill();

  return canvas.toDataURL();
}

export function observeFailures(host, cache) {
  const wc = host.webContents;
  const evaluate = (code) => wc.executeJavaScript(code);
  let frame;
  wc.on("console-message", (event) => {
    if (event.message !== "omnyo:blocked-point" || frame) return;

    frame = wc
      .capturePage()
      .then((image) =>
        image.isEmpty()
          ? null
          : image
              .resize({ width: 24, height: 16, quality: "best" })
              .toDataURL(),
      )
      .catch(() => null);
  });

  async function reset() {
    frame = undefined;
    await evaluate(`window.__firstBlocked=null;
    window.__onBlocked=report=>{
      if(window.__firstBlocked)return;
      window.__firstBlocked=report;
      console.info("omnyo:blocked-point");
    };void 0`);
  }

  async function picture(report) {
    const mosaic = await frame;

    if (!mosaic || !report) return null;

    const data = await evaluate(
      "(" +
        annotate.toString() +
        ")(" +
        JSON.stringify(mosaic) +
        "," +
        JSON.stringify(report) +
        ")",
    );

    const result = nativeImage.createFromDataURL(data);

    if (result.isEmpty()) throw new Error("Missing annotated evidence");

    return result;
  }

  async function record() {
    const report = await evaluate("window.__firstBlocked");
    const image = await picture(report);

    if (report)
      console.error("First failed interaction", JSON.stringify(report));

    if (image) {
      const path = join(cache, "overlay-failure-" + process.pid + ".png");
      await writeFile(path, image.toPNG(), { flag: "wx", mode: 0o600 });
      console.error("Redacted screenshot", path);
    }
  }

  return { reset, picture, record };
}

export function nativeLayers(host) {
  return {
    size: host.getContentSize(),
    zoom: host.webContents.getZoomFactor(),
    layers: host.contentView.children.map((child, index) => ({
      index,
      bounds: child.getBounds(),
      visible: child.getVisible(),
      focused: child.webContents?.isFocused(),
    })),
  };
}
