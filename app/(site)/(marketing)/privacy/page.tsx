import type { Metadata } from "next";
import { Container } from "@/components/ui/container";
import { marketingMetadata } from "@/lib/seo/metadata";
import { siteConfig } from "@/lib/site-config";

export const metadata: Metadata = marketingMetadata({
  title: "Privacy Policy",
  description: "Privacy Policy for PostBus — how we handle information on postbus.in.",
  path: "/privacy",
});

export default function PrivacyPage() {
  return (
    <section className="bg-white py-16 sm:py-20">
      <Container className="max-w-3xl">
        <p className="text-xs font-semibold uppercase tracking-[0.16em] text-brand">
          Legal
        </p>
        <h1 className="mt-3 text-4xl font-semibold tracking-tight text-ink sm:text-5xl">
          Privacy Policy
        </h1>
        <p className="mt-4 text-sm text-muted">Last updated: 26 December 2026</p>

        <div className="prose-legal mt-10 space-y-8 text-[15px] leading-relaxed text-foreground">
          <section>
            <h2>1. Who we are</h2>
            <p>
              PostBus (&quot;PostBus&quot;, &quot;we&quot;, &quot;us&quot;) operates the marketing
              website at {siteConfig.url}. This Privacy Policy explains how we handle
              information collected through this website.
            </p>
          </section>

          <section>
            <h2>2. Information we collect</h2>
            <p>When you contact us through this website, you may provide:</p>
            <ul>
              <li>Name</li>
              <li>Email address</li>
              <li>Shopify store URL</li>
              <li>Message content and inquiry intent</li>
            </ul>
            <p>
              We may also receive standard technical information from your browser such as
              IP address, device type, and pages visited through hosting or analytics
              tools if they are enabled. PostBus uses Google Analytics to measure website
              traffic and usage. When enabled, Microsoft Clarity helps us understand
              aggregate website interactions and improve the user experience.
            </p>
          </section>

          <section>
            <h2>3. How we use information</h2>
            <p>We use information you submit to:</p>
            <ul>
              <li>Respond to demos, onboarding, and general inquiries</li>
              <li>Understand product interest and improve our website</li>
              <li>Communicate about PostBus services when you request contact</li>
            </ul>
          </section>

          <section>
            <h2>4. Sharing</h2>
            <p>
              We do not sell personal information. We may share information with service
              providers who help us operate email, hosting, or website infrastructure,
              only as needed to provide those services.
            </p>
            <p>
              If you connect PostBus to an AI app such as ChatGPT or Claude, PostBus sends that
              app the order, parcel and tracking details needed to answer your questions. This can
              include a customer&apos;s name, city, state and PIN code. PostBus does not send
              customer phone numbers, email addresses or street addresses. The AI app handles what
              it receives under its own privacy policy. You can disconnect at any time at
              postbus.in/dashboard/integrations/ai.
            </p>
          </section>

          <section>
            <h2>5. Instagram</h2>
            <p>
              A shop can connect its Instagram professional account to PostBus so that messages from
              its customers, and comments on its posts, are answered automatically. This part is for
              shops and for people who write to them or comment on their posts.
            </p>
            <ul>
              <li>
                <strong>What we read.</strong> The shop&apos;s Instagram username and account number,
                messages sent to and from the shop, comments on its posts, and replies and mentions in
                stories. We also read the Instagram username and name of people who message the shop,
                and the username of people who comment. For photos and voice notes we keep only the
                fact that one was sent. When someone mentions the shop in their story, we keep the
                link to that story, never a copy of it.
              </li>
              <li>
                <strong>The shop&apos;s posts.</strong> We save the link, the picture&apos;s address,
                the caption and the date of the shop&apos;s posts and reels. If the shop allows it, we
                also save Instagram&apos;s own numbers for the posts in its campaigns, one set for each
                day: views, reach, likes, comments, saves and shares. These are totals and name nobody.
              </li>
              <li>
                <strong>Comments and campaigns.</strong> A shop can choose to send a message with its
                products to people who comment on its posts, and to reply under the comment. We check
                whether each comment fits a campaign. If it does, we keep a campaign record: the post,
                the comment&apos;s number at Instagram, the person&apos;s Instagram account number, the
                time, and whether a message was sent and answered. The message itself is
                saved as a chat, with the person&apos;s username.
              </li>
              <li>
                <strong>Product links.</strong> We keep a record of each product link that we send: the
                product, the time, and the chat or the campaign record it belongs to. When someone taps
                it, we record the tap, and their browser stores the link&apos;s code. We use the code for
                7 days: if they order from the shop in that time, the browser sends it with the order,
                and we record which order followed. This shows the shop what its chats and campaigns sold.
              </li>
              <li>
                <strong>What we use it for.</strong> To answer customers, show them the shop&apos;s
                products, and let the shop see its chats and the results of its posts and campaigns.
              </li>
              <li>
                <strong>AI.</strong> To write an answer, we send the latest messages of that chat to an
                outside AI provider, together with details of the shop and its products. For 7 days
                after a campaign&apos;s message in a chat, we also send the caption of that post. When a
                shop lets the AI choose the products for a post, we send the caption and a list of the
                shop&apos;s products. Before we send messages or captions, we remove phone numbers, email
                addresses, long numbers and postal addresses that we recognise. This can miss some, and
                other things a person writes, such as a name, are not removed. Comments are not sent to
                the AI.
              </li>
              <li>
                <strong>How long we keep it.</strong> A chat is deleted after 180 days without a new
                message. Comments and the other notices we receive from Instagram are deleted after
                7 days, or up to 8 days for a comment that still waits for an answer. When a shop
                disconnects, we delete its access to Instagram at once, and its chats after the same
                180 days. The shop&apos;s Instagram username, its account numbers, its settings for the
                answers (shop details, tone, chosen coupons and reply rules), its campaigns, and the
                details and numbers of its posts stay until it asks us to delete them or its PostBus
                workspace is deleted, so that it can connect again.
              </li>
              <li>
                <strong>Campaign records.</strong> After 180 days we remove the person&apos;s Instagram
                account number and the comment&apos;s number. The post, the time, the result and a random
                number, which we use to count people, stay for the shop&apos;s results. The record also
                shows the chat, for as long as that chat exists. A separate note with the account number,
                which stops a second message for the same post, or for another mention in a story,
                within 24 hours, is deleted after 2 days.
              </li>
              <li>
                <strong>What stays after a deletion.</strong> Orders, the number of automatic replies,
                and the product links we sent, with any taps on them and the order that followed. When a
                customer asks, the campaign record also stays, without their account number and the
                comment&apos;s number: the post, the time, the result and a random number. If they
                ordered through a product link, the link and the campaign record still lead to that
                order. When a shop asks, its campaign records are deleted too.
              </li>
              <li>
                <strong>How to have it deleted.</strong> A shop can remove PostBus in its Instagram
                settings and ask there for its data to be deleted. Anyone, including a shop&apos;s
                customer, can email{" "}
                <a href={`mailto:${siteConfig.contactEmail}`}>{siteConfig.contactEmail}</a>.{" "}
                <a href="/instagram-data">What is deleted and what is kept</a>.
              </li>
            </ul>
          </section>

          <section>
            <h2>6. Data retention</h2>
            <p>
              Contact inquiries are retained as long as needed to respond and maintain a
              reasonable business record, unless a longer period is required by law.
            </p>
          </section>

          <section>
            <h2>7. Security</h2>
            <p>
              We take reasonable technical and organizational measures to protect
              information. No method of transmission or storage is completely secure.
            </p>
          </section>

          <section>
            <h2>8. Your choices</h2>
            <p>
              You may request access, correction, or deletion of contact information you
              have shared with us by emailing{" "}
              <a href={`mailto:${siteConfig.contactEmail}`}>{siteConfig.contactEmail}</a>.
            </p>
          </section>

          <section>
            <h2>9. Children</h2>
            <p>
              PostBus is a business product. This website is not directed at children
              under 18.
            </p>
          </section>

          <section>
            <h2>10. Changes</h2>
            <p>
              We may update this Privacy Policy from time to time. The &quot;Last
              updated&quot; date above will change when we do.
            </p>
          </section>

          <section>
            <h2>11. Contact</h2>
            <p>
              Questions about privacy:{" "}
              <a href={`mailto:${siteConfig.contactEmail}`}>{siteConfig.contactEmail}</a>
            </p>
          </section>
        </div>
      </Container>
    </section>
  );
}
