import 'package:flutter_test/flutter_test.dart';
import 'package:postbus_mobile/orders/models.dart';
import 'package:postbus_mobile/orders/new_order/draft.dart';

const soap = DraftItem(productId: 'p1', title: 'Soap', quantity: 2, unitPrice: 499.5, weightGrams: 250);
const ribbon = DraftItem(title: 'Ribbon', quantity: 1, unitPrice: 1);
const box = ParcelBox(
  weightGrams: 600,
  lengthCm: 20,
  widthCm: 15,
  heightCm: 10.5,
  serviceCode: 'BUSINESS_PARCEL',
  presetId: 'b1',
);

OrderDraft draft() => OrderDraft(requestId: 'r1')
  ..address = const Address(
    name: 'Anjali',
    phone: '9876543210',
    line1: '12 MG Road',
    city: 'Kochi',
    state: 'Kerala',
    pincode: '682001',
  )
  ..items = [soap, ribbon]
  ..serviceCode = 'BUSINESS_PARCEL';

void main() {
  test('adds up money and weight', () {
    expect(draft().total, 1000);
    expect(draft().itemsWeight, 500);
  });

  test('money never shows a rounding tail', () {
    final cheap = OrderDraft(requestId: 'r')..items = [const DraftItem(title: 'Pin', quantity: 3, unitPrice: 0.1)];
    expect(cheap.total, 0.3);
  });

  test('works out what the postman collects', () {
    final order = draft();
    expect(order.collect, 0);
    order
      ..payment = DraftPayment.cod
      ..extraCod = 50;
    expect(order.collect, 1050);
    order
      ..payment = DraftPayment.partial
      ..amountPaid = 300;
    expect(order.collect, 700);
  });

  test('takes a product\'s advance off COD only when every item is from the inventory', () {
    const shirt = DraftItem(productId: 'p2', title: 'Shirt', quantity: 1, unitPrice: 1000, codAdvancePercent: 20);
    final order = draft()
      ..payment = DraftPayment.cod
      ..items = [shirt];
    expect(order.collect, 800);
    order.items = [shirt, ribbon];
    expect(order.collect, 1001);
  });

  test('names the first thing to fix', () {
    final order = draft()..items = [];
    expect(order.problem, 'Add at least one item.');
    order
      ..items = [soap, ribbon]
      ..payment = DraftPayment.partial;
    expect(order.problem, 'Enter how much the customer already paid.');
    order.amountPaid = 1000;
    expect(order.problem, 'The amount paid must be less than the order total.');
    order
      ..amountPaid = 300
      ..box = const ParcelBox(weightGrams: 600, lengthCm: 13, widthCm: 9, heightCm: 1, serviceCode: 'X');
    expect(order.problem, 'Length must be between 14 and 150 cm.');
    order.box = box;
    expect(order.problem, isNull);
  });

  test('checks the box against India Post limits', () {
    String? problem({int weight = 100, num length = 14, num width = 9, num height = 1}) =>
        ParcelBox(weightGrams: weight, lengthCm: length, widthCm: width, heightCm: height, serviceCode: 'X').problem;
    expect(problem(), isNull);
    expect(problem(weight: 35000, length: 150, width: 150, height: 150), isNull);
    expect(problem(weight: 0), 'Weight must be between 1 and 35000 grams.');
    expect(problem(weight: 35001), 'Weight must be between 1 and 35000 grams.');
    expect(problem(width: 8.9), 'Width must be between 9 and 150 cm.');
    expect(problem(height: 0.5), 'Height must be between 1 and 150 cm.');
  });

  test('shows a box size without needless decimals', () => expect(box.sizeLabel, '20×15×10.5 cm'));

  test('builds the request that books', () {
    expect(draft().toJson(book: true), {
      'customer': {'name': 'Anjali', 'phone': '9876543210'},
      'shippingAddress': {
        'name': 'Anjali',
        'phone': '9876543210',
        'line1': '12 MG Road',
        'line2': '',
        'line3': '',
        'city': 'Kochi',
        'state': 'Kerala',
        'pincode': '682001',
        'country': 'IN',
      },
      'billingSameAsShipping': true,
      'paymentStatus': 'PAID',
      'lineItems': [
        {'productId': 'p1', 'quantity': 2},
        {'title': 'Ribbon', 'quantity': 1, 'unitPrice': 1, 'weightGrams': 0},
      ],
      'createShipment': false,
      'metadata': {'appRequestId': 'r1'},
    });
  });

  test('the landmark goes along with the area, because creating an order keeps two lines', () {
    final order = draft()..address = const Address(line1: '12 MG Road', line2: 'Kaloor', line3: 'Near the bus stand');
    final sent = order.toJson(book: false)['shippingAddress'] as Map;
    expect((sent['line2'], sent['line3']), ('Kaloor, Near the bus stand', ''));
  });

  test('saving for later never asks India Post', () {
    expect(draft().toJson(book: false)['shipment'], {'serviceCode': 'BUSINESS_PARCEL', 'action': 'processing'});
  });

  test('sends the paid amount only for part paid and the extra charge only for COD', () {
    final order = draft()
      ..amountPaid = 300
      ..extraCod = 50;
    expect(order.toJson(book: true).keys, isNot(contains('amountPaid')));
    expect(order.toJson(book: true).keys, isNot(contains('extraCodCharge')));
    order.payment = DraftPayment.cod;
    expect(order.toJson(book: true)['extraCodCharge'], 50);
    order.payment = DraftPayment.partial;
    expect(order.toJson(book: true)['amountPaid'], 300);
    expect(order.toJson(book: true).keys, isNot(contains('extraCodCharge')));
  });
}
