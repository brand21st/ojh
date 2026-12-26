import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:postbus_mobile/auth/session.dart';
import 'package:postbus_mobile/core/api_client.dart';
import 'package:postbus_mobile/core/theme.dart';
import 'package:postbus_mobile/orders/order_screen.dart';
import 'package:postbus_mobile/orders/orders_api.dart';

class FakeServer {
  Map<String, dynamic> order = {
    'id': 'o1',
    'orderNumber': '#1042',
    'status': 'IMPORTED',
    'paymentStatus': 'COD',
    'totalAmount': 850,
    'codAmount': 850,
    'shippingAddress': {'name': 'Anjali', 'phone': '9876543210', 'line1': '12 MG Road', 'city': 'Kochi', 'state': 'Kerala', 'pincode': '682001'},
    'lineItems': [
      {'id': 'l1', 'title': 'Soap', 'quantity': 1, 'weight_grams': 500}
    ],
  };
  int bookings = 0;
  http.Response Function()? onBook;

  http.Response reply(Object? data, [int status = 200, String message = 'OK']) => http.Response(
      jsonEncode({'success': status < 300, 'message': message, 'data': data, 'errors': []}), status,
      headers: {'content-type': 'application/json; charset=utf-8'});

  OrdersApi get api => OrdersApi(ApiClient(
        baseUrl: 'https://example.test',
        readToken: ({bool refresh = false}) async => 't',
        client: MockClient((request) async {
          if (request.method == 'POST') {
            bookings++;
            return onBook!();
          }
          return reply(order);
        }),
      ));
}

Future<StreamController<void>> open(WidgetTester tester, FakeServer server, {Set<String>? permissions}) async {
  final changes = StreamController<void>.broadcast();
  await tester.pumpWidget(MaterialApp(
    theme: buildTheme(Brightness.light),
    home: OrderScreen(
      orderId: 'o1',
      orders: server.api,
      workspace: Workspace(id: 'w', name: 'Shop', permissions: permissions ?? {'orders.write', 'shipments.write'}),
      changes: changes.stream,
    ),
  ));
  await tester.pumpAndSettle();
  return changes;
}

void main() {
  testWidgets('books after one confirmation and shows the tracking number when it arrives', (tester) async {
    final server = FakeServer();
    server.onBook = () {
      server.order = {...server.order, 'status': 'PROCESSING', 'shipment': {'id': 's', 'status': 'QUEUED'}};
      return server.reply({'queued': 1});
    };
    final changes = await open(tester, server);

    await tester.tap(find.text('Book with India Post'));
    await tester.pumpAndSettle();
    expect(find.text('Collect ₹850', findRichText: true, skipOffstage: false), findsNothing);
    expect(find.textContaining('Collect ₹850'), findsOneWidget);
    await tester.tap(find.text('Book now'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 500));
    expect(server.bookings, 1);
    expect(find.text('Booking'), findsOneWidget);
    expect(find.text('Book with India Post'), findsNothing);

    server.order = {...server.order, 'status': 'BOOKED', 'shipment': {'id': 's', 'status': 'BOOKED', 'barcode': 'EL123456789IN'}};
    changes.add(null);
    await tester.pumpAndSettle();
    expect(find.text('EL123456789IN'), findsOneWidget);
  });

  testWidgets('does not book when the seller backs out', (tester) async {
    final server = FakeServer();
    await open(tester, server);
    await tester.tap(find.text('Book with India Post'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Not yet'));
    await tester.pumpAndSettle();
    expect(server.bookings, 0);
  });

  testWidgets('shows why PostBus refused and lets the seller try again', (tester) async {
    final server = FakeServer();
    server.onBook = () => server.reply(null, 409, 'Connect India Post first.');
    await open(tester, server);
    await tester.tap(find.text('Book with India Post'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Book now'));
    await tester.pumpAndSettle();
    expect(find.text('Connect India Post first.'), findsOneWidget);
    expect(find.text('Book with India Post'), findsOneWidget);
  });

  testWidgets('a view-only member cannot book or edit', (tester) async {
    await open(tester, FakeServer(), permissions: {'orders.read'});
    expect(find.text('Book with India Post'), findsNothing);
    expect(find.text('Edit'), findsNothing);
  });

  testWidgets('fits a small phone with large text', (tester) async {
    tester.view.physicalSize = const Size(320 * 2, 568 * 2);
    tester.view.devicePixelRatio = 2;
    tester.platformDispatcher.textScaleFactorTestValue = 1.6;
    addTearDown(tester.view.reset);
    addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
    await open(tester, FakeServer());
    expect(tester.takeException(), isNull);
  });
}
