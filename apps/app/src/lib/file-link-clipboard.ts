import { copyToClipboardWithToast } from "./clipboard";

export function copyFilePathToClipboard(path: string): Promise<boolean> {
  return copyToClipboardWithToast(path, {
    successMessage: "File path copied",
    errorMessage: "Failed to copy file path",
  });
}

export function copyFileNameToClipboard(name: string): Promise<boolean> {
  return copyToClipboardWithToast(name, {
    successMessage: "File name copied",
    errorMessage: "Failed to copy file name",
  });
}
