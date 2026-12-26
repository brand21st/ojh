import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:postbus_mobile/core/theme.dart';
import 'package:postbus_mobile/inventory/inventory_api.dart';
import 'package:postbus_mobile/inventory/inventory_screen.dart';
import 'package:postbus_mobile/money/billing_screen.dart';
import 'package:postbus_mobile/money/money_api.dart';
import 'package:postbus_mobile/money/payments.dart';
import 'package:postbus_mobile/money/top_up.dart';
import 'package:postbus_mobile/money/wallet_screen.dart';
import 'package:postbus_mobile/more/more_screen.dart';
import 'package:postbus_mobile/packing/packing_api.dart';
import 'package:postbus_mobile/packing/packing_screen.dart';
import 'package:postbus_mobile/tracking/tracking_api.dart';
import 'package:postbus_mobile/tracking/tracking_screen.dart';

import 'fake_server.dart';
import 'payments_test.dart' show FakeCheckout;

/// Long, realistic answers for every new page.
FakeServer busyShop() {
  Json plan(String id, String name, int paise, int orders) => {
    'id': id,
    'name': name,
    'monthlyPricePaise': paise,
    'yearlyPricePaise': paise * 10,
    'monthlyOrderLimit': orders,
    'features': ['Shopify order sync', 'Label and barcode workflows', 'Invoices', 'Tracking page', 'Analytics'],
  };
  final now = DateTime.now().toUtc();
  String ago(Duration time) => now.subtract(time).toIso8601String();
  final parcels = [
    for (final (index, status) in const ['OUT_FOR_DELIVERY', 'NDR', 'DELIVERED', 'BOOKED', 'RTO_IN_TRANSIT'].indexed)
      {
        'id': 's$index',
        'order_id': 'o$index',
        'tracking_number': 'CX07525065${index}IN',
        'orderNumber': '#VEY-10${index}4',
        'status': status,
        'lastTrackedAt': ago(const Duration(hours: 1)),
        'events': status == 'BOOKED'
            ? <Json>[]
            : [
                {
                  'event_description': 'Item dispatched to the delivery office',
                  'office_name': 'Ernakulam National Sorting Hub',
                  'occurred_at': ago(const Duration(hours: 5)),
                },
                {
                  'event_description': 'Item booked',
                  'office_name': 'Kochi Head Office',
                  'occurred_at': ago(const Duration(days: 1)),
                },
              ],
      },
  ];
  return FakeServer()
    ..answers.addAll({
      'GET wallet': {
        'walletStatus': 'ACTIVE',
        'availableMicros': '24350000',
        'reservedMicros': '2300000',
        'monthSpendMicros': '1843500000',
        'lowBalance': true,
        'canRecharge': true,
        'recharge': {
          'presetsPaise': [10000, 25000, 50000, 100000, 200000],
          'minPaise': 10000,
          'maxPaise': 5000000,
          'gstRateBps': 1800,
        },
      },
      'GET wallet/transactions': {
        'entries': [
          for (final (service, label, micros) in const [
            ('whatsapp', 'WhatsApp message', '-1150000'),
            ('ai', 'AI address reading', '-200000'),
            (null, 'Wallet recharge', '423730000'),
          ])
            {
              'type': 'X',
              'service': service,
              'label': label,
              'description': 'Order #VEY-1044, delivered to the customer',
              'amountMicros': micros,
              'balanceAfterMicros': '24350000',
              'date': ago(const Duration(hours: 3)),
            },
        ],
        'total': 3,
      },
      'GET billing/subscription': {
        'configured': true,
        'plan': plan('p1', 'Starter', 49900, 500),
        'subscription': {'status': 'ACTIVE', 'billingCycle': 'monthly', 'currentPeriodEnd': '2027-01-10T10:00:00Z'},
        'autopay': {'available': true, 'on': false},
        'usage': {'quantity': 412, 'limit': 500},
      },
      'GET billing/plans': {
        'plans': [
          plan('p1', 'Starter', 49900, 500),
          plan('p2', 'Pro', 99900, 2000),
          plan('p3', 'Business', 249900, 10000),
        ],
        'gstInclusiveLabel': true,
      },
      'GET ai-credits': {'remaining': 121, 'walletBilled': true, 'packages': <Json>[]},
      'GET tracking': {'items': parcels},
      'GET packing/today': {
        'mine': 37,
        'team': 128,
        'recent': [
          {
            'orderId': 'o1',
            'orderNumber': '#VEY-1044',
            'barcode': 'CX075250651IN',
            'occurredAt': ago(const Duration(minutes: 2)),
          },
          {
            'orderId': 'o2',
            'orderNumber': '#VEY-1034',
            'barcode': 'CX075250652IN',
            'occurredAt': ago(const Duration(hours: 2)),
          },
        ],
      },
      'GET inventory/summary': {'totalProducts': 48, 'totalStock': 1290, 'lowStock': 4, 'outOfStock': 2},
      'GET products': {
        'items': [
          for (final (name, onHand) in const [
            ('Handwoven cotton kurta, long sleeve - M / Indigo', 42),
            ('Brass lamp', 3),
            ('Spice box', 0),
          ])
            {
              'id': name,
              'name': name,
              'sku': 'SKU-$onHand',
              'price': 1499,
              'onHand': onHand,
              'reserved': 0,
              'lowStockThreshold': 5,
            },
        ],
        'total': 3,
      },
      'GET inventory/movements': {
        'items': [
          {
            'quantityDelta': -2,
            'reason': 'ORDER_COMMIT',
            'balanceAfter': 42,
            'createdAt': ago(const Duration(hours: 9)),
          },
          {
            'quantityDelta': 30,
            'reason': 'ADJUSTMENT',
            'note': 'New batch from the weaver',
            'balanceAfter': 44,
            'createdAt': ago(const Duration(days: 3)),
          },
        ],
        'total': 2,
      },
    });
}

