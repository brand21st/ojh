import '../../core/api_client.dart';
import '../models.dart';
import 'draft.dart';

typedef Json = Map<String, dynamic>;
typedef Service = ({String code, String label});

num _num(Object? value) => value is num ? value : num.tryParse('$value') ?? 0;
String? _text(Object? value) {
  final text = value?.toString().trim() ?? '';
  return text.isEmpty ? null : text;
}

class Product {
  const Product({
    required this.id,
    required this.name,
    required this.price,
    this.sku,
    this.imageUrl,
    this.codAdvancePercent = 0,
    this.weightGrams = 0,
    this.stock = 0,
  });

  factory Product.fromJson(Json json) {
    final images = json['imageUrls'];
    return Product(
      id: '${json['id']}',
      name: _name(json),
      sku: _text(json['sku']),
      imageUrl: images is List && images.isNotEmpty ? _text(images.first) : null,
      price: _num(json['price']),
      codAdvancePercent: _num(json['codAdvancePercent']),
      weightGrams: _num(json['weightGrams']).round(),
      stock: (_num(json['onHand']) - _num(json['reserved'])).round(),
    );
  }

  /// The same name the website and the server give a variant: "Shirt - M / Red".
  static String _name(Json json) {
    final group = json['group'], values = json['optionValues'];
    if (group is! Map || values is! Map) return '${json['name']}';
    final chosen = [
      for (final option in (group['options'] as List? ?? const []).whereType<Map>()) ?_text(values[option['name']]),
    ];
    return chosen.isEmpty ? '${json['name']}' : '${group['name']} - ${chosen.join(' / ')}';
  }

  final String id, name;
  final String? sku, imageUrl;
  final num price, codAdvancePercent;
  final int weightGrams, stock;
}

/// A box size the workspace saved; the whole team shares them.
class BoxPreset {
  const BoxPreset({required this.id, required this.name, required this.box});

  factory BoxPreset.fromJson(Json json) => BoxPreset(
    id: '${json['id']}',
    name: '${json['name']}',
    box: ParcelBox(
      weightGrams: _num(json['weightGrams']).round(),
      lengthCm: _num(json['lengthCm']),
      widthCm: _num(json['widthCm']),
      heightCm: _num(json['heightCm']),
      serviceCode: '${json['serviceCode']}',
      presetId: '${json['id']}',
    ),
  );

  final String id, name;
  final ParcelBox box;
}

class AiAddress {
  const AiAddress(this.address, this.creditsLeft);
  final Address address;
  final int creditsLeft;
}

class NewOrderDefaults {
  const NewOrderDefaults({
    this.payment,
    this.extraCod = 0,
    this.services = allServices,
    this.serviceCode = 'SP_INLAND_PARCEL',
  });

  static const allServices = <Service>[
    (code: 'SP_INLAND_PARCEL', label: 'Speed Post Parcel Domestic'),
    (code: 'BUSINESS_PARCEL', label: 'Business Parcel'),
  ];

  final DraftPayment? payment;
  final num extraCod;
  final List<Service> services;
  final String serviceCode;
}

/// The order was sent, but nothing proves whether PostBus saved it.
class CreateUnknown implements Exception {
  const CreateUnknown();
}

class NewOrderApi {
  NewOrderApi(this._api, {this.settle = const Duration(seconds: 3)});
  final ApiClient _api;

  /// How long a lost request gets to finish on the server before looking for its order.
  final Duration settle;
  final _unsure = <String>{};

  Future<List<Product>> products(String search) async {
    final data =
        await _api.get('/api/v1/products', {
              'active': 'true',
              'page': '1',
              'pageSize': '50',
              if (search.isNotEmpty) 'q': search,
            })
            as Json;
    return (data['items'] as List? ?? const []).whereType<Json>().map(Product.fromJson).toList();
  }

  Future<List<BoxPreset>> presets() async =>
      (await _api.get('/api/v1/shipment-presets') as List).whereType<Json>().map(BoxPreset.fromJson).toList();

