import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:postbus_mobile/alerts/alert_service.dart';
import 'package:postbus_mobile/alerts/alert_settings.dart';
import 'package:postbus_mobile/core/theme.dart';
import 'package:postbus_mobile/orders/live_sync.dart';
import 'package:postbus_mobile/orders/models.dart';
import 'package:postbus_mobile/orders/orders_api.dart';
import 'package:postbus_mobile/orders/orders_screen.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'fake_server.dart';

Json order(int n, {String status = 'READY', String payment = 'COD', String? shipment}) => {
  'id': 'o$n',
  'orderNumber': '#$n',
  'status': status,
  'paymentStatus': payment,
  'totalAmount': 100 + n,
  'shippingAddress': {'name': 'Customer $n', 'city': 'Kochi'},
  if (shipment != null) 'shipment': {'id': 's$n', 'status': shipment},
};

class Shop {
  Shop(this.orders) {
    server.answers['GET orders'] = () {
      final page = int.parse(Uri.parse('/${server.asked.last.split(' ').last}').queryParameters['page']!);
      return {'items': orders.skip((page - 1) * 20).take(20).toList(), 'total': orders.length};
    };
    server.answers['POST bookings/validate'] = () => {
      'rows': [
        for (final id in checked.last) {'orderId': id, 'valid': !bad.contains(id)},
      ],
      'issues': [
        for (final id in checked.last)
          if (bad.contains(id))
            {
              'orderId': id,
              'field': 'receiver_mobile_no',
              'value': '',
              'error': 'receiver_mobile_no is required.',
              'category': 'SHOPIFY_DATA',
            },
      ],
    };
    server.answers['POST bookings/queue'] = () => {'queued': booked.last.length};
  }

  List<Json> orders;
  final bad = <String>{};
  final opened = <String>[];
  final server = FakeServer();
  List<List<Object?>> _ids(String name) => [for (final body in server.sent[name] ?? <Json>[]) body['orderIds'] as List];
  List<List<Object?>> get checked => _ids('POST bookings/validate');
  List<List<Object?>> get booked => _ids('POST bookings/queue');

  Future<void> open(WidgetTester tester, {bool canBook = true}) async {
    SharedPreferences.setMockInitialValues({});
    final prefs = await SharedPreferences.getInstance();
    final api = OrdersApi(server.api);
    await tester.pumpWidget(
      MaterialApp(
        theme: buildTheme(Brightness.light),
        home: OrdersScreen(
          title: 'Orders',
          orders: api,
          live: LiveSync(workspaceId: 'w', orders: api, alerts: AlertService(prefs, AlertSettings(prefs))),
          canBook: canBook,
          onOpen: (Order order) async => opened.add(order.id),
          onSettings: () {},
          onNew: () {},
        ),
      ),
    );
    await tester.pumpAndSettle();
  }
}

