import type { Plugin } from "vite";
import { publicNativeReadDocumentTemplate } from "@omnyo/client-core/native-read-document";
import { installEarlyLiveRead } from "./src/lib/early-live-read";

export function earlyLiveRead(): Plugin {
  const frame = publicNativeReadDocumentTemplate.replace(
    /<script\b[^>]*>[\s\S]*?<\/script>/gu,
    "",
  );

  return {
    name: "omnyo-early-live-read",
    transformIndexHtml: {
      order: "pre",
      handler() {
        return [
          {
            tag: "script",
            injectTo: "head-prepend",
            children: `;(${installEarlyLiveRead.toString()})(${JSON.stringify(frame).replace(/</gu, "\\u003c")});`,
          },
        ];
      },
    },
  };
}
