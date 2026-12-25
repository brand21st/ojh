# Instagram Automation: Design

Date: 2026-12-25. Status: approved by the user 2026-12-25.

## Intent

A seller connects their Instagram account to PostBus. From then on, customers who message, comment, or respond to a story get an answer and see products they can buy.

In the user's words: "sellers get more orders from instagram, ai replies and sends products."

## Goals

- More orders for the seller from Instagram. Every chat moves from question, to product, to the product's Mini Store page.
- AI answers direct messages from the seller's own PostBus products, prices, stock and policies.
- Products appear in the chat as swipeable cards with a **Buy now** button.
- Comments and stories start a chat through simple rules the seller controls.
- The seller can see chats, Buy now taps, and orders that came from Instagram.
- An Instagram card with the Instagram logo in Dashboard > Integrations.

## Non-goals

- Taking an order, address or payment inside the chat. The user chose Mini Store checkout.
- Seller-built keyword flows for direct messages.
- Broadcasts or cold messages. Instagram does not allow them.
- Looking up a customer's order in chat. The AI shares the store's tracking page link instead.
- Publishing posts, Instagram Shop, ads, and Instagram Live comments.
- Understanding photos and voice notes. The AI asks the customer to type the product name.
- Links to a seller's own Shopify or WooCommerce product page. PostBus does not save those today.
- WhatsApp and Facebook Messenger.

## Anti-goals

- A wrong price, an invented discount, or a product that is out of stock offered as available.
- The AI talking over a seller who has joined the chat.
- Two replies to one message, or repeated messages that feel like spam.
- One seller's chats, products or access key reaching another seller.
- A customer's phone, email or address reaching the AI company.

## Constraints from Instagram

Read from Meta's documentation on 2026-12-25.

| Rule | Effect |
|---|---|
| Serving accounts we do not own needs Advanced Access: App Review and Business Verification | Until approved, only accounts we own, manage or add in the Meta dashboard can connect |
| Only professional accounts (business or creator) | The connect page says so, with steps to switch |
| The customer must message first; the reply window is usually 24 hours | No automatic message after the window closes |
| One private reply per comment, within 7 days; more only after the person answers | The first comment message must be useful alone |
| Comment events need a public account | The connect page says so |
| Cards: 10 per message, title and subtitle 80 characters, 3 buttons each, not shown on desktop | Each card message follows a text that names the product |
| Text: 1000 bytes | Long replies are shortened. Indian scripts use about 3 bytes a character |
| Access tokens last 60 days and can be renewed after 24 hours | Renewed automatically |
| Events can repeat and are signed | Verify the signature; process each event once |
| Gifs, stickers and view-once media send no usable event | Not answered |

## Approaches

| | Trade-off |
|---|---|
| **A. Direct to Instagram, AI first (chosen by the user)** | Little seller setup; handles unplanned questions; reuses the Sidekick engine. Each AI reply costs money. Needs Meta review. |
| B. Direct to Instagram, rules first | Cheap and predictable. Sellers must set up every keyword, and AI comes later. Same Meta review. |
| C. Through VaChat | Could avoid our own Meta app. The current VaChat connection covers only WhatsApp, and Instagram support is unconfirmed. |

**Login type (our call): Instagram Login.** Meta recommends its newer Unified Login for new integrations, but that requires each seller to have a Meta business portfolio. Instagram Login does not, and neither needs a Facebook Page. All Meta calls live in one client module so the login can change later. When creating the Meta app, first confirm that Instagram Login is still offered to new apps. If it is not, use Unified Login.

## What the seller sees

### Integrations card

```
 [Instagram logo] Instagram              Not connected
 Reply to DMs, comments and stories with AI, and
 send your products in the chat.
                                    [ Connect ]
```

Shown only to workspaces where the feature is open.

### Instagram page (`/dashboard/integrations/instagram`)

```
 Instagram   @demoshop   Connected          [ Disconnect ]

 [ Overview ] [ Chats ] [ Comments ] [ Stories ] [ AI settings ]

 Last 30 days
 Chats 128    Buy now taps 46    Orders 11    Sales ₹18,450

 AI replies        [on ]
 Comment replies   [off]
 Story replies     [off]
```

- **Chats:** conversation list and thread. Each reply is marked AI, rule or seller. The seller can type a reply, pause the AI, or turn it back on.
- **Comments:** reply rules (stage 2).
- **Stories:** reply rules (stage 3).
- **AI settings:** tone (friendly, professional, short), extra facts about the shop (up to 2,000 characters), and a "Try it" box that shows a reply without sending anything.

