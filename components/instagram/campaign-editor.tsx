"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Loader2, Megaphone, Plus, X } from "lucide-react";
import { toast } from "sonner";
import { choice, mark } from "@/components/instagram/ai-settings";
import { check, toForm, whyNoAi, withTypedWord, type Errors, type Form } from "@/components/instagram/campaign-form";
import {
  CAMPAIGNS,
  CampaignActions,
  CampaignStatusBadge,
  GoodToKnow,
  campaignKey,
  hasStarted,
  keepCampaign,
  productWarning,
  statusNow,
  whenText,
} from "@/components/instagram/campaign-parts";
import { DmPreview } from "@/components/instagram/dm-preview";
import { indiaTime } from "@/components/instagram/india-time";
import type { LeaveGuard } from "@/components/instagram/leave-guard";
import { PostPicker, PostTiles } from "@/components/instagram/post-picker";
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
import { ApiError, api } from "@/lib/hooks/use-api";
import { cn } from "@/lib/utils";
import type { CampaignDetail, CampaignRow } from "@/modules/instagram/campaign-dashboard";
import { LIMITS, sharePost } from "@/modules/instagram/campaign-rules";
import type { ChosenProduct } from "@/modules/instagram/products";

export const NEW_CAMPAIGN = "new";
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

function TopBar({ campaign, title = "New campaign", onBack, children }: { campaign: CampaignDetail | null; title?: string; onBack: () => void; children?: ReactNode }) {
  return (
    <div className="space-y-2">
      <button
        type="button"
        onClick={onBack}
        className="inline-flex min-h-11 items-center gap-1.5 text-sm text-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand sm:min-h-0"
      >
        <ArrowLeft aria-hidden className="size-4" />
        All campaigns
      </button>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 dir="auto" className="text-lg font-semibold text-ink [overflow-wrap:anywhere]">{campaign?.name ?? title}</h2>
            {campaign ? <CampaignStatusBadge status={statusNow(campaign)} /> : null}
          </div>
          {campaign ? <p className="text-xs text-muted">{whenText(campaign)}</p> : null}
        </div>
        {children ? <div className="flex shrink-0 flex-wrap gap-2">{children}</div> : null}
      </div>
    </div>
  );
}

function ProductWarning({ children }: { children: string }) {
  return (
    <Notice title="Check the products">
      <p className="[overflow-wrap:anywhere]">{children}</p>
    </Notice>
  );
}

// ---------------------------------------------------------------- the form

type Problem = { title: string; text: string; changed?: boolean };
/** The campaign was saved, and is still a draft. */
class NotLaunched extends Error {}

