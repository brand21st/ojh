import 'package:flutter_test/flutter_test.dart';
import 'package:postbus_mobile/orders/booking_check.dart';
import 'package:postbus_mobile/orders/orders_api.dart';

import 'fake_server.dart';

Json issue(String id, String field, String error, {Object value = '', String category = 'SHOPIFY_DATA'}) => {
  'orderId': id,
  'field': field,
  'value': '$value',
  'error': error,
  'category': category,
};

void main() {
  test('sorts orders into ready and needing a fix, in plain words', () {
    final check = BookingCheck.fromJson(
      {
        'rows': [
          {'orderId': 'a', 'valid': true},
          {'orderId': 'b', 'valid': false},
          {'orderId': 'c', 'valid': false},
        ],
        'issues': [
          issue('b', 'receiver_name', 'receiver_name is required.'),
          issue('b', 'receiver_company', 'receiver_company is required.'),
          issue(
            'b',
            'receiver_mobile_no',
            'receiver_mobile_no must be a 10-digit Indian number starting with 6, 7, 8 or 9.',
            value: '12345',
          ),
          issue('c', 'physical_weight', 'Physical weight must be a whole number between 1 and 35000 grams.', value: 0),
        ],
      },
      ['a', 'b', 'c', 'gone'],
    );

    expect(check.ready, ['a']);
    expect(check.problems, {
      'b': 'Customer name is missing. Customer phone must be a 10-digit Indian number starting with 6, 7, 8 or 9.',
      'c': 'Weight is missing.',
      'gone': 'PostBus could not check this order.',
    });
    expect(check.shopProblems, isEmpty);
  });

  test('says a problem in the shop settings once, not on every order', () {
    final check = BookingCheck.fromJson(
      {
        'rows': <Json>[],
        'issues': [
          for (final id in ['a', 'b'])
            issue(
              id,
              'sender_pincode',
              'sender_pincode must be exactly 6 digits.',
              value: '68',
              category: 'POSTBUS_CONFIG',
            ),
        ],
      },
      ['a', 'b'],
    );
    expect(check.ready, isEmpty);
    expect(check.shopProblems, ['Your PIN code must be exactly 6 digits.']);
    expect(check.problems, isEmpty);
  });

  test('checks and books with the calls the website uses', () async {
    final server = FakeServer()
      ..answers['POST bookings/validate'] = {
        'rows': [
          {'orderId': 'a', 'valid': true},
        ],
        'issues': <Json>[],
      }
      ..answers['POST bookings/queue'] = {'queued': 1};
    final orders = OrdersApi(server.api);
    expect((await orders.checkBooking(['a'])).ready, ['a']);
    expect(await orders.bookMany(['a']), 1);
    expect(server.sent['POST bookings/validate']!.single, {
      'orderIds': ['a'],
    });
    expect(server.sent['POST bookings/queue']!.single, {
      'orderIds': ['a'],
    });
  });
}
