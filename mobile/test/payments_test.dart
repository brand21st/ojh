import 'package:flutter_test/flutter_test.dart';
import 'package:postbus_mobile/core/api_client.dart';
import 'package:postbus_mobile/money/money_api.dart';
import 'package:postbus_mobile/money/payments.dart';

import 'fake_server.dart';

class FakeCheckout implements Checkout {
  FakeCheckout([this.answer = const CheckoutAnswer(paymentId: 'pay_1', signature: 'sig')]);
  CheckoutAnswer? answer;
  ApiException? refusal;
  final opened = <Map<String, Object?>>[];

  @override
  Future<CheckoutAnswer?> open(Map<String, Object?> options) async {
    opened.add(options);
    if (refusal != null) throw refusal!;
    return answer;
  }
}

void main() {
  late FakeServer server;
  late FakeCheckout checkout;
  late Payments payments;

  setUp(() {
    server = FakeServer();
    checkout = FakeCheckout();
    payments = Payments(server.api, checkout, wait: Duration.zero);
    server.answers['POST wallet/recharge'] = {
      'keyId': 'rzp_test',
      'razorpayOrderId': 'order_1',
      'amountPaise': 50000,
      'currency': 'INR',
      'name': 'PostBus',
      'description': 'Wallet recharge',
      'prefill': {'email': 'a@example.test', 'name': 'Shop'},
    };
    server.answers['POST wallet/recharge/verify'] = {'status': 'CREDITED', 'balanceMicros': '1'};
  });

  test('a recharge opens Razorpay for the server\'s order and confirms it', () async {
    expect(await payments.recharge(50000), Paid.done);
    expect(server.sent['POST wallet/recharge'], [
      {'amountPaise': 50000},
    ]);
    expect(checkout.opened.single, containsPair('order_id', 'order_1'));
    expect(checkout.opened.single, containsPair('key', 'rzp_test'));
    expect(server.sent['POST wallet/recharge/verify'], [
      {'razorpayOrderId': 'order_1', 'razorpayPaymentId': 'pay_1', 'razorpaySignature': 'sig'},
    ]);
  });

  test('closing Razorpay confirms nothing', () async {
    checkout.answer = null;
    expect(await payments.recharge(50000), Paid.closed);
    expect(server.sent['POST wallet/recharge/verify'], isNull);
  });

  test('a refused payment gives its reason', () async {
    checkout.refusal = ApiException('Card declined.', status: 402);
    await expectLater(
      payments.recharge(50000),
      throwsA(isA<ApiException>().having((e) => e.message, 'message', 'Card declined.')),
    );
  });

  test('money taken but not confirmed is never called a failure', () async {
    server.answers['POST wallet/recharge/verify'] = const Refusal.offline();
    expect(await payments.recharge(50000), Paid.checking);
    expect(server.sent['POST wallet/recharge/verify'], hasLength(3));

    server.answers['POST wallet/recharge/verify'] = const Refusal(502, 'busy');
    expect(await payments.recharge(50000), Paid.checking);

    server.answers['POST wallet/recharge/verify'] = {'status': 'PENDING'};
    expect(await payments.recharge(50000), Paid.checking);
  });

  test('a lost confirmation is asked again', () async {
    var tries = 0;
    server.answers['POST wallet/recharge/verify'] = () =>
        ++tries < 2 ? const Refusal.offline() : {'status': 'CREDITED'};
    expect(await payments.recharge(50000), Paid.done);
  });

  test('credits and a plan confirm through billing', () async {
    server.answers['POST billing/ai-credits/checkout'] = server.answers['POST wallet/recharge'];
    server.answers['POST billing/subscribe'] = server.answers['POST wallet/recharge'];
    server.answers['POST billing/verify'] = {'verified': true};
    expect(await payments.credits('pack1'), Paid.done);
    expect(server.sent['POST billing/ai-credits/checkout'], [
      {'packageId': 'pack1'},
    ]);
    expect(await payments.plan('p1', yearly: true), Paid.done);
    expect(server.sent['POST billing/subscribe'], [
      {'planId': 'p1', 'billingCycle': 'yearly'},
    ]);
    expect(server.sent['POST billing/verify'], hasLength(2));
  });

  test('monthly payments approve a subscription and never say autopay', () async {
    server.answers['POST billing/autopay'] = {
      'keyId': 'k',
      'razorpaySubscriptionId': 'sub_1',
      'amountPaise': 49900,
      'name': 'PostBus',
      'description': 'Pro autopay, monthly',
      'prefill': {'email': '', 'name': 'Shop'},
    };
    server.answers['POST billing/autopay/verify'] = {'ok': true};
    expect(await payments.monthly('p1', 'Pro'), Paid.done);
    final options = checkout.opened.single;
    expect(options['subscription_id'], 'sub_1');
    expect(options.containsKey('order_id'), isFalse);
    expect('${options['description']}'.toLowerCase(), isNot(contains('autopay')));
    expect(server.sent['POST billing/autopay/verify'], [
      {'razorpayPaymentId': 'pay_1', 'razorpaySubscriptionId': 'sub_1', 'razorpaySignature': 'sig'},
    ]);
  });

  test('a recharge splits into GST and what the wallet gets, as the server does', () {
    expect(gstSplit(50000, 1800), (wallet: 42373, gst: 7627));
    expect(gstSplit(10000, 1800), (wallet: 8475, gst: 1525));
  });

  test('wallet amounts come from micros', () async {
    server.answers['GET wallet'] = {
      'walletStatus': 'ACTIVE',
      'balanceMicros': '12500000',
      'availableMicros': '12000000',
      'monthSpendMicros': '3400000',
      'lowBalance': true,
      'recharge': {
        'presetsPaise': [10000, 50000],
        'minPaise': 10000,
        'maxPaise': 1000000,
        'gstRateBps': 1800,
      },
      'canRecharge': true,
    };
    final wallet = await MoneyApi(server.api).wallet();
    expect(wallet.available, 12);
    expect(wallet.monthSpend, 3.4);
    expect(wallet.low, isTrue);
    expect(wallet.limits.problem(5000), 'The smallest recharge is ₹100.');
    expect(wallet.limits.problem(2000000), 'The largest recharge is ₹10,000.');
    expect(wallet.limits.problem(10000), isNull);
  });
}
