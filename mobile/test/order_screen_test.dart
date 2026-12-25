import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:postbus_mobile/auth/session.dart';
import 'package:postbus_mobile/core/api_client.dart';
import 'package:postbus_mobile/core/theme.dart';
import 'package:postbus_mobile/orders/new_order/new_order_api.dart';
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
    'shippingAddress': {
      'name': 'Anjali',
      'phone': '9876543210',
      'line1': '12 MG Road',
      'city': 'Kochi',
      'state': 'Kerala',
      'pincode': '682001',
    },
    'lineItems': [
      {'id': 'l1', 'title': 'Soap', 'quantity': 1, 'weight_grams': 500},
    ],
  };
  int bookings = 0;
  http.Response Function()? onBook;

  http.Response reply(Object? data, [int status = 200, String message = 'OK']) => http.Response(
    jsonEncode({'success': status < 300, 'message': message, 'data': data, 'errors': []}),
    status,
    headers: {'content-type': 'application/json; charset=utf-8'},
  );

  final patches = <(String, Map<String, dynamic>)>[];

  late final client = ApiClient(
    baseUrl: 'https://example.test',
    readToken: ({bool refresh = false}) async => 't',
    client: MockClient((request) async {
      if (request.url.path.endsWith('shipment-presets')) return reply([]);
      if (request.method == 'PATCH') {
        final body = jsonDecode(request.body) as Map<String, dynamic>;
        patches.add((request.url.path, body));
        order = {
          ...order,
          'parcelWeightMode': 'manual',
          'parcelWeightGrams': body['boxWeightGrams'],
          'shipment': {
            'id': 's',
            'status': 'DRAFT',
            'length_cm': body['lengthCm'],
            'width_cm': body['widthCm'],
            'height_cm': body['heightCm'],
          },
        };
        return reply({});
      }
      if (request.method == 'POST') {
        bookings++;
        return onBook!();
      }
      return reply(order);
    }),
  );
  OrdersApi get api => OrdersApi(client);
}

Future<StreamController<void>> open(
  WidgetTester tester,
  FakeServer server, {
  Set<String>? permissions,
  String? problem,
}) async {
  final changes = StreamController<void>.broadcast();
  await tester.pumpWidget(
    MaterialApp(
      theme: buildTheme(Brightness.light),
      home: OrderScreen(
        orderId: 'o1',
        problem: problem,
        orders: server.api,
        newOrder: NewOrderApi(server.client),
        workspace: Workspace(id: 'w', name: 'Shop', permissions: permissions ?? {'orders.write', 'shipments.write'}),
        changes: changes.stream,
      ),
    ),
  );
  await tester.pumpAndSettle();
  return changes;
}

void main() {
  testWidgets('books after one confirmation and shows the tracking number when it arrives', (tester) async {
    final server = FakeServer();
    server.onBook = () {
      server.order = {
        ...server.order,
        'status': 'PROCESSING',
        'shipment': {'id': 's', 'status': 'QUEUED'},
      };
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

    server.order = {
      ...server.order,
      'status': 'BOOKED',
      'shipment': {'id': 's', 'status': 'BOOKED', 'barcode': 'EL123456789IN'},
    };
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

  testWidgets('shows the box and changes it', (tester) async {
    final server = FakeServer();
    server.order = {
      ...server.order,
      'parcelWeightMode': 'manual',
      'parcelWeightGrams': 600,
      'shipment': {'id': 's', 'status': 'DRAFT', 'lengthCm': 20, 'widthCm': 15, 'heightCm': 10},
    };
    await open(tester, server);
    expect(find.text('600 g · 20×15×10 cm'), findsOneWidget);
    final edit = find.descendant(
      of: find.ancestor(of: find.text('Parcel'), matching: find.byType(Card)),
      matching: find.text('Edit'),
    );
    await tester.ensureVisible(edit);
    await tester.tap(edit);
    await tester.pumpAndSettle();
    expect(find.widgetWithText(TextFormField, 'Weight with packing'), findsOneWidget);
    await tester.ensureVisible(find.text('Small Box'));
    await tester.tap(find.text('Small Box'));
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.text('Use this box'));
    await tester.tap(find.text('Use this box'));
    await tester.pumpAndSettle();
    expect(server.patches.single.$1, '/api/v1/orders/o1/dimensions');
    expect(server.patches.single.$2, {'lengthCm': 15, 'widthCm': 10, 'heightCm': 5, 'boxWeightGrams': 600});
    expect(find.text('600 g · 15×10×5 cm'), findsOneWidget);
  });

  testWidgets('shows why a new order was not booked', (tester) async {
    await open(tester, FakeServer(), problem: 'You have used all your orders.');
    expect(find.text('You have used all your orders.'), findsOneWidget);
    expect(find.text('Book with India Post'), findsOneWidget);
  });

  testWidgets('says when an order has no box yet', (tester) async {
    await open(tester, FakeServer());
    expect(find.text('500 g · your default box'), findsOneWidget);
  });

  testWidgets('a booked parcel cannot be changed', (tester) async {
    final server = FakeServer();
    server.order = {
      ...server.order,
      'status': 'BOOKED',
      'shipment': {'id': 's', 'status': 'BOOKED', 'length_cm': '20', 'width_cm': 15, 'height_cm': 10},
    };
    await open(tester, server);
    expect(find.text('500 g · 20×15×10 cm'), findsOneWidget);
    expect(find.text('Edit'), findsNothing);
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
