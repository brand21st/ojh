import type { ReactNode } from "react";
import type { Metadata } from "next";
import { GoogleAnalytics } from "@/components/analytics/google-analytics";

export const metadata: Metadata = {
  title: "Create account",
};

export default function RegisterLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <GoogleAnalytics />
      {children}
    </>
  );
}
