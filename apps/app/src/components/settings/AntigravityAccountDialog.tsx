import { useEffect, useEffectEvent, useState, type ReactElement } from "react";
import { Button } from "@omnyo/shared-ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@omnyo/shared-ui/dialog";
import { AntigravitySignIn } from "@/components/pickers/AntigravitySignIn";
import { overflowDestinations } from "./antigravity-overflow";

type Machine = { id: string; name: string };

type Props = {
  machines: readonly Machine[];
  trigger: ReactElement;
  overflowOnly?: boolean;
  onOpenChange?: (open: boolean) => void;
  onSignedIn?: (hostId: string) => void;
  loadOverflow?: typeof overflowDestinations;
};

export function AntigravityAccountDialog({
  trigger,
  onOpenChange,
  ...props
}: Props) {
  const [open, setOpen] = useState(false);

  function change(next: boolean) {
    setOpen(next);
    onOpenChange?.(next);
  }

  return (
    <Dialog open={open} onOpenChange={change}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      {open ? (
        <DialogContent
          data-antigravity-setup=""
          className="max-h-[85dvh] grid-rows-[auto_minmax(0,1fr)] sm:max-w-md"
        >
          <DialogHeader>
            <DialogTitle>Sign in to Antigravity</DialogTitle>
          </DialogHeader>
          <div className="min-h-0 overflow-y-auto">
            <SignInSession {...props} close={() => change(false)} />
          </div>
        </DialogContent>
      ) : null}
    </Dialog>
  );
}

type SessionProps = Omit<Props, "trigger" | "onOpenChange"> & {
  close: () => void;
};

function SignInSession({
  machines,
  overflowOnly = false,
  close,
  onSignedIn,
  loadOverflow = overflowDestinations,
}: SessionProps) {
  const [initial] = useState(() => [...machines]);

  const [selected, select] = useState<Machine[] | null>(() =>
    overflowOnly || initial.length === 1 ? initial : null,
  );

  const [check, setCheck] = useState<{
    target: Machine | undefined;
    ids: string[] | null;
  } | null>(null);

  const [index, setIndex] = useState(0);
  const [skipped, setSkipped] = useState<string[]>([]);
  const [batch, setBatch] = useState(overflowOnly);
  const target = selected?.[index];

  const available = initial.filter((machine) =>
    machines.some((live) => live.id === machine.id),
  );

  const live = target && available.some((machine) => machine.id === target.id);

  function advance(skip: boolean) {
    if (!target) return;

    if (skip) setSkipped((previous) => [...previous, target.name]);
    else onSignedIn?.(target.id);

    if (!batch && !skip) {
      close();

      return;
    }

    setIndex((value) => value + 1);
  }

  useEffect(() => {
    if (selected !== null && (!batch || !target)) return;
    const controller = new AbortController();
    const { signal } = controller;
    void loadOverflow(signal).then(
      (ids) => {
        if (!signal.aborted) setCheck({ target, ids });
      },
      () => {
        if (!signal.aborted) setCheck({ target, ids: null });
      },
    );

    return () => controller.abort();
  }, [batch, loadOverflow, selected, target]);

  const checking = !check || check.target !== target;

  const trusted = available.filter((machine) =>
    check?.ids?.includes(machine.id),
  );

  const skip = useEffectEvent(() => advance(true));

  const removed =
    batch &&
    target &&
    (!live || (!checking && !check?.ids?.includes(target.id)));

  useEffect(() => {
    if (removed) skip();
  }, [removed, target]);

  if (!selected) {
    return (
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">
          Choose where to sign in. Google may ask for approval on each machine.
        </p>
        {trusted.length > 1 ? (
          <Button
            className="w-full"
            onClick={() => {
              setBatch(true);
              select(trusted);
            }}
          >
            All overflow machines ({trusted.length})
          </Button>
        ) : null}
        {checking ? (
          <p role="status" className="text-xs text-muted-foreground">
            Checking overflow machines…
          </p>
        ) : null}
        {check?.ids === null ? (
          <p className="text-xs text-muted-foreground">
            Overflow settings unavailable. Choose a machine below.
          </p>
        ) : null}
        {available.map((machine) => (
          <Button
            variant="outline"
            className="flex w-full justify-between"
            key={machine.id}
            onClick={() => select([machine])}
          >
            <span className="min-w-0 truncate">{machine.name}</span>
            {trusted.includes(machine) ? (
              <span className="text-xs text-muted-foreground">Overflow</span>
            ) : null}
          </Button>
        ))}
        {!available.length ? <p role="status">No machines available.</p> : null}
      </div>
    );
  }

  if (!target)
    return (
      <div className="space-y-3 text-sm">
        <p role="status">{selected.length - skipped.length} signed in</p>
        {skipped.length ? (
          <p className="break-words text-muted-foreground">
            Skipped · {skipped.join(", ")}. Check the connection and try again.
          </p>
        ) : null}
        <Button className="w-full" onClick={close}>
          Done
        </Button>
      </div>
    );

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap justify-between gap-2 text-sm">
        <span className="min-w-0 break-words font-medium">{target.name}</span>
        {batch && selected.length > 1 ? (
          <span className="text-muted-foreground">
            {index + 1} of {selected.length}
          </span>
        ) : null}
      </div>
      {!live || removed ? (
        <p role="status">Machine unavailable for sign-in.</p>
      ) : batch && checking ? (
        <p role="status">Checking overflow settings…</p>
      ) : (
        <AntigravitySignIn
          key={target.id}
          hostId={target.id}
          autoStart
          inDialog
          onCancel={close}
          onSuccess={() => advance(false)}
          onStartUnavailable={batch ? () => advance(true) : undefined}
        />
      )}
      {batch ? (
        <Button size="sm" variant="ghost" onClick={() => advance(true)}>
          Skip this machine
        </Button>
      ) : null}
    </div>
  );
}
