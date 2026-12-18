import { useState, type FormEvent } from "react";
import { Button } from "@omnyo/shared-ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@omnyo/shared-ui/dialog";
import { Input } from "@omnyo/shared-ui/input";

export function DialogExample(props: { defaultOpen?: boolean }) {
  const [isOpen, setIsOpen] = useState(props.defaultOpen ?? false);
  const [isSaving, setIsSaving] = useState(false);

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setIsSaving(true);
    window.setTimeout(() => {
      setIsSaving(false);
      setIsOpen(false);
    }, 1500);
  }

  return (
    <Dialog open={isOpen} onOpenChange={setIsOpen}>
      <DialogTrigger asChild>
        <Button variant="outline">New branch</Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>New branch</DialogTitle>
          <DialogDescription>Branch from main in omnyo.</DialogDescription>
        </DialogHeader>
        <form className="grid gap-4" onSubmit={create}>
          <Input
            aria-label="Branch name"
            defaultValue="feat/design-system-library"
            disabled={isSaving}
          />
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline" disabled={isSaving}>
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" disabled={isSaving} aria-busy={isSaving}>
              {isSaving ? "Creating" : "Create branch"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
