import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:postbus_mobile/core/theme.dart';
import 'package:postbus_mobile/money/billing_screen.dart';
import 'package:postbus_mobile/money/money_api.dart';
import 'package:postbus_mobile/money/payments.dart';
import 'package:postbus_mobile/money/wallet_screen.dart';

import 'fake_server.dart';
import 'payments_test.dart' show FakeCheckout;

Json walletJson({String available = '120000000', bool can = true, String status = 'ACTIVE', bool low = false}) => {
  'walletStatus': status,
  'balanceMicros': available,
  'availableMicros': available,
  'monthSpendMicros': '3400000',
  'lowBalance': low,
  'recharge': {
    'presetsPaise': [10000, 50000, 100000],
    'minPaise': 10000,
    'maxPaise': 1000000,
    'gstRateBps': 1800,
  },
  'canRecharge': can,
};

const order = {'keyId': 'k', 'razorpayOrderId': 'order_1', 'amountPaise': 50000, 'currency': 'INR'};

void main() {
  late FakeServer server;
  late FakeCheckout checkout;

  setUp(() {
    server = FakeServer();
    checkout = FakeCheckout();
    server.answers.addAll({
      'GET wallet': walletJson(),
      'GET wallet/transactions': {
        'entries': [
          {
            'id': '1',
            'date': '2026-12-20T10:00:00Z',
            'type': 'DEBIT',
            'label': 'WhatsApp message',
            'service': 'whatsapp',
            'amountMicros': '-1150000',
            'balanceAfterMicros': '120000000',
          },
        ],
        'total': 1,
      },
      'GET wallet/recharges': {
        'recharges': [
          {
            'id': 'r1',
            'amountPaise': 50000,
            'status': 'PAID',
            'createdAt': '2026-12-20T10:00:00Z',
            'invoiceNumber': 'INV-1',
          },
          {'id': 'r2', 'amountPaise': 10000, 'status': 'CREATED', 'createdAt': '2026-12-19T10:00:00Z'},
        ],
        'total': 2,
      },
      'POST wallet/recharge': order,
      'POST wallet/recharge/verify': {'status': 'CREDITED'},
    });
  });

  Payments payments() => Payments(server.api, checkout, wait: Duration.zero);

  Future<void> show(WidgetTester tester, Widget screen) async {
    await tester.pumpWidget(MaterialApp(theme: buildTheme(Brightness.light), home: screen));
    await tester.pumpAndSettle();
  }

  Future<void> openWallet(WidgetTester tester) =>
      show(tester, WalletScreen(money: MoneyApi(server.api), payments: payments()));

  testWidgets('the wallet shows the balance and what it was spent on', (tester) async {
    await openWallet(tester);
    expect(find.text('₹120'), findsOneWidget);
    expect(find.text('WhatsApp message'), findsOneWidget);
    expect(find.text('−₹1.15'), findsOneWidget);
    await tester.tap(find.text('Recharges'));
    await tester.pumpAndSettle();
    expect(find.text('Paid'), findsOneWidget);
    expect(find.text('Not finished'), findsOneWidget);
    expect(find.text('Open invoice'), findsOneWidget);
  });

  testWidgets('recharging pays the chosen amount and reads the balance again', (tester) async {
    await openWallet(tester);
    await tester.tap(find.text('Recharge'));
    await tester.pumpAndSettle();
    expect(find.text('₹423.73'), findsOneWidget);
    await tester.tap(find.text('₹1,000'));
    await tester.pump();
    server.answers['GET wallet'] = walletJson(available: '967460000');
    await tester.tap(find.text('Pay ₹1,000'));
    await tester.pumpAndSettle();
    expect(server.sent['POST wallet/recharge'], [
      {'amountPaise': 100000},
    ]);
    expect(find.text('Wallet recharged.'), findsOneWidget);
    expect(find.text('₹967.46'), findsOneWidget);
  });

  testWidgets('an amount outside the limits cannot be paid', (tester) async {
    await openWallet(tester);
    await tester.tap(find.text('Recharge'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), '50');
    await tester.pump();
    expect(find.text('The smallest recharge is ₹100.'), findsOneWidget);
    await tester.tap(find.text('Pay'));
    await tester.pump();
    expect(checkout.opened, isEmpty);
  });

  testWidgets('money taken but not confirmed tells the seller not to pay again', (tester) async {
    server.answers['POST wallet/recharge/verify'] = {'status': 'PENDING'};
    await openWallet(tester);
    await tester.tap(find.text('Recharge'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Pay ₹500'));
    await tester.pumpAndSettle();
    expect(find.textContaining('Do not pay again'), findsOneWidget);
  });

  testWidgets('only the owner is offered a recharge, and an empty or held wallet says so', (tester) async {
    server.answers['GET wallet'] = walletJson(available: '0', can: false, low: true);
    await openWallet(tester);
    expect(find.text('Recharge'), findsNothing);
    expect(find.text('Only the workspace owner can recharge.'), findsOneWidget);
    expect(find.textContaining('stop until you recharge'), findsOneWidget);
    server.answers['GET wallet'] = walletJson(status: 'FROZEN');
    await tester.pumpWidget(const SizedBox());
    await openWallet(tester);
    expect(find.text('Recharge'), findsNothing);
    expect(find.textContaining('on hold'), findsOneWidget);
  });

  group('billing', () {
    Json plan(String id, String name, int monthly) => {
      'id': id,
      'name': name,
      'monthlyPricePaise': monthly,
      'yearlyPricePaise': monthly * 10,
      'monthlyOrderLimit': 500,
      'features': ['Up to 500 orders per billing period', 'Invoices'],
    };

    Json subscription({bool on = false, bool available = true, String status = 'ACTIVE', bool ended = false}) => {
      'configured': true,
      'plan': plan('p1', 'Starter', 49900),
      'subscription': {
        'status': status,
        'billingCycle': 'monthly',
        'currentPeriodEnd': '2099-01-10T10:00:00Z',
        'coverageEnded': ended,
      },
      'autopay': {'available': available, 'on': on, 'status': on ? 'active' : null, 'amountPaise': on ? 49900 : null},
      'usage': {'quantity': 120, 'limit': 500},
    };

    setUp(() {
      server.answers.addAll({
        'GET billing/subscription': subscription(),
        'GET billing/plans': {
          'plans': [plan('p1', 'Starter', 49900), plan('p2', 'Pro', 99900)],
          'gstInclusiveLabel': true,
        },
        'GET ai-credits': {
          'remaining': 40,
          'walletBilled': false,
          'packages': [
            {'id': 'c1', 'credits': 500, 'pricePaise': 10000, 'isRecommended': true},
          ],
        },
        'POST billing/subscribe': order,
        'POST billing/autopay': {'keyId': 'k', 'razorpaySubscriptionId': 'sub_1', 'amountPaise': 99900},
        'POST billing/verify': {'verified': true},
        'POST billing/autopay/verify': {'ok': true},
        'POST billing/autopay/stop': {'ok': true},
      });
    });

    Future<void> open(WidgetTester tester, {Set<String> permissions = const {'org.billing', 'orders.read'}}) async {
      tester.view.physicalSize = const Size(1080, 5000);
      addTearDown(tester.view.reset);
      await show(tester, BillingScreen(money: MoneyApi(server.api), payments: payments(), permissions: permissions));
    }

    testWidgets('shows the plan, orders used and AI credits', (tester) async {
      await open(tester);
      expect(find.text('Active'), findsOneWidget);
      expect(find.text('120 of 500 orders used'), findsOneWidget);
      expect(find.text('40 left'), findsOneWidget);
    });

    testWidgets('a monthly plan repeats, or can be paid for one month', (tester) async {
      await open(tester);
      expect(find.text('Pay for one month only'), findsNothing); // Already paid for this plan.
      await tester.tap(find.text('Pro'));
      await tester.pump();
      await tester.tap(find.text('Pay for one month only'));
      await tester.pumpAndSettle();
      expect(server.sent['POST billing/subscribe'], [
        {'planId': 'p2', 'billingCycle': 'monthly'},
      ]);
      expect(find.textContaining('₹999 every month. First payment on 10 Jan 2099.'), findsOneWidget);
      await tester.tap(find.text('Start monthly payments'));
      await tester.pumpAndSettle();
      expect(server.sent['POST billing/autopay'], [
        {'planId': 'p2'},
      ]);
      expect(find.textContaining(RegExp('autopay', caseSensitive: false)), findsNothing);
    });

    testWidgets('an ended plan pays the first month at once', (tester) async {
      server.answers['GET billing/subscription'] = subscription(ended: true);
      await open(tester);
      expect(find.text('Pay ₹499 every month'), findsOneWidget);
      expect(find.textContaining('First payment on'), findsNothing);
    });

    testWidgets('the plan shows while the credits are still on their way', (tester) async {
      final credits = Completer<Object?>();
      server.answers['GET ai-credits'] = () => credits.future;
      await open(tester);
      expect(find.text('120 of 500 orders used'), findsOneWidget);
      credits.complete({'remaining': 40, 'walletBilled': false});
      await tester.pumpAndSettle();
      expect(find.text('40 left'), findsOneWidget);
    });

    testWidgets('a year is one payment', (tester) async {
      await open(tester);
      await tester.tap(find.text('Yearly'));
      await tester.pump();
      await tester.tap(find.text('Pay ₹4,990 for one year'));
      await tester.pumpAndSettle();
      expect(server.sent['POST billing/subscribe'], [
        {'planId': 'p1', 'billingCycle': 'yearly'},
      ]);
    });

    testWidgets('no second payment can start while monthly payments are on, and they can be stopped', (tester) async {
      server.answers['GET billing/subscription'] = subscription(on: true);
      await open(tester);
      expect(find.byType(FilledButton), findsNothing);
      expect(find.text('Stop monthly payments to change plan.'), findsOneWidget);
      await tester.tap(find.text('Stop monthly payments'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Stop payments'));
      await tester.pumpAndSettle();
      expect(server.sent['POST billing/autopay/stop'], hasLength(1));
    });

    testWidgets('a team member can look but not pay', (tester) async {
      await open(tester, permissions: {'orders.read'});
      expect(find.byType(FilledButton), findsNothing);
      expect(find.text('Buy AI credits'), findsNothing);
      expect(find.text('Only the workspace owner can pay for a plan.'), findsOneWidget);
    });

    testWidgets('the server\'s refusal is shown', (tester) async {
      server.answers['POST billing/autopay'] = const Refusal(400, 'This plan is paid through Shopify.');
      await open(tester);
      await tester.tap(find.text('Start monthly payments'));
      await tester.pumpAndSettle();
      expect(find.text('This plan is paid through Shopify.'), findsOneWidget);
      expect(checkout.opened, isEmpty);
    });
  });
}
