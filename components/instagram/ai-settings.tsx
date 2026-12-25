"use client";

import { useState, type Dispatch, type FormEvent, type SetStateAction } from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { INSTAGRAM_QUERY, ProductCards, putInCache, saveSettings, type InstagramConnection } from "@/components/instagram/shared";
import { StoreNotice } from "@/components/instagram/overview";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import type { InstagramView } from "@/lib/api/v1/instagram";
import { formatNumber } from "@/lib/format";
import { api } from "@/lib/hooks/use-api";
import type { TryResult } from "@/modules/instagram/dashboard";
import type { CouponRecord } from "@/modules/storefront/coupons/service";

const MAX_FACTS = 2000;
const MAX_COUPONS = 5;

const TONES: Array<{ value: InstagramConnection["tone"]; label: string; text: string }> = [
  { value: "friendly", label: "Friendly", text: "Warm, like a helpful shop assistant." },
  { value: "professional", label: "Professional", text: "Polite and to the point." },
  { value: "short", label: "Short", text: "One sentence when that is enough." },
];

export const choice =
  "flex min-h-11 cursor-pointer items-start gap-3 rounded-xl border border-border p-3 has-checked:border-brand has-focus-visible:ring-2 has-focus-visible:ring-brand has-disabled:cursor-not-allowed has-disabled:opacity-60";
export const mark = "mt-0.5 size-4 shrink-0 accent-[var(--brand)] outline-none";

/** Changes that are not saved yet. */
export type Draft = Partial<Pick<InstagramConnection, "tone" | "shopFacts" | "couponIds">>;

function Coupons({ chosen, onChange }: { chosen: string[]; onChange: (active: string[]) => void }) {
  const query = useQuery({
    queryKey: ["inventory-coupons", "30d"],
    queryFn: () => api<{ coupons: CouponRecord[] }>("/api/v1/inventory/coupons?range=30d"),
    retry: false,
  });
  const active = (query.data?.coupons ?? []).filter((coupon) => coupon.state === "ACTIVE");
  // A coupon that has ended cannot be saved again, so it leaves the choice here.
  const picked = active.map(({ id }) => id).filter((id) => chosen.includes(id));
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium text-ink">Coupons the AI may mention</legend>
      <p className="text-xs text-muted">
        The AI is told to mention only the coupons you pick here. It may also repeat offers from your shop facts, policies and free
        delivery setting. Up to {MAX_COUPONS}.
      </p>
      {query.isPending ? (
        <Skeleton className="h-11" />
      ) : query.isError ? (
        <p className="text-sm text-muted">Your coupons could not be loaded. Your saved choice stays as it is.</p>
      ) : active.length === 0 ? (
        <p className="text-sm text-muted">
          You have no active coupons.{" "}
          <Link href="/dashboard/store-builder" className="font-medium text-brand underline-offset-4 hover:underline">
            Create one in Store Builder
          </Link>
        </p>
      ) : (
        <div className="grid gap-2 sm:grid-cols-2">
          {active.map((coupon) => {
            const checked = picked.includes(coupon.id);
            return (
              <label key={coupon.id} className={choice}>
                <input
                  type="checkbox"
                  className={mark}
                  checked={checked}
                  disabled={!checked && picked.length >= MAX_COUPONS}
                  onChange={() => onChange(checked ? picked.filter((id) => id !== coupon.id) : [...picked, coupon.id])}
                />
                <span className="min-w-0 text-sm">
                  <span className="block break-words font-medium text-ink">{coupon.code}</span>
                  <span className="block break-words text-xs text-muted">{coupon.summary}</span>
                </span>
              </label>
            );
          })}
        </div>
      )}
    </fieldset>
  );
}

/** What a real chat would do when the AI does not answer itself. */
const HANDOVER: Record<string, string> = {
  person: "The customer asked for a person",
  complaint: "The customer has a complaint",
  refund: "The customer asks about a refund",
  existing_problem: "The customer has a problem with an order",
  missing_data: "Your products and shop facts do not answer this. Add the answer to your shop facts",
  ai_unavailable: "The AI could not answer just now. Try again in a minute",
  store_closed: "Your Mini Store is closed or empty",
  unsure: "The AI's answer did not match your prices or offers, so it was held back",
};

