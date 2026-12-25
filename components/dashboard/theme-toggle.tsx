"use client";

import { Moon, Sun } from "lucide-react";
import { useTheme } from "next-themes";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";

function useThemeSwitch() {
  const { theme, setTheme } = useTheme();
  const next = theme === "dark" ? "light" : "dark";
  return { label: `Switch to ${next} theme`, switchTheme: () => setTheme(next) };
}

function ThemeIcon() {
  return (
    <>
      <Sun className="size-4 dark:hidden" />
      <Moon className="hidden size-4 dark:block" />
    </>
  );
}

/** Hidden on phones: the top bar has no room for it there, so ThemeMenuItem takes over. */
export function ThemeToggle() {
  const { label, switchTheme } = useThemeSwitch();

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className="max-sm:hidden"
      aria-label={label}
      onClick={switchTheme}
    >
      <ThemeIcon />
    </Button>
  );
}

/** The same switch inside the profile menu, on phones only. */
export function ThemeMenuItem() {
  const { label, switchTheme } = useThemeSwitch();

  return (
    <DropdownMenuItem className="sm:hidden" onClick={switchTheme}>
      <ThemeIcon />
      {label}
    </DropdownMenuItem>
  );
}
