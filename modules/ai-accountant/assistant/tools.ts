import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { defineTool, runTool, toolSpecs, type AgentToolDef } from "@/modules/agent-core/tools";
import { listCodReports } from "@/modules/ai-accountant/cod/ingest";
import { COD_NEEDS_REVIEW, codOutstanding } from "@/modules/ai-accountant/cod/outstanding";
import { listAllExpenses } from "@/modules/ai-accountant/expenses";
import { computeGstReturn } from "@/modules/ai-accountant/gst-service";
import { loadOverview } from "@/modules/ai-accountant/overview";
import { addDays, istDate } from "@/modules/ai-accountant/period";
import { orderContribution } from "@/modules/ai-accountant/profit";
import { balanceSheet, cashflow, profitAndLoss, trialBalance } from "@/modules/ai-accountant/reports/service";

/** Read-only tools the assistant may call. Every result is in integer paise with a completeness flag. */

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const range = z
  .object({ from: date, to: date })
  .refine((r) => r.from <= r.to, "from must be on or before to")
  .refine((r) => r.from >= addDays(r.to, -1100), "range is limited to three years");

export type AccountantToolContext = { supabase: SupabaseClient; organizationId: string };

const rangeParams = {
  type: "object",
  properties: {
    from: { type: "string", description: "Start date YYYY-MM-DD (IST, inclusive)" },
    to: { type: "string", description: "End date YYYY-MM-DD (IST, inclusive)" },
  },
  required: ["from", "to"],
  additionalProperties: false,
};

function tool<S extends z.ZodTypeAny>(def: AgentToolDef<S, AccountantToolContext>) {
  return defineTool<S, AccountantToolContext>(def);
}

export const ASSISTANT_TOOLS = {
  get_books_status: tool({
    description: "This month's profit and what it is made of, for how many orders product costs are known, COD outstanding by age, the GST estimate and what is still missing.",
    schema: z.object({}).strict(),
    parameters: { type: "object", properties: {}, additionalProperties: false },
    run: ({ supabase, organizationId: org }) => loadOverview(supabase, org),
  }),
  get_profit_and_loss: tool({
    description: "Profit and loss from the ledger for a date range, with a monthly series of its last 12 months when the range spans months.",
    schema: range,
    parameters: rangeParams,
    run: ({ supabase, organizationId: org }, args) => profitAndLoss(supabase, org, { ...args, label: `${args.from} to ${args.to}` }),
  }),
  get_cashflow: tool({
    description: "Indirect-method cash flow (operating, investing, financing) for a date range.",
    schema: range,
    parameters: rangeParams,
    run: ({ supabase, organizationId: org }, args) => cashflow(supabase, org, { ...args, label: `${args.from} to ${args.to}` }),
  }),
  get_balance_sheet: tool({
    description: "Balance sheet as at a date.",
    schema: z.object({ as_of: date }).strict(),
    parameters: { type: "object", properties: { as_of: { type: "string", description: "YYYY-MM-DD" } }, required: ["as_of"], additionalProperties: false },
    run: ({ supabase, organizationId: org }, args) => balanceSheet(supabase, org, args.as_of),
  }),
  get_trial_balance: tool({
    description: "Trial balance (debit/credit per account) for a date range.",
    schema: range,
    parameters: rangeParams,
    run: ({ supabase, organizationId: org }, args) => trialBalance(supabase, org, { ...args, label: `${args.from} to ${args.to}` }),
  }),
  get_gst_summary: tool({
    description: "GSTR-3B style summary for a month: outward tax, input tax credit, cash payable after set-off, and how many orders are left out of it. Draft figures only.",
    schema: z.object({ month: z.number().int().min(1).max(12), year: z.number().int().min(2017).max(2100) }).strict(),
    parameters: {
      type: "object",
      properties: { month: { type: "integer", minimum: 1, maximum: 12 }, year: { type: "integer" } },
      required: ["month", "year"],
      additionalProperties: false,
    },
    run: async ({ supabase, organizationId: org }, args) => {
      const { payload } = await computeGstReturn(supabase, org, { type: "GSTR3B", ...args });
      return payload.status === "INCOMPLETE" ? payload : { ...payload, ordersLeftOut: payload.incompleteCount };
    },
  }),
  get_cod_status: tool({
    description: "COD outstanding by days since booking, COD remittance reconciliation counts by status, how many rows need review and the latest 10 of them, and the latest 5 reports.",
    schema: z.object({}).strict(),
    parameters: { type: "object", properties: {}, additionalProperties: false },
    run: async ({ supabase, organizationId: org }) => {
      const [cod, outstanding] = await Promise.all([listCodReports(supabase, org, COD_NEEDS_REVIEW), codOutstanding(supabase, org, istDate())]);
      return {
        outstanding,
        summary: cod.summary,
        needsAttentionCount: COD_NEEDS_REVIEW.reduce((sum, status) => sum + (cod.summary[status] ?? 0), 0),
        needsAttention: (cod.reconciliations as Array<Record<string, unknown>>)
          .slice(0, 10)
          .map((row) => ({ status: row.status, reason: row.reason, expectedRupees: row.expected_cod, reportedRupees: row.reported_cod })),
        recentReports: cod.reports.slice(0, 5),
      };
    },
  }),
  list_top_expenses: tool({
    description: "Expenses for a date range grouped by category, the number of expenses, and the 10 largest.",
    schema: range,
    parameters: rangeParams,
    run: async ({ supabase, organizationId: org }, args) => {
      const data = await listAllExpenses(supabase, org, args);
      const top = [...data.expenses]
        .sort((a, b) => Number(b.amount_paise ?? 0) - Number(a.amount_paise ?? 0))
        .slice(0, 10)
        .map((e) => ({ date: e.incurred_on, category: e.category, vendor: e.vendor_name, amountPaise: e.amount_paise }));
      return { totalPaise: data.totalPaise, byCategory: data.byCategory, expenseCount: data.count, top };
    },
  }),
  get_order_profit: tool({
    description: "Contribution margin for one order by its order number: revenue without GST, minus product cost, postage, COD commission and COD that India Post did not pay. " +
      "`missing` names what is not known yet: missing_product_cost, or missing_gst_rate when the seller charges GST but the order has no GST rate and no tax from the store. " +
      "`returned` means the parcel came back: there is no sale, and the result is what was spent on it.",
    schema: z.object({ order_number: z.string().trim().min(1).max(40) }).strict(),
    parameters: { type: "object", properties: { order_number: { type: "string" } }, required: ["order_number"], additionalProperties: false },
    run: ({ supabase, organizationId: org }, args) => orderContribution(supabase, org, { orderNumber: args.order_number }),
  }),
} as const;

export type AssistantToolName = keyof typeof ASSISTANT_TOOLS;

export function openRouterToolSpecs() {
  return toolSpecs(ASSISTANT_TOOLS);
}

/** Validates arguments and runs a tool; errors become a JSON result the model can explain. */
export function runAssistantTool(supabase: SupabaseClient, organizationId: string, name: string, rawArgs: string) {
  return runTool<AccountantToolContext>(ASSISTANT_TOOLS, { supabase, organizationId }, name, rawArgs);
}
