"use client";

import Link from "next/link";
import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { Landmark, Percent } from "lucide-react";
import { MISSING_RATES_HREF } from "@/components/ai-accountant/features";
import { Tile } from "@/components/ai-accountant/look";
import { PastRates } from "@/components/ai-accountant/past-rates";
import { useReadOnly } from "@/components/ai-accountant/shell";
import { ExportButtons, HelpHint, Money, NativeSelect, Notes, TableShell, istToday, td, th } from "@/components/ai-accountant/shared";
import { StatusBadge } from "@/components/dashboard/status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/hooks/use-api";
import { cn } from "@/lib/utils";

type Totals = { taxablePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number };
type Draft = {
  status: string;
  reason?: string;
  type: "GSTR1" | "GSTR3B";
  period: { from: string; to: string; label: string };
  missing?: Record<string, number>;
  disclaimer?: string;
  totals?: Totals;
  invoiceCount?: number;
  b2cs?: Array<Totals & { placeOfSupply: string; rateBps: number }>;
  b2b?: Array<{ orderNumber: string; customerGstin: string; valuePaise: number }>;
  hsn?: Array<Totals & { hsn: string; rateBps: number }>;
  outwardTaxable?: Totals;
  itcAvailable?: Omit<Totals, "taxablePaise">;
  cashPayable?: Omit<Totals, "taxablePaise">;
  totalCashPaise?: number;
};

function TaxRow({ label, t }: { label: string; t?: Partial<Totals> }) {
  return (
    <tr>
      <td className={td}>{label}</td>
      <td className={cn(td, "text-right")}>{t?.taxablePaise !== undefined ? <Money paise={t.taxablePaise} /> : "—"}</td>
      <td className={cn(td, "text-right")}>
        <Money paise={t?.igstPaise ?? 0} />
      </td>
      <td className={cn(td, "text-right")}>
        <Money paise={t?.cgstPaise ?? 0} />
      </td>
      <td className={cn(td, "text-right")}>
        <Money paise={t?.sgstPaise ?? 0} />
      </td>
    </tr>
  );
}

const MISSING_LABELS: Record<string, string> = {
  tax_rate: "orders have products without a GST rate (set it in Products & costs, or a default rate in Settings)",
  place_of_supply: "orders have no recognisable delivery state",
};

