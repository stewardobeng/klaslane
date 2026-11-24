import { ThemeToggle } from "@/components/app/ThemeToggle";
import type { ReactNode } from "react";
import { Logo } from "@/components/app/AppShell";

export function ClassEntry({ children }: { children: ReactNode }) {
  return (
    <main className="flex min-h-dvh flex-col">
      <header className="border-b bg-card">
        <div className="mx-auto flex min-h-16 max-w-[1336px] items-center justify-between px-5 sm:px-8 lg:px-12">
          <Logo />
          <ThemeToggle />
        </div>
      </header>
      {children}
    </main>
  );
}
