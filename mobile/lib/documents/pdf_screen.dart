import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:printing/printing.dart';

import '../core/api_client.dart';

/// Shows a PDF with print and share buttons.
class PdfScreen extends StatefulWidget {
  const PdfScreen({super.key, required this.title, required this.fileName, required this.load});
  final String title, fileName;
  final Future<Uint8List> Function() load;

  static Route<void> route({
    required String title,
    required String fileName,
    required Future<Uint8List> Function() load,
  }) => MaterialPageRoute(
    builder: (_) => PdfScreen(title: title, fileName: fileName, load: load),
  );

  @override
  State<PdfScreen> createState() => _PdfScreenState();
}

class _PdfScreenState extends State<PdfScreen> {
  Uint8List? _file;
  String? _error;

  String get _name => '${widget.fileName.replaceAll(RegExp(r'[^\w.-]+'), '_')}.pdf';

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() => _error = null);
    try {
      final file = await widget.load();
      if (mounted) setState(() => _file = file);
    } on ApiException catch (failure) {
      if (mounted) setState(() => _error = failure.message);
    }
  }

  @override
  Widget build(BuildContext context) {
    final file = _file;
    return Scaffold(
      appBar: AppBar(
        title: Text(widget.title, overflow: TextOverflow.ellipsis),
        actions: [
          IconButton(
            tooltip: 'Share',
            icon: const Icon(Icons.share_outlined),
            onPressed: file == null ? null : () => Printing.sharePdf(bytes: file, filename: _name),
          ),
        ],
      ),
      body: file != null
          ? PdfPreview(
              build: (_) => file,
              useActions: false,
              canDebug: false,
              pdfFileName: _name,
              loadingWidget: const CircularProgressIndicator(),
              onError: (_, _) => const Center(child: Text('This phone could not show the file. Try Share.')),
            )
          : Center(
              child: _error == null
                  ? const CircularProgressIndicator()
                  : Padding(
                      padding: const EdgeInsets.all(24),
                      child: Column(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Text(_error!, textAlign: TextAlign.center),
                          const SizedBox(height: 16),
                          OutlinedButton(onPressed: _load, child: const Text('Try again')),
                        ],
                      ),
                    ),
            ),
      bottomNavigationBar: file == null
          ? null
          : SafeArea(
              minimum: const EdgeInsets.fromLTRB(16, 8, 16, 12),
              child: FilledButton.icon(
                onPressed: () => Printing.layoutPdf(onLayout: (_) => file, name: _name, dynamicLayout: false),
                icon: const Icon(Icons.print_outlined),
                label: const Text('Print'),
              ),
            ),
    );
  }
}
