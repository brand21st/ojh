"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Megaphone, Plus, X } from "lucide-react";
import { toast } from "sonner";
import { choice, mark } from "@/components/instagram/ai-settings";
import { asUnsaved, check, sameContent, toForm, whyNoAi, withTypedWord, type Errors, type Form, type Unsaved } from "@/components/instagram/campaign-form";
import { CampaignFacts } from "@/components/instagram/campaign-facts";
import { CampaignReport } from "@/components/instagram/campaign-report";
import { CampaignProblems, TurnOnReplies } from "@/components/instagram/campaign-notices";
import {
  CAMPAIGNS,
  CampaignActions,
  GoodToKnow,
  ProductWarning,
  TopBar,
  campaignKey,
  hasStarted,
  keepCampaign,
  productWarning,
  statusNow,
  whenText,
} from "@/components/instagram/campaign-parts";
import { DmPreview } from "@/components/instagram/dm-preview";
import type { LeaveGuard } from "@/components/instagram/leave-guard";
import { PostPicker } from "@/components/instagram/post-picker";
import { INSTAGRAM_QUERY, LoadError, Notice, errorText, refusal, type InstagramConnection } from "@/components/instagram/shared";
import { WordInput } from "@/components/instagram/word-input";
import { ProductPicker } from "@/components/store-builder/product-picker";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import type { InstagramView } from "@/lib/api/v1/instagram";
import { ApiError, api } from "@/lib/hooks/use-api";
import { useMe } from "@/lib/hooks/use-me";
import { dropUnsavedCampaign, keepUnsavedCampaign, readUnsavedCampaign, unsavedCampaignKey } from "@/lib/unsaved-campaigns";
import { cn } from "@/lib/utils";
import type { CampaignDetail, CampaignRow, PostView } from "@/modules/instagram/campaign-dashboard";
import { LIMITS, sharePost, type CampaignInput } from "@/modules/instagram/campaign-rules";
import type { ChosenProduct } from "@/modules/instagram/products";

export const NEW_CAMPAIGN = "new";
const SENDS_NOTHING = "This campaign sends no DM.";
const SUGGESTED_REPLY = "Sent! Check your message requests.";

// ---------------------------------------------------------------- parts of the page

function Section({ title, help, children }: { title: string; help?: string; children: ReactNode }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle as="h3">{title}</CardTitle>
        {help ? <p className="text-sm text-muted">{help}</p> : null}
      </CardHeader>
      <CardContent className="space-y-4">{children}</CardContent>
    </Card>
  );
}

function FieldError({ id, children }: { id: string; children?: string }) {
  return children ? (
    <p id={id} data-field-error tabIndex={-1} className="text-sm text-error outline-none dark:text-red-400">
      {children}
    </p>
  ) : null;
}

/** Only near the end of the space. */
function Count({ used, max }: { used: number; max: number }) {
  return used >= max * 0.8 ? (
    <span className={cn("block text-right text-xs tabular-nums text-muted", used > max && "text-error dark:text-red-400")}>
      {used} / {max}
    </span>
  ) : null;
}

function Choice({ name, checked, disabled, title, text, onChange }: { name: string; checked: boolean; disabled?: boolean; title: string; text?: string; onChange: () => void }) {
  return (
    <label className={choice}>
      <input type="radio" name={name} className={mark} checked={checked} disabled={disabled} onChange={onChange} />
      <span className="min-w-0 text-sm">
        <span className="block font-medium text-ink">{title}</span>
        {text ? <span className="block text-xs text-muted">{text}</span> : null}
      </span>
    </label>
  );
}

// ---------------------------------------------------------------- the form

type Action = "reload" | "check" | "turnOn" | "saveNew";
type Problem = { title: string; text: string; actions?: Action[] };

const CHANGED: Problem = {
  title: "This campaign was changed somewhere else",
  text: "What you typed is still here, but it is not saved. The newer version replaces what you typed.",
  actions: ["reload"],
};
/** A new campaign that was saved without our knowing, and then changed by someone. */
const TAKEN: Problem = {
  title: CHANGED.title,
  text: "It was already saved once, and changed after that. What you typed is still here, but it is not saved. Load the newer version, or save yours as a new campaign.",
  actions: ["reload", "saveNew"],
};
const NOT_CONFIRMED: Problem = {
  title: "Saved, but the launch is not confirmed",
  text: "We could not check whether it was launched. Open the campaign again before you press Launch.",
  actions: ["check"],
};
const REPLIES_OFF: Problem = {
  title: "Launched, but campaign replies are off",
  text: "The campaign sends no DM until you turn them on. Comments made before that are never answered.",
  actions: ["turnOn"],
};

const read = (id: string) => api<CampaignDetail>(`${CAMPAIGNS}/${id}`);
const send = (path: string, method: string, body: object) => api<CampaignDetail>(`${CAMPAIGNS}${path}`, { method, body: JSON.stringify(body) });

