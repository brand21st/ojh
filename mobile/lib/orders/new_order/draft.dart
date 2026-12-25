import '../models.dart';

num _money(num value) => (value * 100).round() / 100;
String _short(num value) => value == value.roundToDouble() ? '${value.round()}' : '$value';

enum DraftPayment {
  paid('PAID', 'Paid'),
  cod('COD', 'Cash on delivery'),
  partial('PARTIAL', 'Part paid');

  const DraftPayment(this.code, this.label);
  final String code, label;
}

/// One line of a new order. With a [productId] the server uses the inventory's own name, price and weight.
class DraftItem {
  const DraftItem({
    required this.title,
    required this.quantity,
    required this.unitPrice,
    this.productId,
    this.weightGrams = 0,
    this.codAdvancePercent = 0,
  });

  final String? productId;
  final String title;
  final int quantity, weightGrams;
  final num unitPrice;

  /// Share of the price the seller takes before sending this product COD.
  final num codAdvancePercent;

  num get total => _money(unitPrice * quantity);

  DraftItem copyWith({int? quantity}) => DraftItem(
    productId: productId,
    title: title,
    quantity: quantity ?? this.quantity,
    unitPrice: unitPrice,
    weightGrams: weightGrams,
    codAdvancePercent: codAdvancePercent,
  );
}

class ParcelBox {
  const ParcelBox({
    required this.weightGrams,
    required this.lengthCm,
    required this.widthCm,
    required this.heightCm,
    required this.serviceCode,
    this.presetId,
  });

  final int weightGrams;
  final num lengthCm, widthCm, heightCm;
  final String serviceCode;

  /// The saved size this came from; null once a number was changed.
  final String? presetId;

  ParcelBox withWeight(int grams) => _copy(grams, serviceCode);
  ParcelBox withService(String code) => _copy(weightGrams, code);
  ParcelBox _copy(int grams, String code) => ParcelBox(
    weightGrams: grams,
    lengthCm: lengthCm,
    widthCm: widthCm,
    heightCm: heightCm,
    serviceCode: code,
    presetId: presetId,
  );

  String get sizeLabel => '${_short(lengthCm)}×${_short(widthCm)}×${_short(heightCm)} cm';

  /// India Post's limits, the same as the server checks.
  String? get problem {
    if (weightGrams < 1 || weightGrams > 35000) return 'Weight must be between 1 and 35000 grams.';
    for (final (name, value, least) in [('Length', lengthCm, 14), ('Width', widthCm, 9), ('Height', heightCm, 1)]) {
      if (value < least || value > 150) return '$name must be between $least and 150 cm.';
    }
    return null;
  }
}

class OrderDraft {
  OrderDraft({required this.requestId});

  /// Stays the same for the life of the form, so a repeated send can be recognised as the same order.
  final String requestId;
  Address address = const Address();
  List<DraftItem> items = [];
  DraftPayment payment = DraftPayment.paid;
  num amountPaid = 0, extraCod = 0;
  ParcelBox? box;
  String serviceCode = 'SP_INLAND_PARCEL';

  /// The seller picked the service here, so it stays with the order; else the workspace's own setting decides.
  bool serviceChosen = false;

  num get total => _money(items.fold<num>(0, (sum, item) => sum + item.unitPrice * item.quantity));
  int get itemsWeight => items.fold(0, (sum, item) => sum + item.weightGrams * item.quantity);

  num get collect => switch (payment) {
    DraftPayment.paid => 0,
    DraftPayment.partial => _money(total - amountPaid),
    DraftPayment.cod => _money(total - _codAdvance + extraCod),
  };

  num get _codAdvance => items.any((item) => item.productId == null)
      ? 0
      : items.fold<num>(0, (sum, item) => sum + _money(item.total * item.codAdvancePercent / 100));

  /// The first thing to fix besides the address, whose fields check themselves.
  String? get problem {
    if (items.isEmpty) return 'Add at least one item.';
    if (payment == DraftPayment.partial) {
      if (amountPaid <= 0) return 'Enter how much the customer already paid.';
      if (amountPaid >= total) return 'The amount paid must be less than the order total.';
    }
    return box?.problem;
  }

  /// The order itself. The box and service follow in calls of their own: sent along with a new order the server
  /// prefers the items' weight and picks its own size. An order to book starts without a shipment for the same
  /// reason; "processing" is the website's way to keep one for later without contacting India Post.
  Map<String, Object?> toJson({required bool book}) => {
    'customer': {'name': address.name, 'phone': address.phone},
    'shippingAddress': {
      ...address.toJson(),
      // A new order keeps only two address lines.
      'line2': [address.line2, address.line3].where((line) => line != null && line.isNotEmpty).join(', '),
      'line3': '',
    },
    'billingSameAsShipping': true,
    'paymentStatus': payment.code,
    if (payment == DraftPayment.partial) 'amountPaid': amountPaid,
    if (payment == DraftPayment.cod) 'extraCodCharge': extraCod,
    'lineItems': [
      for (final item in items)
        item.productId != null
            ? {'productId': item.productId, 'quantity': item.quantity}
            : {
                'title': item.title,
                'quantity': item.quantity,
                'unitPrice': item.unitPrice,
                'weightGrams': item.weightGrams,
              },
    ],
    'createShipment': !book,
    if (!book) 'shipment': {'serviceCode': serviceCode, 'action': 'processing'},
    'metadata': {'appRequestId': requestId},
  };
}
