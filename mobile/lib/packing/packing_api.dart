import '../core/api_client.dart';

String? _text(Object? value) {
  final text = value?.toString().trim() ?? '';
  return text.isEmpty ? null : text;
}

int _count(Object? value) => value is num ? value.round() : int.tryParse('$value') ?? 0;
DateTime? _date(Object? value) => DateTime.tryParse('${value ?? ''}')?.toLocal();

enum PackStatus { packed, already, cancelled, unknown }

class PackResult {
  PackResult.fromJson(Json json, this.code)
    : status = switch (json['status']) {
        'PACKED' => PackStatus.packed,
        'ALREADY_PACKED' => PackStatus.already,
        'CANCELLED' => PackStatus.cancelled,
        _ => PackStatus.unknown,
      },
      orderId = _text(json['orderId']),
      order = _text(json['orderNumber']),
      barcode = _text(json['barcode']),
      packedBy = _text(json['packedByName']),
      packedAt = _date(json['packedAt']);

  final PackStatus status;
  final String code;
  final String? orderId, order, barcode, packedBy;
  final DateTime? packedAt;
}

class PackedOrder {
  PackedOrder.fromJson(Json json)
    : orderId = _text(json['orderId']),
      order = _text(json['orderNumber']),
      barcode = _text(json['barcode']),
      at = _date(json['occurredAt']);

  final String? orderId, order, barcode;
  final DateTime? at;

  /// The server lets the packer take a scan back for 15 minutes.
  bool get canUndo => orderId != null && at != null && DateTime.now().difference(at!).inMinutes < 15;
}

class PackingDay {
  PackingDay.fromJson(Json json)
    : mine = _count(json['mine']),
      team = _count(json['team']),
      recent = (json['recent'] as List? ?? const []).whereType<Json>().map(PackedOrder.fromJson).toList();

  final int mine, team;
  final List<PackedOrder> recent;
}

class PackingApi {
  const PackingApi(this._api);
  final ApiClient _api;

  Future<PackingDay> today() async => PackingDay.fromJson(await _api.get('/api/v1/packing/today') as Json);

  Future<PackResult> scan(String code) async =>
      PackResult.fromJson(await _api.post('/api/v1/packing/scan', {'code': code}) as Json, code);

  Future<bool> undo(String orderId) async {
    final data = await _api.post('/api/v1/packing/undo', {'orderId': orderId});
    return data is Map && data['ok'] == true;
  }
}
