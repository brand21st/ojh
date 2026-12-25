import 'package:intl/intl.dart';

num? _num(Object? value) => value is num ? value : num.tryParse(value?.toString() ?? '');
String? _text(Object? value) {
  final text = value?.toString().trim() ?? '';
  return text.isEmpty ? null : text;
}

final _rupees = NumberFormat.currency(locale: 'en_IN', symbol: '₹', decimalDigits: 0);
final _paise = NumberFormat.currency(locale: 'en_IN', symbol: '₹', decimalDigits: 2);

String formatMoney(num? value) {
  final amount = value ?? 0;
  return (amount == amount.roundToDouble() ? _rupees : _paise).format(amount);
}

final _count = NumberFormat.decimalPattern('en_IN');
String formatCount(int value) => _count.format(value);

class Address {
  const Address({this.name, this.phone, this.line1, this.line2, this.line3, this.city, this.state, this.pincode});

  factory Address.fromJson(Map<String, dynamic> json) => Address(
    name: _text(json['name']),
    phone: _text(json['phone']),
    line1: _text(json['line1']),
    line2: _text(json['line2']),
    line3: _text(json['line3']),
    city: _text(json['city']),
    state: _text(json['state']),
    pincode: _text(json['pincode']),
  );

  final String? name, phone, line1, line2, line3, city, state, pincode;

  Map<String, Object?> toJson() => {
    'name': name,
    'phone': phone,
    'line1': line1,
    'line2': line2 ?? '',
    'line3': line3 ?? '',
    'city': city,
    'state': state,
    'pincode': pincode,
    'country': 'IN',
  };

  String get oneLine => [line1, line2, line3, city, state, pincode].whereType<String>().join(', ');
}

class LineItem {
  const LineItem({required this.id, required this.title, required this.quantity, this.weightGrams, this.imageUrl});

  factory LineItem.fromJson(Map<String, dynamic> json) => LineItem(
    id: _text(json['id']),
    title: _text(json['title']) ?? 'Item',
    quantity: _num(json['quantity'])?.toInt() ?? 1,
    weightGrams: _num(json['weightGrams'] ?? json['weight_grams'])?.toInt(),
    imageUrl: _text(json['imageUrl'] ?? json['image_url']),
  );

  final String? id;
  final String title;
  final int quantity;
  final int? weightGrams;
  final String? imageUrl;
}

class Shipment {
  const Shipment({
    required this.id,
    required this.status,
    this.trackingNumber,
    this.lastError,
    this.weightGrams,
    this.lengthCm,
    this.widthCm,
    this.heightCm,
    this.serviceCode,
  });

  factory Shipment.fromJson(Map<String, dynamic> json) => Shipment(
    id: json['id'].toString(),
    status: (_text(json['status']) ?? '').toUpperCase(),
    trackingNumber: _text(json['trackingNumber'] ?? json['tracking_number']) ?? _text(json['barcode']),
    lastError: _text(json['lastError'] ?? json['last_error']),
    weightGrams: _num(json['weightGrams'] ?? json['weight_grams'])?.toInt(),
    lengthCm: _num(json['lengthCm'] ?? json['length_cm']),
    widthCm: _num(json['widthCm'] ?? json['width_cm']),
    heightCm: _num(json['heightCm'] ?? json['height_cm']),
    serviceCode: _text(json['serviceCode'] ?? json['service_code']),
  );

  final num? lengthCm, widthCm, heightCm;
  final String? serviceCode;
  final String id;
  final String status;
  final String? trackingNumber;
  final String? lastError;
  final int? weightGrams;
}

enum OrderStage { toBook, booking, booked, delivered, failed, cancelled }

class Order {
  const Order({
    required this.id,
    required this.number,
    required this.status,
    required this.paymentStatus,
    required this.total,
    required this.items,
    this.source,
    this.customerName,
    this.customerPhone,
    this.address,
    this.shipment,
    this.createdAt,
    this.codAmount,
    this.parcelWeightGrams,
    this.manualWeight = false,
  });

