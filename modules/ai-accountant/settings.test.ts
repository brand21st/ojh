import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDb, type Row } from "@/modules/ai-accountant/fake-db.testkit";
import { loadAccountingWorkspace, saveAccountingSettings } from "@/modules/ai-accountant/settings";

const ORG = "org-1";
const GSTIN = "32ABCDE1234F1Z5";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  // 25 December in India, still the 24th in UTC.
  vi.setSystemTime(new Date("2026-12-24T19:00:00Z"));
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function shop(settings?: Row, registrations: Row[] = [], fail?: (call: { table: string; kind: string }) => boolean) {
  const db = fakeDb({ accounting_settings: settings ? [{ organization_id: ORG, ...settings }] : [], gst_registrations: registrations }, { fail });
  return { ...db, save: (body: Row) => saveAccountingSettings(db.supabase, ORG, body), stored: () => db.tables.accounting_settings![0] };
}
const registered: Row = { organization_id: ORG, gstin: GSTIN, state_code: "32", effective_from: "2026-01-01" };

describe("the GST answer", () => {
  it("No can be saved, and other settings leave it open", async () => {
    const s = shop();
    await s.save({ taxInclusive: false });
    expect(s.stored()).not.toHaveProperty("gst_registered");
    expect((await loadAccountingWorkspace(s.supabase, ORG)).setup.gstReady).toBe(false);
    await s.save({ gstRegistered: false });
    expect(s.stored()).toMatchObject({ gst_registered: false, tax_inclusive: false });
    expect((await loadAccountingWorkspace(s.supabase, ORG)).setup.gstReady).toBe(true);
  });

  it.each([undefined, "", "32ABC"])("Yes with the GSTIN %j changes nothing at all", async (gstin) => {
    const s = shop({ gst_registered: false });
    await expect(s.save({ gstRegistered: true, gstin, taxInclusive: false, defaultRateBps: 1800 })).rejects.toThrow("GSTIN");
    expect(s.stored()).toEqual({ organization_id: ORG, gst_registered: false });
    expect(s.tables.gst_registrations).toEqual([]);
  });

  it("Yes is enough when the GSTIN is stored already", async () => {
    const s = shop({ gst_registered: null }, [registered]);
    await s.save({ gstRegistered: true });
    expect(s.stored()).toMatchObject({ gst_registered: true });
    expect(s.tables.gst_registrations).toHaveLength(1);
  });

  it("nothing is changed when the GSTIN cannot be stored", async () => {
    const s = shop({ gst_registered: false }, [], (call) => call.table === "gst_registrations" && call.kind === "upsert");
    await expect(s.save({ gstRegistered: true, gstin: GSTIN })).rejects.toThrow("Could not save your GSTIN");
    expect(s.stored()).toEqual({ organization_id: ORG, gst_registered: false });
  });
});

describe("charging GST from", () => {
  it("is always for a first Yes, whatever is sent", async () => {
    const s = shop({ gst_registered: null });
    await s.save({ gstRegistered: true, gstin: GSTIN, gstRegisteredFrom: "2026-12-01" });
    expect(s.stored()!.gst_registered_from ?? null).toBeNull();
  });

  it("is the given day after a saved No, or today in India, and stays", async () => {
    const given = shop({ gst_registered: false });
    await given.save({ gstRegistered: true, gstin: GSTIN, gstRegisteredFrom: "2026-10-01" });
    expect(given.stored()).toMatchObject({ gst_registered: true, gst_registered_from: "2026-10-01" });
    await given.save({ gstRegistered: true, gstin: GSTIN, gstRegisteredFrom: "2026-11-11", taxInclusive: false });
    expect(given.stored()).toMatchObject({ tax_inclusive: false, gst_registered_from: "2026-10-01" });

    const today = shop({ gst_registered: false });
    await today.save({ gstRegistered: true, gstin: GSTIN });
    expect(today.stored()).toMatchObject({ gst_registered_from: "2026-12-25" });
  });

  it("refuses a day that is not a date", async () => {
    const s = shop({ gst_registered: false });
    await expect(s.save({ gstRegistered: true, gstin: GSTIN, gstRegisteredFrom: "2026-13-45" })).rejects.toThrow();
    expect(s.stored()).toEqual({ organization_id: ORG, gst_registered: false });
  });
});
