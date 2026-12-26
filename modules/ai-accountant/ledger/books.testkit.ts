/** Books in memory, with what the database does when it posts an entry. */
import { DEFAULT_CHART } from "@/modules/ai-accountant/chart";
import { fakeDb, type Row } from "@/modules/ai-accountant/fake-db.testkit";
import { reverseEntry, syncLedger } from "@/modules/ai-accountant/ledger/post";

export const ORG = "org-1";
export const DECEMBER = { from: "2026-12-01", to: "2026-12-31" };
export const NOON = "T06:30:00Z";

type Tables = Record<string, Row[]>;
type RpcEntry = { entry: Row; lines: Row[] };

let entryId = 0;

/** What accounting_post_entry does: one entry per source, and it must balance. */
function postOne(tables: Tables, org: unknown, { entry, lines }: RpcEntry) {
  const entries = (tables.journal_entries ??= []);
  const same = entries.find(
    (row) => row.organization_id === org && ["source_type", "source_id", "source_event"].every((column) => row[column] === entry[column])
  );
  if (same) return same.id as string;
  const sum = (column: string) => lines.reduce((total, line) => total + Number(line[column] ?? 0), 0);
  if (lines.length < 2 || sum("debit_paise") !== sum("credit_paise")) throw new Error("23514: journal entry is unbalanced");
  const id = `e${String((entryId += 1)).padStart(7, "0")}`;
  const rows = lines.map((line, index): Row => {
    const account = DEFAULT_CHART.find((known) => known.key === line.account_key || known.code === line.account_code);
    if (!account) throw new Error("23503: unknown ledger account");
    return { ...line, id: `${id}-${index}`, organization_id: org, entry_id: id, ledger_accounts: { system_key: account.key, code: account.code } };
  });
  entries.push({ reversal_of: null, ...entry, id, organization_id: org });
  (tables.journal_lines ??= []).push(...rows);
  return id;
}

type Refuse = (entry: Row) => boolean;

export function books(tables: Tables = {}) {
  const control = { refuse: (() => false) as Refuse, failRead: "", readsBeforeFail: 0, failBatch: false };
  const db = fakeDb(tables, {
    fail: ({ table, kind }) => kind === "read" && table === control.failRead && (control.readsBeforeFail -= 1) < 0,
    rpc: {
      accounting_post_entries: (args, all) => {
        if (control.failBatch) return { data: null, error: { message: "statement timeout" } };
        const data = (args.p_entries as RpcEntry[]).map((item, idx) => {
          try {
            if (control.refuse(item.entry)) throw new Error("23514: refused");
            return { idx, entry_id: postOne(all, args.p_org, item), error: null };
          } catch (error) {
            return { idx, entry_id: null, error: (error as Error).message };
          }
        });
        return { data, error: null };
      },
      accounting_post_entry: (args, all) => ({ data: postOne(all, args.p_org, { entry: args.p_entry as Row, lines: args.p_lines as Row[] }), error: null }),
    },
  });
  /** Adds an order with one item, and its parcels. */
  const order = (id: string, parcels: Row[], extra: Row = {}) => {
    (tables.orders ??= []).push({ id, organization_id: ORG, order_number: `#${id}`, total_amount: "1180.00", shipping_amount: "0", tax_amount: "0", shipping_address_id: null, ...extra });
    (tables.order_line_items ??= []).push({ id: `l-${id}`, organization_id: extra.organization_id ?? ORG, order_id: id, title: "Tee", variant: null, sku: "TEE", shopify_variant_id: null, quantity: 2 });
    parcels.forEach((parcel, index) =>
      (tables.shipments ??= []).push({
        id: `${id}-p${index}`, organization_id: extra.organization_id ?? ORG, order_id: id, barcode: null, tracking_number: null, tariff_amount: "50.00",
        cod_amount: "0", payment_mode: "PREPAID", status: "BOOKED", rto_initiated_at: null, updated_at: parcel.booked_at, shipping_address_id: null, ...parcel,
      })
    );
  };
  const parcel = (id: string) => tables.shipments!.find((row) => row.id === id)!;
  const setCosts = (...costs: Array<[from: string, paise: number]>) => {
    tables.accounting_item_costs = costs.map(([from, paise]) => ({ organization_id: ORG, item_key: "s:tee", effective_from: from, unit_cost_paise: paise }));
  };
  const find = (id: string, event: string) => (tables.journal_entries ?? []).find((row) => row.source_id === id && row.source_event === event);
  /** [event, date, amount] of everything posted for an order, in posting order. */
  const posted = (id: string) =>
    (tables.journal_entries ?? []).filter((row) => row.source_id === id).map((row) => [row.source_event, row.entry_date, lineTotal(row.id)]);
  const lineTotal = (entry: unknown) =>
    tables.journal_lines!.filter((line) => line.entry_id === entry).reduce((sum, line) => sum + Number(line.debit_paise), 0);
  const lines = (id: string, event: string) =>
    tables.journal_lines!
      .filter((line) => line.entry_id === find(id, event)!.id)
      .map((line) => [(line.ledger_accounts as Row).system_key, line.debit_paise, line.credit_paise, line.gst_component]);
  /** Net debit of an account over everything posted. */
  const balance = (key: string) =>
    (tables.journal_lines ?? [])
      .filter((line) => (line.ledger_accounts as Row).system_key === key)
      .reduce((sum, line) => sum + Number(line.debit_paise) - Number(line.credit_paise), 0);
  const reverse = (id: string, event: string) => reverseEntry(db.supabase, ORG, find(id, event)!.id as string, "user-1");
  const sync = (period = DECEMBER, options?: { retax?: boolean }) => syncLedger(db.supabase, ORG, period, options);
  return { ...db, tables, control, order, parcel, setCosts, find, posted, lines, balance, reverse, sync };
}

export const returned = (on: string): Row => ({ status: "RTO", rto_initiated_at: on + NOON });
export const booked = (on: string, extra: Row = {}): Row => ({ booked_at: on + NOON, ...extra });
