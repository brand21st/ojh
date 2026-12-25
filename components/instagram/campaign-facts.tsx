import type { ReactNode } from "react";
import { CampaignActions, TopBar, statusNow } from "@/components/instagram/campaign-parts";
import { DmPreview } from "@/components/instagram/dm-preview";
import { indiaTime } from "@/components/instagram/india-time";
import { PostTiles } from "@/components/instagram/post-picker";
import { Notice } from "@/components/instagram/shared";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { CampaignDetail } from "@/modules/instagram/campaign-dashboard";
import type { ChosenProduct } from "@/modules/instagram/products";

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <dt className="text-xs font-medium text-muted">{label}</dt>
      <dd className="text-sm text-foreground [overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

const PRODUCT_STATE: Record<ChosenProduct["state"], string | null> = { for_sale: null, sold_out: "sold out", hidden: "not shown in your Mini Store", deleted: "deleted" };

/** Typed text for this campaign is still waiting in the editor. */
export function UnsavedNotice({ onOpen }: { onOpen: () => void }) {
  return (
    <Notice
      title="You have changes that were not saved"
      action={
        <Button type="button" size="sm" variant="secondary" className="max-sm:h-11" onClick={onOpen}>
          Open the editor
        </Button>
      }
    >
      <p>You can use or discard them in the editor.</p>
    </Notice>
  );
}

/** One campaign: what it brought and what it does. Changing it is in the editor. */
export function CampaignFacts({
  campaign,
  warnings,
  problems,
  onUnsaved,
  canManage,
  report,
  onEdit,
  onBack,
}: {
  campaign: CampaignDetail;
  warnings: ReactNode;
  /** What stops it, while it should be sending. */
  problems: ReactNode;
  /** Opens the editor, where typed text for it is still waiting. Left out when there is none. */
  onUnsaved?: () => void;
  canManage: boolean;
  /** What it brought. */
  report?: ReactNode;
  /** Left out when it cannot be changed. */
  onEdit?: () => void;
  onBack: () => void;
}) {
  const { products, chosenProducts, posts, chosenPosts, words, publicReplies, startsAt, endsAt } = campaign;
  const over = ["ended", "archived"].includes(statusNow(campaign));
  return (
    <div className="space-y-6">
      <TopBar campaign={campaign} onBack={onBack}>
        {onEdit ? (
          <Button type="button" size="sm" className="max-sm:h-11" onClick={onEdit}>
            Edit
          </Button>
        ) : null}
        {canManage ? <CampaignActions campaign={campaign} onDeleted={onBack} /> : null}
      </TopBar>
      {campaign.current ? null : (
        <Notice title="From an earlier Instagram account">
          <p>This campaign belongs to an account that is not connected now, so it answers no comments.{over ? "" : " It can only be ended or archived."}</p>
        </Notice>
      )}
      {onUnsaved ? (
        <UnsavedNotice onOpen={onUnsaved} />
      ) : null}
      {problems}
      {warnings}
      {report}
      <h3 className="text-base font-semibold text-ink">What this campaign does</h3>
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
                ) : !chosenProducts ? (
                  "The products could not be loaded."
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
            <DmPreview message={campaign.message} products={products.mode === "ai" ? "ai" : (chosenProducts ?? [])} missing={chosenProducts ? undefined : "failed"} />
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
