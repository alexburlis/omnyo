import { estimateDecodedBase64Bytes, type ScreenshotAttachment } from "./contract.ts";
import { sanitizeFilename } from "./scrub.ts";

export interface DraftScreenshotItem {
  id: string;
  attachment: ScreenshotAttachment;
  previewUrl: string;
  byteSize: number;
}

const ACCEPTED_IMAGE_TYPES: ReadonlySet<string> = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);

const MAX_LONGEST_EDGE_PX = 1920;

const MAX_COMPRESSED_PNG_BYTES = 1_100_000;

export function isAcceptedScreenshotFile(file: File): boolean {
  if (ACCEPTED_IMAGE_TYPES.has(file.type.toLowerCase())) return true;

  return /\.(?:png|jpe?g|webp|gif)$/iu.test(file.name);
}

export function extractClipboardImageFiles(dataTransfer: DataTransfer | null): File[] {
  if (dataTransfer === null) return [];

  const collected: File[] = [];

  for (const item of dataTransfer.items) {
    if (item.kind !== "file") continue;

    const file = item.getAsFile();

    if (file !== null && isAcceptedScreenshotFile(file)) {
      collected.push(file);
    }
  }

  if (collected.length > 0) return collected;

  return [...dataTransfer.files].filter(isAcceptedScreenshotFile);
}

export async function compressUserImageFile(
  file: File,
  indexHint = 1,
): Promise<DraftScreenshotItem> {
  if (!isAcceptedScreenshotFile(file)) {
    throw new Error("Only PNG, JPEG, WebP, or GIF screenshots are supported.");
  }

  if (file.size > 20 * 1024 * 1024) {
    throw new Error("Screenshot is larger than the 20 MB upload limit.");
  }

  const rawDataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();

    reader.onerror = () => reject(new Error("Could not read image file."));
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.readAsDataURL(file);
  });

  const loadedImage = await new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();

    img.onerror = () => reject(new Error("Invalid image file."));
    img.onload = () => resolve(img);
    img.src = rawDataUrl;
  });

  const naturalWidth = Math.max(1, loadedImage.naturalWidth || 1);
  const naturalHeight = Math.max(1, loadedImage.naturalHeight || 1);
  const longest = Math.max(naturalWidth, naturalHeight);
  const scale = longest > MAX_LONGEST_EDGE_PX ? MAX_LONGEST_EDGE_PX / longest : 1;
  const targetWidth = Math.max(1, Math.round(naturalWidth * scale));
  const targetHeight = Math.max(1, Math.round(naturalHeight * scale));

  const canvas = document.createElement("canvas");
  canvas.width = targetWidth;
  canvas.height = targetHeight;
  const ctx = canvas.getContext("2d");

  if (ctx === null) {
    throw new Error("Canvas image processing is unavailable.");
  }

  ctx.drawImage(loadedImage, 0, 0, targetWidth, targetHeight);

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((pngBlob) => {
      if (pngBlob === null) {
        reject(new Error("Could not encode screenshot."));

        return;
      }

      if (pngBlob.size <= MAX_COMPRESSED_PNG_BYTES) {
        resolve(pngBlob);

        return;
      }

      canvas.toBlob((jpegBlob) => resolve(jpegBlob ?? pngBlob), "image/jpeg", 0.86);
    }, "image/png");
  });

  const mimeType: "image/png" | "image/jpeg" =
    blob.type === "image/jpeg" ? "image/jpeg" : "image/png";

  const previewUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();

    reader.onerror = () => reject(new Error("Could not encode screenshot."));
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.readAsDataURL(blob);
  });

  const comma = previewUrl.indexOf(",");

  if (comma === -1) {
    throw new Error("Could not read encoded screenshot.");
  }

  const base64 = previewUrl.slice(comma + 1);
  const byteSize = estimateDecodedBase64Bytes(base64);

  const safeBase = sanitizeFilename(file.name, `screenshot-${indexHint}.png`).replace(
    /\.[A-Za-z0-9]+$/u,
    "",
  );

  const filename = `${safeBase || `screenshot-${indexHint}`}.${mimeType === "image/png" ? "png" : "jpg"}`;

  return {
    id: crypto.randomUUID(),
    attachment: {
      kind: "user-upload",
      filename,
      mimeType,
      width: targetWidth,
      height: targetHeight,
      base64,
      redacted: false,
    },
    previewUrl,
    byteSize,
  };
}

export function formatBytesCompact(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;

  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;

  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