function CampaignForm({
  campaign,
  connection,
  others,
  warning,
  onSaved,
  onBack,
  onDeleted,
  onReload,
  guard,
}: {
  campaign: CampaignDetail | null;
  connection: InstagramConnection;
  /** Every other campaign that is not archived. */
  others: CampaignRow[];
  warning: string | null;
  onSaved: (campaign: CampaignDetail) => void;
  onBack: () => void;
  onDeleted: () => void;
  onReload: () => Promise<void>;
  guard: LeaveGuard;
}) {
  const queryClient = useQueryClient();
  const root = useRef<HTMLDivElement>(null);
  const busy = useRef(false);
  const saved = useMemo(() => toForm(campaign), [campaign]);
  const [form, setForm] = useState<Form>(saved);
  const [known, setKnown] = useState(() => new Map((campaign?.chosenPosts ?? []).map((post) => [post.id, post])));
  const [errors, setErrors] = useState<Errors>({});
  const [failedChecks, setFailedChecks] = useState(0);
  const [problem, setProblem] = useState<Problem | null>(null);
  const unsaved = JSON.stringify(form) !== JSON.stringify(saved);
  const status = campaign ? statusNow(campaign) : "draft";
  const isDraft = status === "draft";
  const { setUnsaved } = guard;

  useEffect(() => {
    setUnsaved(unsaved);
    return () => setUnsaved(false);
  }, [setUnsaved, unsaved]);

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
  const found = new Map([...(campaign?.chosenProducts ?? []), ...(productQuery.data ?? [])].map((product) => [product.id, product]));
  const products = productIds.flatMap((id) => found.get(id) ?? []);
  const soldOut = products.filter(({ state }) => state === "sold_out");

  const save = useMutation({
    mutationFn: async ({ input, sent, launch }: { input: object; sent: Form; launch: boolean }) => {
      const keep = (fresh: CampaignDetail) => {
        keepCampaign(queryClient, fresh);
        // What was typed while it was being saved stays.
        setForm((now) => (now === sent ? toForm(fresh) : now));
        onSaved(fresh);
      };
      const fresh = await api<CampaignDetail>(campaign ? `${CAMPAIGNS}/${campaign.id}` : CAMPAIGNS, {
        method: campaign ? "PATCH" : "POST",
        body: JSON.stringify(campaign ? { ...input, updatedAt: campaign.updatedAt } : input),
      });
      keep(fresh);
      if (!launch) return "saved";
      try {
        keep(await api<CampaignDetail>(`${CAMPAIGNS}/${fresh.id}/launch`, { method: "POST" }));
      } catch (error) {
        // Without an answer it may have been launched.
        const now = error instanceof ApiError ? null : await api<CampaignDetail>(`${CAMPAIGNS}/${fresh.id}`).catch(() => null);
        if (now) keep(now);
        if (now?.status !== "active" && now?.status !== "scheduled") throw new NotLaunched(errorText(error));
      }
      return "launched";
    },
    onSuccess: (result) => {
      toast.success(result === "launched" ? "Campaign launched." : isDraft ? "Draft saved." : "Changes saved. They count for new comments only.");
    },
    onError: (error) => {
      if (error instanceof NotLaunched) return setProblem({ title: "Saved as a draft, but not launched", text: error.message });
      const { reason, field } = refusal(error);
      if (field) return fail({ [field]: errorText(error) });
      if (reason === "changed") {
        return setProblem({
          title: "This campaign was changed somewhere else",
          text: "What you typed is still here, but it is not saved. The newer version replaces what you typed.",
          changed: true,
        });
      }
      setProblem({ title: "Not saved", text: `${errorText(error)} What you typed is still here.` });
    },
    onSettled: () => {
      busy.current = false;
      // Launching turns campaign replies on. A refusal can mean that the account was disconnected.
      void queryClient.invalidateQueries({ queryKey: INSTAGRAM_QUERY.queryKey, exact: true });
    },
  });

  const submit = (launch: boolean) => {
    // A second press can come before the button is drawn as busy.
    if (busy.current) return;
    const sent = withTypedWord(form);
    setForm(sent);
    setProblem(null);
    const { input, errors: wrong } = check(sent, campaign, known);
    if (wrong) return fail(wrong);
    setErrors({});
    busy.current = true;
    save.mutate({ input, sent, launch });
  };

  const posts = form.allPosts ? ("all" as const) : form.posts;
  const running = others.filter((other) => other.current && ["active", "scheduled"].includes(statusNow(other)));
  const overlapping = posts.length ? running.filter((other) => sharePost(posts, other.posts)) : [];
  const noAi = whyNoAi(form, known);
  const started = campaign !== null && hasStarted(campaign);
  const describe = (field: string) => (errors[field] ? `campaign-${field}-error` : undefined);
  const field = (name: string) => ({ "aria-invalid": Boolean(errors[name]) || undefined, "aria-describedby": describe(name) });

  return (
    <div ref={root} className="space-y-6">
      <TopBar campaign={campaign} onBack={onBack}>
        {campaign ? <CampaignActions campaign={campaign} unsaved={unsaved} onDeleted={onDeleted} /> : null}
      </TopBar>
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
            <div role="radiogroup" aria-label="Posts" className="grid gap-2 sm:grid-cols-2">
              <Choice name="campaign-posts" checked={!form.allPosts} title="Posts I choose" onChange={() => change({ allPosts: false }, "posts", "products")} />
              <Choice name="campaign-posts" checked={form.allPosts} title="All my posts" text="Also those you publish later." onChange={() => change({ allPosts: true }, "posts", "products")} />
            </div>
            <FieldError id="campaign-posts-error">{errors.posts}</FieldError>
            {form.allPosts ? null : (
              <PostPicker
                chosen={form.posts}
                known={known}
                onToggle={(post) => {
                  setKnown((now) => new Map(now).set(post.id, post));
                  change({ posts: form.posts.includes(post.id) ? form.posts.filter((id) => id !== post.id) : [...form.posts, post.id] }, "posts", "products");
                }}
              />
            )}
            {overlapping.length ? (
              <Notice title={overlapping.length === 1 ? "Another campaign uses the same posts" : `${overlapping.length} other campaigns use the same posts`}>
                <p className="[overflow-wrap:anywhere]">
                  {overlapping.map(({ name }) => `“${name}”`).join(", ")}. Each comment gets only one DM. Chosen posts come before all posts, a matching word before any comment, and
                  then the newest campaign.
                </p>
              </Notice>
            ) : null}
          </Section>

          <Section title="2. Words" help="Which comments get the DM?">
            <div role="radiogroup" aria-label="Words" className="grid gap-2 sm:grid-cols-2">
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
            <div role="radiogroup" aria-label="Products" className="grid gap-2 sm:grid-cols-2">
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
            {started && campaign ? (
              <p className="text-sm">{whenText({ ...campaign, endsAt: null, pausedAt: null })}</p>
            ) : (
              <div className="space-y-2">
                <div role="radiogroup" aria-label="Start" className="grid gap-2 sm:grid-cols-2">
                  <Choice name="campaign-start" checked={!form.startsLater} title="Start at launch" onChange={() => change({ startsLater: false }, "startsAt", "endsAt")} />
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
            <DmPreview message={form.message} products={form.ai ? "ai" : products} loading={products.length < productIds.length && !productQuery.isError} />
            <GoodToKnow />
          </CardContent>
        </Card>

        <div className="space-y-3">
          <div aria-live="polite">
            {problem ? (
              <Notice
                title={problem.title}
                action={
                  problem.changed ? (
                    <Button type="button" variant="secondary" size="sm" className="max-sm:h-11" onClick={() => void onReload()}>
                      Load the newer version
                    </Button>
                  ) : null
                }
              >
                <p>{problem.text}</p>
              </Notice>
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

// ---------------------------------------------------------------- to look at only

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <dt className="text-xs font-medium text-muted">{label}</dt>
      <dd className="text-sm text-foreground [overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

const PRODUCT_STATE: Record<ChosenProduct["state"], string | null> = { for_sale: null, sold_out: "sold out", hidden: "not shown in your store", deleted: "deleted" };

function CampaignFacts({ campaign, warning, canManage, onBack }: { campaign: CampaignDetail; warning: string | null; canManage: boolean; onBack: () => void }) {
  const { products, chosenProducts, posts, chosenPosts, words, publicReplies, startsAt, endsAt } = campaign;
  const over = ["ended", "archived"].includes(statusNow(campaign));
  return (
    <div className="space-y-6">
      <TopBar campaign={campaign} onBack={onBack}>
        {canManage ? <CampaignActions campaign={campaign} onDeleted={onBack} /> : null}
      </TopBar>
      {campaign.current ? null : (
        <Notice title="From an earlier Instagram account">
          <p>This campaign belongs to an account that is not connected now, so it answers no comments.{over ? "" : " It can only be ended or archived."}</p>
        </Notice>
      )}
      {warning ? <ProductWarning>{warning}</ProductWarning> : null}
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <Card>
          <CardContent className="space-y-5 pt-6">
            {over && canManage ? <p className="text-sm text-muted">This campaign is over and cannot be changed. Create a new one to go on.</p> : null}
            <dl className="space-y-5">
              <Fact label="Posts">{posts === "all" ? "All posts" : <PostTiles posts={chosenPosts} />}</Fact>
              <Fact label="Words">{words.length ? words.join(", ") : "Any comment"}</Fact>
              <Fact label="Products">
                {products.mode === "ai" ? (
                  "AI chooses for each post"
                ) : (
                  <ul className="space-y-1">
                    {chosenProducts.map(({ id, name, price, state }) => (
                      <li key={id} dir="auto">{[name ?? "Deleted product", price, name ? PRODUCT_STATE[state] : null].filter(Boolean).join(", ")}</li>
                    ))}
                  </ul>
                )}
              </Fact>
              {publicReplies.length ? (
                <Fact label="Public replies">
                  <ul className="space-y-1">
                    {publicReplies.map((reply, index) => (
                      <li key={index} dir="auto">{reply}</li>
                    ))}
                  </ul>
                </Fact>
              ) : null}
              <Fact label="When (India time)">
                <p>{startsAt ? `Start: ${indiaTime(startsAt)}` : "Start: at launch"}</p>
                <p>{endsAt ? `End: ${indiaTime(endsAt)}` : "End: no date"}</p>
              </Fact>
            </dl>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle as="h3">Message</CardTitle>
          </CardHeader>
          <CardContent>
            <DmPreview message={campaign.message} products={products.mode === "ai" ? "ai" : chosenProducts} />
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- one campaign

/** The editor, or a view of the campaign when it cannot be changed. Its numbers can go between the top and the rest. */
export function CampaignEditor({
  campaignId,
  connection,
  canManage,
  campaigns,
  onCreated,
  onBack,
  guard,
}: {
  /** An id, or "new". */
  campaignId: string;
  connection: InstagramConnection;
  canManage: boolean;
  campaigns: CampaignRow[];
  onCreated: (id: string) => void;
  onBack: () => void;
  guard: LeaveGuard;
}) {
  const isNew = campaignId === NEW_CAMPAIGN;
  const [startedNew] = useState(isNew);
  /** Goes up when the form must start again from what the server has. */
  const [version, setVersion] = useState(0);
  const query = useQuery({
    queryKey: campaignKey(campaignId),
    queryFn: () => api<CampaignDetail>(`${CAMPAIGNS}/${campaignId}`),
    enabled: !isNew,
    // Read once when it is opened. After that only the seller's own changes replace it, or the form would change under their hands.
    staleTime: Infinity,
    refetchOnMount: "always",
    retry: (count, error) => !(error instanceof ApiError && error.status < 500) && count < 2,
  });
  const campaign = isNew ? null : (query.data ?? null);
  /** Deleted, also when an earlier answer is still in the cache. */
  const gone = query.error instanceof ApiError && query.error.status === 404;
  const editable = canManage && connection.status !== "DISCONNECTED";

  if (isNew && !editable) {
    return (
      <div className="space-y-6">
        <TopBar campaign={null} onBack={onBack} />
        <EmptyState icon={Megaphone} title="You cannot create a campaign" description={canManage ? "Connect Instagram first." : "Ask an owner or admin of this workspace."} />
      </div>
    );
  }
  if (query.isError && (gone || !campaign)) {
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
  if (!isNew && (!campaign || !(startedNew || query.isFetchedAfterMount))) {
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

  const row = campaigns.find(({ id }) => id === campaignId);
  const warning = row ? productWarning(row) : null;
  if (campaign && (!editable || !campaign.current || ["ended", "archived"].includes(statusNow(campaign)))) {
    return <CampaignFacts campaign={campaign} warning={warning} canManage={canManage} onBack={onBack} />;
  }
  return (
    <CampaignForm
      key={version}
      campaign={campaign}
      connection={connection}
      others={campaigns.filter(({ id }) => id !== campaignId)}
      warning={warning}
      guard={guard}
      onBack={() => guard.ask(onBack)}
      onDeleted={onBack}
      onSaved={(fresh) => (isNew ? onCreated(fresh.id) : null)}
      onReload={async () => {
        if ((await query.refetch()).isError) toast.error("The newer version could not be loaded. Try again.");
        else setVersion((now) => now + 1);
      }}
    />
  );
}
