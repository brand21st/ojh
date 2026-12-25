# New Order in the Mobile App Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A seller creates an order on the phone (address filled by AI, products, payment, box from saved presets), then saves it or books it, and always knows whether a new order will make a sound.

**Architecture:** App only. Every endpoint already exists on live, so there is no server change, migration or deploy. A plain `OrderDraft` holds the form and builds the request; `NewOrderApi` talks to the server; one screen with two pickers (product, box) edits the draft. The box picker is reused on existing orders.

**Tech Stack:** Flutter 3.41.6, Dart, `http`, `uuid` (already a dependency), `flutter_test` with `MockClient`.

**Spec:** the user's request of 2026-12-25, in full: "when comes new order - sound play, and , create manuel order creation with ai address, and line items  products add option in the order , address add , shipment , box add option with saved presets."

How each part is read:

| Request | Built as |
|---|---|
| sound when an order comes | The chime already works (checked on the test phone 2026-12-25). Task 1 shows when it is silenced and why. App closed: "Needs the user" below. |
| manual order creation | "New order" button on Orders, one screen (Tasks 2, 6) |
| AI address | Paste a message, AI fills the address (Tasks 3, 4) |
| line items, products | Pick from inventory or type an item (Task 5) |
| address add | Address fields with PIN lookup (Task 4) |
| shipment, box, saved presets | Box picker: saved sizes, standard sizes, own size, save as preset. On new and existing orders (Tasks 7, 8) |

## Global Constraints

