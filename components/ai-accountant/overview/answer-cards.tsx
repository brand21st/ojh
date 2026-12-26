import { useId, type ReactNode } from "react";
import { MISSING_COSTS_HREF, MISSING_RATES_HREF } from "@/components/ai-accountant/features";
import { gstHint } from "@/components/ai-accountant/gst-hint";
import { Amount, TextLink, countOf } from "@/components/ai-accountant/shared";
import { Card } from "@/components/ui/card";
import { formatNumber, formatPaise } from "@/lib/format";
import { codFeeNote } from "@/modules/ai-accountant/cod/fee-note";
import { untaxedNote } from "@/modules/ai-accountant/gst-note";
import type { Overview } from "@/modules/ai-accountant/overview";

const SETTINGS = "/dashboard/ai-accountant/settings#gst";
const COD = "/dashboard/ai-accountant/cod";

/** One question answered: an amount (left out when it is not known), how complete it is and what to do about it. */
function AnswerCard({ title, paise, children }: { title: string; paise?: number; children: ReactNode }) {
  const id = useId();
  return (
    <Card>
      <article aria-labelledby={id} className="flex h-full flex-col gap-1 p-4 text-sm text-muted">
        <h3 id={id} className="font-medium text-ink">
          {title}
        </h3>
        {paise === undefined ? null : <Amount paise={paise} className="text-2xl font-semibold tracking-tight text-ink" />}
        {children}
      </article>
    </Card>
  );
}

function Warning({ children }: { children: ReactNode }) {
  return <p className="font-medium text-amber-700 dark:text-amber-300">{children}</p>;
}

const codLinkText = (canEdit: boolean) => (canEdit ? "Upload payment report" : "See COD");

const ratesLinkText = (canEdit: boolean) => (canEdit ? "Set GST rates" : "See products");

function ProfitCard({ pnl, ordersUntaxed, codWaiting, canEdit }: { pnl: Overview["pnl"]; ordersUntaxed: number; codWaiting: boolean; canEdit: boolean }) {
  const loss = pnl.netProfitPaise < 0;
  const { orders, costed } = pnl.coverage;
  return (
    <AnswerCard title={loss ? "Loss so far" : "Profit so far"} paise={pnl.netProfitPaise}>
      {costed < orders ? (
        <>
          <Warning>
            Costs missing for {formatNumber(orders - costed)} of {formatNumber(orders)} orders
          </Warning>
          <p>{loss ? "Your real loss is bigger." : "Your real profit is lower."}</p>
          <TextLink href={MISSING_COSTS_HREF}>{canEdit ? "Add costs" : "See products"}</TextLink>
        </>
      ) : null}
      {ordersUntaxed ? (
        <>
          <Warning>{untaxedNote(pnl.netProfitPaise, ordersUntaxed)}</Warning>
          <TextLink href={MISSING_RATES_HREF}>{ratesLinkText(canEdit)}</TextLink>
        </>
      ) : null}
      {costed < orders || ordersUntaxed ? null : codWaiting ? (
        <>
          <p>{codFeeNote(pnl.netProfitPaise)}</p>
          <TextLink href={COD}>{codLinkText(canEdit)}</TextLink>
        </>
      ) : (
        <p>{orders ? "Every order has a product cost" : "No sales in your books this month yet"}</p>
      )}
    </AnswerCard>
  );
}

function CodCard({ cod, canEdit }: { cod: Overview["cod"]; canEdit: boolean }) {
  return (
    <AnswerCard title="COD still with India Post" paise={cod.totalPaise}>
      {cod.parcels ? (
        <>
          <p>Not matched to a payment report yet</p>
          {cod.over30Paise > 0 ? <Warning>{formatPaise(cod.over30Paise)} is over 30 days old</Warning> : null}
          <TextLink href={COD}>{codLinkText(canEdit)}</TextLink>
        </>
      ) : (
        <p>No COD is waiting</p>
      )}
    </AnswerCard>
  );
}

function GstCard({ gst, gstin, canEdit }: { gst: Overview["gst"]; gstin: string | null | undefined; canEdit: boolean }) {
  const title = "Keep aside for GST";
  const hint = gstHint(gst, gstin);
  if (gst.registered === null || (gst.registered && gst.payablePaise === null && gstin === null)) {
    const ask = gst.registered === null ? "Tell us if you have a GSTIN" : hint;
    return <AnswerCard title={title}>{canEdit ? <TextLink href={SETTINGS}>{ask}</TextLink> : <p>{gst.registered === null ? hint : "The GSTIN is not added yet"}</p>}</AnswerCard>;
  }
  if (!gst.registered || gst.payablePaise === null) {
    return (
      <AnswerCard title={title}>
        <p>{hint}</p>
      </AnswerCard>
    );
  }
  // An order that lacks both is counted here only.
  const noState = gst.ordersLeftOut - gst.ordersMissingRate;
  return (
    <AnswerCard title={title} paise={gst.payablePaise}>
      {gst.ordersLeftOut ? <Warning>{hint}</Warning> : <p>{hint}</p>}
      {gst.ordersMissingRate ? (
        <>
          <p>{countOf(gst.ordersMissingRate, "order has", "orders have")} no GST rate.</p>
          <TextLink href={MISSING_RATES_HREF}>{ratesLinkText(canEdit)}</TextLink>
        </>
      ) : null}
      {noState > 0 ? <p>{countOf(noState, "order has", "orders have")} no delivery state we recognise.</p> : null}
    </AnswerCard>
  );
}

/** Did I make money, how much COD is still to come and how much GST to keep aside. `gstin` is undefined while loading. */
export function AnswerCards({ overview, gstin, canEdit }: { overview: Overview; gstin: string | null | undefined; canEdit: boolean }) {
  return (
    <div className="grid gap-3 md:grid-cols-3">
      <ProfitCard pnl={overview.pnl} ordersUntaxed={overview.gst.ordersUntaxed} codWaiting={overview.cod.parcels > 0} canEdit={canEdit} />
      <CodCard cod={overview.cod} canEdit={canEdit} />
      <GstCard gst={overview.gst} gstin={gstin} canEdit={canEdit} />
    </div>
  );
}
