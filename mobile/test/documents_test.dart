import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:postbus_mobile/core/api_client.dart';
import 'package:postbus_mobile/core/theme.dart';
import 'package:postbus_mobile/documents/documents_api.dart';
import 'package:postbus_mobile/documents/documents_screen.dart';

const line = {
  'barcode': 'EL123456789IN',
  'orderNumber': '#7',
  'consignee': 'Anjali',
  'city': 'Kochi',
  'pincode': '682001',
};
const manifest = {'id': 'm1', 'number': 'MF-12', 'status': 'HANDED_OVER', 'shipmentCount': 1, 'date': '2026-12-24'};

final answers = <String, Object>{
  '/api/v1/labels': {
    'total': 1,
    'items': [
      {
        'indiaPostLabelId': 'l1',
        'packingLabelId': 'p1',
        'orderNumber': '#1042',
        'trackingNumber': 'EL123456789IN',
        'barcodeStatus': 'READY',
      },
    ],
  },
  '/api/v1/manifests': {
    'total': 1,
    'items': [manifest],
  },
  '/api/v1/manifests/m1': {
    ...manifest,
    'lines': [line],
  },
  '/api/v1/sales-invoices': {
    'total': 2,
    'items': [
      {'id': 's1', 'invoiceNumber': 'INV-1', 'status': 'ISSUED', 'grandTotalPaise': 179900, 'customerName': 'Anjali'},
      {'id': 's2', 'invoiceNumber': null, 'orderNumber': '#8', 'status': 'DRAFT', 'grandTotalPaise': 5050},
    ],
  },
  '/api/v1/invoices': {
    'total': 1,
    'items': [
      {'id': 'x1', 'invoiceNumber': 'SHP-9', 'status': 'READY', 'totalAmount': '850'},
    ],
  },
};

void main() {
  final asked = <Uri>[];
  late Set<String> broken;

  DocumentsApi api() => DocumentsApi(
    ApiClient(
      baseUrl: 'https://example.test',
      readToken: ({bool refresh = false}) async => 't',
      client: MockClient((request) async {
        asked.add(request.url);
        final path = request.url.path;
        if (broken.any(path.endsWith)) {
          return http.Response(jsonEncode({'success': false, 'message': 'India Post did not answer.'}), 502);
        }
        final data = answers[path];
        if (data == null) return http.Response.bytes(utf8.encode('%PDF-1.4 $path'), 200);
        return http.Response(jsonEncode({'success': true, 'data': data}), 200);
      }),
    ),
  );

  setUp(() {
    asked.clear();
    broken = {};
  });

  Future<void> open(WidgetTester tester, Set<String> permissions) async {
    await tester.pumpWidget(
      MaterialApp(
        theme: buildTheme(Brightness.light),
        home: DocumentsScreen(
          documents: api(),
          permissions: permissions,
          changes: const Stream<void>.empty(),
          onSettings: () {},
        ),
      ),
    );
    await tester.pumpAndSettle();
  }

  const all = {'labels.read', 'manifests.read', 'orders.read'};

  testWidgets('lists labels, manifests and both kinds of invoice', (tester) async {
    await open(tester, all);
    expect(find.text('#1042'), findsOneWidget);
    expect(find.text('Open label'), findsOneWidget);
    expect(find.text('Packing slip'), findsOneWidget);

    await tester.tap(find.text('Manifests'));
    await tester.pumpAndSettle();
    expect(find.text('Handed over'), findsOneWidget);
    await tester.tap(find.text('MF-12'));
    await tester.pumpAndSettle();
    expect(find.text('EL123456789IN'), findsOneWidget);
    expect(find.text('Anjali, Kochi 682001'), findsOneWidget);
    await tester.pageBack();
    await tester.pumpAndSettle();

    await tester.tap(find.text('Invoices'));
    await tester.pumpAndSettle();
    expect(find.text('₹1,799'), findsOneWidget);
    expect(find.text('Order #8'), findsOneWidget);
    await tester.tap(find.text('Shipping documents'));
    await tester.pumpAndSettle();
    expect(find.text('SHP-9'), findsOneWidget);
  });

  testWidgets('searches labels by order or tracking number', (tester) async {
    await open(tester, all);
    await tester.enterText(find.byType(TextField), '#1042');
    await tester.pump(const Duration(milliseconds: 400));
    await tester.pumpAndSettle();
    expect(asked.last.queryParameters['q'], '#1042');
  });

  testWidgets('shows only what the member may open', (tester) async {
    await open(tester, {'orders.read'});
    expect(find.text('Labels'), findsNothing);
    expect(find.text('Manifests'), findsNothing);
    expect(asked.every((url) => url.path == '/api/v1/sales-invoices'), isTrue);
  });

  testWidgets('fits a small phone with large text', (tester) async {
    tester.view.physicalSize = const Size(320 * 2, 568 * 2);
    tester.view.devicePixelRatio = 2;
    tester.platformDispatcher.textScaleFactorTestValue = 1.6;
    addTearDown(tester.view.reset);
    addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
    await open(tester, all);
    await tester.tap(find.text('Invoices'));
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
  });

  test('opens the PostBus label, never the India Post one', () async {
    await api().labelFile('l1');
    expect(asked.map((url) => url.path), ['/api/v1/labels/l1/shipping-slip']);
    broken = {'/shipping-slip'};
    await expectLater(api().labelFile('l1'), throwsA(isA<ApiException>()));
  });
}
