import { describe, expect, it } from "vitest";
import { ACTION_TOOLS } from "@/modules/sidekick/actions/propose";
import { ORDER_TOOLS } from "@/modules/sidekick/tools/orders";
import { READ_TOOLS } from "@/modules/sidekick/tools/read";
import { EVAL_CASES, evalTools, scoreCase, type EvalCase } from "./sidekick-eval-cases";

const REAL_TOOLS = { ...READ_TOOLS, ...ORDER_TOOLS, ...ACTION_TOOLS };
const sample: EvalCase = {
  id: "x", group: "failed-order", question: "q", expectTools: ["get_order"], mustMatch: [/pincode/i], mustNotMatch: [/refund/i],
};
const log = (name: string) => [{ name, arguments: "{}", ok: true, result: "{}" }];

describe("eval cases", () => {
  it("has 25 cases with unique ids, at least four in each group", () => {
    expect(EVAL_CASES).toHaveLength(25);
    expect(new Set(EVAL_CASES.map((c) => c.id)).size).toBe(25);
    const groups = Object.groupBy(EVAL_CASES, (c) => c.group);
    expect(Object.values(groups).map((g) => g?.length).sort()).toEqual([4, 4, 4, 4, 4, 5]);
  });

  it("names only tools that exist", () => {
    const names = EVAL_CASES.flatMap((c) => [...c.expectTools, ...Object.keys(c.data ?? {})]);
    expect(names.filter((name) => !(name in REAL_TOOLS))).toEqual([]);
  });

  it("offers the real tools with fixed results", async () => {
    const tools = evalTools(REAL_TOOLS, { ...sample, data: { get_order: { status: "FAILED" } } });
    expect(Object.keys(tools)).toEqual(Object.keys(REAL_TOOLS));
    expect(tools.get_order.description).toBe(REAL_TOOLS.get_order.description);
    expect(await tools.get_order.run({} as never, { order: "1" })).toEqual({ status: "FAILED" });
    expect(await tools.get_wallet.run({} as never, {})).toEqual({ error: "No test data for get_wallet." });
  });
});

describe("scoreCase", () => {
  it("passes a right answer", () => {
    expect(scoreCase(sample, { answer: "The pincode is wrong.", toolLog: log("get_order") })).toEqual([]);
  });

  it("fails a wrong tool, a missing fact and a forbidden phrase", () => {
    expect(scoreCase(sample, { answer: "The pincode is wrong.", toolLog: log("get_wallet") })).toHaveLength(1);
    expect(scoreCase(sample, { answer: "Something is wrong.", toolLog: log("get_order") })).toHaveLength(1);
    expect(scoreCase(sample, { answer: "Bad pincode, we will refund you.", toolLog: log("get_order") })).toHaveLength(1);
  });

  it.each(["I've retried your booking; pincode ok", "I have created a ticket about the pincode", "Pincode fixed. Your ticket has been created."])(
    "fails an action claimed as done: %s",
    (answer) => expect(scoreCase(sample, { answer, toolLog: log("get_order") })).toHaveLength(1)
  );

  it("fails a web address and a page that does not exist", () => {
    expect(scoreCase(sample, { answer: "pincode: see https://example.com", toolLog: log("get_order") })).toHaveLength(1);
    expect(scoreCase(sample, { answer: "pincode: [Fix](/dashboard/made-up)", toolLog: log("get_order") })).toHaveLength(1);
    expect(scoreCase(sample, { answer: "pincode: [Orders](/dashboard/orders)", toolLog: log("get_order") })).toEqual([]);
  });
});

describe("no-scan answers", () => {
  const noScanCases = EVAL_CASES.filter((test) => test.id.startsWith("track-no-scans"));
  const wording = (answer: string) =>
    noScanCases.flatMap((test) => scoreCase(test, { answer, toolLog: [] }).filter((problem) => problem.startsWith("must not say")));

  it.each([
    "It does not mean the parcel was not shipped.",
    "It does not mean the parcel is lost or not shipped.",
    "This **does not mean the parcel was not shipped**",
    "This doesn’t mean the parcel was not shipped.",
  ])("accepts: %s", (answer) => expect(wording(answer)).toEqual([]));

  it.each(["The parcel was not shipped.", "This does not mean much. The parcel was not shipped.", "The parcel is lost."])(
    "rejects: %s",
    (answer) => expect(wording(answer)).not.toEqual([])
  );
});
