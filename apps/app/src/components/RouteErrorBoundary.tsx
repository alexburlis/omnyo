import { Component, type ErrorInfo, type ReactNode } from "react";
import { Button } from "@omnyo/shared-ui/button";

interface RouteErrorBoundaryProps {
  children: ReactNode;
  resetKey: string;
  onGoHome: () => void;
}

interface RouteErrorBoundaryState {
  error: Error | null;
  errorResetKey: string | null;
}

export class RouteErrorBoundary extends Component<
  RouteErrorBoundaryProps,
  RouteErrorBoundaryState
> {
  override state: RouteErrorBoundaryState = {
    error: null,
    errorResetKey: null,
  };

  static getDerivedStateFromError(
    error: unknown,
  ): Partial<RouteErrorBoundaryState> {
    return {
      error: error instanceof Error ? error : new Error(String(error)),
    };
  }

  static getDerivedStateFromProps(
    props: RouteErrorBoundaryProps,
    state: RouteErrorBoundaryState,
  ): RouteErrorBoundaryState | null {
    if (state.error !== null && state.errorResetKey !== props.resetKey) {
      return {
        error: null,
        errorResetKey: props.resetKey,
      };
    }

    if (state.error === null && state.errorResetKey !== props.resetKey) {
      return {
        error: null,
        errorResetKey: props.resetKey,
      };
    }

    return null;
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("[Omnyo] route failed to render", error, info.componentStack);
  }

  override render(): ReactNode {
    const { error } = this.state;

    if (error === null) {
      return this.props.children;
    }

    return (
      <div
        role="alert"
        data-testid="route-error-boundary"
        className="flex min-h-0 flex-1 items-center justify-center p-6"
      >
        <div className="w-full max-w-md space-y-3 rounded-2xl border border-border bg-card p-6 text-card-foreground shadow-sm">
          <h1 className="text-base font-semibold text-foreground">
            Something went wrong on this page
          </h1>
          <p className="text-sm text-muted-foreground">
            The rest of Omnyo is still intact. You can retry this screen or go
            back home.
          </p>
          {error.message ? (
            <p className="rounded-md border border-border-hairline bg-muted/40 px-3 py-2 font-mono text-xs break-words text-muted-foreground">
              {error.message}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2 pt-1">
            <Button
              type="button"
              size="sm"
              onClick={() =>
                this.setState({
                  error: null,
                  errorResetKey: this.props.resetKey,
                })
              }
            >
              Try again
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                this.setState({
                  error: null,
                  errorResetKey: this.props.resetKey,
                });
                this.props.onGoHome();
              }}
            >
              Go home
            </Button>
          </div>
        </div>
      </div>
    );
  }
}
