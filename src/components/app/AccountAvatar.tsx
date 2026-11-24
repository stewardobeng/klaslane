import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import type { User } from "@/lib/api";
import { cn } from "@/lib/utils";

export function AccountAvatar({
  user,
  className,
  decorative = true,
}: {
  user: Pick<User, "name" | "avatar_url">;
  className?: string;
  decorative?: boolean;
}) {
  const initials = user.name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => Array.from(part)[0])
    .join("");
  return (
    <Avatar className={cn("size-9 rounded-lg font-bold", className)} aria-hidden={decorative}>
      {user.avatar_url && (
        <AvatarImage
          key={user.avatar_url}
          src={user.avatar_url}
          className="object-cover"
          alt={decorative ? "" : "Profile photo"}
        />
      )}
      <AvatarFallback className="rounded-none bg-primary text-primary-foreground uppercase">
        {initials || "?"}
      </AvatarFallback>
    </Avatar>
  );
}