- Work in `C:/pb-mobile` on `feat/mobile-app`; all paths below are under `mobile/`. Never commit `.next-staging-mobile/` or `config/*.json` other than `example.json`.
- Tests: `flutter test`. Lint: `dart analyze` must print "No issues found!". Format: `dart format -l 120 <changed files only>`.
- Commit trailer: `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`. Push only when the user says so.
- The test phone is signed in to the user's REAL account. Never create an order, book, save a preset or use AI on it. Try those only against local staging or a mock.
- Limits (server's own): weight 1–35000 g; length 14–150, width 9–150, height 1–150 cm; preset name 1–40 characters; at most 12 presets; AI text at most 4000 characters; mobile number `^[6-9]\d{9}$`; PIN `^[1-9]\d{5}$`; address line at most 80 characters.
- Service codes: `SP_INLAND_PARCEL` "Speed Post Parcel Domestic", `BUSINESS_PARCEL` "Business Parcel".
- Payment choices: `PAID` "Paid", `COD` "Cash on delivery", `PARTIAL` "Part paid".
- No address checks or warnings about address quality. Plain words on screen.
- "New order" shows only with `orders.write`; "Create and book" only with `shipments.write` as well; the inventory list only with `products.read`.

## Review Focus

1. **The connection drops while creating.** The order may exist. Trying again must open that order, never make a second one or a second booking. (Task 3)
2. **AI misses some fields, or the seller already typed some.** Only fields AI found change; nothing typed is wiped by an empty answer. (Task 4)
3. **An inventory product changes price or is COD-disabled.** The server uses its own price and refuses blocked payment types; the app shows the server's reason and keeps the form. (Task 6)
4. **Back is pressed with a half-filled form.** Ask before throwing it away. (Task 6)
5. **A slow PIN lookup answers after the PIN was changed.** The late answer is ignored. (Task 4)

## File Structure

- Create `lib/orders/new_order/draft.dart`: `OrderDraft`, `DraftItem`, `ParcelBox`; totals, checks, request body. No Flutter imports.
- Create `lib/orders/new_order/new_order_api.dart`: all server calls for this feature.
- Create `lib/orders/address_fields.dart`: address inputs, shared by the new order and the existing edit sheet.
- Create `lib/orders/new_order/ai_address_card.dart`, `product_picker.dart`, `new_order_screen.dart`.
- Create `lib/orders/box_picker.dart`: used by new and existing orders.
- Modify `lib/orders/edit_sheets.dart`, `models.dart`, `orders_api.dart`, `orders_screen.dart`, `order_screen.dart`, `lib/alerts/settings_screen.dart`, `alert_settings.dart`, `lib/app.dart`.

---

### Task 1: Say when the order sound is off

**Files:** Modify `lib/alerts/alert_settings.dart`, `lib/alerts/settings_screen.dart`. Test `test/alert_settings_test.dart` (create).

**Interfaces:** Produces `String? AlertSettings.silentReason(DateTime now)`: null when a new order plays the chime now.

- [ ] **Step 1: Write the failing tests** (times are UTC; quiet hours are India time)

```dart
// Defaults: sound on, quiet off
expect(settings.silentReason(DateTime.utc(2026, 12, 25, 17)), isNull);
// Quiet on 22:00-07:00; 17:00 UTC is 10:30 PM India
expect(settings.silentReason(DateTime.utc(2026, 12, 25, 17)), 'Quiet hours are on now. New orders make no sound until 7:00 AM.');
expect(settings.silentReason(DateTime.utc(2026, 12, 25, 10)), isNull);
// Sound off wins over quiet hours
expect(settings.silentReason(DateTime.utc(2026, 12, 25, 17)), 'Sound is off. New orders arrive silently.');
```

- [ ] **Step 2: Run** `flutter test test/alert_settings_test.dart`. Expected: fails, `silentReason` not defined.
- [ ] **Step 3: Implement `silentReason`** using `isQuiet`; show it above "Send a test alert" in the settings screen, with `Icons.volume_off_outlined`. Nothing shows when null.
- [ ] **Step 4: Run** the test again. Expected: PASS.
- [ ] **Step 5: Commit** "Say when the new order sound is off in the mobile app."

### Task 2: The order draft

**Files:** Create `lib/orders/new_order/draft.dart`. Test `test/order_draft_test.dart`.

**Interfaces:** Consumes `Address` from `models.dart`. Produces:

```dart
enum DraftPayment { paid('PAID', 'Paid'), cod('COD', 'Cash on delivery'), partial('PARTIAL', 'Part paid') } // code, label
class DraftItem { final String? productId; final String title; final int quantity; final num unitPrice, codAdvancePercent; final int weightGrams; DraftItem copyWith({int? quantity}); }
class ParcelBox { final int weightGrams; final num lengthCm, widthCm, heightCm; final String serviceCode; final String? presetId; String? get problem; String get sizeLabel; } // "20×15×10 cm"
class OrderDraft {
  OrderDraft({required this.requestId}); // uuid, fixed for the life of the form
  final String requestId; Address address; List<DraftItem> items; DraftPayment payment;
  num amountPaid; num extraCod; ParcelBox? box; String serviceCode;
  num get total; int get itemsWeight; num get collect; bool get isEmpty;
  String? get problem;                         // first thing to fix, or null
  Map<String, Object?> toJson({required bool book});
}
```

- [ ] **Step 1: Write the failing tests**
  - `total` of 2 × ₹499.50 and 1 × ₹1 is `1000`; `itemsWeight` of 2 × 250 g is `500`.
  - `collect`: PAID `0`; COD with `extraCod` 50 is `1050`; PARTIAL with `amountPaid` 300 is `700`. When every item is from inventory, COD first takes off each line's `codAdvancePercent` (₹1000 at 20% collects `800`); one typed item switches that off, as on the server.
  - `problem`, in this order: no item gives `'Add at least one item.'`; PARTIAL with 0 paid gives `'Enter how much the customer already paid.'`; PARTIAL with paid ≥ total gives `'The amount paid must be less than the order total.'`; a bad box gives the box's message; otherwise null.
  - `ParcelBox.problem`: 13 cm long gives `'Length must be between 14 and 150 cm.'`; 0 g gives `'Weight must be between 1 and 35000 grams.'`; width and height likewise.
  - `toJson(book: true)`: `customer` is the address name and phone; `shippingAddress` has `country: 'IN'`; `billingSameAsShipping: true`; an inventory item sends only `productId` and `quantity`; a typed item sends `title`, `quantity`, `unitPrice`, `weightGrams`; `createShipment: true`; `shipment` has weight, size and `serviceCode`, and no `action`; `metadata` is `{'appRequestId': requestId}`.
  - `toJson(book: false)`: `shipment.action` is `'processing'`. Without a box, `shipment` has only `serviceCode` (and `action`).
  - `amountPaid` is sent only for PARTIAL and `extraCodCharge` only for COD.
- [ ] **Step 2: Run** `flutter test test/order_draft_test.dart`. Expected: fails to compile.
- [ ] **Step 3: Implement `draft.dart`.** `processing` saves the order and its box as a draft shipment without contacting India Post, the same as the website's "Processing" button.
- [ ] **Step 4: Run** again. Expected: PASS.
- [ ] **Step 5: Commit** "Add the order draft for creating orders in the mobile app."

### Task 3: Server calls, safe against duplicates

**Files:** Create `lib/orders/new_order/new_order_api.dart`. Test `test/new_order_api_test.dart`.

**Interfaces:** Consumes `OrderDraft`, `ApiClient`, `ApiException.outcomeUnknown`. Produces:

```dart
class Product { final String id, name; final String? sku, imageUrl; final num price, codAdvancePercent; final int weightGrams, stock; }
class BoxPreset { final String id, name; final ParcelBox box; }
class AiAddress { final Address address; final int creditsLeft; }
class NewOrderDefaults { final DraftPayment? payment; final num extraCod; final List<({String code, String label})> services; final String serviceCode; }
class NewOrderApi {
  Future<List<Product>> products(String search);          // GET products?active=true&pageSize=50&q=
  Future<List<BoxPreset>> presets();                      // GET shipment-presets
  Future<BoxPreset> savePreset(String name, ParcelBox box); // POST shipment-presets
  Future<void> deletePreset(String id);                   // DELETE shipment-presets/{id}
  Future<void> usedPreset(String id);                     // POST shipment-presets/{id}/use, failure ignored
  Future<AiAddress> readAddress(String text, String key); // POST orders/whatsapp-parse {text, idempotencyKey}
  Future<({String city, String state})?> place(String pin); // GET auth/pincode?pincode= , first office
  Future<NewOrderDefaults> defaults();                    // GET order-defaults + GET integrations/india-post
  Future<String> create(OrderDraft draft, {required bool book}); // order id
}
class CreateUnknown implements Exception {}               // sent, but no proof either way
```

- [ ] **Step 1: Write the failing tests** with `MockClient`:
  - `create` posts `draft.toJson` to `/api/v1/orders` and returns `data.id`.
  - The POST fails with 502, then `GET orders?source=MANUAL&pageSize=5` lists `o1`, `o2` and `GET orders/o2` has `metadata.appRequestId` equal to the draft's id: `create` returns `'o2'` and only one POST was made.
  - The POST fails with 502 and nothing matches: throws `CreateUnknown`. Calling `create` again looks for the order **before** posting; when it is now found, no second POST is made.
  - A 422 answer throws `ApiException` with the server's message, with no lookup.
  - `defaults()`: one saved contract `BUSINESS_PARCEL` gives exactly that service; no contracts gives both services; `bookingServiceOverride` wins over `defaultServiceCode`; if the India Post call fails, both services and `SP_INLAND_PARCEL`.
  - `products` reads `onHand - reserved` as `stock` and the first of `imageUrls`.
- [ ] **Step 2: Run** `flutter test test/new_order_api_test.dart`. Expected: fails to compile.
- [ ] **Step 3: Implement.** On `outcomeUnknown`: wait 3 seconds (`Duration` injectable, zero in tests), look for the order, then throw `CreateUnknown` and remember that the next `create` for this `requestId` must look first.
- [ ] **Step 4: Run** again. Expected: PASS.
- [ ] **Step 5: Commit** "Add order creation calls that never create an order twice."

### Task 4: Address fields and AI

**Files:** Create `lib/orders/address_fields.dart`, `lib/orders/new_order/ai_address_card.dart`. Modify `lib/orders/edit_sheets.dart` (`showEditAddress` uses the shared fields). Test `test/address_fields_test.dart`; `test/order_screen_test.dart` must still pass.

**Interfaces:** Consumes `NewOrderApi.place`, `readAddress`. Produces:

```dart
class AddressController { AddressController([Address? initial]); Address get value; void fill(Address found); bool get isEmpty; void dispose(); }
class AddressFields extends StatelessWidget { const AddressFields({required AddressController controller, Future<({String city, String state})?> Function(String pin)? place}); }
class AiAddressCard extends StatefulWidget { const AiAddressCard({required Future<AiAddress> Function(String text, String key) read, required void Function(Address) onFound}); }
```

- [ ] **Step 1: Write the failing tests**
  - `fill` with only name and PIN keeps the typed `line1`, and replaces the name.
  - Typing PIN `682001` calls `place` once and fills City "Ernakulam", State "Kerala". When `place` for the first PIN answers after a second PIN was typed, the first answer is ignored. When `place` fails, nothing changes and no error shows.
  - After `fill` with a PIN, a city found by AI is kept.
  - AI card: button "Fill with AI" is disabled while the text is empty or a call is running; a success clears the text and shows `'Filled. Check it before saving. 41 AI credits left.'`; an answer with no fields shows `'No address found in that text. Type it below.'`; an `ApiException` shows its message and keeps the text.
  - Each press uses a new uuid key, except a retry of the same text after `outcomeUnknown`, which reuses it so one credit is charged.
- [ ] **Step 2: Run** `flutter test test/address_fields_test.dart`. Expected: fails to compile.
- [ ] **Step 3: Implement.** Reuse the labels and checks now in `showEditAddress`; add the line limit. The card has a paste button (`Clipboard.getData`) and the title "Paste the customer's message".
- [ ] **Step 4: Run** `flutter test`. Expected: all pass.
- [ ] **Step 5: Commit** "Fill the address with AI and PIN lookup in the mobile app."

### Task 5: Product picker

**Files:** Create `lib/orders/new_order/product_picker.dart`. Test `test/product_picker_test.dart`.

**Interfaces:** Consumes `Product`, `DraftItem`. Produces `Future<DraftItem?> showProductPicker(BuildContext context, {Future<List<Product>> Function(String search)? search})`: `search` is null without `products.read`, and then only the typed item form shows.

- [ ] **Step 1: Write the failing tests**
  - Lists products with name, price and `'12 in stock'` or `'Out of stock'`; tapping one returns a `DraftItem` with its `productId`, price, weight, COD advance and quantity 1. Out of stock can still be picked, as on the website.
  - Typing waits 350 ms and then searches; an older slow answer never replaces a newer one.
  - "Type an item" needs a name (`'Enter the item name.'`) and a price; weight is optional; it returns a `DraftItem` without `productId`.
  - `search: null` opens straight on the typed form.
- [ ] **Step 2: Run** `flutter test test/product_picker_test.dart`. Expected: fails to compile.
- [ ] **Step 3: Implement** as a full-height bottom sheet, matching the sheets in `edit_sheets.dart`.
- [ ] **Step 4: Run** again. Expected: PASS.
- [ ] **Step 5: Commit** "Pick products for a new order in the mobile app."

### Task 6: New order screen

**Files:** Create `lib/orders/new_order/new_order_screen.dart`. Modify `lib/orders/orders_screen.dart` (`onNew`, a `FloatingActionButton.extended` "New order"), `lib/app.dart` (open the screen; after creating, replace it with the order). Test `test/new_order_screen_test.dart`.

**Interfaces:** Consumes everything above. Produces `NewOrderScreen({required NewOrderApi api, required Workspace workspace, required void Function(String orderId) onCreated, Widget? banner})`; `OrdersScreen.onNew` is `VoidCallback?`, null hides the button.

Order on screen: AI card, address, items with − / + and remove, payment, box row ("Not set. PostBus uses your default box." until Task 7), service choice (only when there are two), total. Bottom bar: "Create and book" and "Save, book later".

- [ ] **Step 1: Write the failing tests**
  - Filling the address, adding an item and pressing "Save, book later" makes one POST with `action: 'processing'` and calls `onCreated` with the id.
  - "Create and book" first shows a sheet with the name, PIN, weight and amount to collect, and "India Post charges apply."; "Not yet" sends nothing.
  - An empty form shows the field messages and sends nothing; two fast taps on the button send one POST.
  - A 422 (`'Shirt does not support COD orders.'`) shows that message and keeps every field.
  - `CreateUnknown` shows `'No answer from PostBus. The order may have been saved. Check Orders, or press again: it will not be created twice.'`
  - Back with a filled form asks "Leave without saving?"; back with an empty form just leaves.
  - Without `shipments.write` only "Save, book later" shows. Saved defaults set COD and the extra charge.
  - Fits 320×568 at text scale 1.6 with no overflow.
- [ ] **Step 2: Run** `flutter test test/new_order_screen_test.dart`. Expected: fails to compile.
- [ ] **Step 3: Implement.** A price from inventory is shown but not editable, because the server uses its own.
- [ ] **Step 4: Run** `flutter test` and `dart analyze`. Expected: all pass, no issues.
- [ ] **Step 5: Commit** "Create orders in the mobile app."

### Task 7: Box picker with saved presets

**Files:** Create `lib/orders/box_picker.dart`. Modify `new_order_screen.dart` (box row opens it). Test `test/box_picker_test.dart`.

**Interfaces:** Consumes `BoxPreset`, `ParcelBox`, `NewOrderApi`. Produces `Future<ParcelBox?> showBoxPicker(BuildContext context, {required NewOrderApi api, ParcelBox? current, required int suggestedWeight, required List<String> services, required String serviceCode, bool canSave = true})`. The caller copies the returned `serviceCode` to the draft.

Standard sizes (cm), as on the website: Small Box 15×10×5, Medium Box 20×15×10, Apparel / Polybag 25×20×5, Large Box 30×25×15.

- [ ] **Step 1: Write the failing tests**
  - Saved presets come first with name, size and weight; tapping one fills size, weight and service (the service only when the workspace has it, else the current one stays), and "Use this box" returns it with `presetId` and calls `usedPreset`.
  - A standard size fills only the size and keeps the weight. Changing any number afterwards clears `presetId`.
  - Weight starts at `current`, else `suggestedWeight`, else empty.
  - Width 8 shows `'Width must be between 9 and 150 cm.'` and does not close.
  - "Save this size" asks for a name (max 40), adds it to the list and selects it. The server's messages for a repeated name or a 13th preset are shown. With 12 presets the button is replaced by `'You have 12 saved sizes. Remove one to save another.'`
  - Removing a preset asks first, because the whole team shares them.
  - If presets fail to load, standard and own sizes still work, with "Try again".
- [ ] **Step 2: Run** `flutter test test/box_picker_test.dart`. Expected: fails to compile.
- [ ] **Step 3: Implement**, and connect the box row in the new order screen.
- [ ] **Step 4: Run** `flutter test`. Expected: all pass.
- [ ] **Step 5: Commit** "Choose the box from saved sizes in the mobile app."

### Task 8: Box on existing orders

**Files:** Modify `lib/orders/models.dart` (`Shipment` gains `num? lengthCm, widthCm, heightCm; String? serviceCode`, read from camelCase or snake_case), `lib/orders/orders_api.dart`, `lib/orders/order_screen.dart` ("Parcel weight" becomes "Parcel": weight and box, one Edit). Test `test/order_screen_test.dart`, `test/models_test.dart`.

**Interfaces:** Consumes `showBoxPicker`. Produces `Future<void> OrdersApi.saveBox(Order order, ParcelBox box)`: PATCH `/api/v1/shipments/{id}` when the order has a shipment, else `/api/v1/orders/{id}/dimensions`; body `lengthCm, widthCm, heightCm, boxWeightGrams, presetId`.

- [ ] **Step 1: Write the failing tests**
  - `saveBox` uses each of the two addresses in the right case.
  - An unbooked order shows `'600 g · 20×15×10 cm'`; Edit opens the picker with those values; saving reloads the order.
  - A booked order shows the parcel without Edit; so does a member without `orders.write`.
- [ ] **Step 2: Run** `flutter test test/order_screen_test.dart test/models_test.dart`. Expected: the new tests fail.
- [ ] **Step 3: Implement;** remove `showEditWeight` and `saveWeight` if nothing uses them.
- [ ] **Step 4: Run** `flutter test` and `dart analyze`. Expected: all pass, no issues.
- [ ] **Step 5: Commit** "Set the box on existing orders in the mobile app."

### Task 9: Check it on the phone

- [ ] **Step 1:** Local staging server with mock India Post, app built with `config/staging.json`: create with AI (or the rules reader when no AI key is set), an inventory item and a preset, once "Save, book later" and once "Create and book"; book the saved one afterwards. Expected: two orders, one booking each, box sizes as chosen.
- [ ] **Step 2:** On staging, turn the network off right after pressing create, then on, then press again. Expected: one order.
- [ ] **Step 3:** On staging, insert a store order while the app is on screen and again in the background. Expected: chime and vibration each time; inside quiet hours, a silent alert and the note from Task 1.
- [ ] **Step 4:** Build with `config/production.json`, install over the current app, and only LOOK on the user's account: New order opens, products and presets load, nothing is created or saved.
- [ ] **Step 5:** Update `README.md` (creating orders) and commit.

## Needs the user

- **Sound with the app closed or the phone asleep** needs Firebase: a free Google project made by the user, its four values in the config file, `FIREBASE_SERVICE_ACCOUNT` on the server, and a task calling `/api/cron/mobile-alerts` every minute. The code for this is already live.
- One real store order while the app is open, to hear the first live alert. None has arrived since the app was signed in.

## Not in this plan

- Adding or removing items on an order that already exists: the server has no such action, and store orders must match Shopify or WooCommerce.
- A separate billing address, customer email, live postage estimate, and adding a typed item to the inventory. The website has these.
