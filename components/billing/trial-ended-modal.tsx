"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export function TrialEndedModal({ open, kind = "plan" }: { open: boolean; kind?: "trial" | "plan" }) {
  const pathname = usePathname();
  const onBilling = pathname === "/dashboard/billing" || pathname.startsWith("/dashboard/billing/");
  // A file link can belong to another workspace whose plan is active; the download checks that plan itself.
  const onFile = pathname.startsWith("/dashboard/files/");
  const planEnded = kind === "plan";
  return (
    <Dialog open={open && !onBilling && !onFile}>
      <DialogContent showCloseButton={false} className="max-w-md rounded-2xl p-6 sm:p-8" onPointerDownOutside={(event) => event.preventDefault()} onEscapeKeyDown={(event) => event.preventDefault()}>
        <DialogTitle className="text-xl font-semibold tracking-tight text-ink">
          {planEnded ? "Your PostBus Plan Has Ended" : "Your PostBus Business Trial Has Ended"}
        </DialogTitle>
        <DialogDescription className="mt-2 text-sm leading-relaxed text-muted">
          {planEnded
            ? "Your subscription plan has ended. To continue creating shipments, generating labels, and using PostBus, please choose a plan."
            : "Your free Business Plan trial has expired. To continue creating shipments, generating labels, and using PostBus automation, please upgrade your subscription."}
        </DialogDescription>
        <div className="mt-6 flex flex-col gap-2 sm:flex-row sm:justify-end">
          <Link href="/dashboard/billing#plans" className={cn(buttonVariants({ variant: "secondary" }), "w-full sm:w-auto")}>
            View Plans
          </Link>
          <Link href="/dashboard/billing" className={cn(buttonVariants(), "w-full sm:w-auto")}>
            Upgrade Now
          </Link>
        </div>
      </DialogContent>
    </Dialog>
  );
}
