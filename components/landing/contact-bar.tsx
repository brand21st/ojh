"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { WhatsappIcon } from "@/components/layout/whatsapp-support-button";
import { buttonVariants } from "@/components/ui/button";
import { siteConfig } from "@/lib/site-config";
import { cn } from "@/lib/utils";

const whatsappUrl = `https://wa.me/${siteConfig.supportWhatsapp}?text=${encodeURIComponent(
  "Hi, I have a question about PostBus."
)}`;

/** Sections with their own trial button, plus the footer: the phone bar steps aside for them. */
const HIDE_NEAR = "#hero-cta, #final-cta, footer";

function useBarVisible() {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const onScreen = new Set<Element>();
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) onScreen.add(entry.target);
        else onScreen.delete(entry.target);
      }
      setVisible(onScreen.size === 0);
    });
    document.querySelectorAll(HIDE_NEAR).forEach((element) => observer.observe(element));
    return () => observer.disconnect();
  }, []);
  return visible;
}

/** Trial and WhatsApp bar on phones and tablets; a WhatsApp button on wider screens. */
export function ContactBar() {
  const visible = useBarVisible();

  return (
    <>
      {visible ? (
        <div className="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-white/95 px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 backdrop-blur lg:hidden">
          <div className="mx-auto flex max-w-lg gap-3">
            <Link
              href={siteConfig.getStartedUrl}
              className={cn(buttonVariants({ variant: "primary", size: "lg" }), "flex-1 rounded-full font-bold")}
            >
              Start Free Trial
              <ArrowRight className="size-4" aria-hidden="true" />
            </Link>
            <a
              href={whatsappUrl}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="Chat with PostBus on WhatsApp"
              className="inline-flex size-12 shrink-0 items-center justify-center rounded-full bg-[#25D366] text-ink"
            >
              <WhatsappIcon />
            </a>
          </div>
        </div>
      ) : null}
      <a
        href={whatsappUrl}
        target="_blank"
        rel="noopener noreferrer"
        className="fixed bottom-6 right-6 z-40 hidden h-12 items-center gap-2 rounded-full bg-[#25D366] px-5 text-sm font-bold text-ink shadow-lg shadow-black/15 transition-transform hover:scale-[1.03] lg:inline-flex"
      >
        <WhatsappIcon className="size-5" />
        Chat on WhatsApp
      </a>
    </>
  );
}
