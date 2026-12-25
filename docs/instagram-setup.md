# Instagram automation: setup, release and test guide

This guide covers stage 1: direct messages, AI replies, product cards and Buy now links.

Each fact about Meta is marked:

- **[Meta]** Stated on Meta's public developer pages when this was built (December 2026).
- **[Assumed]** Not stated, or stated only for another product. The test list in part 6 checks it.

Each step says who does it: **[Owner]** needs only Meta, Instagram, Coolify or PostBus pages. **[Developer]** needs the database, the server log or the code.

Never write a secret, token or customer's details in this file.

## 1. The Meta app

### Before you start

1. **[Owner]** Check in the Meta App Dashboard that "Instagram API with Instagram login" is still offered to a new app. If Meta offers only a newer login, stop: the login code must be changed first. **[Assumed]** that it is still offered.
2. **[Owner]** The Instagram account must be professional (Business or Creator) and public. **[Meta]** for professional.
3. **[Owner]** Until Meta approves the app, only accounts that you own, manage or add in the dashboard can connect. Other sellers need Advanced Access, which needs App Review and Business Verification. **[Meta]**
4. **[Owner]** Add the shop's test account in the dashboard under App roles as an **Instagram Tester**. Then open Instagram with that account and accept the invitation: Settings, Apps and websites, Tester invites. Without this the login is refused. **[Assumed]**
5. **[Owner]** Switch the app to **Live** mode before the tests in part 6. In Development mode Meta may send only test events from the dashboard and none for real messages. **[Assumed]** Live mode asks for the privacy address below, and does not replace App Review.

### Addresses to enter

**[Owner]** enters these. Replace the domain if `NEXT_PUBLIC_APP_URL` is different.

| Setting in Meta | Address |
|---|---|
| Login return address (OAuth redirect) | `https://www.postbus.in/api/instagram/callback` |
| Webhook callback | `https://www.postbus.in/api/webhooks/instagram` |
| Deauthorize callback | `https://www.postbus.in/api/instagram/deauthorize` |
| Data deletion request | `https://www.postbus.in/api/instagram/data-deletion` |
| Privacy policy | `https://www.postbus.in/privacy` |

The return address must match letter for letter. If the dashboard adds a slash at the end, remove it. If it cannot be removed, logins will be refused: report it, do not work around it.

After a deletion request the owner sees a status page at `/instagram-data`.

### Webhook

**[Owner]**, at step 8 of part 3:

- Fields: `messages`, `message_echoes`, `messaging_postbacks`, `comments`.
- Verify token: a long random text that you make up. Enter the same text in Meta and in `INSTAGRAM_VERIFY_TOKEN`.
- Meta tests the address when you save it. This works only when the code is live and `INSTAGRAM_ENABLED=true`. While it is off, the address answers 404.

### Permissions

`instagram_business_basic`, `instagram_business_manage_messages`, `instagram_business_manage_comments`.

The comments permission is asked for in stage 1 too, because Meta ties the event that shows a seller's own replies to it **[Assumed]** (test 3), and because sellers then connect only once.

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

1. **[Owner]** **Read and approve the privacy text** (`/privacy`, section 5, and `/instagram-data`) before anything is released. It promises that phone numbers, emails, long numbers and postal addresses are removed before text goes to the AI, so the code that does this must be in the same release.
2. **[Developer]** **Back up the database.** Check that the backup finished.
3. **[Developer]** **Check the size of the `notifications` table on production** before 094000 is applied. Deleting an account's data searches it by `entity_id`, and that column has no index. If the table is large (hundreds of thousands of rows or more), ask a developer to add the index first.
4. **[Developer]** **Apply the migrations**, one at a time, in number order.

   Apply `20261227090000` at a quiet hour. It links new tables to `organizations`, `products` and `orders`, and for a moment nothing can be saved in those. Put this line above the text of the file and run both together, in one go:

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

It should print `200` and four numbers. It picks up missed events and replies, renews tokens and deletes old data (events after 7 days, chats after 180 quiet days). A saved token lasts about 60 days, so without this job connections end.

**[Developer]** **Wallet, every 5 minutes** (`*/5 * * * *`). `POST /api/cron/wallet` must be scheduled **before any workspace pays for replies from its wallet**. It releases customers' money that was held for work that never finished. There is no script for it in the repository. This command should do it:

```
node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/cron/wallet',{method:'POST',headers:{authorization:'Bearer '+process.env.CRON_SECRET}}).then(async r=>{console.log(r.status,await r.text());process.exit(r.ok?0:1)})"
```

**Not tested yet: run it once by hand and check for 200 before scheduling.**

`"skipped":"wallet disabled"` means that `WALLET_ENABLED` is off.

## 5. Switching it off

An **[Owner]** can do all of this in Coolify and PostBus.

