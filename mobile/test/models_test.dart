import 'package:flutter_test/flutter_test.dart';
import 'package:postbus_mobile/alerts/alert_settings.dart';
import 'package:postbus_mobile/orders/models.dart';
import 'package:shared_preferences/shared_preferences.dart';

Order order(String status, {String? shipment, Map<String, dynamic> extra = const {}}) => Order.fromJson({
      'id': 'o1',
      'orderNumber': '#1042',
      'status': status,
      'paymentStatus': 'COD',
      'totalAmount': '1850.00',
      if (shipment != null) 'shipment': {'id': 's1', 'status': shipment},
      ...extra,
    });

void main() {
  test('an order can be booked only while nothing is with India Post', () {
    expect(order('IMPORTED').canBook, isTrue);
    expect(order('READY').canBook, isTrue);
    expect(order('PROCESSING', shipment: 'DRAFT').canBook, isTrue);
    expect(order('PROCESSING', shipment: 'FAILED').stage, OrderStage.failed);
    for (final status in ['QUEUED', 'BOOKING', 'VALIDATING', 'RECOVERY_REQUIRED']) {
      expect(order('PROCESSING', shipment: status).canBook, isFalse, reason: status);
    }
    for (final status in ['BOOKED', 'IN_TRANSIT', 'DELIVERED', 'CANCELLED']) {
      expect(order(status).canBook, isFalse, reason: status);
    }
  });

  test('weight is the seller figure, else the sum of the items', () {
    final items = {
      'lineItems': [
        {'id': 'a', 'title': 'Soap', 'quantity': 2, 'weight_grams': 150},
        {'id': 'b', 'title': 'Oil', 'quantity': 1, 'weight_grams': 200},
      ]
    };
    expect(order('READY', extra: items).weightGrams, 500);
    expect(
      order('READY', extra: {...items, 'parcelWeightMode': 'manual', 'parcelWeightGrams': 650}).weightGrams,
      650,
    );
  });

  test('money uses Indian grouping', () {
    expect(formatMoney(185000), '₹1,85,000');
    expect(formatMoney(99.5), '₹99.50');
  });

  test('alert channel follows settings and India time quiet hours', () async {
    SharedPreferences.setMockInitialValues({});
    final settings = AlertSettings(await SharedPreferences.getInstance());
    final night = DateTime.utc(2026, 12, 25, 18); // 11:30 pm in India
    final noon = DateTime.utc(2026, 12, 25, 6, 30);
    expect(settings.channelAt(night), AlertChannel.soundAndVibrate);
    await settings.update(quietOn: true);
    expect(settings.channelAt(night), AlertChannel.silent);
    expect(settings.channelAt(noon), AlertChannel.soundAndVibrate);
    await settings.update(sound: false);
    expect(settings.channelAt(noon), AlertChannel.vibrate);
  });
}
