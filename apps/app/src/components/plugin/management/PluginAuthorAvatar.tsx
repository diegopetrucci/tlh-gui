import { Avatar, AvatarFallback, AvatarImage } from "@bb/shared-ui/avatar";
import { cn } from "@bb/shared-ui/lib/utils";
import {
  TLH_BUILTIN_PUBLISHER_LABEL,
  TLH_PRODUCT_TILE_URL,
} from "@/lib/tlh-brand";

function authorInitials(name: string): string {
  const initials = name
    .trim()
    .split(/\s+/u)
    .slice(0, 2)
    .map((part) => part[0]?.toLocaleUpperCase() ?? "")
    .join("");
  return initials === "" ? "?" : initials;
}

export function PluginAuthorAvatar({
  name,
  github,
  size,
  official = false,
}: {
  name: string;
  github: string | null;
  size: "detail" | "page";
  official?: boolean;
}) {
  const githubUsername = official ? null : github;
  const avatarLabel = official
    ? `${TLH_BUILTIN_PUBLISHER_LABEL} logo`
    : githubUsername === null
      ? `${name}'s avatar`
      : `${name}'s GitHub avatar`;
  return (
    <Avatar
      role="img"
      aria-label={avatarLabel}
      className={cn(
        "border border-border bg-muted",
        size === "detail" ? "size-5" : "size-10",
      )}
    >
      {githubUsername === null ? null : (
        <AvatarImage
          src={`https://github.com/${githubUsername}.png?size=${size === "detail" ? 40 : 80}`}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
        />
      )}
      <AvatarFallback
        aria-hidden
        className={cn(
          "font-semibold text-subtle-foreground",
          size === "detail" ? "text-2xs" : "text-xs",
        )}
      >
        {official ? (
          <img
            src={TLH_PRODUCT_TILE_URL}
            alt=""
            className="size-4/5 object-contain"
          />
        ) : (
          authorInitials(name)
        )}
      </AvatarFallback>
    </Avatar>
  );
}
