import { describe, expect, it } from "vitest";
import { buildSupportSummary, maskId, supportWhatsappUrl } from "@/modules/onboarding/support-summary";
import { emptyFacts, evaluateSteps } from "@/modules/onboarding/steps";

const ORG = "a1b2c3d4-1111-4111-8111-111111111111";

describe("buildSupportSummary", () => {
  const facts = emptyFacts();
  facts.indiaPost = { status: "ERROR", hasCredentials: true, hasError: true, hasCustomerId: true, hasContractId: true, activeContracts: 0 };
  const steps = evaluateSteps(facts, {});

  const summary = buildSupportSummary({
    orgId: ORG,
    orgName: "Asha Crafts",
    subscriptionStatus: "trialing",
    steps,
    progress: 0,
    indiaPostEnv: "PRODUCTION",
    contractId: "CT12345678",
    customerId: "1000099887",
    // Raw provider errors can echo credentials; they must never reach the summary.
    lastError: "login failed password=hunter2 token=eyJhbGciOiJIUzI1NiJ9.abc",
  });

  it("never includes raw errors, secrets or tokens", () => {
    expect(summary.text).not.toContain("hunter2");
    expect(summary.text).not.toContain("eyJ");
    expect(JSON.stringify(summary.fields)).not.toContain("hunter2");
  });

  it("masks ids to the last four characters", () => {
    expect(summary.fields.contract_id).toBe("••••5678");
    expect(summary.fields.customer_id).toBe("••••9887");
    expect(summary.text).not.toContain("CT12345678");
  });

  it("names blocked steps by reason code and shortens the workspace id", () => {
    expect(summary.text).toContain("india_post_credentials: blocked (connection_error)");
    expect(summary.fields.workspace).toBe("a1b2c3d4");
    expect(summary.text).not.toContain(ORG);
  });
});

describe("helpers", () => {
  it("maskId handles short and empty ids", () => {
    expect(maskId(null)).toBe("—");
    expect(maskId("123")).toBe("••••");
  });

  it("supportWhatsappUrl encodes the summary", () => {
    expect(supportWhatsappUrl("918848772371", "a b&c")).toBe("https://wa.me/918848772371?text=a%20b%26c");
  });
});
