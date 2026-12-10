import type { Plugin } from "vite";
import { publicNativeReadDocumentTemplate } from "@omnyo/client-core/native-read-document";
import { installDesktopReadPreview } from "./src/lib/desktop-read-preview";

export function desktopReadPreview(): Plugin {
  return {
    name: "omnyo-desktop-read-preview",
    transformIndexHtml: {
      order: "pre",
      handler() {
        return [
          {
            tag: "script",
            injectTo: "head-prepend",
            children: `;(${installDesktopReadPreview.toString()})(${JSON.stringify(publicNativeReadDocumentTemplate).replace(/</gu, "\\u003c")});`,
          },
        ];
      },
    },
  };
}
