import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:postbus_mobile/core/api_client.dart';
import 'package:postbus_mobile/core/theme.dart';
import 'package:postbus_mobile/dashboard/dashboard_api.dart';
import 'package:postbus_mobile/dashboard/dashboard_screen.dart';
import 'package:postbus_mobile/orders/orders_api.dart';
import 'package:shared_preferences/shared_preferences.dart';

class FakeServer {
  int toBook = 12;
  bool truncated = false, down = false;
  final asked = <Uri>[];

  Map<String, dynamic> metric(int value, [num? change]) => {'value': value, 'change': change};

  Object? answer(Uri url) => switch (url.path) {
    '/api/v1/dashboard/kpis' => {'orders': metric(1240, 12.4), 'failed': metric(2)},
    '/api/v1/dashboard/pipeline' => {
      'stages': [
        {'key': 'BOOKED', 'count': 3},
        {'key': 'SHIPPED', 'count': 82},
        {'key': 'IN_TRANSIT', 'count': 18},
        {'key': 'DELIVERED', 'count': 7},
      ],
    },
    '/api/v1/dashboard/analytics' => {
      'truncated': truncated,
      'today': {'orders': 1, 'revenue': 850},
      'month': {'orders': 9, 'revenue': 125000.4},
      'series': {
        'month': [
          {'label': '1', 'orders': 1, 'revenue': 5000},
          {'label': '2', 'orders': 0, 'revenue': 0},
          {'label': '3', 'orders': 8, 'revenue': 120000},
        ],
      },
    },
    _ => {
      'total': toBook,
      'items': [
        {'id': 'o1', 'orderNumber': '#1042', 'status': 'IMPORTED', 'paymentStatus': 'COD', 'totalAmount': 850},
      ],
    },
  };

  late final client = ApiClient(
    baseUrl: 'https://example.test',
    readToken: ({bool refresh = false}) async => 't',
    client: MockClient((request) async {
      asked.add(request.url);
      if (down) throw http.ClientException('offline');
      return http.Response(
        jsonEncode({'success': true, 'data': answer(request.url), 'errors': []}),
        200,
        headers: {'content-type': 'application/json; charset=utf-8'},
      );
    }),
  );

  int count(String path) => asked.where((url) => url.path.endsWith(path)).length;
}

Future<({StreamController<void> changes, List<OrderTab> tabs})> open(WidgetTester tester, FakeServer server) async {
  final changes = StreamController<void>.broadcast();
  final tabs = <OrderTab>[];
  await tester.pumpWidget(
    MaterialApp(
      theme: buildTheme(Brightness.light),
      home: DashboardScreen(
        title: 'My shop',
        workspaceId: 'w',
        dashboard: DashboardApi(server.client),
        orders: OrdersApi(server.client),
        changes: changes.stream,
        onOpen: (_) {},
        onShowTab: tabs.add,
        onSettings: () {},
      ),
    ),
  );
  await tester.pumpAndSettle();
  return (changes: changes, tabs: tabs);
}

void main() {
  setUp(() => SharedPreferences.setMockInitialValues({}));

  void tall(WidgetTester tester) {
    tester.view.physicalSize = const Size(400, 1600);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
  }

  testWidgets('shows what to book, the totals, the order value and the latest orders', (tester) async {
    tall(tester);
    final page = await open(tester, FakeServer());
    expect(find.text('12'), findsOneWidget);
    expect(find.text('orders to book'), findsOneWidget);
    expect(find.text('1,240'), findsOneWidget);
    expect(find.text('12% more than the 7 days before'), findsOneWidget);
    expect(find.text('85'), findsOneWidget);
    expect(find.text('₹1,25,000'), findsOneWidget);
    expect(find.text('#1042'), findsOneWidget);

    await tester.tap(find.text('orders to book'));
    await tester.tap(find.text('Delivered'));
    expect(page.tabs, [OrderTab.toBook, OrderTab.delivered]);
  });

  testWidgets('a new order updates the count without adding up the year again', (tester) async {
    tall(tester);
    final server = FakeServer();
    final page = await open(tester, server);
    server.toBook = 13;
    page.changes.add(null);
    await tester.pumpAndSettle();
    expect(find.text('13'), findsOneWidget);
    expect(server.count('analytics'), 1);
  });

  testWidgets('changing the days asks for that many days', (tester) async {
    tall(tester);
    final server = FakeServer();
    await open(tester, server);
    await tester.tap(find.text('30 days'));
    await tester.pumpAndSettle();
    final url = server.asked.lastWhere((url) => url.path.endsWith('kpis'));
    final gap = DateTime.parse(
      '${url.queryParameters['to']}T00:00:00Z',
    ).difference(DateTime.parse('${url.queryParameters['from']}T00:00:00Z'));
    expect(gap.inDays, 29);
    expect(find.text('12% more than the 30 days before'), findsOneWidget);
  });

  testWidgets('touching a bar tells that day', (tester) async {
    tall(tester);
    await open(tester, FakeServer());
    final hint = find.textContaining('Touch a bar');
    await tester.tapAt(tester.getBottomLeft(hint) + const Offset(4, 60));
    await tester.pump();
    expect(find.text('Day 1: ₹5,000, 1 order'), findsOneWidget);
  });

  testWidgets('never shows amounts the server could not add up fully', (tester) async {
    tall(tester);
    await open(tester, FakeServer()..truncated = true);
    expect(find.textContaining('too many orders'), findsOneWidget);
    expect(find.text('₹1,25,000'), findsNothing);
  });

  testWidgets('offline shows the last numbers and says so', (tester) async {
    tall(tester);
    final server = FakeServer();
    await open(tester, server);
    await tester.pumpWidget(const SizedBox());
    server.down = true;
    await open(tester, server);
    expect(find.text('12'), findsOneWidget);
    expect(find.textContaining('Some numbers may be old'), findsOneWidget);
  });

  testWidgets('fits a small phone with large text, also with nothing to book', (tester) async {
    tester.view.physicalSize = const Size(320 * 2, 568 * 2);
    tester.view.devicePixelRatio = 2;
    tester.platformDispatcher.textScaleFactorTestValue = 1.6;
    addTearDown(tester.view.reset);
    addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
    await open(tester, FakeServer()..toBook = 0);
    expect(find.text('Nothing waiting to be booked'), findsOneWidget);
    for (var i = 0; i < 6; i++) {
      await tester.drag(find.byType(ListView), const Offset(0, -350));
      await tester.pumpAndSettle();
    }
    expect(tester.takeException(), isNull);
  });
}
