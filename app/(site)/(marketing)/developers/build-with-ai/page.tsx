import type { Metadata } from "next";
import { Download } from "lucide-react";
import { CodeBlock } from "@/app/(site)/(marketing)/developers/docs-code";
import {
  DocsHeader,
  DocsSection,
  DocsTable,
  InlineCode,
  Note,
} from "@/app/(site)/(marketing)/developers/docs-ui";
import { buttonVariants } from "@/components/ui/button";
import { marketingMetadata } from "@/lib/seo/metadata";
import { merchantAiIntegrationPrompt } from "@/modules/merchant-api/ai-prompt";
import { POSTBUS_SKILL_PATH, POSTBUS_SKILL_URL, postbusSkillMarkdown } from "@/modules/merchant-api/skill";

export const metadata: Metadata = marketingMetadata({
  title: "Build PostBus integrations with AI",
  description:
    "Add the PostBus skill file to Claude Code, Cursor, Codex or Gemini CLI, or attach it in ChatGPT, and build an India Post integration with a test key.",
  path: "/developers/build-with-ai",
});

const LINK = "font-medium text-brand hover:text-brand-dark";

function install(folder: string) {
  return `curl -f --create-dirs -o ${folder}/skills/postbus/SKILL.md ${POSTBUS_SKILL_URL}`;
}

const INSTALL = [
  { label: "Claude Code", code: install(".claude") },
  { label: "Cursor", code: install(".cursor") },
  { label: "Codex", code: install(".agents") },
  { label: "Gemini CLI", code: install(".gemini") },
];

const FIRST_PROMPT = `Use the PostBus skill to connect this project to PostBus.

When an order is ready to ship, create it in PostBus. Book it only when someone clicks "Book".
Save the PostBus order ID, shipment ID, barcode and tracking link on our order.
Read the key from POSTBUS_API_KEY. It is a test key.

First look at how orders work in this project and tell me your plan. Then build it, and run the
checks at the end of the skill.`;

export default function BuildWithAiPage() {
  const prompts = merchantAiIntegrationPrompt("all") as {
    sheets: string;
    crm: string;
    erp: string;
    custom: string;
  };

  return (
    <>
      <DocsHeader
        kicker="AI"
        title="Build with AI"
        description="Give your AI tool the PostBus skill file. It teaches the tool our routes, the booking steps and the mistakes to avoid, so you can describe what you want in plain words."
      />

      <div className="flex flex-wrap gap-3">
        <a href={POSTBUS_SKILL_PATH} download="postbus-skill.md" className={buttonVariants()}>
          <Download className="size-4" aria-hidden />
          Download skill file
        </a>
        <a href={POSTBUS_SKILL_PATH} className={buttonVariants({ variant: "secondary" })}>
          View it
        </a>
      </div>

      <p className="mt-6 text-[15px] leading-7 text-zinc-600">
        Only want to ask questions about your orders? Connect ChatGPT or Claude to the{" "}
        <a className={LINK} href="/developers/mcp">
          PostBus MCP server
        </a>{" "}
        instead. You do not need any code.
      </p>

      <DocsSection id="install" title="1. Add the skill to your tool">
        <p>For a coding tool, run this in your project folder. In Windows PowerShell, type curl.exe instead of curl.</p>
        <CodeBlock samples={INSTALL} />
        <p>
          For ChatGPT, Claude or Gemini in the browser, download the file and attach it to your chat. Attach{" "}
          <a className={LINK} href="/developers/openapi.json">
            openapi.json
          </a>{" "}
          too, because it lists every field.
        </p>
      </DocsSection>

      <DocsSection id="key" title="2. Create a test key">
        <p>
          In PostBus, open Dashboard → Integrations → Developer API and create a test key. Save it in your project as{" "}
          <InlineCode>POSTBUS_API_KEY</InlineCode>. Test orders are never sent to India Post. See{" "}
          <a className={LINK} href="/developers/testing">
            Test mode
          </a>
          .
        </p>
        <Note tone="warn" title="Never paste a key into a chat">
          The AI tool only needs the name POSTBUS_API_KEY, not the key itself. If you pasted a key by mistake, replace it in
          the dashboard.
        </Note>
      </DocsSection>

      <DocsSection id="ask" title="3. Ask for what you want">
        <p>Start with this and change it to match your business.</p>
        <CodeBlock samples={[{ label: "Prompt", code: FIRST_PROMPT }]} />
      </DocsSection>

      <DocsSection id="prompts" title="Prompts for common projects">
        <p>These are longer and include the main rules, so they also work without the skill file.</p>
        <CodeBlock
          samples={[
            { label: "Google Sheets", code: prompts.sheets },
            { label: "CRM", code: prompts.crm },
            { label: "ERP", code: prompts.erp },
            { label: "Website or app", code: prompts.custom },
          ]}
        />
      </DocsSection>

      <DocsSection id="check" title="Check the code before you go live">
        <p>AI tools make mistakes. Test these yourself with a test key.</p>
        <DocsTable
          monoFirst={false}
          columns={["Try this", "What should happen"]}
          rows={[
            ["Send the same order twice", "PostBus has one order, not two."],
            ["Create an order without booking it", "No shipment is created."],
            ["Book an order", "Your app shows it as booked only after booked_at is set."],
            ["Book an order to PIN code 999999", "Your app shows that the booking failed."],
            ["Create a cash on delivery order", "The order's cod_amount is the amount to collect."],
            ["Send a webhook with a wrong signature", "Your server rejects it."],
            ["Search the code for pb_test_ and pb_live_", "No real key appears."],
          ]}
        />
        <p>
          When everything works, follow{" "}
          <a className={LINK} href="/developers/testing">
            Go live
          </a>
          . Booking with a live key sends a real parcel request to India Post.
        </p>
      </DocsSection>

      <DocsSection id="file" title="What is in the skill file">
        <p>It is one text file, made from the same code as the API. Download it again when the API changes.</p>
        <CodeBlock samples={[{ label: "postbus-skill.md", code: postbusSkillMarkdown() }]} />
      </DocsSection>
    </>
  );
}
