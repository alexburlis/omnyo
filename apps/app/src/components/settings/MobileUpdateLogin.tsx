import { useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation } from "react-router-dom";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { Input } from "@omnyo/shared-ui/input";
import { copyToClipboardWithToast } from "@/lib/clipboard";
import { sdk } from "@/lib/sdk";
import {
  canRequestConnectSignIn,
  nativeShellServerSummary,
  shellOpenExternal,
  shellRequestConnectSignIn,
} from "@/lib/native-shell";
import { getSettingsRoutePath } from "@/lib/route-paths";
import { getMutationErrorMessage } from "@/lib/mutation-errors";

function errorText(error: unknown) {
  return getMutationErrorMessage({
    error,
    fallbackMessage: "Couldn't sign in to server updates.",
  });
}

export function MobileUpdateLogin({
  children,
  needsUpdateAccess,
}: {
  children: ReactNode;
  needsUpdateAccess: boolean;
}) {
  const { search } = useLocation();

  if (nativeShellServerSummary()?.mode === "connect")
    return needsUpdateAccess ? (
      <PairedPhoneUpdates>{children}</PairedPhoneUpdates>
    ) : (
      children
    );

  if (new URLSearchParams(search).get("phoneSignIn") === "1")
    return <ConfirmPhoneLogin />;

  return children;
}

function PairedPhoneUpdates({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const supportsAccountSignIn = canRequestConnectSignIn();

  const connectSignIn = useMutation({
    mutationFn: () => shellRequestConnectSignIn(),
    onSuccess: (result) => {
      if (!result.signedIn) return;
      void queryClient.invalidateQueries({
        queryKey: ["system", "mobileUpdateLogin"],
      });
      void queryClient.invalidateQueries({ queryKey: ["system", "appUpdate"] });
    },
  });

  const start = useMutation({
    mutationFn: () => sdk.system.startMobileUpdateLogin(),
  });

  const login = useQuery({
    queryKey: ["system", "mobileUpdateLogin"],
    queryFn: () => sdk.system.mobileUpdateLogin(),
    staleTime: 0,
    refetchOnWindowFocus: "always",
    refetchInterval: (query) =>
      start.isSuccess &&
      !query.state.data?.signedIn &&
      Date.now() - start.submittedAt < 10 * 60_000
        ? 5000
        : false,
  });

  if (login.data?.signedIn) return children;

  if (login.isPending)
    return (
      <p role="status" className="p-4 text-sm text-muted-foreground">
        Checking your sign-in…
      </p>
    );

  if (login.isError)
    return (
      <div className="space-y-2 p-4">
        <p role="alert" className="text-sm">
          {errorText(login.error)}
        </p>
        <Button size="sm" onClick={() => void login.refetch()}>
          Retry
        </Button>
      </div>
    );

  const openSignIn = () => {
    const url = new URL(
      getSettingsRoutePath("updates"),
      window.location.origin,
    );

    url.searchParams.set("phoneSignIn", "1");
    shellOpenExternal(url.href);
  };

  const signInCode = start.data?.code ?? null;

  const codeDisplay =
    signInCode === null ? null : (
      <div className="flex flex-wrap items-center gap-2">
        <code className="rounded bg-muted px-2 py-1 font-mono text-sm select-all">
          {signInCode}
        </code>
        <Button
          size="sm"
          variant="outline"
          onClick={() =>
            void copyToClipboardWithToast(signInCode, {
              successMessage: "Sign-in code copied",
              errorMessage: "Couldn't copy sign-in code",
            })
          }
        >
          <Icon name="Copy" aria-hidden />
          Copy code
        </Button>
        <Button size="sm" onClick={openSignIn}>
          Open sign-in
        </Button>
      </div>
    );

  if (supportsAccountSignIn) {
    return (
      <div className="space-y-3 p-4">
        <p className="text-sm">
          Sign in to your Omnyo account on this phone for full access to
          updates, plugins, machines, and settings.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            disabled={connectSignIn.isPending}
            onClick={() => connectSignIn.mutate()}
          >
            {connectSignIn.isPending
              ? "Signing in…"
              : "Sign in with Omnyo account"}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={start.isPending}
            onClick={() => start.mutate()}
          >
            Sign in with browser code
          </Button>
        </div>
        {connectSignIn.isError ? (
          <p role="alert" className="text-sm">
            {errorText(connectSignIn.error)}
          </p>
        ) : null}
        {codeDisplay}
        {start.isError ? (
          <p role="alert" className="text-sm">
            {errorText(start.error)}
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <div className="space-y-3 p-4">
      <p className="text-sm">
        {signInCode !== null
          ? "Enter this code in the browser to sign in on this phone."
          : "Sign in as the server owner to manage updates from this phone."}
      </p>
      {codeDisplay}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant={signInCode !== null ? "outline" : "default"}
          disabled={start.isPending}
          onClick={() => start.mutate()}
        >
          {signInCode !== null ? "Get a new code" : "Sign in to server updates"}
        </Button>
      </div>
      {start.isError ? (
        <p role="alert" className="text-sm">
          {errorText(start.error)}
        </p>
      ) : null}
    </div>
  );
}

function ConfirmPhoneLogin() {
  const [code, setCode] = useState("");
  const trimmedCode = code.trim();

  const confirm = useMutation({
    mutationFn: (value: string) =>
      sdk.system.confirmMobileUpdateLogin({ code: value }),
  });

  if (confirm.isSuccess)
    return (
      <div className="space-y-2">
        <p role="status">Your phone is signed in to server updates.</p>
        <a className="underline" href="omnyo://settings/updates">
          Return to Omnyo
        </a>
      </div>
    );

  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        confirm.mutate(trimmedCode.toUpperCase());
      }}
    >
      <label className="text-sm" htmlFor="phone-update-code">
        Enter the sign-in code shown in your Omnyo app.
      </label>
      <Input
        id="phone-update-code"
        value={code}
        onChange={(event) => setCode(event.target.value)}
        autoCapitalize="characters"
        autoComplete="off"
        spellCheck={false}
      />
      <Button
        type="submit"
        size="sm"
        disabled={confirm.isPending || !/^[0-9a-f]{12}$/iu.test(trimmedCode)}
      >
        Sign in this phone
      </Button>
      {confirm.isError ? <p role="alert">{errorText(confirm.error)}</p> : null}
    </form>
  );
}
