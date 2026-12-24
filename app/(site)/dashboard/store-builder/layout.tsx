"use client";

import type { ReactNode } from "react";
import { usePathname } from "next/navigation";
import { Store } from "lucide-react";
import { PageHeader } from "@/components/dashboard/page-header";
import { BuilderNav } from "@/components/store-builder/builder-nav";
import { StoreStatusBar } from "@/components/store-builder/store-status-bar";
import styles from "@/components/store-builder/store-builder.module.css";
import { cn } from "@/lib/utils";

export default function StoreBuilderLayout({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  // The visual editors need the full width for their preview, so the nav sits on top.
  const wide = pathname.startsWith("/dashboard/store-builder/customize") || pathname.startsWith("/dashboard/store-builder/pages/");
  // Without a width of its own the column grows to fit the one-line nav, and the buttons on the right leave the screen.
  const fitted = pathname.startsWith("/dashboard/store-builder/pages");
  return (
    <div className={cn(styles.builder, "w-full min-w-0 space-y-3")}>
      <PageHeader title="Store Builder" description="Design, publish and grow your online store." icon={<Store className="size-6 text-brand" />} />
      <StoreStatusBar />
      <div className={cn("grid min-w-0 gap-4", fitted && "grid-cols-[minmax(0,1fr)]", !wide && "lg:grid-cols-[220px_minmax(0,1fr)]")}>
        <div className={cn(!wide && "lg:sticky lg:top-4 lg:self-start")}>
          <BuilderNav horizontal={wide} />
        </div>
        <div className="min-w-0">{children}</div>
      </div>
    </div>
  );
}
