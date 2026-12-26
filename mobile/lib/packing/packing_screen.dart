import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:mobile_scanner/mobile_scanner.dart';

import '../core/api_client.dart';
import '../core/theme.dart';
import '../core/ui.dart';
import '../documents/paged_list.dart';
import '../orders/models.dart';
import '../orders/order_tile.dart';
import 'packing_api.dart';

/// Builds what reads barcodes and calls back with each one it sees.
typedef ScannerBuilder = Widget Function(void Function(String code) onCode);

/// Scan a label to mark its order packed.
class PackingScreen extends StatefulWidget {
  const PackingScreen({super.key, required this.packing, this.scanner = _camera});
  final PackingApi packing;
  final ScannerBuilder scanner;

  static Widget _camera(void Function(String) onCode) => _Camera(onCode);

  @override
  State<PackingScreen> createState() => _PackingScreenState();
}

class _PackingScreenState extends State<PackingScreen> {
  final _typed = TextEditingController();
  PackingDay? _day;
  PackResult? _result;
  String? _error, _dayError;
  bool _busy = false;

  /// The camera reports a label many times a second for as long as it is in view.
  String? _seen;
  DateTime _seenAt = DateTime(0);

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _typed.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    try {
      final day = await widget.packing.today();
      if (mounted) {
        setState(() {
          _day = day;
          _dayError = null;
        });
      }
    } on ApiException catch (failure) {
      if (mounted) setState(() => _dayError = failure.message);
    }
  }

  void _onCamera(String code) {
    final now = DateTime.now(), again = code == _seen && now.difference(_seenAt) < const Duration(seconds: 3);
    if (again) {
      _seenAt = now;
      return;
    }
    if (_busy) return;
    _seen = code;
    _seenAt = now;
    _pack(code);
  }

  Future<void> _pack(String text) async {
    final code = text.trim();
    if (_busy || code.isEmpty || !mounted) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final result = await widget.packing.scan(code);
      if (!mounted) return;
      if (_typed.text.trim() == code) _typed.clear();
      _result = result;
      // A longer buzz means "look at the phone".
      if (result.status == PackStatus.packed) {
        HapticFeedback.mediumImpact();
      } else {
        HapticFeedback.vibrate();
      }
    } on ApiException catch (failure) {
      _result = null;
      _error = failure.outcomeUnknown
          ? '${failure.message} Scan $code again. An order is never counted twice.'
          : failure.message;
      _seen = null; // The same label may be tried again at once.
      HapticFeedback.vibrate();
    }
    if (!mounted) return;
    setState(() => _busy = false);
    await _load();
  }

  Future<void> _undo(String orderId) async {
    if (_busy) return;
    setState(() => _busy = true);
    String message;
    try {
      message = await widget.packing.undo(orderId) ? 'Taken back.' : 'This order is not marked packed.';
      if (_result?.orderId == orderId) _result = null;
      _seen = null;
    } on ApiException catch (failure) {
      message = failure.message;
    }
    if (!mounted) return;
    setState(() => _busy = false);
    showMessage(context, message);
    await _load();
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context), day = _day;
    return Scaffold(
      appBar: AppBar(title: const Text('Packing')),
      body: RefreshIndicator(
        onRefresh: _load,
        child: ListView(
          physics: const AlwaysScrollableScrollPhysics(),
          padding: const EdgeInsets.fromLTRB(16, 16, 16, 32),
          children: [
            ClipRRect(
              borderRadius: BorderRadius.circular(14),
              child: SizedBox(
                height: 220,
                child: ColoredBox(color: navy, child: widget.scanner(_onCamera)),
              ),
            ),
            const SizedBox(height: 12),
            // Kept at one place, so the result of a scan is always read at the same spot.
            Semantics(liveRegion: true, child: _answer(context)),
            const SizedBox(height: 12),
            TextField(
              controller: _typed,
              textInputAction: TextInputAction.done,
              textCapitalization: TextCapitalization.characters,
              autocorrect: false,
              decoration: InputDecoration(
                labelText: 'Barcode or order number',
                suffixIcon: IconButton(
                  tooltip: 'Mark packed',
                  icon: const Icon(Icons.check),
                  onPressed: _busy ? null : () => _pack(_typed.text),
                ),
              ),
              onSubmitted: _pack,
            ),
            const SizedBox(height: 24),
            if (day == null && _dayError != null)
              Notice(_dayError!, icon: Icons.cloud_off, onRetry: _load)
            else if (day == null)
              const Skeleton(height: 88)
            else ...[
              Row(
                children: [
                  Expanded(child: _Count('Packed by you today', day.mine)),
                  const SizedBox(width: 12),
                  Expanded(child: _Count('Packed by the team', day.team)),
                ],
              ),
              if (day.recent.isNotEmpty) ...[
                const SizedBox(height: 24),
                Text('Your last scans', style: theme.textTheme.titleMedium?.copyWith(fontSize: 17)),
                const SizedBox(height: 12),
                for (final packed in day.recent)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 12),
                    child: DocumentTile(
                      title: packed.order ?? packed.barcode ?? 'Order',
                      icon: Icons.inventory_2_outlined,
                      detail: [?packed.barcode, if (packed.at != null) timeAgo(packed.at!)].join(' · '),
                      actions: [
                        if (packed.canUndo)
                          OutlinedButton(
                            onPressed: _busy ? null : () => _undo(packed.orderId!),
                            child: const Text('Undo'),
                          ),
                      ],
                    ),
                  ),
              ],
            ],
          ],
        ),
      ),
    );
  }

  Widget _answer(BuildContext context) {
    final result = _result;
    final (IconData icon, Tone tone, String title, String detail) = switch (result?.status) {
      _ when _busy => (Icons.hourglass_empty, Tone.quiet, 'Checking', ''),
      null when _error != null => (Icons.error_outline, Tone.bad, 'Not saved', _error!),
      null => (Icons.qr_code_scanner, Tone.quiet, 'Ready', 'Point the camera at the label.'),
      PackStatus.packed => (Icons.check_circle_outline, Tone.good, 'Packed', _name(result!)),
      PackStatus.already => (
        Icons.warning_amber_outlined,
        Tone.warn,
        'Already packed',
        '${_name(result!)}\n${['By ${result.packedBy ?? 'a team member'}', if (result.packedAt != null) timeAgo(result.packedAt!)].join(', ')}. '
            'Check that this is not a second parcel.',
      ),
      PackStatus.cancelled => (Icons.block, Tone.bad, 'Do not send. This order is cancelled.', _name(result!)),
      PackStatus.unknown => (Icons.help_outline, Tone.bad, 'Not found', 'No order here matches ${result!.code}.'),
    };
    final brightness = Theme.of(context).brightness, ink = tone.ink(brightness);
    return Container(
      constraints: const BoxConstraints(minHeight: 76),
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(color: tone.back(brightness), borderRadius: BorderRadius.circular(14)),
      child: Row(
        children: [
          Icon(icon, color: ink, size: 28),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(title, style: Theme.of(context).textTheme.titleMedium?.copyWith(color: ink)),
                if (detail.isNotEmpty) Text(detail, style: TextStyle(color: ink)),
              ],
            ),
          ),
        ],
      ),
    );
  }

  static String _name(PackResult result) => [?result.order, ?result.barcode].join(' · ');
}

