import type { DeliverySettings } from "../delivery";
import type { LayoutSection } from "../layout/schema";
import { formatStorePrice } from "../pricing";

/** Live store details behind contact sections and automatic answers. Client-safe: no server imports. */

/** How many of the products shoppers can see allow a payment method. */
export type Coverage = "all" | "some" | "none";

export type StoreFacts = {
  /** `whatsapp` is the 10-digit national number. */
  contact: { whatsapp: string | null; phone: string | null; email: string | null; addressLines: string[] };
  delivery: DeliverySettings;
  cod: Coverage;
  prepaid: Coverage;
  /** At least one visible COD product needs part of the amount in advance. */
  codAdvance: boolean;
  /** A live gateway is connected. Without one, shoppers prepay the seller directly. */
  onlinePayment: boolean;
  returnsPolicy: boolean;
};

/** `store` paths sit under the store's own address; `site` paths are used as they are, like tracking in the footer. */
export type AnswerLink = { label: string; href: string; scope: "store" | "site" };

export type AutomaticAnswer = {
  id: "delivery" | "payment" | "tracking" | "returns";
  question: string;
  answer: string;
  link?: AnswerLink;
};

function deliveryAnswer({ delivery, cod }: StoreFacts): string {
  const parts = [delivery.charge > 0 ? `Delivery is ${formatStorePrice(delivery.charge)}.` : "Delivery is free."];
  if (delivery.charge > 0 && delivery.freeAbove !== null) parts.push(`It is free on orders of ${formatStorePrice(delivery.freeAbove)} or more.`);
  if (cod !== "none" && delivery.codFee > 0) parts.push(`Cash on delivery adds ${formatStorePrice(delivery.codFee)}.`);
  return parts.join(" ");
}

function paymentAnswer({ cod, prepaid, codAdvance, onlinePayment }: StoreFacts): string {
  const sentence = (text: string, coverage: Coverage) => `${text}${coverage === "some" ? " on selected products" : ""}.`;
  const parts: string[] = [];
  if (cod !== "none") parts.push(sentence("Cash on delivery is available", cod));
  if (prepaid !== "none") {
    parts.push(sentence(onlinePayment ? "You can pay online by UPI, card, net banking or wallet" : "You can prepay the seller directly", prepaid));
  }
  if (cod !== "none" && codAdvance) parts.push("Some cash on delivery orders need part of the amount in advance.");
  return parts.join(" ");
}

export function automaticAnswers(settings: LayoutSection<"faq">["settings"], facts: StoreFacts): AutomaticAnswer[] {
  const answers: AutomaticAnswer[] = [];
  if (settings.autoDelivery) answers.push({ id: "delivery", question: "How much is delivery?", answer: deliveryAnswer(facts) });
  const payment = settings.autoPayment ? paymentAnswer(facts) : "";
  if (payment) answers.push({ id: "payment", question: "How can I pay?", answer: payment });
  if (settings.autoTracking) {
    answers.push({
      id: "tracking",
      question: "How do I track my order?",
      answer: "Open order tracking and enter your tracking number.",
      link: { label: "Order tracking", href: "/track", scope: "site" },
    });
  }
  if (settings.autoReturns && facts.returnsPolicy) {
    answers.push({
      id: "returns",
      question: "Can I return an item?",
      answer: "Please read our returns policy.",
      link: { label: "Returns policy", href: "/returns", scope: "store" },
    });
  }
  return answers;
}

/** What an FAQ section shows: written questions that have an answer, then the automatic ones. Search engines get the same list. */
export function faqEntries(settings: LayoutSection<"faq">["settings"], facts: StoreFacts | null): Array<Pick<AutomaticAnswer, "question" | "answer" | "link">> {
  const written = settings.items.filter((item) => item.question.trim() && item.answer.trim());
  return [...written, ...(facts ? automaticAnswers(settings, facts) : [])];
}

const isContact = (section: LayoutSection): section is LayoutSection<"contact_details"> => section.type === "contact_details";

/** Whether anything visible here shows store facts. Without it there is no need to load them. */
export function sectionsNeedFacts(sections: LayoutSection[]): boolean {
  return sections.some((section) => section.visible && (isContact(section) || section.type === "faq"));
}

/** The facts these sections show, or null when none do. Hidden contact values are blanked so they never reach the browser. */
export function factsForSections(sections: LayoutSection[], facts: StoreFacts): StoreFacts | null {
  if (!sectionsNeedFacts(sections)) return null;
  const contacts = sections.filter((section) => section.visible).filter(isContact).map((section) => section.settings);
  const { whatsapp, phone, email, addressLines } = facts.contact;
  return {
    ...facts,
    contact: {
      whatsapp: contacts.some((settings) => settings.showWhatsapp) ? whatsapp : null,
      phone: contacts.some((settings) => settings.showPhone) ? phone : null,
      email: contacts.some((settings) => settings.showEmail) ? email : null,
      addressLines: contacts.some((settings) => settings.showAddress) ? addressLines : [],
    },
  };
}
