"use client";

import { useRef, useState, type ReactNode } from "react";
import { useMutation, type QueryClient } from "@tanstack/react-query";
import { ImageOff, Loader2, TriangleAlert, type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { ApiError, api } from "@/lib/hooks/use-api";
import { cn } from "@/lib/utils";
import type { InstagramView } from "@/lib/api/v1/instagram";
import type { ChatMessageView } from "@/modules/instagram/dashboard";

export type InstagramConnection = NonNullable<InstagramView["connection"]>;

export const INSTAGRAM_QUERY = {
  queryKey: ["instagram"],
  queryFn: () => api<InstagramView>("/api/v1/instagram"),
};

/** Puts in the cache what a change answered. A refresh that started before the change must not undo it. */
export async function putInCache<T>(queryClient: QueryClient, queryKey: string[], change: T | ((now: T | undefined) => T | undefined)) {
  await queryClient.cancelQueries({ queryKey, exact: true });
  queryClient.setQueryData<T>(queryKey, change as never);
}

export const saveSettings = (body: Partial<Pick<InstagramConnection, "aiOn" | "commentsOn" | "storiesOn" | "tone" | "shopFacts" | "couponIds">>) =>
  api<InstagramView>("/api/v1/instagram/settings", { method: "PATCH", body: JSON.stringify(body) });

/** What the server added to its refusal, for the screen and not for the seller. */
export function refusal(error: unknown): { reason?: string; field?: string } {
  const first = error instanceof ApiError ? (error.errors[0] as { details?: unknown } | undefined) : undefined;
  return (first?.details ?? {}) as { reason?: string; field?: string };
}

/** Without an answer from PostBus, the browser's own words are of no use to a seller. */
export const errorText = (error: unknown) =>
  error instanceof ApiError ? error.message : "PostBus did not answer. Check your internet connection and try again.";

export const CHATS_REFRESH_MS = 10_000;
export const CHATS_POLL = ["instagram", "chats-newest"];

export const customerName = (chat: { name: string | null; username: string | null }) =>
  chat.name?.trim() || (chat.username ? `@${chat.username}` : "Instagram customer");

const STATUS = {
  CONNECTED: { label: "Connected", variant: "success" },
  RECONNECT_NEEDED: { label: "Reconnect needed", variant: "warning" },
  DISCONNECTED: { label: "Not connected", variant: "default" },
} as const;

export function InstagramStatus({ status = "DISCONNECTED" }: { status?: InstagramConnection["status"] }) {
  const { label, variant } = STATUS[status];
  return <Badge variant={variant}>{label}</Badge>;
}

const NOTICE = {
  warning: "border-amber-300/70 bg-amber-50 text-amber-950 dark:border-amber-400/30 dark:bg-amber-400/10 dark:text-amber-100",
  success: "border-emerald-300/70 bg-emerald-50 text-emerald-950 dark:border-emerald-400/30 dark:bg-emerald-400/10 dark:text-emerald-100",
};

export function Notice({
  tone = "warning",
  icon: Icon = TriangleAlert,
  title,
  children,
  action,
}: {
  tone?: keyof typeof NOTICE;
  icon?: LucideIcon;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div role="status" className={cn("flex flex-col gap-3 rounded-2xl border p-4 text-sm sm:flex-row sm:items-center", NOTICE[tone])}>
      <div className="flex min-w-0 flex-1 gap-3">
        <Icon aria-hidden className="mt-0.5 size-4 shrink-0" />
        <div className="min-w-0 space-y-1">
          <p className="font-semibold">{title}</p>
          {children}
        </div>
      </div>
      {action ? <div className="flex shrink-0 flex-wrap gap-2 pl-7 sm:pl-0">{action}</div> : null}
    </div>
  );
}

export function ConnectButton({ label = "Connect Instagram" }: { label?: string }) {
  const connect = useMutation({
    mutationFn: () => api<{ url: string }>("/api/v1/instagram/connect", { method: "POST" }),
    onSuccess: ({ url }) => {
      // The browser may ask about unsaved text first. The timer waits for the answer, and still runs when it was "stay".
      const onUnload = (event: BeforeUnloadEvent) => void setTimeout(() => (event.defaultPrevented ? connect.reset() : null), 1_000);
      window.addEventListener("beforeunload", onUnload, { once: true });
      window.location.assign(url);
    },
    onError: (error: Error) => toast.error(error.message),
  });
  // Stays busy after the answer: the browser is on its way to Instagram.
  const busy = connect.isPending || connect.isSuccess;
  return (
    <Button type="button" disabled={busy} onClick={() => connect.mutate()}>
      {busy ? <Loader2 aria-hidden className="animate-spin" /> : null}
      {label}
    </Button>
  );
}

export function Confirm({
  title,
  text,
  action,
  cancel = "Cancel",
  safe = false,
  busy = false,
  onConfirm,
  onClose,
}: {
  title: string;
  text: string;
  action: string;
  cancel?: string;
  /** Makes not doing it the main button. */
  safe?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const stay = useRef<HTMLButtonElement>(null);
  const no = (
    <Button key="no" ref={stay} variant={safe ? "primary" : "secondary"} onClick={onClose}>
      {cancel}
    </Button>
  );
  const yes = (
    <Button key="yes" variant={safe ? "secondary" : "primary"} disabled={busy} onClick={onConfirm}>
      {busy ? <Loader2 aria-hidden className="animate-spin" /> : null}
      {action}
    </Button>
  );
  return (
    <Dialog open onOpenChange={(open) => (open ? null : onClose())}>
      <DialogContent
        onOpenAutoFocus={(event) => {
          // Otherwise the first button has it, and Enter would do what cannot be undone.
          if (!safe) return;
          event.preventDefault();
          stay.current?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle className="[overflow-wrap:anywhere]">{title}</DialogTitle>
          <DialogDescription>{text}</DialogDescription>
        </DialogHeader>
        <DialogFooter>{safe ? [yes, no] : [no, yes]}</DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function FieldError({ id, children }: { id: string; children?: string }) {
  return children ? (
    <p id={id} data-field-error tabIndex={-1} className="text-sm text-error outline-none dark:text-red-400">
      {children}
    </p>
  ) : null;
}

/** Only near the end of the space. */
export function Count({ used, max }: { used: number; max: number }) {
  return used >= max * 0.8 ? (
    <span className={cn("block text-right text-xs tabular-nums text-muted", used > max && "text-error dark:text-red-400")}>
      {used} / {max}
    </span>
  ) : null;
}

/** A switch for the whole shop, with what it does now. */
export function SwitchCard({ id, title, text, on, busy, canManage, onChange }: { id: string; title: string; text: string; on: boolean; busy: boolean; canManage: boolean; onChange: (on: boolean) => void }) {
  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between gap-4">
        <div className="min-w-0 space-y-1.5">
          <CardTitle as="h2">
            <Label htmlFor={id} className="text-base font-semibold">
              {title}
            </Label>
          </CardTitle>
          <CardDescription>{text}</CardDescription>
        </div>
        {canManage ? (
          <span className="flex min-h-11 shrink-0 items-center">
            <Switch id={id} className="relative after:absolute after:-inset-2.5" checked={on} disabled={busy} onCheckedChange={onChange} />
          </span>
        ) : (
          <span className="shrink-0 text-sm font-medium">{on ? "On" : "Off"}</span>
        )}
      </CardHeader>
    </Card>
  );
}

export function LoadError({ what, onRetry }: { what: string; onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-col items-start gap-3 p-6 text-sm text-muted">
      <p>{what} could not be loaded. Check your internet connection and try again.</p>
      <Button variant="secondary" size="sm" className="max-sm:h-11" onClick={onRetry}>
        Try again
      </Button>
    </div>
  );
}

export function NotRefreshing({ what }: { what: string }) {
  return (
    <p role="status" className="border-b border-border bg-surface-soft px-4 py-2 text-xs text-foreground">
      {what} is not refreshing right now. PostBus keeps trying.
    </p>
  );
}

type ShownCard = NonNullable<ChatMessageView["cards"]>[number];

function CardPhoto({ url }: { url: string | null }) {
  const [broken, setBroken] = useState(false);
  if (!url || broken) {
    return (
      <span className="flex aspect-square w-full items-center justify-center bg-surface-soft text-muted">
        <ImageOff aria-hidden className="size-5" />
        <span className="sr-only">Photo not available</span>
      </span>
    );
  }
  // No alt text: the title right below says what it is.
  // eslint-disable-next-line @next/next/no-img-element -- shop photos come from many hosts
  return <img src={url} alt="" loading="lazy" onError={() => setBroken(true)} className="aspect-square w-full object-cover" />;
}

/** What the customer sees as swipeable cards. Without links, because a tap on one is counted as a customer's. */
export function ProductCards({ cards }: { cards: ShownCard[] }) {
  return (
    <ul aria-label="Product cards" className="relative flex max-w-full gap-2 overflow-x-auto pb-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand" tabIndex={0}>
      {cards.map((card, index) => (
        <li key={index} className="w-36 shrink-0 overflow-hidden rounded-xl border border-border bg-card text-left">
          <CardPhoto url={card.imageUrl} />
          <div className="space-y-0.5 p-2.5">
            <p className="line-clamp-2 break-words text-xs font-medium text-ink">{card.title}</p>
            <p className="text-xs text-muted">{card.subtitle}</p>
          </div>
        </li>
      ))}
    </ul>
  );
}