function TryIt({ unsaved, blocked, planEnded }: { unsaved: boolean; blocked: boolean; planEnded: boolean }) {
  const [question, setQuestion] = useState("");
  const ask = useMutation({
    mutationFn: (text: string) => api<TryResult>("/api/v1/instagram/try", { method: "POST", body: JSON.stringify({ question: text }) }),
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const text = question.trim();
    if (text && !ask.isPending) ask.mutate(text);
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2">Try it</CardTitle>
        <CardDescription>Ask what a customer would ask. Nothing is sent, and it is free: 20 tries a day.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <form onSubmit={submit} className="space-y-2">
          <Label htmlFor="instagram-question">Customer&apos;s question</Label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Input
              id="instagram-question"
              value={question}
              maxLength={1000}
              placeholder="Price of the green saree?"
              onChange={(event) => setQuestion(event.target.value)}
              className="h-11"
            />
            <Button type="submit" disabled={!question.trim() || ask.isPending || blocked || planEnded}>
              {ask.isPending ? <Loader2 aria-hidden className="animate-spin" /> : null}
              {ask.isPending ? "Writing" : "Show reply"}
            </Button>
          </div>
          {planEnded ? (
            <p className="text-sm">
              Your PostBus plan has ended.{" "}
              <Link href="/dashboard/billing#plans" className="font-medium text-brand underline underline-offset-4 dark:text-red-400">
                Choose a plan to try the AI
              </Link>
            </p>
          ) : null}
          {unsaved ? <p className="text-xs text-muted">This uses your saved settings. Save your changes first to try them.</p> : null}
        </form>
        <div aria-live="polite" className="space-y-3">
          {ask.isError ? <p className="text-sm text-error dark:text-red-400">{ask.error.message}</p> : null}
          {ask.data ? (
            <>
              <p dir="auto" className="ml-auto w-fit max-w-[85%] whitespace-pre-wrap break-words rounded-2xl bg-surface-soft px-3.5 py-2.5 text-sm">
                {ask.variables}
              </p>
              <div className="max-w-[85%] space-y-2">
                <p dir="auto" className="w-fit max-w-full whitespace-pre-wrap break-words rounded-2xl border border-border px-3.5 py-2.5 text-sm">{ask.data.text}</p>
                {ask.data.cards.length ? <ProductCards cards={ask.data.cards} /> : null}
              </div>
              {ask.data.handover ? (
                <p className="text-xs text-muted">
                  {HANDOVER[ask.data.handover] ?? "The AI cannot answer this"}. In a real chat, the AI would stop and mark the chat as Needs you.
                </p>
              ) : null}
            </>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}

export function AiSettings({
  connection,
  storeProblem,
  draft,
  setDraft,
}: {
  connection: InstagramConnection;
  storeProblem: InstagramView["storeProblem"];
  draft: Draft;
  setDraft: Dispatch<SetStateAction<Draft>>;
}) {
  const queryClient = useQueryClient();
  const { tone, shopFacts, couponIds } = { ...connection, ...draft };
  const unsaved = Object.keys(draft).length > 0;
  const save = useMutation({
    mutationFn: (changes: Draft) => saveSettings(changes),
    onSuccess: async (view, sent) => {
      await putInCache(queryClient, INSTAGRAM_QUERY.queryKey, view);
      // Something typed while saving stays.
      setDraft((now) => Object.fromEntries(Object.entries(now).filter(([name, value]) => sent[name as keyof Draft] !== value)));
      toast.success("Settings saved.");
    },
    onError: (error: Error) => toast.error(error.message),
  });

  return (
    <div className="space-y-6">
      {storeProblem ? <StoreNotice problem={storeProblem} aiOn={connection.aiOn} /> : null}
      <div className="grid items-start gap-6 xl:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle as="h2">How the AI answers</CardTitle>
            <CardDescription>
              It already knows your Mini Store&apos;s products, prices, stock, delivery charges and policies, and answers in the customer&apos;s language.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form
              className="space-y-6"
              onSubmit={(event) => {
                event.preventDefault();
                if (unsaved && !save.isPending) save.mutate(draft);
              }}
            >
              <fieldset className="space-y-2">
                <legend className="text-sm font-medium text-ink">Tone</legend>
                <div className="grid gap-2 sm:grid-cols-3 xl:grid-cols-1 2xl:grid-cols-3">
                  {TONES.map((item) => (
                    <label key={item.value} className={choice}>
                      <input
                        type="radio"
                        name="instagram-tone"
                        className={mark}
                        checked={tone === item.value}
                        onChange={() => setDraft((now) => ({ ...now, tone: item.value }))}
                      />
                      <span className="text-sm">
                        <span className="block font-medium text-ink">{item.label}</span>
                        <span className="block text-xs text-muted">{item.text}</span>
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>
              <div className="space-y-2">
                <Label htmlFor="instagram-facts">Facts about your shop</Label>
                <Textarea
                  id="instagram-facts"
                  rows={6}
                  maxLength={MAX_FACTS}
                  value={shopFacts}
                  aria-describedby="instagram-facts-help"
                  placeholder={"We are in Kozhikode, open 10 am to 7 pm.\nBlouse stitching costs ₹250 and takes 5 days."}
                  onChange={(event) => setDraft((now) => ({ ...now, shopFacts: event.target.value }))}
                />
                <p id="instagram-facts-help" className="flex justify-between gap-3 text-xs text-muted">
                  <span>The AI may tell customers anything you write here.</span>
                  <span className="shrink-0 tabular-nums">
                    {formatNumber(shopFacts.length)} / {formatNumber(MAX_FACTS)}
                  </span>
                </p>
              </div>
              <Coupons chosen={couponIds} onChange={(ids) => setDraft((now) => ({ ...now, couponIds: ids }))} />
              <Button type="submit" disabled={!unsaved || save.isPending}>
                {save.isPending ? <Loader2 aria-hidden className="animate-spin" /> : null}
                Save settings
              </Button>
            </form>
          </CardContent>
        </Card>
        <TryIt unsaved={unsaved} blocked={storeProblem !== null} planEnded={connection.pauseReason === "plan"} />
      </div>
    </div>
  );
}
