"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, ChevronRight, Menu, Search } from "lucide-react";
import { toast } from "sonner";
import { CommandSearch } from "@/components/dashboard/command-search";
import { ServiceToggle } from "@/components/dashboard/service-toggle";
import { SidekickLauncher } from "@/components/sidekick/sidekick-launcher";
import { ThemeToggle } from "@/components/dashboard/theme-toggle";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { breadcrumbs, isResourceIdSegment } from "@/lib/dashboard/nav";
import { formatRelative, initials } from "@/lib/format";
import { labelTemplateName, manifestNumber, orderNumber, salesInvoiceNumber, shipmentNumber } from "@/lib/dashboard/records";
import { api } from "@/lib/hooks/use-api";
import { INDIA_POST_QUERY_KEY, useIndiaPost } from "@/lib/hooks/use-india-post";
import { useNotifications } from "@/lib/hooks/use-notifications";
import { parcelServiceCode } from "@/modules/india-post/booking-service";
import { hideWorkspaceBookingToggle } from "@/modules/india-post/contracts";
import { resetAnalyticsUser } from "@/lib/analytics/posthog";
import { createClient } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";
import { indiaPostServiceLabel } from "@/types/domain";
import type { IndiaPostConfig, ManifestRecord, MeResponse, OrderRecord, ShipmentRecord } from "@/types/api";

