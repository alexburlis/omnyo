import { CopyActionButton } from "@omnyo/shared-ui/copy-button";

async function writeToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);

    return true;
  } catch {
    return false;
  }
}

const INVITE_LINK = "https://omnyo.link/join/k3f9x2";

export function CopyButtonExample() {
  return (
    <div className="flex w-full max-w-sm items-center gap-2 rounded-lg border border-border px-3 py-2">
      <code className="min-w-0 flex-1 truncate font-mono text-xs">
        {INVITE_LINK}
      </code>
      <CopyActionButton
        text={INVITE_LINK}
        label="Copy invite link"
        variant="soft"
        size="xs"
        className="text-foreground"
        onCopyText={writeToClipboard}
      />
    </div>
  );
}
