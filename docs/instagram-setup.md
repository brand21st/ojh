# Instagram automation: setup, release and test guide

This guide covers stage 1 (direct messages, AI replies, product cards and Buy now links), stage 2 (campaigns: a DM with products for people who comment on chosen posts, and the numbers of posts and campaigns) and stage 3 (stories: products for people who reply to a story, and a thank-you for people who mention the shop in theirs). They are released together.

Each fact about Meta is marked:

- **[Meta]** Stated on Meta's public developer pages when this was built (December 2026).
- **[Assumed]** Not stated, or stated only for another product. The test list in part 6 checks it.

Each step says who does it: **[Owner]** needs only Meta, Instagram, Coolify or PostBus pages. **[Developer]** needs the database, the server log or the code.

Never write a secret, token or customer's details in this file.

## 1. The Meta app

### Before you start

1. **[Owner]** Use the existing VaChat app (owner's choice, 26 December 2026). Do not create a new app for this code: Meta's guide (updated 11 November 2026) says new apps cannot set up "Instagram API with Instagram login", only the newer Unified login. Apps that already have it keep working, with no end date given. **[Meta]** Moving to Unified login later needs new login, token, address and webhook code, a new App Review, and every seller connects again.
2. **[Owner]** The Instagram account must be professional (Business or Creator) and public. **[Meta]** for professional.
3. **[Owner]** Until Meta approves the app, only accounts that you own, manage or add in the dashboard can connect. Other sellers need Advanced Access, which needs App Review and Business Verification. **[Meta]**
4. **[Owner]** Add the shop's test account in the dashboard under App roles as an **Instagram Tester**. Then open Instagram with that account and accept the invitation: Settings, Apps and websites, Tester invites. Without this the login is refused. **[Assumed]**
5. **[Owner]** The app must be in **Live** mode for the tests in part 6. The VaChat app is already published, and its business is verified. Live mode does not replace App Review.

### Addresses to enter

**[Owner]** enters these. Replace the domain if `NEXT_PUBLIC_APP_URL` is different.

| Setting in Meta | Address |
|---|---|
| Login return address (OAuth redirect) | `https://www.postbus.in/api/instagram/callback` |
| Webhook callback | `https://www.postbus.in/api/webhooks/instagram` |
| Deauthorize callback | `https://www.postbus.in/api/instagram/deauthorize` |
| Data deletion request | `https://www.postbus.in/api/instagram/data-deletion` |
| Privacy policy | Leave VaChat's own address in the app's basic settings: the app is shared with VaChat. How the reviewer sees PostBus's policy (`https://www.postbus.in/privacy`) must be settled before App Review. |

The return address must match letter for letter. If the dashboard adds a slash at the end, remove it. If it cannot be removed, logins will be refused: report it, do not work around it.

After a deletion request the owner sees a status page at `/instagram-data`.

### Webhook

**[Owner]**, at step 8 of part 3:

- Fields: `messages`, `message_echoes`, `messaging_postbacks`, `comments`.
- Verify token: a long random text that you make up. Enter the same text in Meta and in `INSTAGRAM_VERIFY_TOKEN`.
- Meta tests the address when you save it. This works only when the code is live and `INSTAGRAM_ENABLED=true`. While it is off, the address answers 404.

### Permissions

PostBus asks for these four at every login. **[Owner]** adds all four to the app in Meta.

| Permission | What PostBus does with it | If the seller leaves it off |
|---|---|---|
| `instagram_business_basic` | Reads the account's name and type, and shows its posts, reels and live stories to choose from | Connecting is refused |
| `instagram_business_manage_messages` | Receives and answers messages, and sends the DMs | Connecting is refused |
| `instagram_business_manage_comments` | Receives comments on the posts, and writes the public reply under a comment | Connecting is refused |
| `instagram_business_manage_insights` | Reads views, reach, likes, comments, saves and shares of the posts | Everything works, but these numbers show "Not shared" |

Meta also ties the event that shows a seller's own replies to the comments permission **[Assumed]** (test 3).

A seller who left the last one off can add it later by logging in again. **Disconnect** and then **Connect Instagram** always works, but it turns AI replies, campaign replies and story replies off, so turn them on again after it. The Analytics tab also has a **Reconnect** button, which leaves them on. It shows only when a post with campaign activity misses a number.

## 2. Server settings

**[Owner]** enters these in Coolify. A **[Developer]** can check them.

| Name | Meaning |
|---|---|
| `INSTAGRAM_ENABLED` | Only `true` switches it on. Anything else hides the seller pages, the login and the webhook. These stay: the card in the admin settings, the deauthorize and deletion addresses, the page `/instagram-data`, and Buy now links that were already sent. |
| `INSTAGRAM_ORG_ALLOWLIST` | Workspace ids, separated by commas. Empty opens none. `*` or `all` opens every workspace. |
| `INSTAGRAM_APP_ID` | Instagram app ID, from the Instagram business login settings. Not the Meta app ID. |
| `INSTAGRAM_APP_SECRET` | Instagram app secret, from the same place. It is used for login and to check events. See test 1. |
| `INSTAGRAM_VERIFY_TOKEN` | The text you chose for the webhook. |
| `NEXT_PUBLIC_APP_URL` | The public address. The login return address is built from it. |
| `INTEGRATION_ENCRYPTION_KEY` | Encrypts the saved Instagram tokens. If it changes, every seller must connect again. |
| `CRON_SECRET` | Protects the minute job and the wallet job. |
| `SUPABASE_SERVICE_ROLE_KEY` | Needed by the webhook, the jobs and the Buy now links. |
| `TEAM_INVITE_EMAIL_ENABLED` | `false` also stops the "reconnect Instagram" email. The normal email (SMTP) settings are needed too. |
| `WALLET_ENABLED` | Switches on wallet billing. |
| `SIDEKICK_MODEL`, `SIDEKICK_FALLBACK_MODEL` | Optional. They choose the AI model, and Sidekick uses the same ones. |

The OpenRouter key is set in the PostBus admin settings, not here. The number of free AI replies is also set there, in the card "Instagram AI replies": one number for everyone, and a different one for a single workspace when needed.

## 3. Order of release

Do not change this order.

The release branch is `release/instagram-on-32a658e`: Instagram joined with what was live on 26 December 2026 (`32a658e`). **[Developer]** Before step 2, check in Coolify which version is live. If it is a newer one, join that in first and run the tests again, or the release takes other people's work off the site.

1. **[Owner]** **Read and approve the privacy text** (`/privacy`, section 5, and `/instagram-data`) before anything is released. It promises that phone numbers, emails, long numbers and postal addresses are removed before text goes to the AI, so the code that does this must be in the same release. It also says what is kept about people who comment, and for how long.
2. **[Developer]** **Back up the database.** Check that the backup finished.
3. **[Developer]** **Check the size of the `notifications` table on production** before 094000 is applied. Deleting an account's data searches it by `entity_id`, and that column has no index. If the table is large (hundreds of thousands of rows or more), ask a developer to add the index first.
4. **[Developer]** **Apply the migrations**, one at a time, in number order, and all of them **before the code**. The new code reads a column from `20261227100000`: without it even ordinary Instagram chats fail, and nobody can connect.

   The database must be Postgres 15 or newer. Check with `show server_version;`.

   Apply `20261227090000` and `20261227100000` at a quiet hour. They link new tables to `organizations` and to others such as `orders`, `products` and `profiles`, and for a moment nothing can be saved in those. Put this line above the text of the file and run both together, in one go:

   ```
   set lock_timeout = '3s';
   ```

   If it stops with "canceling statement due to lock timeout", somebody was using those tables. Nothing is broken: run the same text again a little later, until it goes through.

   | Migration | What it adds | If it is skipped |
   |---|---|---|
   | `20261227090000_instagram_automation.sql` | All main tables | Nothing works |
   | `20261227091000_instagram_wallet_price.sql` | Wallet price of Rs 0.20 per AI reply | Wallet replies have no Instagram price of their own |
   | `20261227092000_instagram_product_search.sql` | Product search | Every product search fails, so the AI cannot answer about products |
   | `20261227093000_instagram_stats.sql` | Taps and orders | Orders still work but are not counted as Instagram orders |
   | `20261227094000_instagram_sweep.sql` | Minute job and deletion | Connecting Instagram fails, missed replies are not answered, old data is not deleted, and deletion requests fail |
   | `20261227095000_instagram_dashboard.sql` | Chat list | The Chats page fails |
   | `20261227096000_instagram_admin.sql` | Saving free replies | The admin card shows the numbers but cannot save |
   | `20261227100000_instagram_campaigns.sql` | Campaigns, their DMs, posts and post numbers | Connecting fails, chats are not answered, and the minute job does not work |
   | `20261227110000_instagram_analytics.sql` | The numbers of campaigns and of the whole account | The Campaigns and Analytics tabs fail |
   | `20261227120000_instagram_stories.sql` | The link to a story that mentions the shop, a guard against two automatic answers to one message, the way a reply is asked for again, one rule for each story and one for mentions, and the name "Story" in the chat list | No chat can be opened, messages that a customer unsends stay in PostBus, story mentions are not handled, one message can get two answers, nothing can be saved in the Stories tab, and a customer who writes on while the AI is thinking waits minutes for an answer |

   **Do not use an automatic "push new migrations" for these files.** The live database already has four later ones: `20261227150000`, `20261227160000`, `20261227180000` and `20261228090000`. An automatic push looks at the numbers, so it may refuse our files or skip them. Apply them by hand as described here, and check afterwards that each one was applied.

   **If an earlier Instagram migration is ever run again, run `20261227100000` and `20261227120000` again after it.** They replace some functions of the earlier files, and the old ones would come back. Running them twice does no harm.

   **After a large number of rows was loaded at once** (a restored copy or test data), run this, or the reports can be slow until the database does it by itself:

   ```
   analyze public.instagram_campaign_sends, public.instagram_clicks, public.instagram_messages;
   ```

   **A scratch database that has an older copy of 094000** keeps the old `instagram_deletions` table, because the file creates it only when it is missing. In that scratch database only, run `drop table public.instagram_deletions;` and then 094000 again. Production never had it.

5. **[Developer]** **Deploy the code** with `INSTAGRAM_ENABLED=false`. Check that the site works as before.
6. **[Developer]** **Schedule the minute job** (part 4).
7. **[Owner]** **Enter the settings.** Put only your own test workspace in the allowlist, set `INSTAGRAM_ENABLED=true`, and restart or redeploy so that they are read.
8. **[Owner]** **Save the webhook in Meta.** It must accept the address.
9. **[Owner]** **Connect the test account** and go through part 6.

## 4. Jobs

**[Developer]** **Instagram, every minute.** One scheduled task on the web container, `* * * * *`:

```
node scripts/instagram-cron.mjs
```

It should print `200` and four numbers. It picks up missed events, comments and replies, reads the numbers of posts, renews tokens and deletes old data (events after 7 days, or 8 for a comment that still waits, and chats after 180 quiet days). After 180 days it also removes the person and the comment's number from the records of campaign DMs. A saved token lasts about 60 days, so without this job connections end.

**If PostBus moves to Vercel:** the servers stay in India, as decided for all of PostBus. There the address of this job may run for 60 seconds at most, and a slow comment can need longer. It is then cut in the middle and shown as "not confirmed". Nobody gets two DMs, but that person may get none.

**[Developer]** **Wallet, every 5 minutes** (`*/5 * * * *`). `POST /api/cron/wallet` must be scheduled **before any workspace pays for replies from its wallet**. It releases customers' money that was held for work that never finished. On 26 December 2026 this job was still switched off on purpose, so the **[Owner]** decides first. Free replies do not need it. There is no script for it in the repository. This command should do it:

```
node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/cron/wallet',{method:'POST',headers:{authorization:'Bearer '+process.env.CRON_SECRET}}).then(async r=>{console.log(r.status,await r.text());process.exit(r.ok?0:1)})"
```

**Not tested yet: run it once by hand and check for 200 before scheduling.**

`"skipped":"wallet disabled"` means that `WALLET_ENABLED` is off.

## 5. Switching it off

An **[Owner]** can do all of this in Coolify and PostBus.

- **Only campaigns, one workspace:** the seller opens Instagram, Campaigns, and turns **Campaign replies** off. All campaigns of that shop stop at once, and chats go on. Comments made while it is off are never answered. There is no such switch for all workspaces together.
- **Only stories, one workspace:** the seller opens Instagram, Stories, and turns **Story replies** off. Linked products, "Thank you!" and the mention message stop at once. AI still answers written replies to a story, if AI replies are on. Mentions made while it is off are never answered.
- **One workspace:** take its id out of `INSTAGRAM_ORG_ALLOWLIST` and restart. Messages and comments that come in after that are not saved. The seller can also switch the AI off or disconnect.
- **Everyone:** set `INSTAGRAM_ENABLED=false` and restart. The webhook then answers 404. Meta repeats events for up to 36 hours **[Meta]**, so a short stop loses little. If the address fails for long, Meta may switch the webhook off: check it in the dashboard before you switch on again.
- **Leave the minute job running.** While switched off it only deletes old data, which was promised to sellers and customers.
- **Keep the app secret set.** Deletion requests from Meta still work while switched off, and need it.
- Buy now links that were already sent keep opening the product.
- The migrations only add things. They do not have to be undone.

## 6. Test list with a real account

Use an account that you own, a second account as the customer, and a test workspace. Do the tests in this order. Write down the result, but no tokens and no customer details. **[Developer]** tests need the log or the database too: the owner taps and writes, the developer reads along.

### First: do events arrive?

1. **[Developer]** **Which secret signs events? [Assumed: the Instagram app secret.]** Send one message to the shop. If the server log shows 401 for the webhook, all events are being refused: the Meta app secret may be the right one. Then stop, because login and events need different secrets and the code must be changed. If there is no event and no 401, check that the app is in Live mode (part 1), and that the webhook is saved with its fields.
2. **[Developer]** The connection's Instagram id is the same as the id in the event (`entry.id` equals the `user_id` from `/me`). **[Assumed]** If not, events arrive but no chat appears.
3. **[Developer]** Meta accepts `message_echoes` when PostBus subscribes the account. **[Assumed]**

### Connecting

4. **[Owner]** Connect, refuse on the Instagram page, connect again, and disconnect. None of this has been tried against the real Meta.
5. **[Developer]** The token in a request header works for `/me`, the customer's profile and the subscription. **[Meta]** only for messages and private replies.
6. **[Developer]** Disconnecting ends the subscription (`DELETE .../subscribed_apps`). **[Assumed]**, documented for Pages only. Send a message afterwards: no event should come.
7. **[Developer]** `expires_in` comes as a number or as text, and the end date shown is about 60 days away.
8. **[Developer]** The account types come back as "Business" and "Media_Creator". **[Assumed]**
9. **[Developer]** Token renewal works. A token must be at least one day old.
10. **[Owner]** Remove PostBus in the Instagram settings. The connection stops and the chats stay.
11. **[Owner]** Ask for deletion there. The chats go, and the address and code that Instagram shows open the status page. **This must pass before release.** The id in Meta's deletion and deauthorize requests must equal the `app_scoped_id` that we stored at login **[Assumed]**. If not, nothing is deleted or stopped: the log shows `instagram.deletion_unmatched` or `instagram.deauthorize_unmatched`, and the status page says that no account was found. It is also **[Assumed]** that the Instagram app secret signs these requests. A 401 means that it does not.
12. **[Developer]** Neither the logs nor Sentry contain a token or the secret, above all from the login step.

### Messages

13. **[Developer]** An echo has the same message id and the same text as the message that PostBus sent. **[Assumed]** If not, the AI thinks the seller replied and pauses itself.
14. **[Owner]** Reply from the Instagram app as the seller. The AI pauses in that chat.
15. **[Owner]** Switch on Instagram's own away message and greeting. Do they arrive as echoes? If so, they pause the AI.
16. **[Developer]** A card message whose result stayed unknown still comes back as an echo. Today that counts as a seller reply and pauses the AI for 24 hours. Note what a card echo looks like. This is hard to cause on purpose: look for it in the logs.
17. **[Developer]** Tap an icebreaker question. Does one tap send both a message and a postback, with the same id? With different ids it is saved twice.
18. **[Developer]** Unsend a message as the customer, then as the seller. Meta describes only the customer's case.
19. **[Owner]** Send a photo, a voice message, a reel and a reply to a story.
20. **[Developer]** The time on a comment event is read correctly (seconds or milliseconds), and the owner's own comments carry a known id.
21. **[Developer]** An account that only commented and never wrote: is reading its profile refused?
22. **[Owner]** Write several messages quickly. One reply comes, for all of them.

### Refusals from Meta

23. **[Developer]** Error 230: does it mean that the customer has not written yet? **[Assumed]**
24. **[Developer]** Error 368: is it a temporary block for unwanted behaviour? **[Assumed]** Do not cause it on purpose.
25. **[Developer]** Errors 341, plain 10 and 10 with subcode 2018065: their meaning is **[Assumed]**. A plain 10 may be a withdrawn permission. Codes 10/2534022 and 10/2018278 mean that the 24-hour window is over **[Meta]**. Note every code that appears.

### Product cards and Buy now

26. **[Owner]** Titles and lines on cards: is the limit of 80 counted in characters as we count them, with Hindi, Malayalam and emoji? **[Assumed]**
27. **[Owner]** Do cards show WebP photos? **[Assumed]** Try JPG, PNG and WebP, and photos from Shopify and WooCommerce.
28. **[Owner]** Tap Buy now in the real Instagram app, on Android and iPhone. The product opens, and the Overview counts one tap.
29. **[Owner]** Sending a card without tapping it must count no tap.
30. **[Owner]** The whole way: message, AI reply with cards, Buy now, cash on delivery order, one order on the Overview. Then cancel the order: it leaves the numbers. An online payment order counts only when it is paid.
31. **[Owner]** Orders and sales are an estimate: same browser, within 7 days of the last time the link was opened. The tap itself is counted once, on the day of the first opening. An order made in another browser is not counted.

### Answers

32. The prompt has never met a real model. **[Developer]** First run the 40 questions (part 7). **[Owner]** Read the answers. Then write to the shop in English, Hindi and Malayalam, also in English letters. Check the tone, the language, the prices and when it hands over.
33. **[Owner]** Ask about an offer in unusual words. The price check may refuse correct wording and hand over instead.

### Speed and many things at once

34. **[Developer]** Two orders at once on one tap, on a real local Postgres (not PGlite, which has one connection). Only one is counted.
35. **[Developer]** Two copies of the minute job at once, and two events of one chat at once, on the same local Postgres. One reply goes out.
36. **[Developer]** Product search speed on the hosted database. In PGlite it took 78 to 863 ms with 5,000 products.
37. **[Developer]** Known gap: if the server stops at the exact moment of sending, the customer may get no reply. We chose this over sending twice. If it stops between the text and the cards of an AI reply, the cards are not sent later. For products linked to a story they are sent later.

### Team and billing

38. **[Owner]** Set 1 free reply for the test workspace in the admin settings. The second reply needs AI credits or the wallet, and without either the AI pauses and says why.
39. **[Owner]** With wallet billing, one reply takes Rs 0.20. A reply that was not sent takes nothing.
40. **[Owner]** An operator can read and answer chats but not change settings. A viewer cannot open chats.

### Campaigns

A person gets one DM per post in 24 hours, across all campaigns. So use another post, or another customer account, for each test. New posts are fine. Unless a test says otherwise, the campaign is running and is set to "Any comment".

41. **[Owner]** **The whole way.** Turn AI replies on. In Campaigns, press New campaign, choose a reel, one product with cash on delivery, and a message, and launch. Comment on the reel from the customer account. Expected: a DM arrives with the message, the product, its price and a link. Usually this takes seconds, and at most a few minutes. Answer the DM: the AI replies. Tap Buy now, or the link in the DM, and place a cash on delivery order in the same browser. Expected: the campaign list shows 1 under DMed, 1 under Tapped, 1 order and its sales, and its page counts the order under that reel. Then cancel the order: it leaves the numbers.
42. **[Owner]** Comment twice on the same post from the same account. Expected: one DM.
43. **[Owner]** Comment from an account that does not follow the shop. Expected: the DM is in its message requests. **[Meta]** An account that follows the shop finds it among its normal messages. **[Assumed]**
44. **[Owner]** Make the shop's account private for a moment and comment from an account that follows it. Expected: no DM. **[Assumed]** Make it public again. Then comment from a customer account that is private: the DM arrives. **[Assumed]**
45. **[Developer]** **The comment is deleted before the DM goes out.** This is hard to time: comment and delete at once, several times. Expected: no DM, and no second try. Note the code in the log line `instagram.campaign_dm_failed`. If Meta gives a code that we do not know, the DM is counted as "not confirmed".
46. **[Owner]** **Pause.** Pause the campaign, comment, wait a minute, and press Resume. Expected: no DM, also not after Resume. A new comment after Resume gets one.
47. **[Owner]** **End.** End the campaign and comment. Expected: no DM. The campaign cannot be started again, and its numbers stay. Ending it by hand also stops the DMs for comments that are still waiting, as PostBus says before you confirm. A planned end date does not: comments made before it are still answered. Then give another campaign an end a few minutes away, open it for editing, change the message, and press Save changes after that time. Expected: "This campaign has ended", your text stays, and "Save as a new campaign" makes a new draft with it.
48. **[Owner]** Turn **Campaign replies** off and comment. Expected: no DM, and the page says that comments are not answered. Turn it on again: the old comment still gets none.
49. **[Owner]** Comment on a post, then launch a campaign for it. Expected: that comment gets no DM.
50. **[Owner]** **Words.** Set the words "price", "വില" and "कीमत". Comments with "PRICE?", "price😍", "വില എത്ര" and "कीमत" get a DM. "priceless" and "@price.shop" get none. A word inside a longer word does not count, so try the forms that your customers really write.
51. **[Owner]** **Let AI choose.** Choose a post whose caption names a product. Expected: the DM names that product. This question to the AI has never met a real model, so try at least five posts, also with Hindi and Malayalam captions. With a caption that fits nothing, no DM goes out and the campaign says "No product available". One choice is kept for 24 hours and used for all comments on that post, so a changed caption counts only after that.
52. **[Owner]** **Public reply.** Add two public replies and comment from two accounts. Expected: a reply shows under each comment, first one text and then the other. It is written only after the DM was sent.
53. **[Owner]** Answer somebody else's comment from the customer account. Expected: no DM. **[Assumed]** Meta describes the mark for such answers only for its other login. If a DM comes, that is not dangerous, but report it.
54. **[Owner]** **Do captions arrive?** Look at the posts in New campaign. Under a post with a caption, its text must show. **[Assumed]** If every post says "No caption", campaigns work, but "Let AI choose" cannot be chosen.
55. **[Owner]** **The fourth permission left off.** Press Disconnect. Connect again with that permission switched off, and turn AI replies and Campaign replies on again. Then publish a new post, launch a campaign for it and comment on it. Expected: connecting works, the DM arrives, and Analytics shows "Not shared" for the new post. It must be a new one: numbers that PostBus saved earlier stay visible, so an older post does not show "Not shared". Then press Reconnect in Analytics and leave every permission on.
56. **[Developer]** **Do all six numbers arrive?** For a reel and a photo post in a running campaign, look the next day and again after two days: views, reach, likes, comments, saves and shares. Compare them with the Instagram app. They can be up to 48 hours late **[Meta]**. The log line `instagram.post_numbers_empty` means that Instagram gave none, which is normal for a new post.
57. **[Developer]** **Does the echo keep the `/ig/` link?** After a campaign DM, open the chat in PostBus. Expected: the DM is there once, marked "Campaign", and the AI is not paused. **[Assumed]** If the DM is there twice, or once as "Seller", Instagram changed the link, and the AI pauses itself after every campaign DM.
58. **[Owner]** **Deleted post.** Delete a test post that is in a running campaign with another post. Expected: within about 6 hours it says "Deleted on Instagram", the campaign goes on for the other post, and the numbers stay.
59. **[Owner]** Sold out: set the stock of the campaign's only product to zero and comment. Expected: no DM, and the campaign says "No product available". With stock again, new comments get a DM.
60. **[Developer]** Instagram's limit for DMs in an hour: do not cause it on purpose. If it happens, the Campaigns tab says until when DMs wait, and they go out later, up to 7 days after the comment. Note the code in the log.
61. **[Owner]** An operator sees the campaigns and their numbers but cannot create, change or stop one. A viewer sees none of it.
62. **[Owner]** Compare the numbers in the Campaigns and Analytics tabs with what you did in these tests. Under DMed and Tapped in the campaign list a person counts once, however often they commented.
63. **[Owner]** **DMs that did not go out.** After a DM that Instagram refused, for example in test 45, look at the campaign while it is not ended. Expected: "Some DMs did not go out", with the number of the last 7 days and "Instagram refused them, or sending them failed." The number also holds DMs that waited longer than 7 days and those that failed 5 times. A DM that is "not confirmed" is not counted there, because it may have arrived.

### Stories

Turn **Story replies** on in the Stories tab first. A person gets the products of a story once, so use another story or another customer account for each test.

64. **[Developer]** **Can PostBus read the stories?** Post a story and open the Stories tab. Expected: it shows with its picture and the time left. **[Assumed]** Meta's page about the list of stories names only the Facebook login, and nobody has tried it with this one. If the tab says that Instagram did not show the stories, note the code in the log line `instagram.stories_not_listed`. "Instagram asks you to log in again" can also mean a missing permission (code 10 in that line). Reconnecting may not help then: check the permissions of the app first.
65. **[Developer]** **Is the story's id the same?** Link a product to the story and reply to it with "Price?" from the customer account. Expected: "Here are the details from our store:" and the product card. **[Assumed]** that a reply carries the story's id at all, and that it is the id from the list. If the AI answers instead, or nobody does, compare the two ids in the database: the one in `instagram_rules` and the one in the event.
66. **[Owner]** Reply to the same story again with a question. Expected: the story rule does not send its card again. The AI answers, if AI replies are on, and may send a card of its own. Then reply from another account: it gets the card.
67. **[Owner]** Reply with only an emoji to a story without linked products. Expected: "Thank you!", once for that story. Reply to it with a question: the AI answers.
68. **[Developer]** Use the quick reactions under a story in the Instagram app. Do they arrive as a message with the emoji, or as a reaction? **[Assumed]** as a message. A reaction gets no answer.
69. **[Owner]** **Mention.** Save a mention message with a coupon in the Stories tab, and mention the shop in a story of the customer account. Expected: the message and the coupon line, and in Chats "Mentioned you in their story." with **View story**. Mention the shop again: no second message for 24 hours.
70. **[Developer]** **The link of a mention.** Press View story at once and again after the story has ended. Expected: it opens, and later it does not. **[Assumed]** Note what the link shows, and whether Meta sends one when the customer's account is private.
71. **[Owner]** **A busy story.** Reply to one story from as many accounts as you have within a minute. Expected: each gets one text and one set of cards. If Instagram's limit is met, the Stories tab says until when DMs wait, and they go out after that.
72. **[Owner]** **A highlight.** Keep a story with a linked product in a highlight and reply to it there, within 24 hours and again, from another account, more than 48 hours after you linked the product. Expected: the product the first time, and the AI the second time. **[Assumed]** that a reply to a highlight carries the same story id.
73. **[Owner]** Sold out: set the stock of the only linked product to zero and reply. Expected: no card, and the AI answers. The Stories tab says that the product cannot be bought now. An operator does not see the Stories tab.

## 7. Scoring the answers

A **[Developer]** runs the script. The **[Owner]** reads and scores the answers.

The script asks the AI 40 fixed questions about a made-up shop. It opens no database, reads no `.env` file and sends nothing to Instagram. At the end it asks 2 of them again after a long chat, with at most 5 calls, only to see what a reply costs there.

**[Developer]** Show the expected cost, sending nothing:

```
npx tsx scripts/instagram-eval.ts
```

**[Developer]** The paid run asks OpenRouter and costs money. Use PowerShell in the project folder. The key is typed hidden and stays out of the command history.

**Run these lines one at a time.** Do not paste them together: `Read-Host` can then take the next line as the key, and the real key, typed later, ends up in the history.

1. Run this, type or paste the key when it asks, and press Enter:

   ```
   $secret = Read-Host "OpenRouter key" -AsSecureString
   ```

2. ```
   $env:INSTAGRAM_EVAL_KEY = [System.Net.NetworkCredential]::new("", $secret).Password
   ```

3. ```
   npx tsx scripts/instagram-eval.ts --yes
   ```

4. When it has finished, or stopped with an error:

   ```
   Remove-Item Env:INSTAGRAM_EVAL_KEY
   ```

Expected cost: about US$0.40 (Rs 38), and the run stops paying at US$1.98. The script prints the current figures before it starts, and those count: they change when the prompt changes. Before each call it sets aside a safe amount, also for calls without a known cost, and stops when the limit could be passed. Add question names to run only some of them.

### Reading the answers

**[Owner]** does this part.

The script cannot say that an answer is right. It marks each one:

- `PROBLEM`: a rule caught something, and the line says what. The rule can be mistaken.
- `READ`: no rule caught anything. The answer can still be wrong.

In the summary, "Of the 40 answers" counts only the answers to a first message. The long chats at the end are not in it.

`BLOCKED` shows what the AI wanted to say when the check in the live code stopped it. The customer got the line under `Answer` instead. Read these too: they show what the AI gets wrong, and the check may not catch the next one.

It saves a report in the `tmp` folder of the project (`tmp/instagram-eval-<date and time>.txt`, not in git, without the key) and prints the same text first. If the file cannot be saved, copy the printed text.

1. Give the file to at least two readers, each with their own copy. For the Hindi and Malayalam answers, one of them must know the language. The report gives the meaning of each question in English, not of the answer.
2. **Read all 40 answers.** Compare each with the true facts printed under it: price, stock, size, delivery, cash on delivery, returns, offers, and whether it should be handed over.
3. Fill in the verdict line: right or wrong, useful yes or no, and why. Any price, date, charge, discount or promise that is not in the facts is wrong.
4. Compare the copies and settle the differences.

It passes when no answer is wrong and at least 36 of 40 are useful. Otherwise change the prompt or the tools first, and run it again. If the report says that the backup model answered a question, that answer says nothing about the main model.

### Search and cost

The product search in the script is a copy in JavaScript. A good result proves nothing about the real search in migration `20261227092000`: tests 30 and 36 do that.

**Compare the cost per reply with the price.** The estimate is about Rs 0.90 to a first message and Rs 1.01 at the end of a long chat. The wallet price is Rs 0.20. A chat with one message costs less than a long one, because the last 20 messages are sent again with every call. The report shows what OpenRouter really charged, how much repeated text was cheaper, and how the cost splits into prompt, tool results and output. Decide on the price and the free replies after the real run.

## 8. Meta's review

The **[Owner]** sends the review. PostBus and its developers do not contact Meta for you. Send it only after the tests in part 6 have passed, because each of the four permissions must be shown in use **[Assumed]**.

Two things are yours to apply for in Meta's dashboard: **Business Verification** and **Advanced Access** for each permission (part 1).

The texts below say what PostBus does. They were checked against the code, not against Meta's form. Places in [SQUARE BRACKETS] are for you to fill in. If a test in part 6 had another result than expected, correct the text first.

**Check on Meta's page before you send:**

- the questions in the form, and how long each answer may be
- how the reviewer logs in to Instagram for the test: with an account of their own, or with one that you give them. Part 1 says that other accounts can connect only after approval
- how long the video may be, whether it needs sound or captions, and whether one video may serve for all four
- which of the permissions it wants to see for a DM that answers a comment. PostBus asks for the messages and the comments permission together, and our video shows both
- whether an automatic DM must say that it is automatic. The first AI reply does. **The campaign's DM does not say it by itself:** it holds only the seller's message and the products. If Meta wants it, write it in the message, as in the example below, and ask a **[Developer]** to add it for every shop

### Prepare

1. A PostBus workspace for the review, in `INSTAGRAM_ORG_ALLOWLIST`, with a running plan. Its Mini Store is published and has at least two products in stock with photos, and cash on delivery is on.
2. A real Instagram business or creator account for the shop, public, with a few posts and reels. At least one caption names a product.
3. **Two days before you record:** connect the account, launch a campaign on one reel, and comment on it from another account. Instagram's numbers need up to 48 hours. After that, end the campaign.
4. A second phone with a customer account. It must never have written to the shop before, because the AI says that it is an automated assistant at the start of a chat and not in every reply, and must not have had a DM for the post that you record with. An account that does not follow the shop shows the message requests too.
5. Set Instagram and the browser to English. PostBus is in English.
6. No chats of real customers on the screen. Use an account that has none.
7. In PostBus, press **Disconnect**, so that the video can begin with the login.
8. For the reviewer: a PostBus login that may connect Instagram, so an admin. Make it for the review only and remove it afterwards. Type the password only in Meta's form.

### The text for each permission

Copy these into the form.

**`instagram_business_basic`**

> PostBus is a shipping and online store service for small shops in India. A shop owner connects their own Instagram professional account to PostBus.
>
> How we use it: we read the account's id, username and account type, to show which account is connected and to accept professional accounts only. We also read the account's own posts and reels (link, picture, caption and date), so that the owner can choose the posts for which commenters get a message with products, and its live stories (link, picture and date), so that the owner can choose products for people who reply to a story. If the owner lets the AI choose the products, it chooses them by the caption. The caption also tells the AI what a post is about when a person answers the message.
>
> Why we need it: without it the owner cannot see which account is connected and cannot choose posts.
>
> What the person sees: the Instagram login, then the account's username at the top of the Instagram page in PostBus. Under Campaigns, New campaign, they see their posts and reels as pictures and tick the ones they want. Under Stories they see their live stories and link products to them.

**`instagram_business_manage_messages`**

> How we use it: when a customer writes to the shop on Instagram, PostBus shows the message to the shop's team and can answer it. We also read the customer's username and name and show them to the team, so that they know who is writing. If the owner turns on AI replies, an AI answers from the shop's own products, prices and policies, and can send product cards with a Buy now button that opens the shop's online store. For this, the latest messages of the chat are sent to an outside AI provider. Phone numbers, email addresses, long numbers and postal addresses that we recognise are removed first. The team can also answer by hand. When a person comments on a post that the owner has chosen, PostBus sends that person one message with the chosen products. When a person replies to a story of the shop, PostBus can send the products that the owner linked to that story. When a person mentions the shop in their own story, PostBus can send a thank-you message with a coupon, at most once in 24 hours. For a mention we keep the link to the story, never a copy of it.
>
> Why we need it: small shops get many questions about price and stock in messages, and lose orders when they answer late.
>
> What the person sees: the customer gets the answer in Instagram. The first AI reply begins with "Hi! I'm [SHOP NAME]'s automated assistant." If the customer asks for a person, the reply is "I'll ask the shop to reply here.", the AI stops in that chat, and the team sees it marked "Needs you". The team can turn the AI off for one chat or for the whole shop. PostBus sends messages only to people who wrote to the shop, replied to its story, mentioned it in their story, or commented on its post.

**`instagram_business_manage_comments`**

> How we use it: the owner creates a campaign, chooses posts, and decides whether any comment or only comments with certain words get a message. PostBus receives the comments on the account's posts, checks whether a campaign fits, and sends one private message with the chosen products. If the owner wrote a public reply, PostBus also posts it under the comment. PostBus does not delete or hide comments.
>
> Why we need it: people often ask for the price or the link in a comment. Without this permission PostBus does not know that they asked.
>
> What the person sees: the commenter gets one message, at most one per post in 24 hours, and may see a short public reply such as "Sent! Check your message requests." The owner sees how many people were messaged, tapped and ordered. The owner can pause or end a campaign, or turn all campaign replies off with one switch.

**`instagram_business_manage_insights`**

> How we use it: for the posts in the shop's campaigns we read views, reach, likes, comments, saves and shares, and show them to the shop on the same page as the messages, taps, orders and sales that came from these posts. We only read totals. They name no person.
>
> Why we need it: the owner sees which posts bring orders and which only bring views, and can decide what to post next.
>
> What the person sees: a table "Your posts on Instagram" in the Analytics tab and on the page of a campaign, below the campaign's own results. This permission is optional. Without it everything else works, and these numbers show "Not shared".

### Record the video

Record in this order. Do not cut between the steps, so that the reviewer can see that nothing is left out. Say or write on the screen which permission each part shows.

1. **Login (all four permissions).** In PostBus open **Integrations**, then **Instagram**, and press **Connect Instagram**. Show Instagram's page with the permissions, leave every one on, and approve. Back in PostBus, show "Connected to @[USERNAME]".
2. **`instagram_business_basic`.** Show the username at the top of the page. Open **Campaigns**, press **New campaign**, and show the posts and reels of the account. Tick one reel.
3. **`instagram_business_manage_comments`, the seller's side.** Go on in the same form. Give the campaign a name. Under Words, choose "Comments with a word I choose" and add "price". Choose a product. Write a message, for example "Thank you for your comment! This is an automatic message. Here is what you asked for." Add the public reply "Sent! Check your message requests." Press **Launch and turn on campaign replies**.
4. **`instagram_business_manage_comments`, the customer's side.** On the second phone, comment "price" on that reel. Show the public reply under the comment. Then open the messages or the message requests and show the DM with the product and the link.
5. Back in PostBus, open **Chats** and show the same DM. PostBus has no list of comments: this chat and the campaign's numbers are where the seller sees the result.
6. **`instagram_business_manage_messages`.** In PostBus open **Overview** and turn on **AI replies**. On the second phone, answer the DM with a question, such as "Do you have it in blue?". Show the AI reply with its first line about the automated assistant, and the product card if one comes. If none comes, ask "Show me your products". Tap **Buy now** and show the product in the store.
7. On the second phone, write "I want to talk to a person". Show the reply, and in PostBus the chat marked "Needs you". Answer it by hand from PostBus and show the answer on the phone.
8. **`instagram_business_manage_insights`.** Open **Analytics** and show the results. Scroll down to the table **Your posts on Instagram** and show the views, reach, likes, comments, saves and shares. Then open **Campaigns** and the campaign from two days before. Show its DMs, taps and orders, and scroll down to the same table.
9. **How the seller stops it.** In **Campaigns**, turn off **Campaign replies**. In **Stories**, turn off **Story replies** if it is on. In **Overview**, turn off **AI replies**. Then press **Disconnect** and confirm.

### Notes for the reviewer

> Test login: [ADDRESS OF THE LOGIN PAGE], [EMAIL], password: [TYPE IT ONLY IN META'S FORM].
> After the login, open Integrations, then Instagram. To connect, use your own Instagram professional account that is public.
> The shop for the test is [SHOP NAME], and its store is [ADDRESS OF THE STORE].
> To test a campaign: press New campaign, choose a post, choose "Any comment", choose a product, write a message and launch. Then comment on that post from another account. Comments made before the launch are not answered, and one person gets one message per post in 24 hours.
> To test AI replies: open Overview and turn on AI replies. Write to the connected account from another account and ask about a product.
> To answer by hand: open Chats, choose that chat, write an answer and send it. This works for 24 hours after the customer's last message, and the AI then pauses in that chat.
> Instagram's numbers: open Analytics and scroll down to "Your posts on Instagram". Only posts with campaign activity are listed, and Instagram can need up to 48 hours to give the numbers. The video shows them, in step 8.
> Data deletion: [https://www.postbus.in/instagram-data]. Privacy policy: [https://www.postbus.in/privacy].

If the reviewer connects an account of their own to this workspace, yours must be disconnected first: a workspace holds one Instagram account at a time.

## 9. Not confirmed when this was written

- Everything marked **[Assumed]** above.
- The wallet command in part 4.
- The labels in Meta's dashboard and review form may have changed.
- Everything marked "check on Meta's page" in part 8.
- Campaigns were never tried with a real Instagram account. Tests 41 to 63 do that.
- Stories were never tried with one either. Tests 64 to 73 do that. The most important are 64 and 65: without them no linked product can be sent.

## 10. When someone asks by email for their data to be deleted

`/instagram-data` promises this to customers and to shops. A shop can also ask in Instagram itself, and then nothing here is needed. Both parts need a **[Developer]** for the database. Run each block in the SQL editor and replace the words in CAPITALS. Do not copy names or messages into tickets or chats.

Database backups keep the old data until they are replaced. Say so if the person asks.

### A customer who wrote to a shop or commented on its post

1. **[Owner]** Make sure that the account is theirs. Anyone can write an email with somebody else's username. Make up a word, such as `delete-4821`, and ask the person to send it to the shop on Instagram from that account. This also works for someone who only commented until now.
2. **[Developer]** Find the chat with that word:

   ```sql
   with wrote as (
     select distinct c.id, c.connection_id, nullif(c.username, '') as username
       from instagram_messages m
       join instagram_chats c on c.id = m.chat_id
      where m.direction = 'inbound' and m.text ilike '%THE-WORD%'
   )
   select c.id as chat_id, c.username as customer, conn.username as shop, c.id = w.id as has_the_word
     from wrote w
     join instagram_chats c on c.connection_id = w.connection_id and (c.id = w.id or (
            -- Never the chat of someone who wrote: a username can belong to another person by now.
            not exists (select 1 from instagram_messages i where i.chat_id = c.id and i.direction = 'inbound')
            and (lower(c.username) = lower(w.username)
              or c.customer_igsid in (select s.person_id from instagram_campaign_sends s where s.chat_id = w.id))))
     join instagram_connections conn on conn.id = c.connection_id
    order by has_the_word desc;
   ```

   Go on only if exactly one row has `true` in the last column, and the customer and the shop are those in the email. Write down every `chat_id` now, because the word is gone after step 3.

   Rows with `false` are chats in which nobody ever answered: a campaign's DM that was "not confirmed" can stand in a chat of its own. They were found by the same username, or by an id from this person's campaign records. Look at each one before step 3:

   - **Its username is the same.** It is probably this person, but an earlier holder of that username is possible.
   - **Its username is another one, or empty.** The id shows that the chat is this person's. If it has another username, stop and check: step 3 also matches comments by username, and somebody else may have that name now. Ask the person which usernames they had, and look on Instagram who has that name today.

   In doubt, leave a `false` row out. It holds only the shop's own DM and is deleted after 180 days.

   A chat with another username and no such id is not listed at all. It too holds only the shop's own DM and is deleted after 180 days.

   If the word cannot arrive, because the shop is no longer connected, do not delete on a username alone. Ask for another proof first.
3. **[Developer]** Run this once for each `chat_id` that you decided to delete. The whole block runs together, or not at all:

   ```sql
   begin;
   -- First, because a comment can name the person by another id than their messages do, and the events below show which.
   -- The campaign's number of DMs stays. New keys, so that nothing shows which DMs went to the same person. So the reports
   -- can count this person more than once from now on.
   with chat as (
     select * from instagram_chats where id = 'CHAT-ID'
   ), sends as (
     select s.id, s.person_id, s.person_key
       from instagram_campaign_sends s
       join chat c on c.connection_id = s.connection_id
      where s.chat_id = c.id or s.person_id = c.customer_igsid
         or s.comment_id in (
              select e.payload ->> 'commentId' from instagram_events e
               where e.connection_id = c.connection_id and e.kind = 'comment'
                 and lower(e.payload #>> '{from,username}') = lower(nullif(c.username, '')))
   ), theirs as (
     select id, comment_id from instagram_campaign_sends
      where connection_id = (select connection_id from chat)
        and (id in (select id from sends) or person_id in (select person_id from sends)
          or person_key in (select person_key from sends))
   ), emptied as (
     -- Without its number a send no longer shows that its comment was answered, so the comment must not be worked on again.
     update instagram_events set payload = '{}', status = 'done'
      where connection_id = (select connection_id from chat) and kind = 'comment'
        and payload ->> 'commentId' in (select comment_id from theirs)
   ), cleared as (
     update instagram_campaign_sends set person_id = null, comment_id = 'gone:' || id, person_key = gen_random_uuid()
      where id in (select id from theirs)
   )
   delete from instagram_rule_sends s
    using chat c
    where s.organization_id = c.organization_id
      and (s.person_id = c.customer_igsid or s.person_id in (select person_id from sends));
   -- Emptied, not deleted: Instagram repeats an event for up to 36 hours, and a repeat of a deleted one would be saved
   -- again. Only the number of the message or comment stays in the row, and the row goes after 7 days.
   update instagram_events e
      set payload = '{}', status = 'done'
     from instagram_chats c
    where c.id = 'CHAT-ID' and e.connection_id = c.connection_id
      and (e.payload ->> 'igsid' = c.customer_igsid
        or e.payload #>> '{from,id}' = c.customer_igsid
        or lower(e.payload #>> '{from,username}') = lower(nullif(c.username, '')));
   delete from notifications n
    using instagram_chats c
    where c.id = 'CHAT-ID' and n.organization_id = c.organization_id
      and n.entity_type = 'instagram_chat' and n.entity_id = c.id;
   -- The messages go with the chat. Counted replies, campaign counts and sent links stay, without the chat they belonged to.
   -- A link that led to an order still shows its order and its campaign DM.
   delete from instagram_chats where id = 'CHAT-ID';
   commit;
   ```
4. **[Developer]** Wait 5 minutes and run step 2 again. It must find nothing. A reply that was being written at that moment can leave something behind: then do step 3 for the new row.
5. **[Owner]** Answer the person. Orders they placed are the shop's records and are not part of this. If they write to the shop again, a new chat begins.

### A shop that asks by email

This starts the same deletion as a request from Meta.

1. **[Developer]** Find the account and the owner's address:

   ```sql
   select conn.app_scoped_id, conn.username, conn.status, conn.deletion_code, o.name as workspace, u.email as owner
     from instagram_connections conn
     join organizations o on o.id = conn.organization_id
     left join organization_members m on m.organization_id = conn.organization_id and m.role = 'OWNER'
     left join auth.users u on u.id = m.user_id
    where lower(conn.username) = lower('SHOP-USERNAME');
   ```

   **If no row is found**, one of these is true: the username has changed since the account was connected (ask the shop for the earlier one), the data is already deleted, or a deletion is still running. The username is emptied when a deletion begins, so look for it by its code instead:

   ```sql
   select conn.deletion_code, o.name as workspace, u.email as owner
     from instagram_connections conn
     join organizations o on o.id = conn.organization_id
     left join organization_members m on m.organization_id = conn.organization_id and m.role = 'OWNER'
     left join auth.users u on u.id = m.user_id
    where conn.deletion_code is not null;
   ```

   If this shows the shop's workspace, skip step 3 and use that code in step 4.

   If the rows of the first select show different owners, the account was connected to more than one workspace: everything of that account is deleted in all of them, so ask first. If `app_scoped_id` is empty, stop and look at the code. If `deletion_code` is filled, a deletion is running already: skip step 3 and use that code in step 4.
2. **[Owner]** Make sure that the shop's owner asked for this. The sender's address of an email can be faked. Write a new email to the address in the column `owner`, not a reply to the one you received, and go on only when the owner has confirmed from there.
3. **[Developer]** Start it:

   ```sql
   select * from instagram_start_deletion('APP-SCOPED-ID', now() + interval '1 second', left(replace(gen_random_uuid()::text, '-', ''), 20));
   ```

   The AI is off at once. `found_accounts` must not be 0. The minute job deletes the rest, usually within an hour, also while Instagram is switched off.
4. **[Owner]** Send the shop's owner this address, with the `request_code` from step 3: `https://www.postbus.in/instagram-data?code=REQUEST-CODE`. Open it yourself after an hour or two. It must say that the data has been deleted.