  Future<BoxPreset> savePreset(String name, ParcelBox box) async => BoxPreset.fromJson(
    await _api.post('/api/v1/shipment-presets', {
          'name': name,
          'weightGrams': box.weightGrams,
          'lengthCm': box.lengthCm,
          'widthCm': box.widthCm,
          'heightCm': box.heightCm,
          'serviceCode': box.serviceCode,
        })
        as Json,
  );

  Future<void> deletePreset(String id) => _api.delete('/api/v1/shipment-presets/$id');

  /// Moves the size to the top of the list. Not worth a message when it fails.
  Future<void> usedPreset(String id) async {
    try {
      await _api.post('/api/v1/shipment-presets/$id/use', const {});
    } on ApiException {
      // The list keeps its old order.
    }
  }

  Future<AiAddress> readAddress(String text, String key) async {
    final data = await _api.post('/api/v1/orders/whatsapp-parse', {'text': text, 'idempotencyKey': key}) as Json;
    return AiAddress(Address.fromJson(data['fields'] as Json? ?? const {}), _num(data['creditsRemaining']).round());
  }

  Future<({String city, String state})?> place(String pin) async {
    final data = await _api.get('/api/v1/auth/pincode', {'pincode': pin}) as Json;
    final office = (data['offices'] as List? ?? const []).whereType<Json>().firstOrNull;
    return office == null ? null : (city: _text(office['city']) ?? '', state: _text(office['state']) ?? '');
  }

  /// What the website's form starts with. The form still works when these cannot be read.
  Future<NewOrderDefaults> defaults() async {
    Future<Json> read(String path) async {
      try {
        return await _api.get('/api/v1/$path') as Json;
      } on ApiException {
        return const {};
      }
    }

    final (order, post) = await (read('order-defaults'), read('integrations/india-post')).wait;
    final contracts = [
      for (final row in (post['contracts'] as List? ?? const []).whereType<Json>())
        if (row['isActive'] != false && _text(row['contractId']) != null)
          for (final known in NewOrderDefaults.allServices)
            if (known.code == row['serviceCode']) (code: known.code, label: _text(row['label']) ?? known.label),
    ];
    final services = contracts.isEmpty ? NewOrderDefaults.allServices : contracts;
    final wanted = [post['bookingServiceOverride'], post['defaultServiceCode']];
    return NewOrderDefaults(
      payment: DraftPayment.values.where((payment) => payment.code == order['paymentStatus']).firstOrNull,
      extraCod: _num(order['extraCodCharge']),
      services: services,
      serviceCode:
          wanted.where((code) => services.any((service) => service.code == code)).firstOrNull as String? ??
          services.first.code,
    );
  }

  /// Creates the order and returns its id. After a lost answer it looks for the order instead of sending it
  /// again, so one form can never become two orders or two bookings.
  Future<String> create(OrderDraft draft, {required bool book}) async {
    if (_unsure.contains(draft.requestId)) {
      final String? saved;
      try {
        saved = await _find(draft.requestId);
      } on ApiException {
        throw const CreateUnknown();
      }
      if (saved != null) return saved;
    }
    try {
      final order = await _api.post('/api/v1/orders', draft.toJson(book: book)) as Json;
      return '${order['id']}';
    } on ApiException catch (failure) {
      if (!failure.outcomeUnknown) rethrow;
      _unsure.add(draft.requestId);
    }
    await Future<void>.delayed(settle);
    try {
      final saved = await _find(draft.requestId);
      if (saved != null) return saved;
    } on ApiException {
      // Still offline.
    }
    throw const CreateUnknown();
  }

  Future<String?> _find(String requestId) async {
    final data = await _api.get('/api/v1/orders', {'source': 'MANUAL', 'page': '1', 'pageSize': '5'}) as Json;
    for (final row in (data['items'] as List? ?? const []).whereType<Json>()) {
      final order = await _api.get('/api/v1/orders/${row['id']}') as Json;
      final metadata = order['metadata'];
      if (metadata is Map && metadata['appRequestId'] == requestId) return '${row['id']}';
    }
    return null;
  }
}
