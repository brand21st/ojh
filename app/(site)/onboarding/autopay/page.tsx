import { redirect } from "next/navigation";
import { connection } from "next/server";
import { AutopayOffer } from "./autopay-offer";
import { autopayEnabled } from "@/modules/billing/autopay-state";

export default async function OnboardingAutopayPage() {
  await connection();
  if (!autopayEnabled()) redirect("/dashboard");
  return <AutopayOffer />;
}
