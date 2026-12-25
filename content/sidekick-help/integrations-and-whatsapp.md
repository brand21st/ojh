# Integrations and WhatsApp

> DRAFT — needs PostBus team review
> Covers: connect Shopify, connect WooCommerce, Google Sheets import, Razorpay, Cashfree, online payments, API key, developer API, ChatGPT, Claude, AI apps, webhooks, WhatsApp notifications, VaChat, WATI, Support Center, customer WhatsApp chats, integration locked

Only **owners and admins** see [Integrations](/dashboard/integrations). Shopify, WooCommerce, India Post and Wati can be locked by plan; which plan includes what: Ask the PostBus team. India Post setup is in the "Setting up India Post and booking" help page.

## Shopify (orders from your Shopify store)

In [Shopify](/dashboard/integrations/shopify):

1. Enter your **Shop domain** (your-store.myshopify.com).
2. Paste **Client ID** and **Client secret** from Shopify Dev Dashboard → Apps → Settings → Credentials.
3. Click **Save credentials**, then **Connect Shopify** and approve access in Shopify.

## WooCommerce (orders from your WordPress store)

In [WooCommerce](/dashboard/integrations/woocommerce) (no WordPress plugin needed):

1. In WordPress go to WooCommerce → Settings → Advanced → REST API and add a key with Read/Write.
2. Enter **Store URL** (https), **Consumer key** and **Consumer secret**.
3. Click **Test connection**, then **Connect store**.
4. Click **Set up instant updates**, and set **Auto import** under **Import and tracking**.

## Google Sheets

[Google Sheets](/dashboard/integrations/google-sheets) imports orders from your sheet with Apps Script and needs a Merchant API key (see below). Follow the steps on the page.

## Developer API

Open [Developer API](/dashboard/integrations/developer). Owners and admins can create keys. If it says "Not enabled", ask PostBus to enable the Merchant API.

On the **API keys** tab, enter a **Name**, tick the permissions needed, click **Generate API key**, and copy the secret (shown once).

The **Webhooks** tab sends shipment events to your HTTPS URL.

## ChatGPT and Claude

Open [ChatGPT and Claude](/dashboard/integrations/ai) to ask about your orders, parcels, tracking, rates and revenue from ChatGPT or Claude, or to get a list of orders, parcels, revenue or invoices as a PDF, Excel or CSV file. It is view-only: the app cannot book, edit or cancel anything. If the page says "Not open for this workspace yet": Ask the PostBus team.

1. Click **Copy link**.
2. In ChatGPT or Claude, add it as shown under **Connect ChatGPT** or **Connect Claude**.
3. Sign in to PostBus and choose **Allow**.

The app can see customer names, cities, states and PIN codes, never phone numbers, email addresses or street addresses. It can also list labels, manifests and invoices. It gets a link to each file, not the file: the link opens in PostBus after you sign in. To stop it, click **Disconnect** on the same page. Gemini is not available in India yet.

## Razorpay and Cashfree (payments on your Mini Store)

Your buyers pay online on your PostBus Mini Store.

- [Razorpay](/dashboard/integrations/razorpay): choose **Payment mode** (Test or Live), enter **Razorpay Key ID**, **Razorpay Key Secret** and **Razorpay Webhook Secret**, then click **Connect account**. Follow **Webhook setup**, then turn on **Online checkout**.
- [Cashfree](/dashboard/integrations/cashfree): choose **Environment** (Sandbox or Production), enter **Cashfree Client ID / App ID** and **Cashfree Client Secret**, then click **Connect account**. Turn payments on.

If both are connected, pick the **Default online payment gateway**. If payments are "not available on this workspace yet": Ask the PostBus team.

## WhatsApp shipment updates

- **Postbus-Whatsapp Notifications** ([page](/dashboard/integrations/postbus-whatsapp)): sends booked, in transit and delivered updates from the PostBus number.
- **Vachat** ([page](/dashboard/integrations/vachat)): sends from your own VaChat account. Paste your **Vachat API key**, click **Save**. While VaChat is connected, PostBus WhatsApp Notifications are paused.
- **Wati** ([page](/dashboard/integrations/wati)): enter **Client ID**, **API token** and **WhatsApp number**, click **Save and connect**, then choose an approved template for each order stage.

When PostBus has turned the wallet on, paid WhatsApp messages come out of it. Per-message prices: Ask the PostBus team.

## Support Center (chat with your buyers)

[Support Center](/dashboard/support) is your WhatsApp inbox for your own buyers, with **Inbox**, **Tickets** and **Settings**.

1. Click **Settings** (owners and admins) and switch on **Turn on Support**.
2. Choose **PostBus WhatsApp** (PostBus must allow it) or **Your WhatsApp** (paste your Vachat API key, then **Connect & use**). Only the owner can switch the number.

Free-text replies work for 24 hours after the customer's last message; after that, send an approved template. Packers can't see Support Center. Viewers can read chats but can't reply.
