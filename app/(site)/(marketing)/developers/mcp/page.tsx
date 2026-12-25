import type { Metadata } from "next";
import { CodeBlock } from "@/app/(site)/(marketing)/developers/docs-code";
import {
  DocsHeader,
  DocsSection,
  DocsTable,
  InlineCode,
  Note,
} from "@/app/(site)/(marketing)/developers/docs-ui";
import { marketingMetadata } from "@/lib/seo/metadata";
import { AI_CONNECT_STEPS } from "@/modules/ai-connect/setup-steps";
import { AI_TOOL_DOCS } from "@/modules/ai-connect/tool-docs";

export const metadata: Metadata = marketingMetadata({
  title: "PostBus MCP server for ChatGPT and Claude",
  description:
    "Connect ChatGPT or Claude to PostBus and ask about your orders, India Post parcels, revenue and rates. Setup steps, tools, limits and privacy.",
  path: "/developers/mcp",
});

const LINK = "font-medium text-brand hover:text-brand-dark";
const MCP_URL = "https://www.postbus.in/mcp";

const REQUEST = `{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": {
    "name": "get_revenue",
    "arguments": { "from": "2026-12-01", "to": "2026-12-07" }
  }
}`;

const RESULT = `{
  "workspace": "Example Store",
  "from": "2026-12-01",
  "to": "2026-12-07",
  "currency": "INR",
  "total": 18450,
  "orders": 24,
  "cod": { "orders": 9, "amount": 6200 },
  "prepaid": { "orders": 15, "amount": 12250 },
  "by_source": [{ "source": "Shopify", "orders": 24, "amount": 18450 }]
}`;

