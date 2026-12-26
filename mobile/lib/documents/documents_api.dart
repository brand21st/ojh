import 'dart:typed_data';

import '../core/api_client.dart';

typedef Json = Map<String, dynamic>;

class DocumentPage<T> {
  const DocumentPage(this.items, this.total);
  final List<T> items;
  final int total;
}

String? _text(Object? value) {
  final text = value?.toString().trim() ?? '';
  return text.isEmpty ? null : text;
}

DateTime? _date(Object? value) => DateTime.tryParse('$value')?.toLocal();

/// One parcel's papers: the PostBus label and the packing slip.
class LabelRow {
  const LabelRow({this.labelId, this.slipId, this.orderNumber, this.tracking, this.createdAt, this.ready = false});

  factory LabelRow.fromJson(Json json) => LabelRow(
    labelId: _text(json['indiaPostLabelId']),
    slipId: _text(json['packingLabelId']),
    orderNumber: _text(json['orderNumber']),
    tracking: _text(json['trackingNumber']),
    createdAt: _date(json['createdAt']),
    ready: '${json['barcodeStatus']}'.toUpperCase() == 'READY',
  );

  final String? labelId, slipId, orderNumber, tracking;
  final DateTime? createdAt;
  final bool ready;
}

class Manifest {
  const Manifest({
    required this.id,
    required this.status,
    required this.count,
    this.number,
    this.date,
    this.office,
    this.handedOverTo,
    this.lines = const [],
  });

  factory Manifest.fromJson(Json json) => Manifest(
    id: '${json['id']}',
    number: _text(json['number']),
    status: '${json['status']}',
    count: (json['shipmentCount'] as num?)?.toInt() ?? 0,
    date: _date(json['date']),
    office: _text(json['officeName']),
    handedOverTo: _text(json['handedOverTo']),
    lines: [
      for (final line in (json['lines'] as List? ?? const []).whereType<Json>())
        ManifestLine(
          barcode: _text(line['barcode']) ?? '',
          orderNumber: _text(line['orderNumber']),
          consignee: _text(line['consignee']),
          place: [_text(line['city']), _text(line['pincode'])].whereType<String>().join(' '),
        ),
    ],
  );

  final String id, status;
  final String? number, office, handedOverTo;
  final int count;
  final DateTime? date;
  final List<ManifestLine> lines;

  String get title => number ?? 'New manifest';
  String get statusLabel => switch (status) {
    'DRAFT' => 'Draft',
    'CLOSED' => 'Closed',
    'HANDED_OVER' => 'Handed over',
    _ => status,
  };
}

class ManifestLine {
  const ManifestLine({required this.barcode, this.orderNumber, this.consignee, this.place = ''});
  final String barcode, place;
  final String? orderNumber, consignee;
}

enum InvoiceKind {
  sales('Sales invoices', 'sales-invoices'),
  shipping('Shipping documents', 'invoices');

  const InvoiceKind(this.label, this.path);
  final String label, path;
}

class Invoice {
  const Invoice({
    required this.id,
    required this.kind,
    required this.status,
    required this.total,
    this.number,
    this.customer,
    this.orderNumber,
    this.date,
  });

  factory Invoice.fromJson(InvoiceKind kind, Json json) => Invoice(
    id: '${json['id']}',
    kind: kind,
    status: '${json['status']}'.toUpperCase(),
    total: kind == InvoiceKind.sales
        ? (json['grandTotalPaise'] as num? ?? 0) / 100
        : num.tryParse('${json['totalAmount']}') ?? 0,
    number: _text(json['invoiceNumber']),
    customer: _text(json['customerName']),
    orderNumber: _text(json['orderNumber']),
    date: _date(json['invoiceDate']),
  );

  final String id, status;
  final InvoiceKind kind;
  final num total;
  final String? number, customer, orderNumber;
  final DateTime? date;

  /// A draft or failed invoice has no file yet.
  bool get hasFile => switch (kind) {
    InvoiceKind.sales => status == 'ISSUED' || status == 'CANCELLED',
    InvoiceKind.shipping => status != 'FAILED' && status != 'PENDING',
  };

  String get statusLabel => switch (status) {
    'DRAFT' => 'Draft',
    'NEEDS_REVIEW' => 'Needs review',
    'ISSUED' => 'Issued',
    'CANCELLED' => 'Cancelled',
    'PENDING' => 'Being made',
    'FAILED' => 'Failed',
    _ => 'Ready',
  };
}

class DocumentsApi {
  DocumentsApi(this._api);
  final ApiClient _api;
  static const pageSize = 20;

  Future<DocumentPage<T>> _list<T>(String path, T Function(Json) read, int page, [Map<String, String>? more]) async {
    final data = await _api.get('/api/v1/$path', {'page': '$page', 'pageSize': '$pageSize', ...?more}) as Json;
    final items = (data['items'] as List? ?? const []).whereType<Json>().map(read).toList();
    return DocumentPage(items, (data['total'] as num?)?.toInt() ?? items.length);
  }

  Future<DocumentPage<LabelRow>> labels(int page, {String search = ''}) =>
      _list('labels', LabelRow.fromJson, page, {if (search.isNotEmpty) 'q': search});

  Future<DocumentPage<Manifest>> manifests(int page) => _list('manifests', Manifest.fromJson, page);

  Future<DocumentPage<Invoice>> invoices(InvoiceKind kind, int page) =>
      _list(kind.path, (json) => Invoice.fromJson(kind, json), page);

  Future<Manifest> manifest(String id) async => Manifest.fromJson(await _api.get('/api/v1/manifests/$id') as Json);

  /// The label PostBus makes in the seller's own design (the website calls it "Shipping Slip"), not
  /// India Post's. It needs no answer from India Post, so it also opens while India Post is down.
  Future<Uint8List> labelFile(String id) => _api.file('/api/v1/labels/$id/shipping-slip');

  Future<Uint8List> slipFile(String id) => _api.file('/api/v1/labels/$id/download');
  Future<Uint8List> manifestFile(String id) => _api.file('/api/v1/manifests/$id/export', {'format': 'pdf'});
  Future<Uint8List> invoiceFile(Invoice invoice) => _api.file('/api/v1/${invoice.kind.path}/${invoice.id}/download');
}