- **One workspace:** take its id out of `INSTAGRAM_ORG_ALLOWLIST` and restart. The seller can also switch the AI off or disconnect.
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
37. **[Developer]** Known gap: if the server stops at the exact moment of sending, the customer may get no reply. We chose this over sending twice. If it stops between the text and the cards, the cards are not sent later.

### Team and billing

38. **[Owner]** Set 1 free reply for the test workspace in the admin settings. The second reply needs AI credits or the wallet, and without either the AI pauses and says why.
39. **[Owner]** With wallet billing, one reply takes Rs 0.20. A reply that was not sent takes nothing.
40. **[Owner]** An operator can read and answer chats but not change settings. A viewer cannot open chats.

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

The **[Owner]** sends the review, **after stage 2**, because each permission must be shown in use and the comments part is built then. Check the form for its current wording: these steps are our plan, not Meta's text **[Assumed]**.

Have ready: Business Verification, the privacy page, the deletion address, a PostBus test login for the reviewer, and an English screen. Record on a real account, without cutting, and show the whole login. Hide other customers' chats.

1. **`instagram_business_basic`**: open Integrations, Instagram. Press Connect, show the Instagram page with the permissions, and approve. Show the account name on the PostBus page.
2. **`instagram_business_manage_messages`**: from a second phone, ask the shop about a product. Show the message in PostBus, the AI reply in Instagram and the card. Tap Buy now. Then answer once by hand from PostBus. Show that the first AI reply says it is an automatic assistant, and how a customer reaches a person.
3. **`instagram_business_manage_comments`** (after stage 2): comment on a post from the second phone. Show the comment in PostBus and the reply in Instagram. Also show how the seller switches this off.
4. End by disconnecting.

For each permission, write one or two sentences on why the seller needs it and what the video shows.

## 9. Not confirmed when this was written

- Everything marked **[Assumed]** above.
- The wallet command in part 4.
- The labels in Meta's dashboard and review form may have changed.

## 10. When someone asks by email for their data to be deleted

`/instagram-data` promises this to customers and to shops. A shop can also ask in Instagram itself, and then nothing here is needed. Both parts need a **[Developer]** for the database. Run each block in the SQL editor and replace the words in CAPITALS. Do not copy names or messages into tickets or chats.

Database backups keep the old data until they are replaced. Say so if the person asks.

### A customer who wrote to a shop

1. **[Owner]** Make sure that the account is theirs. Anyone can write an email with somebody else's username. Make up a word, such as `delete-4821`, and ask the person to send it to the shop on Instagram from that account. This also works for someone who only commented until now.
2. **[Developer]** Find the chat with that word:

   ```sql
   select c.id as chat_id, c.username as customer, conn.username as shop
     from instagram_messages m
     join instagram_chats c on c.id = m.chat_id
     join instagram_connections conn on conn.id = c.connection_id
    where m.direction = 'inbound' and m.text ilike '%THE-WORD%';
   ```

   Go on only if there is one row, and the customer and the shop are those in the email. If the word cannot arrive, because the shop is no longer connected, do not delete on a username alone. Ask for another proof first.
3. **[Developer]** Delete it. The whole block runs together, or not at all:

   ```sql
   begin;
   -- First, because a comment can name the person by another id than their messages do, and the events below show which.
   -- The campaign's counts stay. New keys, so that nothing shows which DMs went to the same person.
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
                 and lower(e.payload #>> '{from,username}') = lower(c.username))
   ), cleared as (
     update instagram_campaign_sends set person_id = null, person_key = gen_random_uuid()
      where connection_id = (select connection_id from chat)
        and (id in (select id from sends) or person_id in (select person_id from sends)
          or person_key in (select person_key from sends))
   )
   delete from instagram_rule_sends s
    using chat c
    where s.organization_id = c.organization_id
      and (s.person_id = c.customer_igsid or s.person_id in (select person_id from sends));
   -- Emptied, not deleted: Instagram repeats an event for up to 36 hours, and a repeat of a deleted one would be saved
   -- again. The empty rows go after 7 days.
   update instagram_events e
      set payload = '{}', status = 'done'
     from instagram_chats c
    where c.id = 'CHAT-ID' and e.connection_id = c.connection_id
      and (e.payload ->> 'igsid' = c.customer_igsid
        or e.payload #>> '{from,id}' = c.customer_igsid
        or lower(e.payload #>> '{from,username}') = lower(c.username));
   delete from notifications n
    using instagram_chats c
    where c.id = 'CHAT-ID' and n.organization_id = c.organization_id
      and n.entity_type = 'instagram_chat' and n.entity_id = c.id;
   -- The messages go with the chat. Counted replies, campaign counts and sent links stay, without the chat they belonged to.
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
