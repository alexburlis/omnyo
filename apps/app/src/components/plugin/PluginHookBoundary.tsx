import { Component, type ErrorInfo, type ReactNode } from "react";
import { PluginContext } from "./plugin-context";

interface PluginHookErrorBoundaryProps {
  pluginId: string;
  scope: string;
  children: ReactNode;
  fallback?: ReactNode;
}

interface PluginHookErrorBoundaryState {
  crashed: boolean;
}

class PluginHookErrorBoundary extends Component<
  PluginHookErrorBoundaryProps,
  PluginHookErrorBoundaryState
> {
  state: PluginHookErrorBoundaryState = { crashed: false };

  static getDerivedStateFromError(): PluginHookErrorBoundaryState {
    return { crashed: true };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.warn(
      `[plugin:${this.props.pluginId}] ${this.props.scope} crashed: ${error.message}`,
      info.componentStack,
    );
  }

  override render(): ReactNode {
    if (this.state.crashed) {
      return this.props.fallback ?? null;
    }

    return this.props.children;
  }
}

export function PluginHookBoundary({
  pluginId,
  scope,
  resetKey,
  fallback = null,
  children,
}: {
  pluginId: string;
  scope: string;
  resetKey: string;
  fallback?: ReactNode;
  children: ReactNode;
}) {
  return (
    <PluginContext.Provider value={pluginId}>
      <PluginHookErrorBoundary
        key={`${pluginId}:${scope}:${resetKey}`}
        pluginId={pluginId}
        scope={scope}
        fallback={fallback}
      >
        {children}
      </PluginHookErrorBoundary>
    </PluginContext.Provider>
  );
}
