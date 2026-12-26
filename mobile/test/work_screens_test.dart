import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:postbus_mobile/core/theme.dart';
import 'package:postbus_mobile/inventory/inventory_api.dart';
import 'package:postbus_mobile/inventory/inventory_screen.dart';
import 'package:postbus_mobile/more/more_screen.dart';
import 'package:postbus_mobile/packing/packing_api.dart';
import 'package:postbus_mobile/packing/packing_screen.dart';
import 'package:postbus_mobile/tracking/tracking_api.dart';
import 'package:postbus_mobile/tracking/tracking_screen.dart';

import 'fake_server.dart';

void main() {
  late FakeServer server;
  setUp(() => server = FakeServer());

  Future<void> show(WidgetTester tester, Widget screen, {Size size = const Size(1080, 3600)}) async {
    tester.view.physicalSize = size;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(MaterialApp(theme: buildTheme(Brightness.light), home: screen));
    await tester.pumpAndSettle();
  }

  group('more', () {
    testWidgets('lists only what the member may open', (tester) async {
      final opened = <MorePage>[];
      await show(tester, MoreScreen(permissions: const {'packing.scan'}, onOpen: opened.add));
      expect(find.text('Packing'), findsOneWidget);
      expect(find.text('Wallet'), findsOneWidget);
      expect(find.text('Tracking'), findsNothing);
      expect(find.text('Inventory'), findsNothing);
      await tester.tap(find.text('Wallet'));
      expect(opened, [MorePage.wallet]);
    });
  });

  group('tracking', () {
    Json parcel({List<Json> events = const []}) => {
      'id': 's1',
      'order_id': 'o1',
      'tracking_number': 'CX1IN',
      'orderNumber': '#101',
      'status': 'IN_TRANSIT',
      'events': events,
    };
    final scans = [
      {'event_description': 'Item booked', 'office_name': 'Kochi HO', 'occurred_at': '2026-12-20T05:00:00Z'},
      {'event_description': 'Item dispatched', 'office_name': 'Ernakulam NSH', 'occurred_at': '2026-12-21T05:00:00Z'},
    ];

    Future<List<String>> open(WidgetTester tester, {bool canRefresh = true}) async {
      final orders = <String>[];
      await show(
        tester,
        TrackingScreen(
          tracking: TrackingApi(server.api),
          changes: const Stream.empty(),
          canRefresh: canRefresh,
          onOpenOrder: orders.add,
        ),
      );
      return orders;
    }

    testWidgets('shows the newest scan, then every scan of the parcel', (tester) async {
      server.answers['GET tracking'] = {
        'items': [parcel(events: scans)],
      };
      final orders = await open(tester);
      expect(find.text('On the way'), findsOneWidget);
      expect(find.textContaining('Item dispatched · Ernakulam NSH'), findsOneWidget);
      await tester.tap(find.text('#101'));
      await tester.pumpAndSettle();
      final newest = tester.getTopLeft(find.text('Item dispatched')).dy;
      expect(newest, lessThan(tester.getTopLeft(find.text('Item booked')).dy));
      await tester.tap(find.text('Open order'));
      expect(orders, ['o1']);
    });

    testWidgets('searches by tracking number', (tester) async {
      server.answers['GET tracking'] = {'items': <Json>[]};
      await open(tester);
      await tester.enterText(find.byType(TextField), 'CX9');
      await tester.pump(const Duration(milliseconds: 400));
      await tester.pumpAndSettle();
      expect(server.asked.last, 'GET tracking?q=CX9');
      expect(find.text('No parcel matches "CX9".'), findsOneWidget);
    });

    testWidgets('asks India Post for new scans and shows its answer', (tester) async {
      server.answers['GET tracking'] = {
        'items': [parcel()],
      };
      server.answers['POST ndr-rto/s1/sync'] = {'updated': true, 'message': 'Tracking updated.'};
      await open(tester);
      await tester.tap(find.text('#101'));
      await tester.pumpAndSettle();
      expect(find.textContaining('may not have turned on tracking'), findsOneWidget);
      server.answers['GET tracking'] = {
        'items': [parcel(events: scans)],
      };
      await tester.tap(find.text('Check for new scans'));
      await tester.pumpAndSettle();
      expect(find.text('Tracking updated.'), findsOneWidget);
      expect(find.text('Item booked'), findsOneWidget);
    });
  });

  group('packing', () {
    late void Function(String) camera;
    Json day({int mine = 3, List<Json> recent = const []}) => {
      'day': '2026-12-26',
      'mine': mine,
      'team': 9,
      'recent': recent,
    };

    Future<void> open(WidgetTester tester) => show(
      tester,
      PackingScreen(
        packing: PackingApi(server.api),
        scanner: (onCode) {
          camera = onCode;
          return const SizedBox();
        },
      ),
    );

    setUp(() {
      server.answers['GET packing/today'] = day();
      server.answers['POST packing/scan'] = {
        'status': 'PACKED',
        'orderId': 'o1',
        'orderNumber': '#101',
        'barcode': 'CX1IN',
      };
      server.answers['POST packing/undo'] = {'ok': true};
    });

    testWidgets('a label held in view is sent once and counts', (tester) async {
      await open(tester);
      expect(find.text('3'), findsOneWidget);
      server.answers['GET packing/today'] = day(mine: 4);
      camera('CX1IN');
      camera('CX1IN');
      await tester.pumpAndSettle();
      camera('CX1IN');
      await tester.pumpAndSettle();
      expect(server.sent['POST packing/scan'], [
        {'code': 'CX1IN'},
      ]);
      expect(find.text('Packed'), findsOneWidget);
      expect(find.text('#101 · CX1IN'), findsOneWidget);
      expect(find.text('4'), findsOneWidget);
    });

    testWidgets('a cancelled order says not to send it', (tester) async {
      server.answers['POST packing/scan'] = {'status': 'CANCELLED', 'orderId': 'o1', 'orderNumber': '#101'};
      await open(tester);
      camera('CX1IN');
      await tester.pumpAndSettle();
      expect(find.text('Do not send. This order is cancelled.'), findsOneWidget);
    });

    testWidgets('an order packed before warns about a second parcel', (tester) async {
      server.answers['POST packing/scan'] = {
        'status': 'ALREADY_PACKED',
        'orderId': 'o1',
        'orderNumber': '#101',
        'packedByName': 'Ravi',
      };
      await open(tester);
      camera('CX1IN');
      await tester.pumpAndSettle();
      expect(find.text('Already packed'), findsOneWidget);
      expect(find.textContaining('By Ravi'), findsOneWidget);
    });

    testWidgets('a typed number works, and a lost answer can be tried again', (tester) async {
      server.answers['POST packing/scan'] = const Refusal.offline();
      await open(tester);
      await tester.enterText(find.byType(TextField), '101');
      await tester.tap(find.byTooltip('Mark packed'));
      await tester.pumpAndSettle();
      expect(find.text('Not saved'), findsOneWidget);
      expect(find.text('101'), findsOneWidget);
      server.answers['POST packing/scan'] = {'status': 'NOT_FOUND'};
      await tester.tap(find.byTooltip('Mark packed'));
      await tester.pumpAndSettle();
      expect(find.text('No order here matches 101.'), findsOneWidget);
    });

    testWidgets('only a scan from the last 15 minutes can be taken back', (tester) async {
      String ago(int minutes) => DateTime.now().toUtc().subtract(Duration(minutes: minutes)).toIso8601String();
      server.answers['GET packing/today'] = day(
        recent: [
          {'orderId': 'o1', 'orderNumber': '#101', 'occurredAt': ago(2)},
          {'orderId': 'o2', 'orderNumber': '#102', 'occurredAt': ago(40)},
        ],
      );
      await open(tester);
      expect(find.text('Undo'), findsOneWidget);
      await tester.tap(find.text('Undo'));
      await tester.pumpAndSettle();
      expect(server.sent['POST packing/undo'], [
        {'orderId': 'o1'},
      ]);
    });
  });

  group('inventory', () {
    Json product({int onHand = 12, int reserved = 2}) => {
      'id': 'p1',
      'name': 'Blue shirt',
      'sku': 'BS-1',
      'price': 499,
      'onHand': onHand,
      'reserved': reserved,
      'lowStockThreshold': 5,
      'active': true,
      'imageUrls': <String>[],
    };

    setUp(() {
      server.answers.addAll({
        'GET inventory/summary': {'totalProducts': 7, 'totalStock': 90, 'lowStock': 2, 'outOfStock': 1},
        'GET products': {
          'items': [product()],
          'total': 1,
        },
        'GET products/p1': product(),
        'GET inventory/movements': {
          'items': [
            {'quantityDelta': -2, 'reason': 'ORDER_COMMIT', 'balanceAfter': 12, 'createdAt': '2026-12-20T10:00:00Z'},
          ],
          'total': 1,
        },
        'POST products/p1/adjustments': product(onHand: 17),
      });
    });

    Future<void> open(WidgetTester tester, {bool canChange = true}) =>
        show(tester, InventoryScreen(inventory: InventoryApi(server.api), canChange: canChange));

    Future<void> openProduct(WidgetTester tester) async {
      await tester.tap(find.text('Blue shirt'));
      await tester.pumpAndSettle();
    }

    testWidgets('counts what can be sold and filters by stock', (tester) async {
      await open(tester);
      expect(find.text('10 in stock'), findsOneWidget);
      await tester.tap(find.text('Low stock 2'));
      await tester.pumpAndSettle();
      expect(server.asked.last, contains('stock=lowStock'));
    });

    testWidgets('adds stock and shows the new number', (tester) async {
      await open(tester);
      await openProduct(tester);
      expect(find.text('Order'), findsOneWidget);
      await tester.tap(find.text('Add stock'));
      await tester.pumpAndSettle();
      await tester.enterText(find.byType(TextField).first, '5');
      await tester.pump();
      expect(find.text('12 now, 17 after'), findsOneWidget);
      await tester.tap(find.text('Save'));
      await tester.pumpAndSettle();
      expect(server.sent['POST products/p1/adjustments'], [
        {'quantityDelta': 5},
      ]);
      expect(find.text('15 in stock'), findsOneWidget);
    });

    testWidgets('cannot remove more than there is', (tester) async {
      await open(tester);
      await openProduct(tester);
      await tester.tap(find.text('Remove stock'));
      await tester.pumpAndSettle();
      await tester.enterText(find.byType(TextField).first, '13');
      await tester.pump();
      expect(find.text('There are only 12.'), findsOneWidget);
      await tester.tap(find.text('Save'));
      await tester.pump();
      expect(server.sent['POST products/p1/adjustments'], isNull);
      await tester.enterText(find.byType(TextField).first, '3');
      await tester.pump();
      await tester.tap(find.text('Save'));
      await tester.pumpAndSettle();
      expect(server.sent['POST products/p1/adjustments'], [
        {'quantityDelta': -3},
      ]);
    });

    testWidgets('a lost answer is not saved a second time', (tester) async {
      server.answers['POST products/p1/adjustments'] = const Refusal.offline();
      await open(tester);
      await openProduct(tester);
      await tester.tap(find.text('Add stock'));
      await tester.pumpAndSettle();
      await tester.enterText(find.byType(TextField).first, '5');
      await tester.pump();
      server.answers['GET products/p1'] = product(onHand: 17);
      await tester.tap(find.text('Save'));
      await tester.pumpAndSettle();
      expect(find.text('Save'), findsNothing);
      expect(find.textContaining('Check the stock before changing it again'), findsOneWidget);
      expect(find.text('15 in stock'), findsOneWidget);
    });

    testWidgets('without rights stock can only be seen', (tester) async {
      await open(tester, canChange: false);
      await openProduct(tester);
      expect(find.text('Add stock'), findsNothing);
    });
  });
}