export default function GstPage() {
  const readOnly = useReadOnly();
  const [y, m] = istToday().split("-").map(Number) as [number, number];
  const prev = m === 1 ? { year: y - 1, month: 12 } : { year: y, month: m - 1 };
  const [month, setMonth] = useState(prev.month);
  const [year, setYear] = useState(prev.year);
  const [type, setType] = useState<"GSTR1" | "GSTR3B">("GSTR3B");
  const [draft, setDraft] = useState<Draft | null>(null);
  const generate = useMutation({
    mutationFn: () => api<Draft>("/api/v1/ai-accountant/gst/drafts", { method: "POST", body: JSON.stringify({ type, month, year }) }),
    onSuccess: (data) => setDraft(data),
    onError: (error: Error) => toast.error(error.message),
  });
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const period = { from: `${year}-${String(month).padStart(2, "0")}-01`, to: `${year}-${String(month).padStart(2, "0")}-${last}` };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Tile icon={Landmark} />
            GST return drafts
            <HelpHint label="GST returns">GSTR-1 lists your sales invoices; GSTR-3B summarises tax collected, input credit and tax payable. These are drafts for you or your CA to file on the GST portal.</HelpHint>
          </CardTitle>
          <CardDescription>Prepared from booked shipments, RTOs, purchases and expenses. PostBus never files on the GST portal.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <NativeSelect aria-label="Return" value={type} onChange={(e) => setType(e.target.value as "GSTR1" | "GSTR3B")}>
              <option value="GSTR3B">GSTR-3B summary</option>
              <option value="GSTR1">GSTR-1 outward supplies</option>
            </NativeSelect>
            <NativeSelect aria-label="Month" value={month} onChange={(e) => setMonth(Number(e.target.value))}>
              {Array.from({ length: 12 }, (_, i) => (
                <option key={i + 1} value={i + 1}>
                  {new Date(Date.UTC(2000, i, 1)).toLocaleString("en-IN", { month: "long", timeZone: "UTC" })}
                </option>
              ))}
            </NativeSelect>
            <Input aria-label="Year" type="number" className="h-10 w-24" value={year} min={2017} max={2100} onChange={(e) => setYear(Number(e.target.value))} />
            <Button size="sm" disabled={readOnly || generate.isPending} onClick={() => generate.mutate()}>
              {generate.isPending ? "Preparing…" : "Prepare draft"}
            </Button>
            <ExportButtons kind={type} period={period} />
          </div>
          {draft?.status === "INCOMPLETE" ? (
            <Notes notes={["Add your GSTIN in AI Accountant settings to prepare GST drafts."]} />
          ) : draft ? (
            <div className="acct-rise space-y-3">
              <div className="flex items-center gap-2 text-sm">
                <StatusBadge value={draft.status} />
                <span className="text-muted">
                  {draft.period.label}
                  {draft.invoiceCount !== undefined ? ` · ${draft.invoiceCount} invoices` : ""}
                </span>
              </div>
              <Notes notes={Object.entries(draft.missing ?? {}).map(([key, count]) => `${count} ${MISSING_LABELS[key] ?? key}.`)} />
              {draft.missing?.tax_rate ? (
                <Link href={MISSING_RATES_HREF} className="text-sm font-medium text-brand hover:underline">
                  Set GST rates
                </Link>
              ) : null}
              <TableShell>
                <thead>
                  <tr>
                    <th className={th}>{draft.type === "GSTR3B" ? "Section" : "Group"}</th>
                    <th className={cn(th, "text-right")}>Taxable</th>
                    <th className={cn(th, "text-right")}>IGST</th>
                    <th className={cn(th, "text-right")}>CGST</th>
                    <th className={cn(th, "text-right")}>SGST</th>
                  </tr>
                </thead>
                <tbody>
                  {draft.type === "GSTR3B" ? (
                    <>
                      <TaxRow label="3.1(a) Outward taxable supplies" t={draft.outwardTaxable} />
                      <TaxRow label="4(A)(5) Input tax credit" t={draft.itcAvailable} />
                      <TaxRow label="Payable in cash after set-off" t={draft.cashPayable} />
                    </>
                  ) : (
                    <>
                      {(draft.b2cs ?? []).map((row) => (
                        <TaxRow key={`${row.placeOfSupply}-${row.rateBps}`} label={`B2CS · state ${row.placeOfSupply} · ${row.rateBps / 100}%`} t={row} />
                      ))}
                      {(draft.hsn ?? []).map((row) => (
                        <TaxRow key={`h-${row.hsn}-${row.rateBps}`} label={`HSN ${row.hsn} · ${row.rateBps / 100}%`} t={row} />
                      ))}
                      <TaxRow label="Net outward (after credit notes)" t={draft.totals} />
                    </>
                  )}
                </tbody>
              </TableShell>
              {draft.type === "GSTR1" && draft.b2b?.length ? <p className="text-xs text-muted">{draft.b2b.length} B2B invoices to registered buyers are in the export.</p> : null}
              {draft.type === "GSTR3B" ? (
                <p className="acct-tint rounded-xl border px-4 py-3 text-sm font-medium text-ink">
                  Estimated cash payable: <Money paise={draft.totalCashPaise ?? 0} />
                </p>
              ) : null}
              <p className="text-xs text-muted">{draft.disclaimer}</p>
            </div>
          ) : null}
        </CardContent>
      </Card>

      <Card id="rates" className="scroll-mt-32">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Tile icon={Percent} />
            GST rates and HSN
          </CardTitle>
          <CardDescription>
            Set them for each product in{" "}
            <Link href={MISSING_RATES_HREF} className="font-medium text-brand hover:underline">
              Products &amp; costs
            </Link>
            . Products without a rate use the default from{" "}
            <Link href="/dashboard/ai-accountant/settings#tax" className="font-medium text-brand hover:underline">
              Settings
            </Link>
            .
          </CardDescription>
        </CardHeader>
        <PastRates />
      </Card>
    </div>
  );
}