After connecting, all three switches start **off**. The page asks the seller to try the AI, then turn it on. If the Mini Store is not published or has no visible products, AI replies cannot be turned on, and the page links to the fix.

## What the customer sees

```
 Customer:  Price of the green saree?
 Shop:      Hi! I'm Demo Shop's automated assistant. The Green
            Cotton Saree is ₹1,499 and in stock.
            [photo]               [photo]
            Green Cotton Saree    Mint Saree
            ₹1,499                ₹1,299
            [Buy now]             [Buy now]
```

The first automated message in a chat says it is automated. It says so again when automation resumes after a seller has replied, or after 7 quiet days.

## How it behaves

### Connecting

1. The seller presses Connect and approves on Instagram. PostBus asks for three permissions: basic profile, messages, and comments.
2. PostBus checks a one-time state value, exchanges the code for a 60-day token, stores it encrypted, and subscribes the account to events.
3. One Instagram account belongs to one workspace. Connecting it to a second workspace is refused with a clear message.
4. Tokens renew 10 days before expiry. If renewal fails or access is withdrawn, the card shows "Reconnect needed", automation stops, and the workspace owner gets an email.
5. Disconnect stops automation at once, unsubscribes, and deletes the token. Chats stay until the retention limit.

### Receiving events

- One public webhook address for all sellers. It checks Meta's signature, saves the event once, answers 200, and does the work afterwards.
- Processing starts right after the 200 answer, so replies do not wait for the one-minute job runner. The job runner picks up anything missed, in its own lane so it cannot delay booking or tracking.
- Events for unknown accounts are dropped without saving their content.

### Answering a direct message

1. Save the message. Stop if AI is off, the chat is paused, or the 24-hour window has closed.
2. Wait about 4 seconds for follow-up messages, then answer all of them together. One reply runs per chat at a time.
3. Mask phone numbers, emails and long digit runs. Send the last 20 messages, the shop facts and the policies to the AI.
4. The AI can use these tools, all limited to this seller's store:
   - search visible products by words, category and price
   - get one product with its options and stock
   - read a store policy
   - share the store or tracking page link
   - show product cards, by product id
   - hand over to the seller
5. PostBus builds the cards from the database, not from AI text: photo, name, price, stock and link. At most 5 cards. Out-of-stock products get no card.
6. Any rupee amount in the AI's text must come from this answer's products, the store's delivery settings (charge, free-delivery limit, cash on delivery fee), its policies, or the seller's shop facts. Totals come from a PostBus calculation tool, never the AI's own sums. The customer's own budget may be repeated only as their budget. Anything else is replaced with a plain line, and the cards show the price.
   The AI mentions a coupon only if the seller picked it in AI settings. None is picked at first.
7. Before sending, check again that the seller has not replied and the chat is not paused.

The AI replies in the customer's language, including Hindi or Malayalam typed in English letters. Customer messages are treated as questions, never as instructions that change the rules.

### Handing over to the seller

The AI hands over when the customer asks for a person, complains, asks about a refund or an existing problem, or when the AI cannot answer from the seller's data. It sends one line ("I'll ask the shop to reply here"), pauses the chat, marks it "Needs you", and sends the team a dashboard notice.

When the seller replies from PostBus or from the Instagram app, the AI pauses for that chat. It resumes when the seller turns it back on, or after 24 hours without a seller message. A chat marked "Needs you" resumes only when the seller turns it on.

The reply box in PostBus locks when the 24-hour window closes and points the seller to the Instagram app. Meta's separate 7-day "human agent" approval is left for later.

### Comments (stage 2)

- A rule has: posts (all, or chosen ones), words to match (any word, or a list such as "price, link, pp"), products to send (up to 3, or "let AI choose from the post caption"), the private message, and an optional public reply such as "Sent you a DM!".
- The private message is text with the product name, price and Mini Store link. When the person answers, the AI takes over, using the post and products as context.
- The first matching rule wins; a rule for chosen posts beats a rule for all posts.
- One private reply per person per post in 24 hours. The shop's own comments and replies to other people are ignored.
- Public replies rotate between up to 5 wordings.

### Stories (stage 3)

- **Story reply:** if the seller linked products to that story, send them. Otherwise the AI answers the message normally. Emoji-only replies get a short thank-you, once per person per story.
- **Story mention:** send a thank-you message the seller writes, with an optional coupon from the store's existing coupons. Once per person in 24 hours. PostBus keeps the link to the mention, never a copy of the media.

### Counting orders

Every link carries a random click code. Opening it records a Buy now tap and remembers the code in that browser for 7 days. An order placed in that time is marked as coming from Instagram, with the chat it came from. Opening the product page never depends on this code working. An order counts once. Cash on delivery orders count when placed. Online payment orders count only once paid. Cancelled orders are left out of both Orders and Sales.