type Stored =
  | { saved: CampaignDetail }
  /** `newer`: what is there instead. `unchecked`: it may be saved, and nobody could tell. */
  | { failed: unknown; newer?: CampaignDetail; unchecked?: boolean };
class NotStored extends Error {
  constructor(readonly result: Exclude<Stored, { saved: CampaignDetail }>) {
    super();
  }
}

/** Also "gone", or null when it cannot be read. */
const find = (id: string) => read(id).catch((error: unknown) => (error instanceof ApiError && error.status === 404 ? ("gone" as const) : null));
/** Without a clear refusal it may have been done. */
const isLost = (error: unknown) => !(error instanceof ApiError && error.status < 500);
const isOver = (campaign: CampaignDetail) => !campaign.current || ["ended", "archived"].includes(statusNow(campaign));
/** Only paused or resumed since. A launch counts as a change: text meant for a draft must not go live by itself. */
const sameVersion = (a: CampaignDetail, b: CampaignDetail) => sameContent(a, b) && !a.launchedAt === !b.launchedAt;

/** Saves over `base`, the version the seller's text began with. When that fails, it looks at what the server has first. */
async function update(input: CampaignInput, base: CampaignDetail, again = true): Promise<Stored> {
  try {
    return { saved: await send(`/${base.id}`, "PATCH", { ...input, updatedAt: base.updatedAt }) };
  } catch (failed) {
    const lost = isLost(failed);
    if (!lost && refusal(failed).reason !== "changed") return { failed };
    const now = await find(base.id);
    if (!now) return { failed, unchecked: lost };
    if (now === "gone") return { failed };
    if (sameContent(now, input)) return { saved: now };
    return !lost && again && sameVersion(now, base) ? update(input, now, false) : { failed, newer: now };
  }
}

/**
 * Creates the campaign `id`. An earlier try can have made it: then that one is changed, but only while nobody else touched it.
 * `before`: what this form last sent. `renew` gives another id, for when the campaign with this one is over or gone.
 */
async function create(input: CampaignInput, id: string, before: CampaignInput | null, renew: (() => string) | null): Promise<Stored> {
  try {
    return { saved: await send("", "POST", { id, ...input }) };
  } catch (failed) {
    const lost = isLost(failed);
    if (!lost && refusal(failed).reason !== "changed") return { failed };
    const now = await find(id);
    if (!now) return { failed, unchecked: true };
    if (now === "gone" && lost) return { failed };
    if (now === "gone" || isOver(now)) return renew ? create(input, renew(), null, null) : { failed };
    if (sameContent(now, input)) return { saved: now };
    const untouched = !now.launchedAt && (now.updatedAt === now.createdAt || (before !== null && sameContent(now, before)));
    return untouched ? update(input, now) : { failed, newer: now };
  }
}

