import 'dart:async';

import 'package:flutter/material.dart';
import 'package:intl/intl.dart';

import '../core/theme.dart';
import '../core/ui.dart';
import '../orders/models.dart';
import 'documents_api.dart';
import 'manifest_screen.dart';
import 'paged_list.dart';
import 'pdf_screen.dart';

String _day(DateTime? date) => date == null ? '' : DateFormat('d MMM yyyy').format(date);
String _join(List<String?> parts) => parts.where((part) => part != null && part.isNotEmpty).join(' · ');

class DocumentsScreen extends StatelessWidget {
  const DocumentsScreen({
    super.key,
    required this.documents,
    required this.permissions,
    required this.changes,
    required this.onSettings,
    this.banner,
  });

  final DocumentsApi documents;
  final Set<String> permissions;
  final Stream<void> changes;
  final VoidCallback onSettings;
  final Widget? banner;

  @override
  Widget build(BuildContext context) {
    final tabs = <(String, Widget)>[
      if (permissions.contains('labels.read')) ('Labels', _Labels(documents: documents, changes: changes)),
      if (permissions.contains('manifests.read')) ('Manifests', _Manifests(documents: documents, changes: changes)),
      if (permissions.contains('orders.read')) ('Invoices', _Invoices(documents: documents, changes: changes)),
    ];
    return DefaultTabController(
      length: tabs.length,
      child: Scaffold(
        appBar: AppBar(
          title: const Text('Documents'),
          actions: [
            IconButton(tooltip: 'Alerts and account', icon: const Icon(Icons.settings_outlined), onPressed: onSettings),
          ],
          bottom: tabs.isEmpty ? null : TabBar(tabs: [for (final (label, _) in tabs) Tab(text: label)]),
        ),
        body: Column(
          children: [
            ?banner,
            Expanded(
              child: tabs.isEmpty
                  ? const Notice('Your role cannot open documents. Ask the workspace owner.', icon: Icons.lock_outline)
                  : TabBarView(children: [for (final (_, page) in tabs) page]),
            ),
          ],
        ),
      ),
    );
  }
}

class _Labels extends StatefulWidget {
  const _Labels({required this.documents, required this.changes});
  final DocumentsApi documents;
  final Stream<void> changes;

  @override
  State<_Labels> createState() => _LabelsState();
}

class _LabelsState extends State<_Labels> with AutomaticKeepAliveClientMixin {
  Timer? _typing;
  String _search = '';

  @override
  bool get wantKeepAlive => true;

  @override
  void dispose() {
    _typing?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    super.build(context);
    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
          child: TextField(
            textInputAction: TextInputAction.search,
            decoration: const InputDecoration(
              hintText: 'Order or tracking number',
              prefixIcon: Icon(Icons.search),
              isDense: true,
            ),
            onChanged: (text) {
              _typing?.cancel();
              _typing = Timer(const Duration(milliseconds: 350), () {
                if (mounted) setState(() => _search = text.trim());
              });
            },
          ),
        ),
        Expanded(
          child: PagedList<LabelRow>(
            key: ValueKey(_search),
            changes: widget.changes,
            load: (page) => widget.documents.labels(page, search: _search),
            empty: _search.isEmpty
                ? 'No labels yet. A label appears here once an order is booked.'
                : 'No label matches "$_search".',
            row: (label) {
              final name = label.orderNumber ?? label.tracking ?? 'Label';
              final open = label.labelId == null || !label.ready
                  ? null
                  : () => Navigator.of(context).push(
                      PdfScreen.route(
                        title: 'Label $name',
                        fileName: 'label-${label.tracking ?? name}',
                        load: () => widget.documents.labelFile(label.labelId!),
                      ),
                    );
              return DocumentTile(
                title: name,
                status: label.labelId == null ? 'No label yet' : (label.ready ? 'Ready' : 'Not ready'),
                tone: label.labelId != null && label.ready ? Tone.good : Tone.quiet,
                icon: Icons.qr_code_2,
                detail: _join([label.tracking, _day(label.createdAt)]),
                onTap: open,
                actions: [
                  if (open != null) OutlinedButton(onPressed: open, child: const Text('Open label')),
                  if (label.slipId != null)
                    OutlinedButton(
                      onPressed: () => Navigator.of(context).push(
                        PdfScreen.route(
                          title: 'Packing slip $name',
                          fileName: 'packing-slip-$name',
                          load: () => widget.documents.slipFile(label.slipId!),
                        ),
                      ),
                      child: const Text('Packing slip'),
                    ),
                ],
              );
            },
          ),
        ),
      ],
    );
  }
}

