import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:postbus_mobile/core/theme.dart';
import 'package:postbus_mobile/orders/models.dart';
import 'package:postbus_mobile/orders/order_tile.dart';

double contrast(Color a, Color b) {
  final x = a.computeLuminance(), y = b.computeLuminance();
  return (math.max(x, y) + 0.05) / (math.min(x, y) + 0.05);
}

void main() {
  test('the phone bars show the app behind them', () {
    for (final brightness in Brightness.values) {
      expect(systemBars(brightness).systemNavigationBarColor, Colors.transparent);
      expect(buildTheme(brightness).appBarTheme.systemOverlayStyle, systemBars(brightness));
    }
  });

  for (final brightness in Brightness.values) {
    final theme = buildTheme(brightness), scheme = theme.colorScheme;

    test('text is readable in ${brightness.name}', () {
      final pairs = {
        'text on page': (scheme.onSurface, scheme.surface),
        'text on card': (scheme.onSurface, scheme.surfaceContainerLowest),
        'quiet text on page': (scheme.onSurfaceVariant, scheme.surface),
        'quiet text on card': (scheme.onSurfaceVariant, scheme.surfaceContainerLowest),
        'link on page': (scheme.primary, scheme.surface),
        'link on card': (scheme.primary, scheme.surfaceContainerLowest),
        'error on page': (scheme.error, scheme.surface),
        'error on card': (scheme.error, scheme.surfaceContainerLowest),
        'main button': (Colors.white, brand),
        'chosen option': (scheme.onSecondary, scheme.secondary),
        for (final tone in Tone.values) tone.name: (tone.ink(brightness), tone.back(brightness)),
      };
      for (final MapEntry(key: name, value: (ink, back)) in pairs.entries) {
        expect(contrast(ink, back), greaterThanOrEqualTo(4.5), reason: name);
      }
    });
  }

  test('an order to book never looks like an order that failed', () {
    expect(stageLook(OrderStage.toBook).tone, isNot(stageLook(OrderStage.failed).tone));
    expect(stageLook(OrderStage.booked).tone, isNot(stageLook(OrderStage.delivered).tone));
  });

  testWidgets('an order row fits a small phone with large text', (tester) async {
    tester.view.physicalSize = const Size(320, 640);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final order = Order.fromJson({
      'id': '1',
      'orderNumber': '#VERY-LONG-ORDER-NUMBER-104212345',
      'status': 'READY',
      'paymentStatus': 'COD',
      'totalAmount': 1234567,
      'createdAt': '2026-01-02T10:00:00Z',
      'shippingAddress': {'name': 'Meera Nair with a very long name', 'city': 'Thiruvananthapuram'},
    });
    await tester.pumpWidget(
      MaterialApp(
        theme: buildTheme(Brightness.light),
        builder: (context, child) => MediaQuery(
          data: MediaQuery.of(context).copyWith(textScaler: const TextScaler.linear(2)),
          child: child!,
        ),
        home: Scaffold(
          body: ListView(
            children: [OrderTile(order: order, onTap: () {})],
          ),
        ),
      ),
    );
    expect(tester.takeException(), isNull);
  });
}
