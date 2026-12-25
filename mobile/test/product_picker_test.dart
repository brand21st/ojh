import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:postbus_mobile/core/api_client.dart';
import 'package:postbus_mobile/core/theme.dart';
import 'package:postbus_mobile/orders/new_order/draft.dart';
import 'package:postbus_mobile/orders/new_order/new_order_api.dart';
import 'package:postbus_mobile/orders/new_order/product_picker.dart';

const soap = Product(id: 'p1', name: 'Soap', price: 120, weightGrams: 100, stock: 12, codAdvancePercent: 20);
const shirt = Product(id: 'p2', name: 'Shirt', price: 499.5, stock: 0);

void main() {
  DraftItem? picked;
  setUp(() => picked = null);

  Future<void> open(WidgetTester tester, Future<List<Product>> Function(String)? search) async {
    await tester.pumpWidget(
      MaterialApp(
        theme: buildTheme(Brightness.light),
        home: Builder(
          builder: (context) => TextButton(
            onPressed: () async => picked = await showProductPicker(context, search: search),
            child: const Text('open'),
          ),
        ),
      ),
    );
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
  }

  testWidgets('lists products and returns the chosen one', (tester) async {
    await open(tester, (_) async => [soap, shirt]);
    expect(find.textContaining('₹120'), findsOneWidget);
    expect(find.textContaining('12 in stock'), findsOneWidget);
    expect(find.textContaining('Out of stock'), findsOneWidget);
    await tester.tap(find.text('Soap'));
    await tester.pumpAndSettle();
    expect(picked!.productId, 'p1');
    expect(picked!.unitPrice, 120);
    expect(picked!.weightGrams, 100);
    expect(picked!.codAdvancePercent, 20);
    expect(picked!.quantity, 1);
  });

  testWidgets('an item out of stock can still be picked', (tester) async {
    await open(tester, (_) async => [shirt]);
    await tester.tap(find.text('Shirt'));
    await tester.pumpAndSettle();
    expect(picked!.productId, 'p2');
  });

  testWidgets('waits for typing to stop and ignores older answers', (tester) async {
    final asked = <String>[];
    final slow = Completer<List<Product>>();
    await open(tester, (search) {
      asked.add(search);
      return switch (search) {
        's' => slow.future,
        'sh' => Future.value([shirt]),
        _ => Future.value(const []),
      };
    });
    await tester.enterText(find.byType(TextField), 's');
    await tester.pump(const Duration(milliseconds: 200));
    expect(asked, ['']);
    await tester.pump(const Duration(milliseconds: 200));
    await tester.enterText(find.byType(TextField), 'sh');
    await tester.pump(const Duration(milliseconds: 400));
    slow.complete([soap]);
    await tester.pumpAndSettle();
    expect(asked, ['', 's', 'sh']);
    expect(find.text('Shirt'), findsOneWidget);
    expect(find.text('Soap'), findsNothing);
  });

  testWidgets('a failed list can be tried again', (tester) async {
    var fail = true;
    await open(tester, (_) async => fail ? throw ApiException('No internet connection.') : [soap]);
    expect(find.text('No internet connection.'), findsOneWidget);
    fail = false;
    await tester.tap(find.text('Try again'));
    await tester.pumpAndSettle();
    expect(find.text('Soap'), findsOneWidget);
  });

  testWidgets('types an item that is not in the inventory', (tester) async {
    await open(tester, (_) async => [soap]);
    await tester.tap(find.text('Type an item'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Add item'));
    await tester.pumpAndSettle();
    expect(find.text('Enter the item name.'), findsOneWidget);
    expect(find.text('Enter the price.'), findsOneWidget);
    await tester.enterText(find.widgetWithText(TextFormField, 'Item name'), 'Gift box');
    await tester.enterText(find.widgetWithText(TextFormField, 'Price'), '250.50');
    await tester.tap(find.text('Add item'));
    await tester.pumpAndSettle();
    expect(picked!.productId, isNull);
    expect(picked!.title, 'Gift box');
    expect(picked!.unitPrice, 250.5);
    expect(picked!.weightGrams, 0);
  });

  testWidgets('without the inventory it opens on the typed item', (tester) async {
    await open(tester, null);
    expect(find.text('Add item'), findsOneWidget);
    expect(find.text('Search products'), findsNothing);
  });
}