class _Count extends StatelessWidget {
  const _Count(this.label, this.value);
  final String label;
  final int value;

  @override
  Widget build(BuildContext context) => Card(
    child: Padding(
      padding: const EdgeInsets.all(16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            formatCount(value),
            style: Theme.of(context).textTheme.headlineMedium?.copyWith(fontFeatures: steadyDigits),
          ),
          Text(label, style: Theme.of(context).textTheme.bodySmall),
        ],
      ),
    ),
  );
}

class _Camera extends StatefulWidget {
  const _Camera(this.onCode);
  final void Function(String code) onCode;

  @override
  State<_Camera> createState() => _CameraState();
}

class _CameraState extends State<_Camera> {
  // The line barcode on labels only: labels may also carry a QR code that is not an order.
  final _camera = MobileScannerController(formats: const [BarcodeFormat.code128, BarcodeFormat.code39]);

  @override
  void dispose() {
    _camera.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Stack(
    fit: StackFit.expand,
    children: [
      MobileScanner(
        controller: _camera,
        onDetect: (capture) {
          final code = capture.barcodes.firstOrNull?.rawValue;
          if (code != null) widget.onCode(code);
        },
        errorBuilder: (context, error) => Center(
          child: Padding(
            padding: const EdgeInsets.all(24),
            child: Text(
              error.errorCode == MobileScannerErrorCode.permissionDenied
                  ? 'PostBus may not use the camera. Allow it in phone settings, or type the number below.'
                  : 'The camera did not open. Type the number below.',
              textAlign: TextAlign.center,
              style: const TextStyle(color: Colors.white),
            ),
          ),
        ),
      ),
      Align(
        alignment: Alignment.bottomRight,
        child: Padding(
          padding: const EdgeInsets.all(8),
          child: ValueListenableBuilder(
            valueListenable: _camera,
            builder: (context, state, _) => state.torchState == TorchState.unavailable || !state.isRunning
                ? const SizedBox.shrink()
                : IconButton.filled(
                    tooltip: 'Light',
                    style: IconButton.styleFrom(backgroundColor: Colors.black54, foregroundColor: Colors.white),
                    icon: Icon(state.torchState == TorchState.on ? Icons.flash_on : Icons.flash_off),
                    onPressed: _camera.toggleTorch,
                  ),
          ),
        ),
      ),
    ],
  );
}
