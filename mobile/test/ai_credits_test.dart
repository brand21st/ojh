import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:postbus_mobile/auth/session.dart';
import 'package:postbus_mobile/core/theme.dart';
import 'package:postbus_mobile/money/money_api.dart';
import 'package:postbus_mobile/money/payments.dart';
import 'package:postbus_mobile/orders/new_order/new_order_api.dart';
import 'package:postbus_mobile/orders/new_order/new_order_screen.dart';

import 'fake_server.dart';
import 'money_screens_test.dart' show order, walletJson;
import 'payments_test.dart' show FakeCheckout;

Json creditsJson(int left, {bool wallet = true}) => {
  'remaining': left,
  'walletBilled': wallet,
  'packages': [
    {'id': 'c1', 'credits': 500, 'pricePaise': 10000, 'isRecommended': true},
  ],
};

void main() {
  late FakeServer server;

  setUp(() {
    server = FakeServer();
    server.answers.addAll({
      'GET ai-credits': creditsJson(42),
      'GET wallet': walletJson(),
      'POST wallet/recharge': order,
      'POST wallet/recharge/verify': {'status': 'CREDITED'},
      'POST billing/ai-credits/checkout': order,
      'POST billing/verify': {'verified': true},
      'POST orders/whatsapp-parse': {
        'fields': {'name': 'Asha', 'phone': '9876543210', 'line1': 'House 4', 'city': 'Kochi', 'pincode': '682001'},
        'creditsRemaining': 41,
      },
    });
  });

  Future<void> open(
    WidgetTester tester, {
    Set<String> permissions = const {'orders.write', 'orders.read', 'org.billing'},
  }) async {
    tester.view.physicalSize = const Size(1080, 4000);
    addTearDown(tester.view.reset);
    await tester.pumpWidget(
      MaterialApp(
        theme: buildTheme(Brightness.light),
        home: NewOrderScreen(
          api: NewOrderApi(server.api),
          workspace: Workspace(id: 'w', name: 'Shop', permissions: permissions),
          onCreated: (_, _) {},
          money: MoneyApi(server.api),
          payments: Payments(server.api, FakeCheckout(), wait: Duration.zero),
        ),
      ),
    );
    await tester.pumpAndSettle();
  }

  FilledButton fill(WidgetTester tester) =>
      tester.widget<FilledButton>(find.widgetWithText(FilledButton, 'Fill with AI'));

  testWidgets('shows the credits left and counts down after a read', (tester) async {
    await open(tester);
    expect(find.text('42 AI credits left'), findsOneWidget);
    expect(find.text('Recharge wallet'), findsNothing);
    await tester.enterText(find.byType(TextField).first, 'Asha, House 4, Kochi 682001');
    await tester.pump();
    await tester.tap(find.text('Fill with AI'));
    await tester.pumpAndSettle();
    expect(find.text('41 AI credits left'), findsOneWidget);
  });

  testWidgets('at 0 the wallet is recharged right there, and the typed order stays', (tester) async {
    server.answers['GET ai-credits'] = creditsJson(0);
    await open(tester);
    await tester.enterText(find.byType(TextField).first, 'Asha, House 4');
    await tester.pump();
    expect(find.text('No AI credits left.'), findsOneWidget);
    expect(fill(tester).onPressed, isNull);
    await tester.tap(find.text('Recharge wallet'));
    await tester.pumpAndSettle();
    server.answers['GET ai-credits'] = creditsJson(2118);
    await tester.tap(find.text('Pay ₹500'));
    await tester.pumpAndSettle();
    expect(server.sent['POST wallet/recharge'], [
      {'amountPaise': 50000},
    ]);
    expect(find.text('2,118 AI credits left'), findsOneWidget);
    expect(find.text('Asha, House 4'), findsOneWidget);
    expect(fill(tester).onPressed, isNotNull);
  });

  testWidgets('a workspace without the wallet buys a pack of credits', (tester) async {
    server.answers['GET ai-credits'] = creditsJson(0, wallet: false);
    await open(tester);
    await tester.tap(find.text('Buy AI credits'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Pay ₹100'));
    await tester.pumpAndSettle();
    expect(server.sent['POST billing/ai-credits/checkout'], [
      {'packageId': 'c1'},
    ]);
  });

  testWidgets('a team member is told who can add more', (tester) async {
    server.answers['GET ai-credits'] = creditsJson(0);
    await open(tester, permissions: {'orders.write', 'orders.read'});
    expect(find.text('Recharge wallet'), findsNothing);
    expect(find.textContaining('Ask the workspace owner'), findsOneWidget);
  });

  testWidgets('a wallet on hold is not sent to payment', (tester) async {
    server.answers['GET ai-credits'] = creditsJson(0);
    server.answers['GET wallet'] = walletJson(status: 'FROZEN');
    await open(tester);
    await tester.tap(find.text('Recharge wallet'));
    await tester.pumpAndSettle();
    expect(find.textContaining('on hold'), findsOneWidget);
    expect(server.sent['POST wallet/recharge'], isNull);
  });

  testWidgets('no count is shown when it cannot be read, and AI still works', (tester) async {
    server.answers['GET ai-credits'] = const Refusal(500, 'busy');
    await open(tester);
    expect(find.textContaining('AI credits left'), findsNothing);
    await tester.enterText(find.byType(TextField).first, 'Asha');
    await tester.pump();
    expect(fill(tester).onPressed, isNotNull);
  });
}
