import { Moon, Sun } from "lucide-react";
import { Button } from "@/components/ui/button";
import { setTheme, useTheme } from "@/lib/theme";

export function ThemeToggle({ className }: { className?: string }) {
  const dark = useTheme() === "dark";
  const Icon = dark ? Sun : Moon;
  return (
    <Button
      variant="outline"
      size="icon"
      type="button"
      role="switch"
      aria-label="Dark theme"
      aria-checked={dark}
      title={dark ? "Switch to light theme" : "Switch to dark theme"}
      {...(className ? { className } : {})}
      onClick={() => setTheme(dark ? "light" : "dark")}
    >
      <Icon aria-hidden="true" />
    </Button>
  );
}