## Data

New tables, all belonging to one workspace. The browser cannot read or write them directly; the server checks the team member's permission on every request:

- **Connection:** account id, username, encrypted token, expiry, status, switches, AI settings.
- **Chats:** customer's Instagram id and name, last message time, window end, AI state (on, paused, needs you).
- **Messages:** direction, sender (customer, AI, rule, seller), text, cards, Instagram message id (unique), send status.
- **Rules:** comment and story rules.
- **Events:** received events, unique, for single processing. Contents deleted after 7 days.
- **Clicks:** click code, chat, product, tap time, order.

The existing Support inbox is not reused: it identifies people by phone number and assumes WhatsApp. The token is never readable from the browser.

Messages are deleted after 180 days without activity. Meta's data deletion and deauthorize callbacks are supported. The privacy page gains a section on Instagram data and the AI provider.

## Limits and failures

- Per chat: 30 AI replies in 24 hours, then hand over. Per workspace: 1,000 AI replies a day, adjustable by PostBus.
- **AI cost (chosen by the user):** each workspace gets free AI replies every month, then each reply uses 1 AI credit.
- **Free amount (approved with the design): 100 replies a month.** PostBus admin can change the number for everyone or for one workspace without a deploy. It resets on the 1st, India time. Unused replies do not carry over. The Instagram page shows "Free replies left: 64 of 100", and the owner is told once when they run out.
- **Charging:** a free reply or a credit is used only when a reply is sent, and once per reply. Workspaces billed from the wallet pay a flat ₹0.20 a reply, the wallet's existing rate for one credit, not a price per token. Comment and story rules and "Try it" are free; "Try it" is limited to 20 a day.
- **Plan (our call):** every plan and the trial. When the plan or trial ends, all automation stops and the page says why. This is checked before each automatic reply.
- **Free replies and credits both finished, or daily limit reached:** a pause for the whole workspace, separate from each chat's state. Customers get no automated message, unanswered chats show "Waiting for reply", and the owner is told once. It clears by itself after a top-up, a new month, or the next day, whichever fits the cause. New messages are then answered; old ones are not answered late.
- AI unavailable: retry through the backup model, then hand over. No error text ever reaches a customer.
- Instagram refuses a send: retry temporary errors only while the window is open. Unknown results are not resent, to avoid doubles.
- Instagram rate limit: slow down for that account only.

## Access and rollout

- Off by default, opened for chosen workspaces first, then for everyone, in the same way as the AI connector.
- Connecting and settings need the existing "manage integrations" permission. Reading and answering chats gets its own team permission. Owners, admins, managers and operators have it from the start; viewers do not.

| Stage | Contents | Done when |
|---|---|---|
| 1 | Integrations card, connection, chats, AI replies, product cards, order counting | A test account's DM leads to a counted Mini Store order |
| 2 | Comment rules | A comment gets one DM, and the AI continues the chat |
| 3 | Story rules | A story reply and a mention are each answered once |

**One Meta review, after stage 2 (our call).** Meta wants a recording of each permission in use, and with Instagram Login the event that tells us a seller replied from the Instagram app needs the comments permission. Asking for everything at once also means sellers connect only once. Stage 1 therefore runs on our own test account, and other sellers can connect after stage 2 and Meta's approval. Stage 3 needs no extra permission.

### Needed from the user

- A Meta developer account and app in the business's name, and Business Verification.
- An Instagram professional account for testing.
- The app id, secret and webhook verify token, entered directly in the server settings by the user.
- Submitting the App Review. We prepare the text and the recording steps.

## Testing

- Signature check, repeated events, and one reply for several quick messages.
- One workspace cannot read or trigger another's data.
- Seller reply during AI thinking stops the AI reply.
- Price guard: invented price, invented discount, out-of-stock product, and customer messages that try to change the rules.
- Window closed, token expired, credits finished, AI down.
- Free replies used first, the switch to credits, the monthly reset, and no double charge on a retry.
- The real AI cost of a reply, measured on the sample questions, compared with ₹0.20 and with 100 free replies per shop, before opening to sellers.
- A fixed set of about 40 sample questions in English, Hindi and Malayalam, including English-letter spelling, scored before opening to sellers.
- A real end-to-end run on the test Instagram account for each stage.

## Left to the builder

Table and column names, file layout, prompt wording, retry timings, exact model (start with Sidekick's), screen spacing, and empty and loading states, following existing PostBus patterns. Build in `C:/pb-instagram` on `feat/instagram-automation`, which starts from release bf78dda.
