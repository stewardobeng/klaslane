export function NotificationBadge({ count, className = "" }: { count: number; className?: string }) {
  if (count === 0) return null;
  return (
    <span
      aria-hidden="true"
      className={`grid h-4 min-w-4 shrink-0 place-items-center rounded-full bg-destructive px-1 text-[10px] leading-none font-bold tabular-nums text-destructive-foreground ${className}`}
    >
      {count > 99 ? "99+" : count}
    </span>
  );
}