function CampaignForm({
  campaign,
  view,
  connection,
  waitUntil,
  others,
  warning,
  onSaved,
  onBack,
  onDeleted,
  guard,
}: {
  /** The newest one we know of. */
  campaign: CampaignDetail | null;
  view: InstagramView;
  connection: InstagramConnection;
  waitUntil: string | null;
  /** Every other campaign that is not archived. */
  others: CampaignRow[];
  warning: string | null;
  onSaved: (campaign: CampaignDetail) => void;
  onBack: () => void;
  onDeleted: () => void;
  guard: LeaveGuard;
}) {
  const queryClient = useQueryClient();
  const root = useRef<HTMLDivElement>(null);
  const busy = useRef(false);
  /** The version that the text in the form began with. Only this one may be saved over. */
  const [base, setBase] = useState(campaign);
  const [newId, setNewId] = useState(() => crypto.randomUUID() as string);
  const saved = useMemo(() => toForm(base), [base]);
  const [form, setForm] = useState<Form>(saved);
  const [picked, setPicked] = useState<PostView[]>([]);
  const known = useMemo(() => new Map([...(campaign?.chosenPosts ?? []), ...picked].map((post) => [post.id, post])), [campaign, picked]);
  const [errors, setErrors] = useState<Errors>({});
  const [failedChecks, setFailedChecks] = useState(0);
  const [problem, setProblem] = useState<Problem | null>(null);
  /** What was last sent for a new campaign. */
  const [sentBefore, setSentBefore] = useState<CampaignInput | null>(null);
  /** The version whose launch had no answer. */
  const [launching, setLaunching] = useState<string | null>(null);
  const unsaved = JSON.stringify(form) !== JSON.stringify(saved);
  const behind = campaign !== null && base !== null && campaign !== base && !sameVersion(campaign, base);
  // A newer version comes in after a pause, for example. It is taken only when no typed text would then be saved over it.
  if (campaign && campaign !== base && (!behind || !unsaved)) {
    setBase(campaign);
    if (!unsaved) setForm(toForm(campaign));
  }
  const now = campaign ?? base;
  const status = now ? statusNow(now) : "draft";
  const isDraft = status === "draft";
  const { setUnsaved } = guard;

  const organizationId = useMe().data?.organization?.id;
  const place = organizationId ? unsavedCampaignKey(organizationId, base?.id ?? NEW_CAMPAIGN) : null;
  const [offer, setOffer] = useState(() => {
    const left = place ? asUnsaved(readUnsavedCampaign(place)) : null;
    return left && JSON.stringify(left.form) !== JSON.stringify(saved) ? left : null;
  });
  useEffect(() => {
    if (!place) return;
    if (unsaved) keepUnsavedCampaign(place, { form, base, newId, sent: sentBefore, posts: form.posts.flatMap((id) => known.get(id) ?? []) } satisfies Unsaved);
    else if (!offer) dropUnsavedCampaign(place);
  }, [place, unsaved, offer, form, base, newId, sentBefore, known]);

  useEffect(() => {
    setUnsaved(unsaved ? () => (place ? dropUnsavedCampaign(place) : undefined) : null);
    return () => setUnsaved(null);
  }, [setUnsaved, unsaved, place]);

  const restore = ({ form, base, newId, sent, posts }: Unsaved) => {
    setForm(form);
    setBase(base);
    setNewId(newId);
    setSentBefore(sent);
    setPicked(posts);
    setErrors({});
    setProblem(null);
    setOffer(null);
  };

  // The first field with an error may be far up the page.
  useEffect(() => {
    if (!failedChecks) return;
    const first = root.current?.querySelector<HTMLElement>("[data-field-error]");
    first?.scrollIntoView({ block: "center" });
    first?.focus({ preventScroll: true });
  }, [failedChecks]);

  /** The error of a field goes when the field changes. */
  const change = (changes: Partial<Form>, ...fields: string[]) => {
    setForm((now) => ({ ...now, ...changes }));
    setErrors((now) => Object.fromEntries(Object.entries(now).filter(([field]) => !fields.some((name) => field === name || field.startsWith(`${name}.`)))));
  };
  const fail = (found: Errors) => {
    setErrors(found);
    setFailedChecks((count) => count + 1);
  };

  const productIds = form.ai ? [] : form.productIds;
  const productQuery = useQuery({
    queryKey: ["instagram", "products", productIds.join()],
    enabled: productIds.length > 0,
    queryFn: () => api<ChosenProduct[]>(`/api/v1/instagram/products?ids=${productIds.join()}`),
    placeholderData: (previous) => previous,
  });
  const found = new Map([...(now?.chosenProducts ?? []), ...(productQuery.data ?? [])].map((product) => [product.id, product]));
  const products = productIds.flatMap((id) => found.get(id) ?? []);
  const soldOut = products.filter(({ state }) => state === "sold_out");

  const repliesOff = async () => {
    await queryClient.fetchQuery({ ...INSTAGRAM_QUERY, staleTime: 0 }).catch(() => null);
    return queryClient.getQueryData<InstagramView>(INSTAGRAM_QUERY.queryKey)?.connection?.commentsOn === false;
  };

  /** The form goes on with this version. */
  const goOnWith = async (fresh: CampaignDetail) => {
    await keepCampaign(queryClient, fresh);
    if (!base && place) dropUnsavedCampaign(place);
    setBase(fresh);
    setLaunching(null);
    setOffer(null);
    onSaved(fresh);
  };

  /** What to say after a launch that had no clear answer, by what the campaign is now. */
  const afterLaunch = async (fresh: CampaignDetail) => {
    const status = statusNow(fresh);
    if (["active", "scheduled"].includes(status)) return (await repliesOff()) ? ("repliesOff" as const) : ("launched" as const);
    return status === "draft" ? ("draft" as const) : status === "paused" ? ("paused" as const) : ("over" as const);
  };

  const save = useMutation({
    mutationFn: async ({ input, sent, launch, id, before }: { input: CampaignInput; sent: Form; launch: boolean; id: string; before: CampaignInput | null }) => {
      const renew = () => {
        const other = crypto.randomUUID();
        setNewId(other);
        return other;
      };
      const result = base ? await update(input, base) : await create(input, id, before, renew);
      if (!("saved" in result)) {
        // The newer text shows that this one is behind.
        if (result.newer) await keepCampaign(queryClient, result.newer);
        throw new NotStored(result);
      }
      const fresh = result.saved;
      await goOnWith(fresh);
      // What was typed while it was being saved stays.
      setForm((typed) => (typed === sent ? toForm(fresh) : typed));
      if (!launch) return { done: "saved" as const, live: fresh.launchedAt !== null };
      // An earlier try launched it.
      if (fresh.launchedAt) return { done: await afterLaunch(fresh) };
      try {
        const launched = await send(`/${fresh.id}/launch`, "POST", { updatedAt: fresh.updatedAt });
        await keepCampaign(queryClient, launched);
        setBase(launched);
        return { done: "launched" as const };
      } catch (error) {
        // Whatever the error is, it may have been launched.
        const after = await read(fresh.id).catch(() => null);
        if (!after) {
          setLaunching(fresh.updatedAt);
          return { done: "unknown" as const };
        }
        await keepCampaign(queryClient, after);
        if (sameContent(after, fresh)) setBase(after);
        return { done: await afterLaunch(after), why: errorText(error) };
      }
    },
    onSuccess: ({ done, live, why }) => {
      if (done === "repliesOff") return setProblem(REPLIES_OFF);
      if (done === "draft") return setProblem({ title: "Saved as a draft, but not launched", text: why ?? "Press Launch to try again." });
      if (done === "unknown") return;
      const words = { launched: "Campaign launched.", paused: "Saved. This campaign is paused.", over: "This campaign is over.", saved: live ? "Changes saved. They count for new comments only." : "Draft saved." };
      toast.success(words[done]);
    },
    onError: (error) => {
      const { failed, newer, unchecked } = error instanceof NotStored ? error.result : { failed: error };
      if (unchecked) {
        const live = base && statusNow(base) === "active" ? " This campaign is live, so new comments may already get it." : "";
        return setProblem({ title: "We could not check whether it was saved", text: `${errorText(failed)}${live} What you typed is still here. Save again to be sure.` });
      }
      if (newer && !base) return setProblem(TAKEN);
      const { reason, field } = refusal(failed);
      if (field) return fail({ [field]: errorText(failed) });
      setProblem(reason === "changed" ? CHANGED : { title: "Not saved", text: `${errorText(failed)} What you typed is still here.` });
    },
    onSettled: () => {
      busy.current = false;
      // Launching turns campaign replies on. A refusal can mean that the account was disconnected.
      void queryClient.invalidateQueries({ queryKey: INSTAGRAM_QUERY.queryKey, exact: true });
    },
  });

  /** Reads the campaign again, for the buttons under a problem. */
  const look = useMutation({
    mutationFn: async (replace: boolean): Promise<Problem | null> => {
      const fresh = await read(base?.id ?? newId);
      if (replace) {
        setForm(toForm(fresh));
        setErrors({});
        await goOnWith(fresh);
        return null;
      }
      await keepCampaign(queryClient, fresh);
      setLaunching(null);
      if (base && sameContent(fresh, base)) setBase(fresh);
      const found = await afterLaunch(fresh);
      if (found === "draft") return { title: "Saved as a draft, but not launched", text: "Press Launch to try again." };
      return found === "repliesOff" ? REPLIES_OFF : null;
    },
    onSuccess: setProblem,
    onError: () => toast.error("The campaign could not be loaded. Try again."),
  });

  /** `id`: for a new campaign, when it must be another one than before. */
  const submit = (launch: boolean, id = newId) => {
    // A second press can come before the button is drawn as busy.
    if (busy.current) return;
    const sent = withTypedWord(form);
    setForm(sent);
    setProblem(null);
    const { input, errors: wrong } = check(sent, base, known);
    if (wrong) return fail(wrong);
    setErrors({});
    busy.current = true;
    setNewId(id);
    if (!base) setSentBefore(input);
    save.mutate({ input, sent, launch, id, before: id === newId ? sentBefore : null });
  };

  const posts = form.allPosts ? ("all" as const) : form.posts;
  const running = others.filter((other) => other.current && ["active", "scheduled"].includes(statusNow(other)));
  const overlapping = posts.length ? running.filter((other) => sharePost(posts, other.posts)) : [];
  const noAi = whyNoAi(form, known);
  const started = now !== null && hasStarted(now);
  const sending = ["active", "scheduled"].includes(status);
  // Said at the button instead, right after the launch.
  const launchedOff = problem === REPLIES_OFF && !connection.commentsOn;
  const notConfirmed = isDraft && now !== null && launching === now.updatedAt;
  const shown = behind && unsaved ? CHANGED : problem === REPLIES_OFF && !launchedOff ? null : (problem ?? (notConfirmed ? NOT_CONFIRMED : null));
  const press: Record<Exclude<Action, "turnOn">, { label: string; go: () => void }> = {
    reload: { label: "Load the newer version", go: () => look.mutate(true) },
    check: { label: "Check again", go: () => look.mutate(false) },
    saveNew: { label: "Save as a new campaign", go: () => submit(false, crypto.randomUUID()) },
  };
  const describe = (field: string) => (errors[field] ? `campaign-${field}-error` : undefined);
  const field = (name: string) => ({ "aria-invalid": Boolean(errors[name]) || undefined, "aria-describedby": describe(name) });

  return (
    <div ref={root} className="space-y-6">
      <TopBar campaign={now} notConfirmed={notConfirmed} back={started ? "Results" : now?.launchedAt ? "Campaign details" : undefined} onBack={onBack}>
        {now && !notConfirmed ? (
          <CampaignActions
            campaign={now}
            unsaved={unsaved}
            onDeleted={() => {
              if (place) dropUnsavedCampaign(place);
              onDeleted();
            }}
          />
        ) : null}
      </TopBar>
      {offer ? (
        <Notice
          title="You have changes that were not saved"
          action={
            <>
              <Button type="button" size="sm" className="max-sm:h-11" onClick={() => restore(offer)}>
                Use them
              </Button>
              <Button type="button" size="sm" variant="secondary" className="max-sm:h-11" onClick={() => setOffer(null)}>
                Discard
              </Button>
            </>
          }
        >
          <p>You left this campaign before you saved it.{unsaved ? " Your earlier text replaces what is in the form now." : ""}</p>
        </Notice>
      ) : null}
      {sending ? <CampaignProblems view={view} repliesOff={launchedOff ? null : SENDS_NOTHING} waitUntil={status === "active" ? waitUntil : null} canManage /> : null}
      {status === "paused" ? (
        <Notice title="This campaign is paused">
          <p>Comments made during a pause are not answered, also not later. Press Resume to answer new ones.</p>
        </Notice>
      ) : null}
      {warning ? <ProductWarning>{warning}</ProductWarning> : null}
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="space-y-6">
          <Card>
            <CardContent className="space-y-2 pt-6">
              <Label htmlFor="campaign-name">Campaign name</Label>
              <Input
                id="campaign-name"
                dir="auto"
                value={form.name}
                placeholder="Onam sarees"
                {...field("name")}
                onChange={(event) => change({ name: event.target.value }, "name")}
              />
              <Count used={form.name.trim().length} max={LIMITS.name} />
              <p className="text-xs text-muted">Only you and your team see it.</p>
              <FieldError id="campaign-name-error">{errors.name}</FieldError>
            </CardContent>
          </Card>

          <Section title="1. Posts" help="Comments on these posts and reels get the DM.">
            <div role="radiogroup" aria-label="Posts" {...field("posts")} className="grid gap-2 sm:grid-cols-2">
              <Choice name="campaign-posts" checked={!form.allPosts} title="Posts I choose" onChange={() => change({ allPosts: false }, "posts", "products")} />
              <Choice name="campaign-posts" checked={form.allPosts} title="All my posts" text="Also those you publish later." onChange={() => change({ allPosts: true }, "posts", "products")} />
            </div>
            <FieldError id="campaign-posts-error">{errors.posts}</FieldError>
            {form.allPosts ? null : (
              <PostPicker
                chosen={form.posts}
                known={known}
                onToggle={(post) => {
                  setPicked((before) => [...before, post]);
                  change({ posts: form.posts.includes(post.id) ? form.posts.filter((id) => id !== post.id) : [...form.posts, post.id] }, "posts", "products");
                }}
              />
            )}
            {overlapping.length ? (
              <Notice title={overlapping.length === 1 ? "Another campaign uses the same posts" : `${overlapping.length} other campaigns use the same posts`}>
                <p className="[overflow-wrap:anywhere]">
                  {overlapping.map(({ name }) => `“${name}”`).join(", ")}. Only one of them answers each comment. A campaign for chosen posts goes first.
                </p>
              </Notice>
            ) : null}
          </Section>

          <Section title="2. Words" help="Which comments get the DM?">
            <div role="radiogroup" aria-label="Words" {...field("words")} className="grid gap-2 sm:grid-cols-2">
              <Choice name="campaign-words" checked={form.anyComment} title="Any comment" onChange={() => change({ anyComment: true }, "words")} />
              <Choice name="campaign-words" checked={!form.anyComment} title="Comments with a word I choose" onChange={() => change({ anyComment: false }, "words")} />
            </div>
            {form.anyComment ? null : (
              <div className="space-y-2">
                <Label htmlFor="campaign-word">Add words</Label>
                <WordInput
                  id="campaign-word"
                  words={form.words}
                  typed={form.typedWord}
                  invalid={Boolean(errors.words)}
                  describedBy={describe("words")}
                  onChange={(words, typedWord) => change({ words, typedWord }, "words")}
                />
                <Count used={form.words.length} max={LIMITS.words} />
                <p className="text-xs text-muted">Press Enter or type a comma after each word. Capital letters do not matter.</p>
              </div>
            )}
            <FieldError id="campaign-words-error">{errors.words}</FieldError>
          </Section>

          <Section title="3. Products" help="The DM names them with the price and a link to buy.">
            <div role="radiogroup" aria-label="Products" {...field("products")} className="grid gap-2 sm:grid-cols-2">
              <Choice name="campaign-products" checked={!form.ai} title="Products I choose" text={`Up to ${LIMITS.products}.`} onChange={() => change({ ai: false }, "products")} />
              <Choice
                name="campaign-products"
                checked={form.ai}
                disabled={noAi !== null && !form.ai}
                title="Let AI choose"
                text={noAi ?? "AI reads each post's caption and picks up to 3 products that fit."}
                onChange={() => change({ ai: true }, "products")}
              />
            </div>
            <FieldError id="campaign-products-error">{errors.products}</FieldError>
            {form.ai ? null : (
              <>
                <ProductPicker
                  id="campaign-products"
                  label="Chosen products"
                  ids={form.productIds}
                  max={LIMITS.products}
                  onChange={(ids) => change({ productIds: ids }, "products")}
                />
                {soldOut.length ? (
                  <p role="status" className="text-sm text-amber-800 [overflow-wrap:anywhere] dark:text-amber-200">
                    {soldOut.map(({ name }) => name).join(", ")} {soldOut.length === 1 ? "is" : "are"} sold out, and left out of the DM until you refill stock.
                  </p>
                ) : null}
              </>
            )}
          </Section>

          <Section title="4. Message">
            <div className="space-y-2">
              <Label htmlFor="campaign-message">Message in the DM</Label>
              <Textarea
                id="campaign-message"
                dir="auto"
                rows={4}
                value={form.message}
                placeholder="Thank you for your comment! Here is what you asked for."
                {...field("message")}
                onChange={(event) => change({ message: event.target.value }, "message")}
              />
              <Count used={form.message.trim().length} max={LIMITS.message} />
              <FieldError id="campaign-message-error">{errors.message}</FieldError>
            </div>
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium text-ink">Public reply under the comment (optional)</legend>
              <p className="text-xs text-muted">Everyone can read it. With more than one, PostBus takes turns. Up to {LIMITS.replies}.</p>
              {form.publicReplies.map((reply, index) => {
                const name = `publicReplies.${index}`;
                return (
                  <div key={index} className="space-y-1">
                    <div className="flex items-center gap-1">
                      <Input
                        dir="auto"
                        aria-label={`Public reply ${index + 1}`}
                        value={reply}
                        {...field(name)}
                        onChange={(event) => change({ publicReplies: form.publicReplies.map((text, at) => (at === index ? event.target.value : text)) }, name)}
                      />
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="shrink-0 max-sm:size-11"
                        aria-label={`Remove public reply ${index + 1}`}
                        onClick={() => change({ publicReplies: form.publicReplies.filter((_, at) => at !== index) }, "publicReplies")}
                      >
                        <X aria-hidden />
                      </Button>
                    </div>
                    <Count used={reply.trim().length} max={LIMITS.reply} />
                    <FieldError id={`campaign-${name}-error`}>{errors[name]}</FieldError>
                  </div>
                );
              })}
              {form.publicReplies.length < LIMITS.replies ? (
                <div className="flex flex-wrap gap-2">
                  {form.publicReplies.includes(SUGGESTED_REPLY) ? null : (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      className="h-auto min-h-9 whitespace-normal py-2 text-left max-sm:min-h-11"
                      onClick={() => change({ publicReplies: [...form.publicReplies, SUGGESTED_REPLY] }, "publicReplies")}
                    >
                      <Plus aria-hidden />
                      Add “{SUGGESTED_REPLY}”
                    </Button>
                  )}
                  <Button type="button" variant="ghost" size="sm" className="max-sm:h-11" onClick={() => change({ publicReplies: [...form.publicReplies, ""] }, "publicReplies")}>
                    <Plus aria-hidden />
                    Write a reply
                  </Button>
                </div>
              ) : null}
            </fieldset>
            {connection.aiOn ? null : (
              <Notice title="AI replies are off">
                <p>When someone answers the DM, you answer them yourself in Chats. You can turn on AI replies in Overview.</p>
              </Notice>
            )}
          </Section>

          <Section title="5. When" help="All times are India time.">
            {started && now ? (
              <p className="text-sm">{whenText({ ...now, endsAt: null, pausedAt: null })}</p>
            ) : (
              <div className="space-y-2">
                <div role="radiogroup" aria-label="Start" className="grid gap-2 sm:grid-cols-2">
                  <Choice name="campaign-start" checked={!form.startsLater} title={isDraft ? "Start at launch" : "Start now"} text={isDraft ? undefined : "DMs begin when you save."} onChange={() => change({ startsLater: false }, "startsAt", "endsAt")} />
                  <Choice name="campaign-start" checked={form.startsLater} title="Start later" onChange={() => change({ startsLater: true }, "startsAt", "endsAt")} />
                </div>
                {form.startsLater ? (
                  <>
                    <Label htmlFor="campaign-startsAt">Start (India time)</Label>
                    <Input
                      id="campaign-startsAt"
                      type="datetime-local"
                      className="sm:max-w-xs"
                      value={form.startsAt}
                      {...field("startsAt")}
                      onChange={(event) => change({ startsAt: event.target.value }, "startsAt", "endsAt")}
                    />
                  </>
                ) : null}
                <FieldError id="campaign-startsAt-error">{errors.startsAt}</FieldError>
              </div>
            )}
            <div className="space-y-2">
              <div role="radiogroup" aria-label="End" className="grid gap-2 sm:grid-cols-2">
                <Choice name="campaign-end" checked={!form.hasEnd} title="Run until I end it" onChange={() => change({ hasEnd: false }, "endsAt")} />
                <Choice name="campaign-end" checked={form.hasEnd} title="End on a date" onChange={() => change({ hasEnd: true }, "endsAt")} />
              </div>
              {form.hasEnd ? (
                <>
                  <Label htmlFor="campaign-endsAt">End (India time)</Label>
                  <Input
                    id="campaign-endsAt"
                    type="datetime-local"
                    className="sm:max-w-xs"
                    value={form.endsAt}
                    {...field("endsAt")}
                    onChange={(event) => change({ endsAt: event.target.value }, "endsAt")}
                  />
                </>
              ) : null}
              <FieldError id="campaign-endsAt-error">{errors.endsAt}</FieldError>
            </div>
          </Section>
        </div>

        <Card className="lg:sticky lg:top-20 lg:row-span-2">
          <CardHeader>
            <CardTitle as="h3">Preview</CardTitle>
          </CardHeader>
          <CardContent className="space-y-5">
            <DmPreview message={form.message} products={form.ai ? "ai" : products} missing={products.length === productIds.length ? undefined : productQuery.isError ? "failed" : "loading"} />
            <GoodToKnow />
          </CardContent>
        </Card>

        <div className="space-y-3">
          <div aria-live="polite">
            {shown ? (
              <Notice
                title={shown.title}
                action={
                  shown.actions?.map((action) =>
                    action === "turnOn" ? (
                      <TurnOnReplies key={action} />
                    ) : (
                      <Button key={action} type="button" variant="secondary" size="sm" className="max-sm:h-11" disabled={look.isPending || save.isPending} onClick={press[action].go}>
                        {look.isPending && action !== "saveNew" ? <Loader2 aria-hidden className="animate-spin" /> : null}
                        {press[action].label}
                      </Button>
                    )
                  ) ?? null
                }
              >
                <p>{shown.text}</p>
              </Notice>
            ) : Object.keys(errors).length ? (
              <p className="text-sm text-error dark:text-red-400">Not saved yet. Fill in the marked fields first.</p>
            ) : null}
          </div>
          {isDraft && !connection.commentsOn && running.length ? (
            <p className="text-sm text-muted">Campaign replies are off now. Launching turns them on, also for your other running campaigns.</p>
          ) : null}
          {isDraft ? null : <p className="text-sm text-muted">Changes count for new comments only. DMs that went out stay as they are.</p>}
          <div className="flex flex-col gap-2 sm:flex-row">
            <Button
              type="button"
              variant={isDraft ? "secondary" : "primary"}
              className="max-sm:order-last"
              disabled={save.isPending || (!isDraft && !unsaved)}
              onClick={() => submit(false)}
            >
              {save.isPending && !save.variables.launch ? <Loader2 aria-hidden className="animate-spin" /> : null}
              {isDraft ? "Save as draft" : "Save changes"}
            </Button>
            {isDraft ? (
              <Button type="button" className="h-auto min-h-11 whitespace-normal py-2" disabled={save.isPending} onClick={() => submit(true)}>
                {save.isPending && save.variables.launch ? <Loader2 aria-hidden className="animate-spin" /> : null}
                {connection.commentsOn ? "Launch" : "Launch and turn on campaign replies"}
              </Button>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- one campaign

/** A new campaign or a draft opens in the editor. One that was launched, or that cannot be changed, opens as a page to read. */
export function CampaignEditor({
  campaignId,
  view,
  waitUntil,
  connection,
  canManage,
  campaigns,
  editing,
  onEdit,
  onCreated,
  onBack,
  guard,
}: {
  /** An id, or "new". */
  campaignId: string;
  view: InstagramView;
  /** Until when Instagram's limit holds DMs back. */
  waitUntil: string | null;
  connection: InstagramConnection;
  canManage: boolean;
  campaigns: CampaignRow[];
  /** Opens a launched campaign in the editor instead of with its results. */
  editing: boolean;
  onEdit: (editing: boolean) => void;
  onCreated: (id: string) => void;
  /** To the list. */
  onBack: () => void;
  guard: LeaveGuard;
}) {
  const isNew = campaignId === NEW_CAMPAIGN;
  const [startedNew] = useState(isNew);
  /** Opened as a draft: the editor stays after the launch, with what it says about it, until the seller leaves it. */
  const [asDraft, setAsDraft] = useState(isNew);
  /** After Edit: the editor waits for the newest version. Over once the form is shown: a later answer never closes it. */
  const [opening, setOpening] = useState(false);
  const organizationId = useMe().data?.organization?.id;
  const query = useQuery({
    queryKey: campaignKey(campaignId),
    queryFn: () => read(campaignId),
    enabled: !isNew,
    // Read when it is opened, after a change and after an error. The form decides whether it takes what is newer.
    staleTime: Infinity,
    refetchOnMount: "always",
    retry: (count, error) => !(error instanceof ApiError && error.status < 500) && count < 2,
  });
  const campaign = isNew ? null : (query.data ?? null);
  /** Deleted, also when an earlier answer is still in the cache. */
  const gone = query.error instanceof ApiError && query.error.status === 404;
  const editable = canManage && connection.status !== "DISCONNECTED";
  // Answered, failed, or waiting for the internet. That request goes on later, when something may be typed already.
  if (opening && query.fetchStatus !== "fetching") setOpening(false);

  if (isNew && !editable) {
    return (
      <div className="space-y-6">
        <TopBar campaign={null} onBack={onBack} />
        <EmptyState icon={Megaphone} title="You cannot create a campaign" description={canManage ? "Connect Instagram first." : "Ask an owner or admin of this workspace."} />
      </div>
    );
  }
  if (query.isError && (gone ? !guard.unsaved : !campaign)) {
    return (
      <div className="space-y-6">
        <TopBar campaign={null} title="Campaign" onBack={onBack} />
        {gone ? (
          <EmptyState icon={Megaphone} title="This campaign was not found" description="It may have been deleted." />
        ) : (
          <Card>
            <LoadError what="This campaign" onRetry={() => void query.refetch()} />
          </Card>
        )}
      </div>
    );
  }
  // Without internet it opens with what is known. The version check keeps it from saving over a newer one.
  if (!isNew && (!campaign || !(startedNew || query.isFetchedAfterMount) || opening)) {
    return (
      <div aria-busy="true" className="space-y-6">
        <span className="sr-only" role="status">Loading the campaign</span>
        <Skeleton className="h-14 max-w-sm" />
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
          <Skeleton className="h-96" />
          <Skeleton className="h-64" />
        </div>
      </div>
    );
  }

  if (campaign && !campaign.launchedAt && !asDraft) setAsDraft(true);
  const row = campaigns.find(({ id }) => id === campaignId);
  const warning = row ? productWarning(row) : null;
  const changeable = editable && (!campaign || !isOver(campaign));
  if (campaign && (!changeable || !(editing || asDraft))) {
    const status = statusNow(campaign);
    const sending = campaign.current && ["active", "scheduled"].includes(status) && connection.status !== "DISCONNECTED";
    const left = changeable && organizationId ? asUnsaved(readUnsavedCampaign(unsavedCampaignKey(organizationId, campaign.id))) : null;
    const problems = sending ? <CampaignProblems view={view} repliesOff={SENDS_NOTHING} waitUntil={status === "active" ? waitUntil : null} canManage={canManage} /> : null;
    return (
      <CampaignFacts
        campaign={campaign}
        warning={warning}
        problems={problems}
        unsaved={left !== null && JSON.stringify(left.form) !== JSON.stringify(toForm(campaign))}
        canManage={canManage}
        report={<CampaignReport campaign={campaign} connection={connection} canManage={canManage} />}
        onEdit={
          changeable
            ? () => {
                setOpening(true);
                void query.refetch();
                onEdit(true);
              }
            : undefined
        }
        onBack={onBack}
      />
    );
  }
  return (
    <div className="space-y-6">
      {gone ? (
        <Notice title="This campaign was not found">
          <p>It may have been deleted. What you typed is still here, but it cannot be saved in this campaign. Copy what you need.</p>
        </Notice>
      ) : null}
      <CampaignForm
        campaign={campaign}
        view={view}
        waitUntil={waitUntil}
        connection={connection}
        others={campaigns.filter(({ id }) => id !== campaignId)}
        warning={warning}
        guard={guard}
        onBack={() =>
          guard.ask(() => {
            if (!campaign?.launchedAt) return onBack();
            setAsDraft(false);
            onEdit(false);
          })
        }
        onDeleted={onBack}
        onSaved={(fresh) => (isNew ? onCreated(fresh.id) : null)}
      />
    </div>
  );
}
