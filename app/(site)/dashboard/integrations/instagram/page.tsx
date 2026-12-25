import { Suspense } from "react";
import type { Metadata } from "next";
import { InstagramPage } from "@/components/instagram/instagram-page";

export const metadata: Metadata = {
  title: "Instagram",
};

export default function InstagramIntegrationPage() {
  return (
    <Suspense fallback={null}>
      <InstagramPage />
    </Suspense>
  );
}