export default function McpServerPage() {
  return (
    <>
      <DocsHeader
        kicker="AI"
        title="MCP server"
        description="Connect ChatGPT or Claude to PostBus and ask about your orders, parcels and rates in plain words. It is view-only: the AI app cannot book, change or cancel anything."
      />

      <CodeBlock samples={[{ label: "MCP server link", code: MCP_URL }]} />

      <div className="mt-6">
        <Note title="Open to every workspace">
          You can also copy the link and see your connected apps in Dashboard → Integrations → ChatGPT and Claude.
        </Note>
      </div>

      <DocsSection id="connect" title="Connect an app">
        <p>Everyone uses the same link. You sign in to PostBus and choose the workspace, so you do not need an API key.</p>
        {AI_CONNECT_STEPS.map((app) => (
          <div key={app.name} className="rounded-2xl border border-border bg-white p-6">
            <h3 className="font-semibold text-ink">{app.name}</h3>
            <ol className="mt-3 list-decimal space-y-2 pl-5">
              {app.steps.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ol>
            <p className="mt-4 text-sm leading-6 text-zinc-500">{app.note}</p>
          </div>
        ))}
        <p>
          Only ChatGPT and Claude can connect. Claude Code, Cursor, Codex and Gemini cannot. To write code with those tools,
          use the skill file in{" "}
          <a className={LINK} href="/developers/build-with-ai">
            Build with AI
          </a>
          .
        </p>
      </DocsSection>

      <DocsSection id="ask" title="Try asking">
        <ul className="list-disc space-y-2 pl-5">
          <li>Which bookings failed today, and why?</li>
          <li>Where is order 1099?</li>
          <li>How much did I sell last week, COD and prepaid?</li>
          <li>Give me the links to today&apos;s labels.</li>
          <li>Export this month&apos;s orders to Excel.</li>
          <li>What does a 500 g parcel to 682001 cost? It is 20 × 15 × 5 cm.</li>
        </ul>
      </DocsSection>

      <DocsSection id="tools" title="Tools">
        <p>The AI app picks the tool for you. Dates are Indian dates in YYYY-MM-DD form, and amounts are in rupees.</p>
        <DocsTable
          columns={["Tool", "What it answers", "Inputs"]}
          rows={AI_TOOL_DOCS.map((tool) => [
            tool.name,
            tool.answers,
            <span key={tool.name} className="font-mono text-[12.5px] leading-6">
              {tool.required?.length ? <span className="block text-ink">{tool.required.join(", ")}</span> : null}
              {tool.optional?.length ? <span className="block text-zinc-500">{tool.optional.join(", ")}</span> : null}
            </span>,
          ])}
        />
        <p>Inputs in black are required. Inputs in grey are optional.</p>
        <p>
          File links open in PostBus after you sign in. The AI app gets the link, not the file. Tracking updates appear only
          if India Post has turned on tracking for your account.
        </p>
      </DocsSection>

      <DocsSection id="privacy" title="What the AI app can see">
        <DocsTable
          monoFirst={false}
          columns={["It can see", "PostBus does not send"]}
          rows={[
            ["Customer name, city, state and PIN code", "Phone numbers"],
            ["Order items, amounts and payment status", "Email addresses"],
            ["Parcel status, tracking updates and booking errors", "Street addresses"],
          ]}
        />
        <p>
          The app sees only the workspace you choose, and only what your role in PostBus allows. If your role changes or you
          are removed, the next question follows the new rules. The AI app handles what it receives under its own privacy
          policy.
        </p>
      </DocsSection>

      <DocsSection id="disconnect" title="Disconnect">
        <p>
          Open Dashboard → Integrations → ChatGPT and Claude and select Disconnect. The app loses access straight away.
        </p>
      </DocsSection>

      <DocsSection id="technical" title="Technical details">
        <DocsTable
          monoFirst={false}
          columns={["Item", "Value"]}
          rows={[
            ["Transport", "Streamable HTTP with JSON answers"],
            ["Sign-in", "OAuth 2.1 with PKCE (S256)"],
            ["Permission", <InlineCode key="scope">postbus.read</InlineCode>],
            ["Access token", "Lasts 1 hour. The app renews it by itself."],
            ["Refresh token", "Lasts 60 days. Connect again if you have not used it for that long."],
            ["Resource details", <InlineCode key="resource">/.well-known/oauth-protected-resource/mcp</InlineCode>],
            ["Sign-in details", <InlineCode key="server">/.well-known/oauth-authorization-server</InlineCode>],
          ]}
        />
        <p>Merchant API keys (pb_test_ and pb_live_) do not work here. There is no test mode: answers come from your real data.</p>
        <CodeBlock
          samples={[
            { label: "Request", code: REQUEST },
            { label: "Answer", code: RESULT },
          ]}
        />
        <p>
          The answer is in <InlineCode>structuredContent</InlineCode>, and the same JSON is sent as text.
        </p>
      </DocsSection>

      <DocsSection id="limits" title="Limits">
        <DocsTable
          monoFirst={false}
          columns={["What", "Limit"]}
          rows={[
            ["Tool calls for one connection", "60 a minute"],
            ["Tool calls for one workspace", "120 a minute"],
            ["Rate estimates for one workspace", "20 a minute"],
            ["Size of one request", "64 KB"],
          ]}
        />
      </DocsSection>

      <DocsSection id="problems" title="Fix a problem">
        <DocsTable
          monoFirst={false}
          columns={["What you see", "What to do"]}
          rows={[
            ["Connect PostBus again (401)", "The sign-in ended or was disconnected. Connect the app again."],
            ["The connector is not open for this workspace yet (403)", "Access is switched off for this workspace. Contact PostBus support."],
            ["None of your workspaces can connect yet", "Your role cannot see orders, or the account is blocked. Ask the workspace owner."],
            ["The app says you have no access to something", "Your role in PostBus does not include it. Ask the workspace owner."],
            ["Rate limit exceeded", "Wait a minute, then ask again."],
            ["PostBus is not available right now (503)", "Wait 30 seconds, then try again."],
          ]}
        />
      </DocsSection>
    </>
  );
}
