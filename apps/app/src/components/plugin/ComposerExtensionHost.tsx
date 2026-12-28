import { useCallback, useMemo, type ReactNode } from "react";
import type { ComposerView } from "@omnyo/plugin-sdk";
import { useAppCommandContext } from "@/components/commands/AppCommandProvider";
import {
  PluginComposerHostProvider,
  PluginComposerViewProvider,
  type PluginComposerHost,
  type PluginComposerStaticView,
} from "./plugin-composer-host";

type ComposerExtensionController = {
  host: PluginComposerHost | null;
  focus(): void;
} & (
  | { view: ComposerView; staticView?: undefined }
  | { view?: undefined; staticView: PluginComposerStaticView }
);

type UseComposerExtensionControllerOptions = {
  host: PluginComposerHost | null;
  collapseIfFocused?(): boolean;
  focusDefault(): void;
} & (
  | { view: ComposerView; staticView?: undefined }
  | { view?: undefined; staticView: PluginComposerStaticView }
);

export function useComposerExtensionController({
  host,
  view,
  staticView,
  collapseIfFocused,
  focusDefault,
}: UseComposerExtensionControllerOptions): ComposerExtensionController {
  const focus = useCallback(() => {
    if (collapseIfFocused?.()) return;

    if (host !== null) {
      host.focus();

      return;
    }

    focusDefault();
  }, [collapseIfFocused, focusDefault, host]);

  useAppCommandContext("promptAvailable", true);

  return useMemo(
    () =>
      staticView !== undefined
        ? { host, staticView, focus }
        : { host, view: view!, focus },
    [focus, host, staticView, view],
  );
}

export function ComposerExtensionHost({
  controller,
  defaultRenderer,
}: {
  controller: ComposerExtensionController;
  defaultRenderer: ReactNode;
}) {
  return controller.staticView !== undefined ? (
    <PluginComposerViewProvider staticView={controller.staticView}>
      <PluginComposerHostProvider value={controller.host}>
        {defaultRenderer}
      </PluginComposerHostProvider>
    </PluginComposerViewProvider>
  ) : (
    <PluginComposerViewProvider value={controller.view}>
      <PluginComposerHostProvider value={controller.host}>
        {defaultRenderer}
      </PluginComposerHostProvider>
    </PluginComposerViewProvider>
  );
}
