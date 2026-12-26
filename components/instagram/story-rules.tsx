"use client";

import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { CircleDashed, ImageOff, Loader2, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { choice, mark } from "@/components/instagram/ai-settings";
import { useRepliesSwitch } from "@/components/instagram/campaign-notices";
import { Bubble } from "@/components/instagram/dm-preview";
import { indiaTime } from "@/components/instagram/india-time";
import type { LeaveGuard } from "@/components/instagram/leave-guard";
import { STORE_FIX, fixLink } from "@/components/instagram/overview";
import { ConnectButton, Count, FieldError, LoadError, Notice, SwitchCard, errorText, putInCache, refusal, type InstagramConnection } from "@/components/instagram/shared";
import { ProductPicker } from "@/components/store-builder/product-picker";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import type { InstagramView } from "@/lib/api/v1/instagram";
import { ApiError, api } from "@/lib/hooks/use-api";
import { useMe } from "@/lib/hooks/use-me";
import { meCan } from "@/lib/permissions/me";
import { LIMITS } from "@/modules/instagram/campaign-rules";
import type { ChosenProduct } from "@/modules/instagram/products";
import { LINK_HOURS, mentionText, storyMentionRuleSchema } from "@/modules/instagram/rules";
import type { MentionView, StoriesView, StoryView } from "@/modules/instagram/story-dashboard";

const KEY = ["instagram", "stories"];
const STORIES = "/api/v1/instagram/stories";
const HOUR = 60 * 60_000;

const isNotLive = (error: unknown) => refusal(error).reason === "not_live";

/** What is not saved yet: the products by story, and the changes to the mention message. */
export type StoryDraft = { links: Record<string, string[]>; mention: Partial<MentionView> };
export const NO_STORY_DRAFT: StoryDraft = { links: {}, mention: {} };
type SetDraft = Dispatch<SetStateAction<StoryDraft>>;

const without = <T,>(record: Record<string, T>, key: string) => Object.fromEntries(Object.entries(record).filter(([name]) => name !== key));

/** Stories that are on the screen stay there when Instagram does not answer later. */
async function readStories(queryClient: QueryClient) {
  const fresh = await api<StoriesView>(STORIES);
  return fresh.stories ? fresh : { ...fresh, stories: queryClient.getQueryData<StoriesView>(KEY)?.stories ?? null };
}

// ---------------------------------------------------------------- what is wrong

const STORE_TEXT = {
  unpublished: "Your Mini Store is not published. Customers buy there, so no linked products go out until you publish it.",
  no_products: "Your Mini Store has no visible products, so no linked products go out.",
};

/** A lost login is shown above the tabs. */
function Problems({ view, on, waitUntil, now }: { view: InstagramView; on: boolean; waitUntil: string | null; now: number }) {
  const canPay = meCan(useMe().data, "org.billing");
  const store = view.storeProblem;
  return (
    <>
      {view.connection?.pauseReason === "plan" ? (
        <Notice title="Story replies are stopped: your PostBus plan has ended" action={canPay ? fixLink("/dashboard/billing#plans", "Choose a plan") : null}>
          <p>Replies to stories and mentions get no answer until a plan is active.{canPay ? "" : " Ask the owner of this workspace."}</p>
        </Notice>
      ) : null}
      {store ? (
        <Notice title="Linked products cannot be sent right now" action={fixLink(STORE_FIX[store].href, STORE_FIX[store].label)}>
          <p>{STORE_TEXT[store]}</p>
        </Notice>
      ) : null}
      {on && waitUntil && Date.parse(waitUntil) > now ? (
        <Notice title={`DMs are waiting until ${indiaTime(waitUntil)}`}>
          <p>Instagram allows only so many DMs in an hour. The waiting ones go out after that, up to 24 hours after the customer wrote.</p>
        </Notice>
      ) : null}
    </>
  );
}

function StoriesError({ error, busy, onRetry }: { error: NonNullable<StoriesView["storiesError"]>; busy: boolean; onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-col items-start gap-3 rounded-xl border border-border p-4 text-sm">
      <p>{error.message}</p>
      {error.reconnect ? (
        <ConnectButton label="Reconnect" />
      ) : (
        <Button type="button" variant="secondary" size="sm" className="max-sm:h-11" disabled={busy} onClick={onRetry}>
          Try again
        </Button>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- one story

function timeLeft(postedAt: string | null, now: number) {
  if (!postedAt) return "Time left not known";
  const left = Date.parse(postedAt) + 24 * HOUR - now;
  if (left <= 0) return "Ended";
  const [count, unit] = left < HOUR ? [Math.ceil(left / 60_000), "minute"] : [Math.round(left / HOUR), "hour"];
  return `Ends in ${count} ${unit}${count === 1 ? "" : "s"}`;
}

/** What helps depends on why: stock does not bring back a hidden product. */
function whatHelps(bad: ChosenProduct[]) {
  const has = (state: ChosenProduct["state"]) => bad.some((product) => product.state === state);
  const show = bad.length === 1 ? "show it in your Mini Store" : "show hidden products in your Mini Store";
  const ways = [has("sold_out") && "refill stock", has("hidden") && show].filter(Boolean).join(", ");
  const text = `${ways ? `${ways} or ` : ""}choose another product.`;
  return text[0].toUpperCase() + text.slice(1);
}

function cannotBuy(products: ChosenProduct[]) {
  const bad = products.filter(({ state }) => state !== "for_sale");
  const names = bad.map(({ name }) => name ?? "A deleted product");
  if (!names.length) return null;
  const all = names.length === products.length;
  return `${names.join(", ")} cannot be bought now${all ? ", so no products are sent." : ` and ${names.length === 1 ? "is" : "are"} left out.`} ${whatHelps(bad)}`;
}

function Picture({ url }: { url: string | null }) {
  const [broken, setBroken] = useState(false);
  if (!url || broken) {
    return (
      <span aria-hidden className="flex aspect-[9/16] w-20 shrink-0 items-center justify-center rounded-lg bg-surface-soft text-muted">
        <ImageOff className="size-5" />
      </span>
    );
  }
  // eslint-disable-next-line @next/next/no-img-element -- Instagram's addresses change and expire
  return <img src={url} alt="" loading="lazy" onError={() => setBroken(true)} className="aspect-[9/16] w-20 shrink-0 rounded-lg bg-surface-soft object-cover" />;
}

/** False when the seller has gone on to something outside `here`. The focus is on the page itself when a button that had it was switched off. */
const stillIn = (here: HTMLElement | null) => document.activeElement === document.body || Boolean(here?.contains(document.activeElement));

function StoryItem({
  story,
  now,
  on,
  gone,
  onGone,
  chosen,
  setDraft,
}: {
  story: StoryView;
  now: number;
  on: boolean;
  /** Instagram did not list it any more when its products were saved. */
  gone: boolean;
  onGone: () => void;
  /** Null while the products are not being changed. */
  chosen: string[] | null;
  setDraft: SetDraft;
}) {
  const queryClient = useQueryClient();
  const item = useRef<HTMLLIElement>(null);
  const open = useRef<HTMLButtonElement>(null);
  const picker = useRef<HTMLDivElement>(null);
  const saved = story.products.map(({ id }) => id);
  /** Set when the picker closes under the seller: the button takes the focus as soon as it is there. */
  const goBack = useRef(false);
  const close = () => {
    // Asked before the picker, and the focus with it, is gone.
    goBack.current = stillIn(item.current);
    setDraft((draft) => ({ ...draft, links: without(draft.links, story.id) }));
  };
  const closed = chosen === null;
  useEffect(() => {
    if (closed && goBack.current) open.current?.focus();
    goBack.current = false;
  }, [closed]);
  const save = useMutation({
    mutationFn: (productIds: string[]) => api<{ products: ChosenProduct[] }>(`${STORIES}/link`, { method: "PUT", body: JSON.stringify({ storyId: story.id, productIds }) }),
    onSuccess: async ({ products }, sent) => {
      await putInCache<StoriesView>(queryClient, KEY, (view) => view && { ...view, stories: view.stories?.map((item) => (item.id === story.id ? { ...item, products } : item)) ?? null });
      toast.success(!sent.length ? "The story has no linked products now." : on ? "Products linked to the story." : "Products linked. Turn on Story replies to send them.");
      close();
    },
    onError: (error) => {
      if (isNotLive(error)) onGone();
    },
  });
  const posted = story.postedAt ? indiaTime(story.postedAt) : "date not known";
  const warning = cannotBuy(story.products);
  const ended = gone || (story.postedAt !== null && Date.parse(story.postedAt) + 24 * HOUR <= now);
  const endedLine = (
    <p role="alert" className="text-sm text-error dark:text-red-400">
      This story has ended{gone ? " or was deleted" : ""}
      {saved.length ? ". You can only take its products away." : ", so no products can be linked to it."}
    </p>
  );
  return (
    <li ref={item} className="flex flex-col gap-4 rounded-xl border border-border p-3 sm:p-4">
      <div className="flex gap-3 sm:gap-4">
        <Picture url={story.thumbnailUrl} />
        <div className="min-w-0 flex-1 space-y-2 text-sm">
          <div>
            <h3 className="font-medium text-ink">
              Story of <time dateTime={story.postedAt ?? undefined}>{posted}</time>
            </h3>
            <p className="text-xs text-muted">{timeLeft(story.postedAt, now)}</p>
          </div>
          {story.products.length ? (
            <ul aria-label="Linked products" className="space-y-0.5">
              {story.products.map(({ id, name, price }) => (
                <li key={id} dir="auto" className="[overflow-wrap:anywhere]">
                  {name ?? "A deleted product"}
                  {price ? <span className="text-muted"> {price}</span> : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-muted">No linked products</p>
          )}
          {warning ? <p className="text-xs text-amber-800 [overflow-wrap:anywhere] dark:text-amber-200">{warning}</p> : null}
          {chosen || (ended && !saved.length) ? null : (
            <Button
              ref={open}
              type="button"
              variant="secondary"
              size="sm"
              className="max-sm:h-11"
              aria-label={saved.length ? `Change products of the story of ${posted}` : `Link products to the story of ${posted}`}
              onClick={() => {
                setDraft((draft) => ({ ...draft, links: { ...draft.links, [story.id]: saved } }));
                // This button is about to go.
                requestAnimationFrame(() => picker.current?.focus());
              }}
            >
              {saved.length ? "Change products" : "Link products"}
            </Button>
          )}
        </div>
      </div>
      {chosen ? (
        <div
          ref={picker}
          role="group"
          tabIndex={-1}
          aria-label={`Products for the story of ${posted}`}
          className="space-y-3 rounded-sm border-t border-border pt-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-4 focus-visible:ring-offset-card"
        >
          <ProductPicker
            id={`story-${story.id}`}
            label="Linked products"
            ids={chosen}
            max={LIMITS.products}
            disabled={save.isPending}
            onChange={(ids) => {
              save.reset();
              setDraft((draft) => ({ ...draft, links: { ...draft.links, [story.id]: ids } }));
            }}
          />
          {ended ? endedLine : null}
          {save.isError && !isNotLive(save.error) ? <p role="alert" className="text-sm text-error dark:text-red-400">{errorText(save.error)} The products you chose are still here.</p> : null}
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" className="max-sm:h-11" disabled={save.isPending || chosen.join() === saved.join() || (ended && chosen.length > 0)} onClick={() => save.mutate(chosen)}>
              {save.isPending ? <Loader2 aria-hidden className="animate-spin" /> : null}
              Save products
            </Button>
            <Button type="button" size="sm" variant="ghost" className="max-sm:h-11" disabled={save.isPending} onClick={close}>
              Cancel
            </Button>
          </div>
        </div>
      ) : gone ? (
        endedLine
      ) : null}
    </li>
  );
}

// ---------------------------------------------------------------- mentions

const EMPTY: MentionView = { on: true, message: "", couponId: null };
type Errors = { message?: string; couponId?: string; other?: string };

/** What is saved, with the changes. Without a coupon that does not work any more: the DM leaves it out, and it cannot be saved. */
function mentionForm({ mention, coupons }: StoriesView, draft: StoryDraft["mention"]) {
  const form: MentionView = { ...(mention ?? EMPTY), ...draft };
  const couponGone = form.couponId !== null && !coupons.some(({ id }) => id === form.couponId);
  return { form: couponGone ? { ...form, couponId: null } : form, couponGone };
}

const mentionChanged = (data: StoriesView, draft: StoryDraft["mention"]) => {
  const saved = mentionForm(data, {}).form;
  const { form } = mentionForm(data, draft);
  return form.on !== saved.on || form.message !== saved.message || form.couponId !== saved.couponId;
};

/** What stands under the preview: what happens now, and what only after saving. */
function mentionNote({ form, saved, changed, repliesOn }: { form: MentionView; saved: MentionView | null; changed: boolean; repliesOn: boolean }) {
  if (!form.on) return saved?.on ? "Save to stop sending a message for mentions." : "Off: no message is sent for a mention.";
  if (!repliesOn) return "Story replies are off, so nothing is sent. Turn on Story replies to send it.";
  return saved?.on && !changed ? "This is what the customer gets." : "This is what the customer gets after you save.";
}

function Mentions({ data, on: repliesOn, draft, setDraft }: { data: StoriesView; on: boolean; draft: StoryDraft["mention"]; setDraft: SetDraft }) {
  const queryClient = useQueryClient();
  const formBox = useRef<HTMLFormElement>(null);
  const [errors, setErrors] = useState<Errors>({});
  const [refusals, setRefusals] = useState(0);
  const { mention, coupons } = data;
  const { form, couponGone } = mentionForm(data, draft);
  const changed = mentionChanged(data, draft);
  const picked = coupons.find(({ id }) => id === form.couponId) ?? null;
  // The refused field may be off the screen. The message box reads out its error, and the coupons' error takes the focus itself.
  useEffect(() => {
    if (!refusals) return;
    const bad = formBox.current?.querySelector<HTMLElement>("[aria-invalid], [data-field-error]");
    if (!stillIn(formBox.current)) {
      toast.error(`The message for mentions was not saved. ${formBox.current?.querySelector("[data-field-error]")?.textContent ?? ""}`);
      return;
    }
    bad?.scrollIntoView({ block: "center" });
    bad?.focus({ preventScroll: true });
  }, [refusals]);
  const change = (changes: Partial<MentionView>) => {
    setDraft((now) => ({ ...now, mention: { ...now.mention, ...changes } }));
    // The message can be too long because of the coupon.
    setErrors((now) => ("message" in changes ? { couponId: now.couponId } : "couponId" in changes ? {} : { ...now, other: undefined }));
  };
  const save = useMutation({
    mutationFn: (body: MentionView) => api<MentionView>(`${STORIES}/mention`, { method: "PUT", body: JSON.stringify(body) }),
    onSuccess: async (saved, sent) => {
      await putInCache<StoriesView>(queryClient, KEY, (view) => view && { ...view, mention: saved });
      // Something typed while saving stays.
      setDraft((now) => ({
        ...now,
        mention: Object.fromEntries(Object.entries(now.mention).filter(([name, value]) =>
          // A coupon that has ended was saved as none.
          name === "couponId" ? value !== sent.couponId && coupons.some(({ id }) => id === value) : (name === "message" ? String(value).trim() : value) !== sent[name as keyof MentionView])),
      }));
      toast.success(!saved.on ? "Saved. Mentions get no message." : repliesOn ? "Saved. People who mention you get this message." : "Saved. Turn on Story replies to send it.");
    },
    onError: (error) => {
      const { field } = refusal(error);
      const text = errorText(error);
      const known = field === "message" || field === "couponId";
      setErrors(known ? { [field]: text } : { other: `${text} What you typed is still here.` });
      if (known) setRefusals((count) => count + 1);
      if (field === "couponId") void queryClient.invalidateQueries({ queryKey: KEY });
    },
  });
  const submit = () => {
    if (save.isPending) return;
    const checked = storyMentionRuleSchema.safeParse({ message: form.message, couponId: form.couponId });
    if (!checked.success) {
      setErrors({ message: checked.error.issues[0].message });
      setRefusals((count) => count + 1);
      return;
    }
    setErrors({});
    save.mutate({ on: form.on, ...checked.data });
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2">When someone mentions you in their story</CardTitle>
        <CardDescription>PostBus sends them this message in a DM, once in 24 hours. A coupon is a nice way to say thank you.</CardDescription>
      </CardHeader>
      <CardContent className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <form
          ref={formBox}
          className="space-y-5"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <div className="flex min-h-11 items-center justify-between gap-4">
            <Label htmlFor="story-mention-on">Send a message for mentions</Label>
            <Switch id="story-mention-on" className="relative after:absolute after:-inset-2.5" checked={form.on} onCheckedChange={(on) => change({ on })} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="story-mention">Message</Label>
            <Textarea
              id="story-mention"
              dir="auto"
              rows={3}
              value={form.message}
              placeholder="Thank you for mentioning us in your story!"
              aria-invalid={Boolean(errors.message) || undefined}
              aria-describedby={errors.message ? "story-mention-error" : undefined}
              onChange={(event) => change({ message: event.target.value })}
            />
            <Count used={form.message.trim().length} max={LIMITS.message} />
            <FieldError id="story-mention-error">{errors.message}</FieldError>
          </div>
          <fieldset className="space-y-2" aria-describedby={errors.couponId ? "story-coupon-error" : undefined}>
            <legend className="text-sm font-medium text-ink">Coupon</legend>
            {couponGone ? <p className="text-sm text-amber-800 dark:text-amber-200">The coupon you chose does not work now, so it is left out.</p> : null}
            {coupons.length ? (
              <div className="grid max-h-80 gap-2 overflow-y-auto sm:grid-cols-2">
                <label className={choice}>
                  <input type="radio" name="story-coupon" className={mark} checked={form.couponId === null} onChange={() => change({ couponId: null })} />
                  <span className="text-sm font-medium text-ink">No coupon</span>
                </label>
                {coupons.map(({ id, code, text }) => (
                  <label key={id} className={choice}>
                    <input type="radio" name="story-coupon" className={mark} checked={form.couponId === id} onChange={() => change({ couponId: id })} />
                    <span className="min-w-0 text-sm">
                      <span className="block font-medium text-ink [overflow-wrap:anywhere]">{code}</span>
                      <span className="block text-xs text-muted [overflow-wrap:anywhere]">{text.replace(`Coupon ${code}: `, "")}</span>
                    </span>
                  </label>
                ))}
              </div>
            ) : (
              <p className="text-sm text-muted">
                You have no active coupons.{" "}
                <Link href="/dashboard/store-builder" className="font-medium text-brand underline-offset-4 hover:underline dark:text-red-400">
                  Create one in Store Builder
                </Link>
              </p>
            )}
            <FieldError id="story-coupon-error">{errors.couponId}</FieldError>
          </fieldset>
          {errors.other ? <p role="alert" className="text-sm text-error dark:text-red-400">{errors.other}</p> : null}
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" disabled={save.isPending || (mention !== null && !changed)}>
              {save.isPending ? <Loader2 aria-hidden className="animate-spin" /> : null}
              Save message
            </Button>
            {mention ? null : <p className="text-xs text-muted">Nothing is sent until you save a message.</p>}
          </div>
        </form>
        <section aria-label="Preview of the DM" className="space-y-3">
          <Bubble text={mentionText(form.message.trim() || "Your message", picked?.text ?? null)} />
          <p className="text-xs text-muted">{mentionNote({ form, saved: mention, changed, repliesOn })}</p>
        </section>
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------- the tab

/** The time now, for what is left of each story. */
function useMinute() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

export function StoryRules({ view, connection, draft, setDraft, guard }: { view: InstagramView; connection: InstagramConnection; draft: StoryDraft; setDraft: SetDraft; guard: LeaveGuard }) {
  const queryClient = useQueryClient();
  const now = useMinute();
  const turn = useRepliesSwitch("storiesOn");
  /** Stories that Instagram did not list any more since they were loaded. */
  const [gone, setGone] = useState<string[]>([]);
  // Every read is a request to Instagram, which counts them, so it does not repeat by itself.
  const query = useQuery({
    queryKey: KEY,
    queryFn: async () => {
      const fresh = await readStories(queryClient);
      if (!fresh.storiesError) setGone([]);
      return fresh;
    },
    retry: (count, error) => !(error instanceof ApiError && error.status < 500) && count < 1,
  });
  const { storiesOn: on, aiOn } = connection;
  const data = query.data;
  const stories = data?.stories ?? null;

  const unsaved =
    data !== undefined &&
    (mentionChanged(data, draft.mention) ||
      (stories ?? []).some(({ id, products }) => draft.links[id] && draft.links[id].join() !== products.map((product) => product.id).join()));
  const { setUnsaved } = guard;
  useEffect(() => {
    setUnsaved(unsaved ? () => setDraft(NO_STORY_DRAFT) : null);
    return () => setUnsaved(null);
  }, [setUnsaved, unsaved, setDraft]);

  // Its products cannot be saved any more. Said until the seller loads the stories again.
  const lost = stories ? Object.keys(draft.links).filter((id) => !stories.some((story) => story.id === id)) : [];
  const reload = () => {
    if (lost.length) setDraft((now) => ({ ...now, links: lost.reduce(without, now.links) }));
    void query.refetch();
  };
  const mention = data?.mention;
  const mentionsNow = !data ? "" : mention?.on ? " People who mention you get your message." : mention ? " Mentions get no message: the switch below is off." : " Mentions get no message until you save one below.";
  return (
    <div className="space-y-6">
      <SwitchCard
        id="instagram-stories"
        title="Story replies"
        text={
          on
            ? `On. People who reply to a story get the products you link to it below.${mentionsNow}`
            : `Off. No linked products and no thank-you messages are sent. ${aiOn ? "AI still answers people who write a reply." : "AI replies are off too, so replies wait for you in Chats."}`
        }
        on={turn.isPending ? turn.variables : on}
        busy={turn.isPending}
        canManage
        onChange={turn.mutate}
      />
      <Problems view={view} on={on} waitUntil={data?.repliesWaitUntil ?? null} now={now} />
      {query.isPending ? (
        <div aria-busy="true" className="space-y-6">
          <span className="sr-only" role="status">Loading your stories</span>
          <Skeleton className="h-64" />
          <Skeleton className="h-64" />
        </div>
      ) : !data ? (
        <Card>
          <LoadError what="Your stories" onRetry={reload} />
        </Card>
      ) : (
        <>
          <Card>
            <CardHeader className="flex-row flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 flex-1 space-y-1.5">
                <CardTitle as="h2">Your live stories</CardTitle>
                <CardDescription>Link up to {LIMITS.products} products to a story. People who reply get them in a DM, with the exceptions below.</CardDescription>
              </div>
              <Button type="button" variant="secondary" size="sm" className="max-sm:h-11" disabled={query.isFetching} onClick={reload}>
                {query.isFetching ? <Loader2 aria-hidden className="animate-spin" /> : <RefreshCw aria-hidden />}
                Load again
              </Button>
            </CardHeader>
            <CardContent className="space-y-5">
              {data.storiesError ? (
                <StoriesError error={data.storiesError} busy={query.isFetching} onRetry={reload} />
              ) : query.isError ? (
                <p role="alert" className="text-sm">Your stories could not be loaded again. {errorText(query.error)}</p>
              ) : null}
              {lost.length ? (
                <p role="status" className="text-sm text-amber-800 dark:text-amber-200">
                  A story has ended or was deleted while you chose its products. They were not saved.
                </p>
              ) : null}
              {stories?.length ? (
                <ul aria-label="Your live stories" className="grid grid-cols-[minmax(0,1fr)] items-start gap-3 xl:grid-cols-2">
                  {stories.map((story) => (
                    <StoryItem
                      key={story.id}
                      story={story}
                      now={now}
                      on={on}
                      gone={gone.includes(story.id)}
                      onGone={() => setGone((ids) => [...ids, story.id])}
                      chosen={draft.links[story.id] ?? null}
                      setDraft={setDraft}
                    />
                  ))}
                </ul>
              ) : stories ? (
                <EmptyState icon={CircleDashed} title="No live stories" description="Post a story in Instagram, then link products here." />
              ) : null}
              <div className="space-y-2 text-xs text-muted">
                <p className="font-medium text-foreground">Good to know</p>
                <ul className="list-disc space-y-1 pl-4">
                  <li>A story lasts 24 hours. Linked products are for that one story, so link them again for the next one.</li>
                  <li>If you keep the story as a highlight, replies get the products until {LINK_HOURS} hours after you linked them.</li>
                  <li>
                    Nothing is sent by itself in a chat where you wrote or paused AI in the last 24 hours, or that is marked “Needs you”. Answer there yourself, or turn AI on in {aiOn ? "that" : "a “Needs you”"} chat.
                  </li>
                  <li>Each person gets the products of a story once. {aiOn ? "After that, AI answers." : "After that, their messages wait for you in Chats."}</li>
                  <li>
                    A reply to a story without linked products is answered by AI{aiOn ? "." : ", but AI replies are off now. You can turn them on in Overview."} If the reply is only an emoji, the
                    answer is “Thank you!”.
                  </li>
                </ul>
              </div>
            </CardContent>
          </Card>
          <Mentions data={data} on={on} draft={draft.mention} setDraft={setDraft} />
        </>
      )}
    </div>
  );
}
