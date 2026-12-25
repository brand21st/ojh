import 'package:flutter/material.dart';
import 'package:intl/intl.dart';

import '../core/api_client.dart';
import 'documents_api.dart';
import 'paged_list.dart';
import 'pdf_screen.dart';

/// The parcels on one manifest, with its handover sheet to print or share.
class ManifestScreen extends StatefulWidget {
  const ManifestScreen({super.key, required this.manifest, required this.documents});
  final Manifest manifest;
  final DocumentsApi documents;

  static Route<void> route(Manifest manifest, DocumentsApi documents) => MaterialPageRoute(
    builder: (_) => ManifestScreen(manifest: manifest, documents: documents),
  );

  @override
  State<ManifestScreen> createState() => _ManifestScreenState();
}

class _ManifestScreenState extends State<ManifestScreen> {
  late Manifest _manifest = widget.manifest;
  bool _loaded = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final manifest = await widget.documents.manifest(widget.manifest.id);
      if (!mounted) return;
      setState(() {
        _manifest = manifest;
        _loaded = true;
        _error = null;
      });
    } on ApiException catch (failure) {
      if (mounted) setState(() => _error = failure.message);
    }
  }

  @override
  Widget build(BuildContext context) {
    final manifest = _manifest;
    final scheme = Theme.of(context).colorScheme;
    return Scaffold(
      appBar: AppBar(title: Text(manifest.title, overflow: TextOverflow.ellipsis)),
      body: RefreshIndicator(
        onRefresh: _load,
        child: ListView(
          physics: const AlwaysScrollableScrollPhysics(),
          padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
          children: [
            Text(
              [
                manifest.statusLabel,
                if (manifest.date != null) DateFormat('d MMM yyyy').format(manifest.date!),
                manifest.count == 1 ? '1 parcel' : '${manifest.count} parcels',
                ?manifest.office,
                if (manifest.handedOverTo != null) 'Given to ${manifest.handedOverTo}',
              ].join(' · '),
              style: TextStyle(color: scheme.onSurfaceVariant),
            ),
            const SizedBox(height: 16),
            if (_error != null) ...[
              Text(_error!, style: TextStyle(color: scheme.error)),
              const SizedBox(height: 8),
              OutlinedButton(onPressed: _load, child: const Text('Try again')),
            ] else if (!_loaded)
              const Center(
                child: Padding(padding: EdgeInsets.all(40), child: CircularProgressIndicator()),
              )
            else if (manifest.lines.isEmpty)
              const Text('No parcels on this manifest.'),
            for (final line in manifest.lines)
              Padding(
                padding: const EdgeInsets.only(bottom: 10),
                child: DocumentTile(
                  title: line.barcode,
                  status: line.orderNumber,
                  detail: [?line.consignee, if (line.place.isNotEmpty) line.place].join(', '),
                ),
              ),
          ],
        ),
      ),
      bottomNavigationBar: SafeArea(
        minimum: const EdgeInsets.fromLTRB(16, 8, 16, 12),
        child: FilledButton.icon(
          onPressed: () => Navigator.of(context).push(
            PdfScreen.route(
              title: manifest.title,
              fileName: 'manifest-${manifest.title}',
              load: () => widget.documents.manifestFile(manifest.id),
            ),
          ),
          icon: const Icon(Icons.description_outlined),
          label: const Text('Open manifest sheet'),
        ),
      ),
    );
  }
}
