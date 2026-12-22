import type { ReactNode } from "react";
import type { Metadata } from "next";
import { SalesShell } from "@/components/sales/sales-shell";

export const metadata: Metadata = {
  title: { default: "Sales", template: "%s · PostBus Sales" },
  robots: { index: false, follow: false },
};

export default function SalesLayout({ children }: { children: ReactNode }) {
  return <SalesShell>{children}</SalesShell>;
}
