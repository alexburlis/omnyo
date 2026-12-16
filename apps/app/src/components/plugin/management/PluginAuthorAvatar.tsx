import { authorInitials } from "@/lib/initials";
import { Avatar, AvatarFallback, AvatarImage } from "@omnyo/shared-ui/avatar";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { OmnyoLogo } from "@/components/ui/omnyo-logo";

export function PluginAuthorAvatar({
  name,
  github,
  size,
  omnyoLogo = false,
}: {
  name: string;
  github: string | null;
  size: "detail" | "page";
  omnyoLogo?: boolean;
}) {
  const frame = cn(
    "border border-border bg-muted",
    size === "detail" ? "size-5" : "size-10",
  );

  const text = cn(
    "font-semibold text-subtle-foreground",
    size === "detail" ? "text-2xs" : "text-xs",
  );

  if (omnyoLogo || github === null)
    return (
      <span
        role="img"
        aria-label={`${name}'s avatar`}
        className={cn(
          "relative flex shrink-0 items-center justify-center overflow-hidden rounded-full",
          frame,
          text,
        )}
      >
        {omnyoLogo ? <OmnyoLogo className="size-4/5" /> : authorInitials(name)}
      </span>
    );

  return (
    <Avatar role="img" aria-label={`${name}'s GitHub avatar`} className={frame}>
      <AvatarImage
        src={`https://github.com/${github}.png?size=${size === "detail" ? 40 : 80}`}
        alt=""
        loading="lazy"
        referrerPolicy="no-referrer"
      />
      <AvatarFallback aria-hidden className={text}>
        {authorInitials(name)}
      </AvatarFallback>
    </Avatar>
  );
}