  factory Order.fromJson(Map<String, dynamic> json) {
    final customer = json['customer'];
    final address = json['shippingAddress'];
    final shipment = json['shipment'];
    final items = json['lineItems'] ?? json['line_items'];
    return Order(
      id: json['id'].toString(),
      number: _text(json['orderNumber'] ?? json['order_number']) ?? '',
      status: (_text(json['status']) ?? '').toUpperCase(),
      paymentStatus: (_text(json['paymentStatus'] ?? json['payment_status']) ?? '').toUpperCase(),
      total: _num(json['totalAmount'] ?? json['total_amount']) ?? 0,
      codAmount: _num(json['codAmount'] ?? json['cod_amount']),
      source: _text(json['sourceLabel'] ?? json['source']),
      customerName: customer is Map ? _text(customer['name']) : null,
      customerPhone: customer is Map ? _text(customer['phone']) : null,
      address: address is Map<String, dynamic> ? Address.fromJson(address) : null,
      shipment: shipment is Map<String, dynamic> ? Shipment.fromJson(shipment) : null,
      items: items is List ? items.whereType<Map<String, dynamic>>().map(LineItem.fromJson).toList() : const [],
      createdAt: DateTime.tryParse('${json['sourceCreatedAt'] ?? json['createdAt'] ?? json['created_at']}')?.toLocal(),
      parcelWeightGrams: _num(json['parcelWeightGrams'] ?? json['parcel_weight_grams'])?.toInt(),
      manualWeight: (json['parcelWeightMode'] ?? json['parcel_weight_mode']) == 'manual',
    );
  }

  final String id, number, status, paymentStatus;
  final num total;
  final num? codAmount;
  final String? source, customerName, customerPhone;
  final Address? address;
  final Shipment? shipment;
  final List<LineItem> items;
  final DateTime? createdAt;
  final int? parcelWeightGrams;
  final bool manualWeight;

  String get displayName => address?.name ?? customerName ?? 'Customer';
  String? get phone => address?.phone ?? customerPhone;
  bool get isCod => paymentStatus == 'COD' || paymentStatus == 'PARTIAL';

  String get sourceLabel => switch (source) {
    'SHOPIFY' => 'Shopify',
    'WOOCOMMERCE' => 'WooCommerce',
    'STORE' => 'Online store',
    'WHATSAPP' => 'WhatsApp',
    'MANUAL' => 'Manual',
    final other => other ?? '',
  };

  String get paymentLabel => switch (paymentStatus) {
    'PAID' => 'Paid',
    'COD' => 'COD',
    'PARTIAL' => 'Part paid',
    'PENDING' => 'Not paid yet',
    'REFUNDED' => 'Refunded',
    'FAILED' => 'Payment failed',
    _ => paymentStatus,
  };

  /// Weight of the whole parcel: the seller's own figure, else the sum of the items.
  int get weightGrams {
    if (manualWeight && (parcelWeightGrams ?? 0) > 0) return parcelWeightGrams!;
    final sum = items.fold<int>(0, (total, item) => total + (item.weightGrams ?? 0) * item.quantity);
    return sum > 0 ? sum : (parcelWeightGrams ?? shipment?.weightGrams ?? 0);
  }

  static const _inFlight = {'QUEUED', 'BOOKING', 'VALIDATING', 'RECOVERY_REQUIRED'};

  OrderStage get stage {
    switch (status) {
      case 'BOOKED' || 'SHIPPED' || 'IN_TRANSIT':
        return OrderStage.booked;
      case 'DELIVERED':
        return OrderStage.delivered;
      case 'CANCELLED':
        return OrderStage.cancelled;
    }
    final shipping = shipment?.status;
    if (shipping == 'FAILED') return OrderStage.failed;
    if (_inFlight.contains(shipping)) return OrderStage.booking;
    if (status == 'FAILED') return OrderStage.failed;
    return OrderStage.toBook;
  }

  bool get canBook => stage == OrderStage.toBook || stage == OrderStage.failed;
}
