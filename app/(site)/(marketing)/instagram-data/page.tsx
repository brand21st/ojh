import type { Metadata } from "next";
import { Container } from "@/components/ui/container";
import { logError } from "@/lib/logger";
import { marketingMetadata } from "@/lib/seo/metadata";
import { siteConfig } from "@/lib/site-config";
import { createAdminClient, hasAdminClient } from "@/lib/supabase/admin";
import { deletionState, type DeletionState } from "@/modules/instagram/privacy";

export const metadata: Metadata = {
  ...marketingMetadata({
    title: "Delete Instagram data",
    description: "How to have Instagram data deleted from PostBus, and what is deleted.",
    path: "/instagram-data",
  }),
  robots: { index: false },
};

const STATUS: Record<DeletionState | "unavailable", string> = {
  done: "The Instagram data for this request has been deleted.",
  running: "Automatic replies are off and the data is being deleted. This is usually finished within a few hours.",
  kept:
    "Not everything was deleted for this request. This happens when the account is connected to PostBus again after the request was made. To have the rest deleted, ask again in your Instagram settings or email us this code.",
  not_found:
    "We found no connected account for this request. It may already have been deleted, or an earlier request is still deleting it. If you are unsure, email us this code.",
  unknown_code: "We do not know this code. Check that you copied all of it.",
  unavailable: "We cannot show the status right now. Please try again later.",
};

async function readStatus(code: string): Promise<keyof typeof STATUS> {
  if (!hasAdminClient()) return "unavailable";
  try {
    return await deletionState(createAdminClient(), code);
  } catch (error) {
    logError("instagram.deletion_status_failed", { message: error instanceof Error ? error.message : "unknown" });
    return "unavailable";
  }
}

export default async function InstagramDataPage({ searchParams }: { searchParams: Promise<{ code?: string | string[] }> }) {
  const { code } = await searchParams;
  const status = typeof code === "string" && code ? await readStatus(code) : null;
  const email = <a href={`mailto:${siteConfig.contactEmail}`}>{siteConfig.contactEmail}</a>;
  return (
    <section className="bg-white py-16 sm:py-20">
      <Container className="max-w-3xl">
        <h1 className="text-4xl font-semibold tracking-tight text-ink sm:text-5xl">Delete Instagram data</h1>
        <div className="prose-legal mt-10 space-y-8 text-[15px] leading-relaxed text-foreground">
          {status && (
            <section>
              <h2>Your request</h2>
              <p>{STATUS[status]}</p>
              {status !== "unknown_code" && <p>Code: {code}</p>}
            </section>
          )}
          <section>
            <h2>If you connected a shop&apos;s account</h2>
            <p>
              Remove PostBus in your Instagram settings, under apps and websites, and ask there for your data to be deleted. You can
              also email {email} from the address you use for PostBus.
            </p>
          </section>
          <section>
            <h2>If you wrote to a shop or commented on its post</h2>
            <p>Email {email} with your Instagram username and the shop&apos;s name.</p>
          </section>
          <section>
            <h2>What is deleted when a shop asks</h2>
            <p>
              The access to Instagram, the account&apos;s details and settings, all its chats and messages, received comments, its campaigns
              with the record of who got a message, the details and numbers of its posts, and its automatic reply rules. If the workspace has
              connected another Instagram account since, the rules stay for that account.
            </p>
          </section>
          <section>
            <h2>What is deleted when a customer asks</h2>
            <p>
              Your chat with that shop, your messages, the comments we received from you, and your Instagram account number and the
              comment&apos;s number in the shop&apos;s campaign records. Your comment on Instagram itself stays until you or the shop
              delete it there.
            </p>
          </section>
          <section>
            <h2>What is kept</h2>
            <p>
              Orders placed in the shop, the number of automatic replies for billing, and the product links we sent, with any taps on
              them and the order that followed. The links hold no messages or Instagram names, and no longer show which chat they were
              sent in.
            </p>
            <p>
              When a customer asks, the shop&apos;s campaign record also stays: the post, the time, the result and a random number. If you
              ordered through a product link, the link and the campaign record still lead to that order. The numbers that Instagram gave
              your messages and comments stay for up to 7 days, so that we do not answer one again if Instagram repeats it.
            </p>
          </section>
        </div>
      </Container>
    </section>
  );
}