export function Topbar({
  me,
  onMenuClick,
}: {
  me?: MeResponse | null;
  onMenuClick: () => void;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const queryClient = useQueryClient();
  const crumbs = useMemo(() => breadcrumbs(pathname), [pathname]);
  const orderCrumbId = crumbs.find((crumb) => crumb.resourceId && crumb.href.startsWith("/dashboard/orders/"))?.label;
  const shipmentCrumbId = crumbs.find((crumb) => crumb.resourceId && crumb.href.startsWith("/dashboard/shipments/"))?.label;
  const invoiceCrumbId = crumbs.find((crumb) => crumb.resourceId && crumb.href.startsWith("/dashboard/invoices/"))?.label;
  const templateCrumbId = crumbs.find((crumb) => crumb.resourceId && crumb.href.startsWith("/dashboard/labels/templates/"))?.label;
  const manifestCrumbId = crumbs.find((crumb) => crumb.resourceId && crumb.href.startsWith("/dashboard/manifests/"))?.label;
  const order = useQuery({
    queryKey: ["order", orderCrumbId],
    queryFn: () => api<OrderRecord>(`/api/v1/orders/${orderCrumbId}`),
    enabled: Boolean(orderCrumbId && isResourceIdSegment(orderCrumbId)),
    staleTime: 30_000,
  });
  const shipment = useQuery({
    queryKey: ["shipment", shipmentCrumbId],
    queryFn: () => api<ShipmentRecord>(`/api/v1/shipments/${shipmentCrumbId}`),
    enabled: Boolean(shipmentCrumbId && isResourceIdSegment(shipmentCrumbId)),
    staleTime: 30_000,
  });
  const salesInvoice = useQuery({
    queryKey: ["sales-invoice", invoiceCrumbId],
    queryFn: () =>
      api<{ invoiceNumber: string | null; orderNumber: string }>(`/api/v1/sales-invoices/${invoiceCrumbId}`),
    enabled: Boolean(invoiceCrumbId && isResourceIdSegment(invoiceCrumbId)),
    staleTime: 30_000,
  });
  const orderCrumbLabel = order.data ? orderNumber(order.data) : null;
  const shipmentCrumbLabel = shipment.data ? shipmentNumber(shipment.data) : null;
  const invoiceCrumbLabel = salesInvoice.data ? salesInvoiceNumber(salesInvoice.data) : null;
  const labelTemplates = useQuery({
    queryKey: ["label-template"],
    queryFn: () => api<{ template: { library?: Array<{ id: string; name?: string | null }> | null } }>("/api/v1/label-template"),
    enabled: Boolean(templateCrumbId && isResourceIdSegment(templateCrumbId)),
    staleTime: 30_000,
  });
  const templateCrumbLabel = labelTemplates.data ? labelTemplateName(labelTemplates.data.template, templateCrumbId ?? "") : null;
  const manifest = useQuery({
    queryKey: ["manifest", manifestCrumbId],
    queryFn: () => api<ManifestRecord>(`/api/v1/manifests/${manifestCrumbId}`),
    enabled: Boolean(manifestCrumbId && isResourceIdSegment(manifestCrumbId)),
    staleTime: 30_000,
  });
  const manifestCrumbLabel = manifest.data ? manifestNumber(manifest.data) : null;
  const indiaPost = useIndiaPost();
  const defaultServiceLabel = indiaPostServiceLabel(
    indiaPost.data?.defaultServiceCode ?? "SP_INLAND_PARCEL"
  );
  const bookingOptions = [
    {
      value: "DEFAULT",
      label: "Default",
      title: `Use the India Post default service (${defaultServiceLabel})`,
    },
    { value: "SP_INLAND_PARCEL", label: "SP", title: "Speed Post Parcel Domestic" },
    { value: "BUSINESS_PARCEL", label: "BP", title: "Business Parcel" },
  ];
  const bookingService = useMutation({
    mutationFn: (service: string) =>
      api<{ bookingServiceOverride: string | null; serviceCode: string }>(
        "/api/v1/integrations/india-post/booking-service",
        {
          method: "PATCH",
          body: JSON.stringify({ service }),
        }
      ),
    onSuccess: (data) => {
      queryClient.setQueryData<IndiaPostConfig>(INDIA_POST_QUERY_KEY, (current) =>
        current ? { ...current, bookingServiceOverride: data.bookingServiceOverride } : current
      );
      queryClient.invalidateQueries({ queryKey: INDIA_POST_QUERY_KEY });
      queryClient.invalidateQueries({ queryKey: ["orders"] });
      const label = indiaPostServiceLabel(data.serviceCode);
      toast.success(
        data.bookingServiceOverride
          ? `Switched to ${label}.`
          : `Using the default service, ${label}.`
      );
    },
    onError: (error: Error) => toast.error(error.message),
  });
  const bookingValue = parcelServiceCode(indiaPost.data?.bookingServiceOverride) ?? "DEFAULT";
  const canChangeBooking = me?.role !== "VIEWER";
  const [searchOpen, setSearchOpen] = useState(false);
  const notifications = useNotifications();
  const items = notifications.items;
  const unread = notifications.unread;

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setSearchOpen(true);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  async function signOut() {
    resetAnalyticsUser();
    try {
      const supabase = createClient();
      await supabase.auth.signOut();
    } catch {
      // still leave the product surface
    }
    router.push("/login");
    router.refresh();
  }

  return (
    <header className="flex h-14 items-center gap-2 border-b border-border bg-background px-3 sm:px-4 lg:px-5">
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="md:hidden"
        onClick={onMenuClick}
        aria-label="Open navigation"
        data-mobile-nav-trigger
      >
        <Menu className="size-5" />
      </Button>
      <p className="min-w-0 flex-1 truncate text-sm font-semibold capitalize text-ink md:hidden">
        {(() => {
          const last = crumbs[crumbs.length - 1];
          if (!last) return null;
          if (!last.resourceId) return last.label;
          if (last.href.startsWith("/dashboard/orders/")) return orderCrumbLabel ?? "Order";
          if (last.href.startsWith("/dashboard/shipments/")) return shipmentCrumbLabel ?? "Shipment";
          if (last.href.startsWith("/dashboard/invoices/")) return invoiceCrumbLabel ?? "Invoice";
          if (last.href.startsWith("/dashboard/manifests/")) return manifestCrumbLabel ?? "Manifest";
          return templateCrumbLabel ?? "Template";
        })()}
      </p>

      <nav aria-label="Breadcrumb" className="hidden min-w-0 flex-1 items-center gap-1 text-sm md:flex">
        {crumbs.map((crumb, index) => (
          <span key={crumb.href} className="flex min-w-0 items-center gap-1">
            {index > 0 ? <ChevronRight className="size-3.5 text-muted" /> : null}
            <Link
              href={crumb.href}
              prefetch={false}
              aria-current={index === crumbs.length - 1 ? "page" : undefined}
              className={cn(
                "truncate hover:text-brand",
                crumb.resourceId ? "font-medium normal-case" : "capitalize",
                index === crumbs.length - 1 ? "font-medium text-ink" : "text-muted"
              )}
            >
              {crumb.resourceId && crumb.href.startsWith("/dashboard/orders/")
                ? orderCrumbLabel ?? "…"
                : crumb.resourceId && crumb.href.startsWith("/dashboard/shipments/")
                  ? shipmentCrumbLabel ?? "…"
                  : crumb.resourceId && crumb.href.startsWith("/dashboard/invoices/")
                    ? invoiceCrumbLabel ?? "…"
                    : crumb.resourceId && crumb.href.startsWith("/dashboard/labels/templates/")
                      ? templateCrumbLabel ?? "…"
                      : crumb.resourceId && crumb.href.startsWith("/dashboard/manifests/")
                        ? manifestCrumbLabel ?? "…"
                        : crumb.label}
            </Link>
          </span>
        ))}
      </nav>

      <div className="ml-auto flex shrink-0 items-center gap-1 sm:gap-1.5">
        {hideWorkspaceBookingToggle(indiaPost.data) ? null : (
        <ServiceToggle
          label="India Post booking service"
          value={bookingValue}
          options={bookingOptions}
          disabled={!canChangeBooking || bookingService.isPending}
          onChange={(service) => {
            if (service !== bookingValue) bookingService.mutate(service);
          }}
        />
        )}
        <div className="flex items-center" data-tour="search">
          <Button
            type="button"
            variant="secondary"
            className="hidden h-9 w-48 justify-start font-normal text-muted md:inline-flex lg:w-60 xl:w-72"
            onClick={() => setSearchOpen(true)}
          >
            <Search className="size-4" />
            <span className="truncate">Search orders, AWB…</span>
            <kbd className="ml-auto hidden font-sans text-xs text-muted lg:inline">⌘K</kbd>
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="md:hidden"
            onClick={() => setSearchOpen(true)}
            aria-label="Search"
          >
            <Search className="size-4" />
          </Button>
        </div>

        <SidekickLauncher enabled={Boolean(me?.organization)} />

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="ghost" size="icon" aria-label="Notifications" className="relative">
              <Bell className="size-4" />
              {unread > 0 ? (
                <span className="absolute right-1.5 top-1.5 size-2 rounded-full bg-brand" />
              ) : null}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-80">
            <DropdownMenuLabel>Notifications</DropdownMenuLabel>
            <DropdownMenuSeparator />
            {notifications.isError ? (
              <p className="px-3 py-6 text-sm text-error">
                {notifications.error instanceof Error
                  ? notifications.error.message
                  : "Could not load notifications."}
              </p>
            ) : items.length === 0 ? (
              <p className="px-3 py-6 text-sm text-muted">No notifications yet.</p>
            ) : (
              items.slice(0, 8).map((item) => (
                <DropdownMenuItem
                  key={item.id}
                  className="flex-col items-start gap-0.5"
                  onClick={() => {
                    if (item.href) router.push(item.href);
                  }}
                >
                  <span className="flex w-full items-center justify-between gap-2">
                    <span className="font-medium">{item.title}</span>
                    {!item.readAt && !item.read_at ? <span className="size-1.5 rounded-full bg-brand" /> : null}
                  </span>
                  {item.body ? <span className="text-xs text-muted">{item.body}</span> : null}
                  <span className="text-[11px] text-muted">{formatRelative(item.createdAt ?? item.created_at)}</span>
                </DropdownMenuItem>
              ))
            )}
          </DropdownMenuContent>
        </DropdownMenu>

        <span className="hidden max-w-[180px] truncate rounded-lg border border-border bg-surface-soft px-3 py-1.5 text-sm font-medium text-ink xl:inline-block">
          {me?.organization?.name ?? "Workspace"}
        </span>

        <ThemeToggle />

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={`${initials(me?.user.fullName ?? me?.user.email)} profile`}
            >
              <span
                aria-hidden
                className="flex size-8 items-center justify-center rounded-full bg-rose-100 text-xs font-semibold text-brand-dark"
              >
                {initials(me?.user.fullName ?? me?.user.email)}
              </span>
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            <DropdownMenuLabel>
              <div className="truncate">{me?.user.fullName ?? "Account"}</div>
              <div className="truncate text-xs font-normal text-muted">{me?.user.email}</div>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => router.push("/dashboard/settings")}>
              Settings
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => router.push("/dashboard/billing")}>
              Billing
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={signOut}>Sign out</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <CommandSearch open={searchOpen} onOpenChange={setSearchOpen} />
    </header>
  );
}
