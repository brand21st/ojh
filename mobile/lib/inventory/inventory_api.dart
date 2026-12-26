import '../core/api_client.dart';
import '../documents/documents_api.dart';
import '../orders/new_order/new_order_api.dart' show Product;

int _count(Object? value) => (value is num ? value : num.tryParse('$value') ?? 0).round();
String? _text(Object? value) {
  final text = value?.toString().trim() ?? '';
  return text.isEmpty ? null : text;
}

enum StockFilter {
  all('all', 'All'),
  low('lowStock', 'Low stock'),
  out('outOfStock', 'Out of stock');

  const StockFilter(this.code, this.label);
  final String code, label;
}

class StockItem {
  StockItem.fromJson(Json json)
    : product = Product.fromJson(json),
      onHand = _count(json['onHand']),
      reserved = _count(json['reserved']),
      lowAt = _count(json['lowStockThreshold']),
      active = json['active'] != false;

  final Product product;
  final int onHand, reserved, lowAt;
  final bool active;

  /// What can still be sold.
  int get available => onHand - reserved;
  bool get isOut => available <= 0;
  bool get isLow => !isOut && available <= lowAt;
}

class StockSummary {
  StockSummary.fromJson(Json json)
    : products = _count(json['totalProducts']),
      units = _count(json['totalStock']),
      low = _count(json['lowStock']),
      out = _count(json['outOfStock']);

  final int products, units, low, out;
}

class StockChange {
  StockChange.fromJson(Json json)
    : quantity = _count(json['quantityDelta']),
      left = json['balanceAfter'] == null ? null : _count(json['balanceAfter']),
      note = _text(json['note']),
      reason = _text(json['reason'])?.toUpperCase() ?? '',
      at = DateTime.tryParse('${json['createdAt'] ?? ''}')?.toLocal();

  final int quantity;
  final int? left;
  final String? note;
  final String reason;
  final DateTime? at;

  String get label => switch (reason) {
    'ADJUSTMENT' => 'Changed by hand',
    'OPENING' => 'First stock',
    '' => 'Stock change',
    _ when reason.contains('RETURN') || reason.contains('RESTOCK') || reason.contains('CANCEL') => 'Back from an order',
    _ when reason.contains('ORDER') || reason.contains('SALE') => 'Order',
    _ => reason[0] + reason.substring(1).toLowerCase().replaceAll('_', ' '),
  };
}

class InventoryApi {
  const InventoryApi(this._api);
  final ApiClient _api;
  static const _size = 25;

  Future<StockSummary> summary() async => StockSummary.fromJson(await _api.get('/api/v1/inventory/summary') as Json);

  Future<DocumentPage<StockItem>> items(int page, {String search = '', StockFilter filter = StockFilter.all}) async {
    final data =
        await _api.get('/api/v1/products', {
              'page': '$page',
              'pageSize': '$_size',
              'stock': filter.code,
              if (search.isNotEmpty) 'q': search,
            })
            as Json;
    return DocumentPage([
      for (final row in (data['items'] as List? ?? const []).whereType<Json>()) StockItem.fromJson(row),
    ], _count(data['total']));
  }

  Future<StockItem> item(String id) async => StockItem.fromJson(await _api.get('/api/v1/products/$id') as Json);

  /// Adds (or with a minus, takes away) stock. Connected stores get the new number from the server.
  Future<StockItem> change(String id, int quantity, String note) async => StockItem.fromJson(
    await _api.post('/api/v1/products/$id/adjustments', {'quantityDelta': quantity, if (note.isNotEmpty) 'note': note})
        as Json,
  );

  Future<DocumentPage<StockChange>> changes(String id, int page) async {
    final data =
        await _api.get('/api/v1/inventory/movements', {'productId': id, 'page': '$page', 'pageSize': '$_size'}) as Json;
    return DocumentPage([
      for (final row in (data['items'] as List? ?? const []).whereType<Json>()) StockChange.fromJson(row),
    ], _count(data['total']));
  }
}
