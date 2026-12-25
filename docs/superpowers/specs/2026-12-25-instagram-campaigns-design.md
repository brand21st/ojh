# Instagram Campaigns and Analytics: Design

Date: 2026-12-25. Status: approved by the user 2026-12-25.
Adds to `2026-12-25-instagram-automation-design.md`. Replaces that document's "Comments (stage 2)" section. Everything else there still applies.

## Intent

In the user's words: "dm automation as a campaign style, merchant can select the post or reels. also professional analytics". The wider goal is unchanged: sellers get more orders from Instagram.

Anything below marked *(our call)* was decided by us, not the user.

## Goals

- A seller creates a named campaign, picks posts or reels, and everyone who comments a matching word gets a DM with products.
- The seller sees which campaign, post and product brought taps, orders and sales.
- Numbers are honest: each has one written definition, and missing data shows as missing, never as 0.

## Non-goals

- Messaging followers or past customers. Instagram allows a DM only to someone who commented or wrote first.
- Answering comments made before the campaign was launched.
- Campaigns that start from a DM keyword, a second reminder message, A/B tests, ads, and account-wide figures such as follower growth.
- Story campaigns. Stage 3 stays as designed.

## Constraints from Meta (read 2026-12-25)

- Views, reach, saves and shares need a fourth permission, `instagram_business_manage_insights`.
- Those numbers can be up to 48 hours late, leave out ads, and return an empty answer instead of 0 when unavailable.
- "Viewers", reposts, and totals that include ads are not available with our login type.
- Meta's page lists `caption` and `media_product_type` as Facebook Login only. Campaigns must work without them. A reel is recognised by `/reel/` in its link. Confirm captions with the test account.
- A DM to someone who does not follow the shop lands in their message requests. The editor says so and suggests a public reply such as "Sent! Check your message requests."
- Comments on a boosted copy of a post also arrive. They belong to the original post's campaign.
- One private reply per comment, within 7 days. Meta also limits private replies per hour, so a popular reel must queue, not lose, its replies.

## Approaches

| | Trade-off |
|---|---|
| **A. Campaigns replace the plain comment rules** *(our call)* | One thing to learn. Every DM belongs to a campaign, so every order can be traced. Costs a new table set. |
| B. Keep rules, add a campaign label for reports | Less to build. Two overlapping ideas, and no start, end or results of its own. |
| C. Only add per-post numbers to the overview | Smallest. Does not give the campaign style the user asked for. |

## What the seller sees

The Comments tab becomes **Campaigns**, and a new **Analytics** tab is added.

```
 Campaigns                                   [ New campaign ]
 Name            Status   Posts  DMs   Taps  Orders  Sales
 Onam sarees     Active   2      214   96    18      ₹26,982
 Kurta reel      Ended    1      88    31    4       ₹5,196
```

**New campaign**, one page with a live preview of the DM:

1. **Posts:** a grid of posts and reels with thumbnails; choose up to 50, or all posts.
2. **Words:** any comment, or up to 20 words such as "price, link, pp".
3. **Products:** up to 3, or "let AI choose" *(offered only when the post has a caption)*.
4. **Message** (up to 300 characters) and up to 5 optional public replies.
5. **When:** starts now or later; ends on a date or when stopped.

```
 Onam sarees   Active since 20 Dec           [ Pause ] [ Edit ]
 People    DMed 214 → Answered 121 → Tapped 96 → Ordered 18
 Sales ₹26,982      Average order ₹1,499
 [ line chart: DMs, taps and orders by day ]
 Post           Views   Reach   Saves  DMs  Orders  Sales
 [img] reel     48,200  31,900  412    180  16      ₹23,984
 Instagram's own numbers can be up to 48 hours late.
```

**Analytics** covers the whole account for 7, 30 or 90 days, compared with the period before: chats, taps, orders and sales; orders from campaigns and from ordinary chats; best campaigns, posts and products; AI replies, and how many chats were handed to the seller. **Download CSV** gives the campaign and post tables.

## How it behaves

- **Status:** Draft, Scheduled, Active, Paused, Ended. It follows from the seller's action and the dates. All times are India time.
- **Launching** turns campaign replies on for the account; the button says so. The existing switch still stops every campaign at once.
- **Which campaign answers:** one that names the post beats "all posts"; then one with matching words beats "any comment"; then the most recently launched. The editor warns when another active campaign uses the same post.
- **Repeat comments:** one DM per person per post in 24 hours, across all campaigns.
- **Sold out:** that product is left out. If none are left, no DM goes out and the campaign shows "No product available".
- **When a person answers,** the AI continues with the campaign's products as context, if AI replies are on. The editor warns if they are off.
- **Seller already in the chat:** the campaign DM still goes out, because the person asked by commenting. The AI stays paused.
- **Editing** an active campaign affects new comments only. A campaign that has sent a DM can be archived, not deleted, so its orders stay counted.
- **Limit reached at Instagram:** replies wait and go out later, up to 7 days after the comment.
- **Cost:** campaign DMs are free. AI replies after the person answers follow the existing free-then-credit rule.
- At most 20 campaigns that are not ended or archived.

## What each number means

| Number | Meaning |
|---|---|
| DMed | People sent a campaign DM. An unclear send is counted separately as "Not confirmed" |
| Answered | Of the people DMed, those who wrote back within 7 days |
| Tapped | Of the people DMed, those who opened a Buy now link from this campaign |
| Ordered | Of the people who tapped, those whose tap led to a counted order |
| Orders, Sales | Counted by the existing rule: COD when placed, online when paid, cancelled left out |
| Views, reach, saves, shares, likes, comments | Instagram's own figures for the post since it was published |

A link the AI sends within 7 days of a campaign DM also belongs to that campaign. Later links count as ordinary chat. The people steps follow the people messaged in the chosen period; the daily chart uses the day each thing happened.

## Data

New tables: campaigns; campaign sends (one row per answered comment, with person, post and result); posts (link, thumbnail, caption if given); and one row of Instagram numbers per post per day. Clicks gain a link to the campaign send. All are server-only and belong to one workspace.

The person's id is removed from campaign sends after 180 days; the counts stay. Meta deletion requests remove all of it.

If a seller does not grant the insights permission, everything still works and those columns say "Not shared".

## Access and rollout

Creating and changing campaigns needs "manage integrations". Members with Instagram chat access can view campaigns and analytics. Built after stage 1 and before the single Meta review, which now covers four permissions. Off by default, like the rest.

## Testing

A popular reel that hits Meta's limit, overlapping campaigns, repeated events, a deleted post, sold-out products, an order cancelled later, India-time day edges, one workspace reading another's numbers, and a real test-account run from comment to counted order.

## Left to the builder

Column names, file layout, chart styling and spacing, following existing PostBus patterns.