Map<String, Widget Function()> newPages() {
  final server = busyShop(), money = MoneyApi(server.api), payments = Payments(server.api, FakeCheckout());
  const everything = {'org.billing', 'orders.read', 'tracking.read', 'packing.scan', 'products.read'};
  final parcel = Parcel.fromJson(((server.answers['GET tracking']! as Json)['items'] as List).first as Json);
  final item = StockItem.fromJson(((server.answers['GET products']! as Json)['items'] as List).first as Json);
  return {
    'more': () => MoreScreen(permissions: everything, onOpen: (_) {}),
    'wallet': () => WalletScreen(money: money, payments: payments),
    'billing': () => BillingScreen(money: money, payments: payments, permissions: everything),
    'tracking': () =>
        TrackingScreen(tracking: TrackingApi(server.api), changes: const Stream.empty(), canRefresh: true),
    'parcel': () =>
        ParcelScreen(parcel: parcel, tracking: TrackingApi(server.api), canRefresh: true, onOpenOrder: (_) {}),
    'packing': () => PackingScreen(packing: PackingApi(server.api), scanner: (_) => const SizedBox()),
    'inventory': () => InventoryScreen(inventory: InventoryApi(server.api), canChange: true),
    'product': () => ProductScreen(item: item, inventory: InventoryApi(server.api), canChange: true),
    'recharge': () => Builder(
      builder: (context) => Scaffold(
        body: Center(
          child: TextButton(
            onPressed: () async {
              final wallet = await money.wallet();
              if (context.mounted) await showRechargeSheet(context, payments: payments, limits: wallet.limits);
            },
            child: const Text('open'),
          ),
        ),
      ),
    ),
  };
}

void main() {
  for (final MapEntry(key: name, value: page) in newPages().entries) {
    testWidgets('$name fits a small phone with large text', (tester) async {
      tester.view
        ..physicalSize = const Size(320, 640)
        ..devicePixelRatio = 1;
      tester.platformDispatcher.textScaleFactorTestValue = 1.6;
      addTearDown(tester.view.reset);
      addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
      await tester.pumpWidget(MaterialApp(theme: buildTheme(Brightness.light), home: page()));
      await tester.pumpAndSettle();
      if (name == 'recharge') {
        await tester.tap(find.text('open'));
        await tester.pumpAndSettle();
      }
      for (var i = 0; i < 6; i++) {
        await tester.drag(find.byType(Scrollable).last, const Offset(0, -400));
        await tester.pumpAndSettle();
      }
      expect(tester.takeException(), isNull);
    });
  }
}