void main() {
  testWidgets('selects orders, checks them, and books only the ready ones', (tester) async {
    final shop = Shop([order(1), order(2, payment: 'PAID'), order(3)])..bad.add('o3');
    await shop.open(tester);

    await tester.longPress(find.text('#1'));
    await tester.pumpAndSettle();
    expect(find.text('1 selected'), findsOneWidget);
    await tester.tap(find.text('#2'));
    await tester.tap(find.text('#3'));
    await tester.pumpAndSettle();
    expect(shop.opened, isEmpty, reason: 'a tap picks while selecting');

    await tester.tap(find.text('Check and book 3'));
    await tester.pumpAndSettle();
    expect(shop.checked.single, unorderedEquals(['o1', 'o2', 'o3']));
    expect(shop.booked, isEmpty, reason: 'checking must not book');
    expect(find.text('Customer phone is missing.'), findsOneWidget);
    expect(find.textContaining('1 cash on delivery'), findsOneWidget);

    await tester.tap(find.text('Book 2 now'));
    await tester.pumpAndSettle();
    expect(shop.booked.single, unorderedEquals(['o1', 'o2']));
    expect(find.text('2 orders sent to India Post.'), findsOneWidget);
    expect(find.text('Orders'), findsOneWidget, reason: 'selecting is over');
  });

  testWidgets('an order being booked cannot be picked', (tester) async {
    final shop = Shop([order(1, status: 'PROCESSING', shipment: 'QUEUED'), order(2)]);
    await shop.open(tester);
    await tester.tap(find.text('Select'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('#1'));
    await tester.pumpAndSettle();
    expect(find.text('0 selected'), findsOneWidget);
    await tester.tap(find.text('Select all'));
    await tester.pumpAndSettle();
    expect(find.text('1 selected'), findsOneWidget);
  });

  testWidgets('an order a teammate books meanwhile leaves the selection', (tester) async {
    final shop = Shop([order(1), order(2)]);
    await shop.open(tester);
    await tester.longPress(find.text('#1'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('#2'));
    await tester.pumpAndSettle();
    shop.orders = [order(1, status: 'PROCESSING', shipment: 'BOOKING'), order(2)];
    await tester.fling(find.text('#2'), const Offset(0, 400), 1000);
    await tester.pumpAndSettle();
    expect(find.text('1 selected'), findsOneWidget);
    expect(find.text('Check and book 1'), findsOneWidget);
    await tester.tap(find.byTooltip('Stop selecting'));
    await tester.pumpAndSettle();
    expect(find.text('Select'), findsOneWidget);
  });

  testWidgets('select all reads further pages and stops at 100', (tester) async {
    final shop = Shop([for (var n = 1; n <= 130; n++) order(n)]);
    await shop.open(tester);
    await tester.tap(find.text('Select'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Select all'));
    await tester.pumpAndSettle();
    expect(find.text('100 selected'), findsOneWidget);
    expect(find.textContaining('100 orders at a time'), findsOneWidget);
  });

  testWidgets('a lost answer never sends again', (tester) async {
    final shop = Shop([order(1), order(2)]);
    shop.server.answers['POST bookings/queue'] = const Refusal.offline();
    await shop.open(tester);
    await tester.tap(find.text('Select'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Select all'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Check and book 2'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Book 2 now'));
    await tester.pumpAndSettle();
    expect(find.textContaining('may still have gone through'), findsOneWidget);
    expect(find.textContaining('now'), findsNothing);
    await tester.tap(find.text('Go to the orders'));
    await tester.pumpAndSettle();
    expect(shop.booked, hasLength(1));
    expect(find.text('Orders'), findsOneWidget);
  });

  testWidgets('a refusal is shown and leads to a new check', (tester) async {
    final shop = Shop([order(1)]);
    shop.server.answers['POST bookings/queue'] = const Refusal(402, 'You have used all your orders.');
    await shop.open(tester);
    await tester.longPress(find.text('#1'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Check and book 1'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Book 1 now'));
    await tester.pumpAndSettle();
    expect(find.text('You have used all your orders.'), findsOneWidget);
    await tester.tap(find.text('Check again'));
    await tester.pumpAndSettle();
    expect(shop.checked, hasLength(2));
    expect(shop.booked, hasLength(1));
    expect(find.text('Book 1 now'), findsOneWidget);
  });

  testWidgets('opening a problem order checks again on return', (tester) async {
    final shop = Shop([order(1)])..bad.add('o1');
    await shop.open(tester);
    await tester.longPress(find.text('#1'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Check and book 1'));
    await tester.pumpAndSettle();
    shop.bad.clear();
    await tester.tap(find.text('Customer phone is missing.'));
    await tester.pumpAndSettle();
    expect(shop.opened, ['o1']);
    expect(find.text('Book 1 now'), findsOneWidget);
  });

  testWidgets('a member who may not book cannot select', (tester) async {
    final shop = Shop([order(1)]);
    await shop.open(tester, canBook: false);
    expect(find.text('Select'), findsNothing);
    await tester.longPress(find.text('#1'));
    await tester.pumpAndSettle();
    expect(find.textContaining('selected'), findsNothing);
  });

  testWidgets('fits a small phone with large text', (tester) async {
    tester.view
      ..physicalSize = const Size(320, 568)
      ..devicePixelRatio = 1;
    tester.platformDispatcher.textScaleFactorTestValue = 1.6;
    addTearDown(tester.view.reset);
    addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
    final shop = Shop([for (var n = 1; n <= 12; n++) order(n)])..bad.addAll(['o2', 'o3']);
    await shop.open(tester);
    await tester.tap(find.text('Select'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Select all'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Check and book 12'));
    await tester.pumpAndSettle();
    await tester.drag(find.byType(Scrollable).last, const Offset(0, -900));
    await tester.pumpAndSettle();
    expect(find.text('Book 10 now'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
}
