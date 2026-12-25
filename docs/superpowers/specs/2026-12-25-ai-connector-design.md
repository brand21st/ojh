# PostBus AI Connector: Design

Date: 2026-12-25. Status: approved 2026-12-25 (view-only version).

## Intent

A seller adds PostBus to ChatGPT or Claude and asks about their own orders and parcels in plain words: "Which bookings failed today?", "Where is order 1099?", "What does a 500 g parcel to 682001 cost?"

The user asked for ChatGPT, Gemini and Claude. They have not said why, or which questions matter most. The tool list below is our proposal.

## Goals

- One connector link, `https://www.postbus.in/mcp`, that works in ChatGPT and Claude.
- A seller connects without copying keys: sign in to PostBus, pick a workspace, press Allow.
- Every answer obeys that team member's current PostBus role and the workspace's plan.
- A seller can see and end a connection from PostBus, and it stops at once.
- Off by default. Opened first for chosen workspaces, then for everyone.

## Non-goals (first version)

- Booking, cancelling, editing orders, printing labels, or spending wallet money. Booking is the likely second version, with its own design.
- Gemini. Google limits custom apps to personal accounts in the US. The same link can serve Gemini later.
- Claude Code and other developer tools. The developer API already serves them.
- Listing in the ChatGPT or Claude directories.

## Anti-goals

- One seller ever seeing another seller's data.
- A customer's phone, email or street address reaching an AI company.
- A removed team member keeping access through a connection made earlier.

## Approaches

| | Trade-off |
|---|---|
| **A. PostBus's own sign-in (chosen)** | More to build. The key given to the AI app works only at the connector link and only for the tools listed here. |
| B. Supabase's sign-in server | Less to build, but in beta. Its scopes do not limit database access, so a leaked key could call the database as that seller. |
| C. Paste a developer API key | Quick, but clumsy for sellers, and developer responses include customer phones and addresses. |

A was our recommendation, and the user approved it with this document.

OpenAI's guide strongly recommends an established identity provider over building one. We accept building it because the scope is small: two known apps, one permission, and opaque keys checked in our database. PostBus still handles passwords through its existing login.

## What the seller sees

```
 Connect ChatGPT to PostBus
 --------------------------------------------
 Signed in as asha@example.com

 Workspace   [ Demo Shop            v ]

 ChatGPT will be able to see:
   - Orders, parcels and tracking
   - Failed bookings and delivery problems
   - Order totals and India Post rates
   - Customer name, city and PIN code

 It cannot book, change or cancel anything, and
 it never gets phone numbers, emails or street
 addresses.

 Answers are sent to ChatGPT (chatgpt.com).
 You can disconnect any time in Integrations.

            [ Cancel ]   [ Allow ]
```

In the dashboard, Integrations gets a "ChatGPT and Claude" card. It opens a page with the link, short steps for each app, example questions, and the list of connections with **Disconnect**.

## Rules

**Who can connect.** Any active member with permission to see orders. They see their own connections. Members who manage integrations see and can end every connection in the workspace.

**What each request checks.** Key valid; connection not ended; member still active; workspace not suspended; feature on for the workspace; role allows this tool; plan allows this tool; rate limit.

**Apps allowed.** Exactly two, pinned in code (values fetched and confirmed 2026-12-25):

| App | Client ID | Return address |
|---|---|---|
| ChatGPT | `https://chatgpt.com/oauth/client.json` | `https://chatgpt.com/connector_platform_oauth_redirect` |
| Claude | `https://claude.ai/oauth/mcp-oauth-client-metadata` | `https://claude.ai/api/mcp/auth_callback` |

No app can register itself, and PostBus never fetches an address supplied by a caller.

**Keys.** Sign-in code: 5 minutes, single use. Access key: 1 hour. Refresh key: 60 days, replaced on every use. A refresh key reused more than 60 seconds after replacement ends the connection. Only hashes are stored.

**Limits.** 60 tool calls a minute per connection, 120 per workspace, 20 rate quotes a minute per workspace.

**Tools.** All are view-only.

| Tool | Answers |
|---|---|
| `list_orders` | Orders by status, date or order number |
| `get_order` | One order: status, amount, items, parcel, last error |
| `list_failed_bookings` | Parcels whose booking failed, with the reason |
| `track_parcel` | Where a parcel is, by order or tracking number |
| `list_delivery_problems` | Failed deliveries and returns, with counts |
| `get_totals` | Orders, booked, delivered and failed for up to 92 days |
| `get_shipping_rate` | An India Post estimate for a parcel |
| `lookup_pincode` | City, state and post offices for a PIN code |

**Customer details.** Name, city, state and PIN code only. Free text from India Post is scrubbed of phone numbers and emails.

**Untrusted text.** Product names and tracking text could contain instructions aimed at the AI. The server tells the AI to treat results as data. Because nothing can be changed, the worst case is a wrong answer.

**Logging.** Request ID, workspace, connection, tool, time taken and outcome. Never the question or the answer. Connecting and disconnecting go in the audit log.

## Where it runs

Inside the current PostBus app, reusing the order, tracking and rate code. The October audit preferred a separate service. We start simpler because the developer API already runs this way, and the off switch plus rate limits contain the load. Split it out if connector traffic slows the app.

## Constraints

- The database change is additive and must be applied before the code is deployed.
- `.env.local` is production. All testing uses the in-memory test database.
- The privacy page must name this sharing before the feature opens to all sellers.

## Left to the builder

File layout inside `modules/ai-connect`, page styling within existing components, and test helpers.

## Risks to check on the live site

- PostBus's page security settings could block ChatGPT's sign-in window from returning. Test before opening to others.
- ChatGPT plan rules for custom connectors change often, and guides disagree on Plus and Pro. Test on the plan sellers actually use.
- Cloudflare could challenge requests from ChatGPT or Claude servers.
- Most sellers have no tracking updates today because India Post refuses tracking for their Customer ID. `track_parcel` must say there are no updates yet, rather than imply the parcel has not moved.
