import '../core/api_client.dart';
import '../core/theme.dart';
import '../documents/documents_api.dart';

String? _text(Object? value) {
  final text = value?.toString().trim() ?? '';
  return text.isEmpty ? null : text;
}

DateTime? _date(Object? value) => DateTime.tryParse('${value ?? ''}')?.toLocal();

class Scan {
  Scan.fromJson(Json json)
    : what = _text(json['event_description']) ?? _text(json['event_code']) ?? 'Scanned',
      office = _text(json['office_name']),
      at = _date(json['occurred_at']);

  final String what;
  final String? office;
  final DateTime? at;
}

class Parcel {
  Parcel.fromJson(Json json)
    : id = '${json['id']}',
      orderId = _text(json['order_id']),
      number = _text(json['tracking_number']) ?? _text(json['barcode']) ?? '',
      order = _text(json['orderNumber']),
      status = (_text(json['status']) ?? '').toUpperCase(),
      office = _text(json['lastScanOffice']),
      checkedAt = _date(json['lastTrackedAt']),
      scans = (json['events'] as List? ?? const []).whereType<Json>().map(Scan.fromJson).toList()
        ..sort((a, b) => (b.at ?? DateTime(0)).compareTo(a.at ?? DateTime(0)));

  final String id, number, status;
  final String? orderId, order, office;
  final DateTime? checkedAt;

  /// Newest first.
  final List<Scan> scans;

  ({String label, Tone tone}) get look => switch (status) {
    'DELIVERED' => (label: 'Delivered', tone: Tone.good),
    'IN_TRANSIT' || 'SHIPPED' => (label: 'On the way', tone: Tone.moving),
    'OUT_FOR_DELIVERY' => (label: 'Out for delivery', tone: Tone.moving),
    'NDR' => (label: 'Not delivered', tone: Tone.warn),
    'RTO' || 'RTO_IN_TRANSIT' => (label: 'Coming back', tone: Tone.warn),
    'RTO_DELIVERED' => (label: 'Returned', tone: Tone.bad),
    'BOOKED' || 'LABEL_READY' || 'MANIFEST_READY' || 'LABEL_PENDING' => (label: 'Booked', tone: Tone.info),
    'BOOKING' || 'QUEUED' || 'DRAFT' || 'READY' => (label: 'Not booked yet', tone: Tone.quiet),
    'FAILED' => (label: 'Booking failed', tone: Tone.bad),
    'CANCELLED' => (label: 'Cancelled', tone: Tone.quiet),
    '' => (label: 'Unknown', tone: Tone.quiet),
    _ => (label: status[0] + status.substring(1).toLowerCase().replaceAll('_', ' '), tone: Tone.quiet),
  };
}

class TrackingApi {
  const TrackingApi(this._api);
  final ApiClient _api;

  /// The newest 50 parcels, or those whose tracking number matches [search].
  Future<DocumentPage<Parcel>> parcels(String search) async {
    final data = await _api.get('/api/v1/tracking', {if (search.isNotEmpty) 'q': search}) as Json;
    final parcels = (data['items'] as List? ?? const []).whereType<Json>().map(Parcel.fromJson).toList();
    return DocumentPage(parcels, parcels.length);
  }

  /// Asks India Post for new scans and gives back what it said.
  Future<String> refresh(String id) async {
    final data = await _api.post('/api/v1/ndr-rto/$id/sync', const {});
    return (data is Map ? _text(data['message']) : null) ?? 'Checked with India Post.';
  }
}