class _Manifests extends StatelessWidget {
  const _Manifests({required this.documents, required this.changes});
  final DocumentsApi documents;
  final Stream<void> changes;

  @override
  Widget build(BuildContext context) => PagedList<Manifest>(
    changes: changes,
    load: documents.manifests,
    empty: 'No manifests yet. PostBus makes one when booked parcels have labels.',
    row: (manifest) => DocumentTile(
      title: manifest.title,
      status: manifest.statusLabel,
      tone: manifest.status == 'HANDED_OVER' ? Tone.good : (manifest.status == 'CLOSED' ? Tone.info : Tone.quiet),
      icon: Icons.fact_check_outlined,
      detail: _join([
        _day(manifest.date),
        manifest.count == 1 ? '1 parcel' : '${formatCount(manifest.count)} parcels',
        manifest.office,
      ]),
      onTap: () => Navigator.of(context).push(ManifestScreen.route(manifest, documents)),
    ),
  );
}

class _Invoices extends StatefulWidget {
  const _Invoices({required this.documents, required this.changes});
  final DocumentsApi documents;
  final Stream<void> changes;

  @override
  State<_Invoices> createState() => _InvoicesState();
}

class _InvoicesState extends State<_Invoices> with AutomaticKeepAliveClientMixin {
  InvoiceKind _kind = InvoiceKind.sales;

  @override
  bool get wantKeepAlive => true;

  @override
  Widget build(BuildContext context) {
    super.build(context);
    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
          child: SizedBox(
            width: double.infinity,
            child: SegmentedButton<InvoiceKind>(
              showSelectedIcon: false,
              segments: [for (final kind in InvoiceKind.values) ButtonSegment(value: kind, label: Text(kind.label))],
              selected: {_kind},
              onSelectionChanged: (picked) => setState(() => _kind = picked.first),
            ),
          ),
        ),
        Expanded(
          child: PagedList<Invoice>(
            key: ValueKey(_kind),
            changes: widget.changes,
            load: (page) => widget.documents.invoices(_kind, page),
            empty: _kind == InvoiceKind.sales
                ? 'No sales invoices yet. Create them on the website.'
                : 'No shipping documents yet. PostBus makes one when an order is booked.',
            row: (invoice) {
              final name = invoice.number ?? (invoice.orderNumber == null ? 'Invoice' : 'Order ${invoice.orderNumber}');
              return DocumentTile(
                title: name,
                status: invoice.statusLabel,
                tone: switch (invoice.status) {
                  'NEEDS_REVIEW' || 'PENDING' => Tone.warn,
                  'FAILED' => Tone.bad,
                  'DRAFT' || 'CANCELLED' => Tone.quiet,
                  _ => Tone.good,
                },
                icon: Icons.receipt_long_outlined,
                detail: _join([invoice.customer, if (invoice.number != null) invoice.orderNumber, _day(invoice.date)]),
                trailing: formatMoney(invoice.total),
                onTap: !invoice.hasFile
                    ? null
                    : () => Navigator.of(context).push(
                        PdfScreen.route(title: name, fileName: name, load: () => widget.documents.invoiceFile(invoice)),
                      ),
              );
            },
          ),
        ),
      ],
    );
  }
}
