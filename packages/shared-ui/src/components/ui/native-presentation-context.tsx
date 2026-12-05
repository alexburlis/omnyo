import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";

export type NativeHapticKind =
  | "selection"
  | "impact-light"
  | "impact-medium"
  | "impact-heavy"
  | "success"
  | "warning"
  | "error";

export interface NativeConfirmPayload {
  title: string;
  message?: string;
  actions: {
    id: string;
    label: string;
    style: "default" | "destructive" | "cancel";
  }[];
}

export interface NativePromptPayload {
  title: string;
  message?: string;
  defaultValue: string;
  actionLabel: string;
}

export interface NativePresentation {
  haptic(kind: NativeHapticKind): void;
  confirm?: (payload: NativeConfirmPayload) => Promise<{ actionId: string }>;
  prompt?: (
    payload: NativePromptPayload,
  ) => Promise<{ value: string } | { cancelled: true }>;
}

const NativePresentationContext = createContext<NativePresentation>({
  haptic() {},
});

export const NativePresentationProvider = NativePresentationContext.Provider;

export function useNativePresentation(): NativePresentation {
  return useContext(NativePresentationContext);
}

export function useNativePresentationRequest<T>({
  enabled,
  request,
  onResult,
}: {
  enabled: boolean;
  request: () => Promise<T>;
  onResult: (value: T) => void;
}) {
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState<unknown>(null);
  const current = useRef<{ attempt: number; promise: Promise<T> } | null>(null);
  const handled = useRef<number | null>(null);

  const retry = useCallback(() => {
    setError(null);
    setAttempt((value) => value + 1);
  }, []);

  useEffect(() => {
    if (!enabled || handled.current === attempt) return;

    if (current.current?.attempt !== attempt)
      current.current = { attempt, promise: Promise.resolve().then(request) };
    let active = true;
    void current.current.promise.then(
      (value) => {
        if (!active || handled.current === attempt) return;
        handled.current = attempt;
        onResult(value);
      },
      (cause: unknown) => {
        if (!active || handled.current === attempt) return;
        handled.current = attempt;
        setError(cause);
      },
    );

    return () => {
      active = false;
    };
  }, [attempt, enabled, onResult, request]);

  return { error, retry };
}
