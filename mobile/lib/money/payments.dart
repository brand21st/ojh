import 'dart:async';

import 'package:razorpay_flutter/razorpay_flutter.dart';

import '../core/api_client.dart';

class CheckoutAnswer {
  const CheckoutAnswer({required this.paymentId, required this.signature});
  final String paymentId, signature;
}

/// Razorpay's own payment page. Null means the seller closed it; a refused payment throws.
abstract interface class Checkout {
  Future<CheckoutAnswer?> open(Map<String, Object?> options);
}

class RazorpayCheckout implements Checkout {
  const RazorpayCheckout();

  @override
  Future<CheckoutAnswer?> open(Map<String, Object?> options) async {
    final answer = Completer<CheckoutAnswer?>();
    void fail(String? message) {
      if (answer.isCompleted) return;
      final reason = message?.trim() ?? '';
      answer.completeError(
        ApiException(reason.isEmpty || reason == 'undefined' ? 'The payment did not go through.' : reason, status: 402),
      );
    }

    final razorpay = Razorpay()
      ..on(Razorpay.EVENT_PAYMENT_SUCCESS, (PaymentSuccessResponse paid) {
        if (answer.isCompleted) return;
        answer.complete(CheckoutAnswer(paymentId: paid.paymentId ?? '', signature: paid.signature ?? ''));
      })
      ..on(Razorpay.EVENT_PAYMENT_ERROR, (PaymentFailureResponse failure) {
        if (failure.code != Razorpay.PAYMENT_CANCELLED) return fail(failure.message);
        if (!answer.isCompleted) answer.complete(null);
      })
      ..on(Razorpay.EVENT_EXTERNAL_WALLET, (ExternalWalletResponse _) {
        fail('PostBus cannot take that wallet. Choose another way to pay.');
      });
    try {
      // The package opens the page without waiting for it, so a failure there would otherwise be lost.
      runZonedGuarded(() => razorpay.open(options), (_, _) => fail('Razorpay could not open on this phone.'));
      return await answer.future;
    } finally {
      razorpay.clear();
    }
  }
}

/// [checking]: the seller paid, but PostBus has not confirmed it yet. Never a reason to pay again.
enum Paid { done, checking, closed }

/// Starts a payment on the server, opens Razorpay for it, then has the server confirm it.
class Payments {
  const Payments(this._api, this._checkout, {this.wait = const Duration(seconds: 2)});
  final ApiClient _api;
  final Checkout _checkout;
  final Duration wait;

  Future<Paid> recharge(int paise) => _pay('wallet/recharge', {'amountPaise': paise}, 'wallet/recharge/verify');

  Future<Paid> credits(String packId) => _pay('billing/ai-credits/checkout', {'packageId': packId}, 'billing/verify');

  /// One payment for one month or one year.
  Future<Paid> plan(String planId, {required bool yearly}) =>
      _pay('billing/subscribe', {'planId': planId, 'billingCycle': yearly ? 'yearly' : 'monthly'}, 'billing/verify');

  /// Approves a payment that repeats every month until it is stopped.
  Future<Paid> monthly(String planId, String planName) =>
      _pay('billing/autopay', {'planId': planId}, 'billing/autopay/verify', description: '$planName, monthly payments');

  Future<Paid> _pay(String start, Json body, String verify, {String? description}) async {
    final order = await _api.post('/api/v1/$start', body) as Json;
    final subscription = order['razorpaySubscriptionId'], orderId = order['razorpayOrderId'];
    final answer = await _checkout.open({
      'key': order['keyId'],
      'name': order['name'] ?? 'PostBus',
      'description': description ?? order['description'] ?? '',
      'prefill': order['prefill'] ?? const <String, Object?>{},
      if (subscription != null)
        'subscription_id': subscription
      else ...{
        'order_id': orderId,
        'amount': order['amountPaise'],
        'currency': order['currency'] ?? 'INR',
      },
    });
    if (answer == null) return Paid.closed;
    return _confirm(verify, {
      if (subscription != null) 'razorpaySubscriptionId': subscription else 'razorpayOrderId': orderId,
      'razorpayPaymentId': answer.paymentId,
      'razorpaySignature': answer.signature,
    });
  }

  /// The money has left the seller's account, so nothing from here on may read as a failed payment.
  /// The server also hears of it from Razorpay directly.
  Future<Paid> _confirm(String path, Json proof) async {
    for (var attempt = 1; ; attempt++) {
      try {
        final result = await _api.post('/api/v1/$path', proof);
        return result is Map && result['status'] == 'PENDING' ? Paid.checking : Paid.done;
      } on ApiException catch (failure) {
        if (!failure.outcomeUnknown || attempt == 3) return Paid.checking;
        await Future<void>.delayed(wait * attempt);
      }
    }
  }
}
