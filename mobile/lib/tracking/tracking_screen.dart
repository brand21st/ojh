import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:intl/intl.dart';

import '../core/api_client.dart';
import '../core/search_field.dart';
import '../core/theme.dart';
import '../core/ui.dart';
import '../documents/paged_list.dart';
import '../orders/order_tile.dart';
import 'tracking_api.dart';

/// Where the parcels are, newest booking first.
class TrackingScreen extends StatefulWidget {
  const TrackingScreen({
    super.key,
    required this.tracking,
    required this.changes,
    required this.canRefresh,
    this.onOpenOrder,
    this.banner,
  });
  final TrackingApi tracking;
  final Stream<void> changes;
  final bool canRefresh;
  final void Function(String orderId)? onOpenOrder;
  final Widget? banner;

  @override
  State<TrackingScreen> createState() => _TrackingScreenState();
}

class _TrackingScreenState extends State<TrackingScreen> {
  String _search = '';

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Tracking')),
    body: Column(
      children: [
        ?widget.banner,
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
          child: SearchField(hint: 'Tracking number', onSearch: (text) => setState(() => _search = text)),
        ),
        Expanded(
          child: PagedList<Parcel>(
            key: ValueKey(_search),
            changes: widget.changes,
            load: (_) => widget.tracking.parcels(_search),
            empty: _search.isEmpty
                ? 'No parcels yet. A parcel appears here once it is booked.'
                : 'No parcel matches "$_search".',
            emptyIcon: Icons.local_shipping_outlined,
            row: (parcel) {
              final last = parcel.scans.firstOrNull, look = parcel.look;
              return DocumentTile(
                title: parcel.order ?? parcel.number,
                status: look.label,
                tone: look.tone,
                icon: Icons.local_shipping_outlined,
                detail: [
                  parcel.number,
                  if (last != null)
                    [last.what, ?(last.office ?? parcel.office), if (last.at != null) timeAgo(last.at!)].join(' · ')
                  else
                    'No scans yet',
                ].join('\n'),
                onTap: () => Navigator.of(context).push(
                  MaterialPageRoute<void>(
                    builder: (_) => ParcelScreen(
                      parcel: parcel,
                      tracking: widget.tracking,
                      canRefresh: widget.canRefresh,
                      onOpenOrder: widget.onOpenOrder,
                    ),
                  ),
                ),
              );
            },
          ),
        ),
      ],
    ),
  );
}

/// Every scan of one parcel.
class ParcelScreen extends StatefulWidget {
  const ParcelScreen({
    super.key,
    required this.parcel,
    required this.tracking,
    required this.canRefresh,
    this.onOpenOrder,
  });
  final Parcel parcel;
  final TrackingApi tracking;
  final bool canRefresh;
  final void Function(String orderId)? onOpenOrder;

  @override
  State<ParcelScreen> createState() => _ParcelScreenState();
}

class _ParcelScreenState extends State<ParcelScreen> {
  late Parcel _parcel = widget.parcel;
  bool _asking = false;

  Future<void> _refresh() async {
    setState(() => _asking = true);
    String message;
    try {
      message = await widget.tracking.refresh(_parcel.id);
      final found = await widget.tracking.parcels(_parcel.number);
      if (!mounted) return;
      _parcel = found.items.where((parcel) => parcel.id == _parcel.id).firstOrNull ?? _parcel;
    } on ApiException catch (failure) {
      message = failure.message;
    }
    if (!mounted) return;
    setState(() => _asking = false);
    showMessage(context, message);
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context), parcel = _parcel, look = parcel.look;
    return Scaffold(
      appBar: AppBar(title: Text(parcel.order ?? 'Parcel', overflow: TextOverflow.ellipsis)),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(16, 16, 16, 32),
        children: [
          Card(
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  StatusPill(look.label, tone: look.tone),
                  const SizedBox(height: 8),
                  Row(
                    children: [
                      Expanded(
                        child: SelectableText(
                          parcel.number,
                          style: theme.textTheme.titleLarge?.copyWith(fontFeatures: steadyDigits),
                        ),
                      ),
                      IconButton(
                        tooltip: 'Copy tracking number',
                        icon: const Icon(Icons.copy_outlined),
                        onPressed: () async {
                          await Clipboard.setData(ClipboardData(text: parcel.number));
                          if (context.mounted) showMessage(context, 'Tracking number copied.');
                        },
                      ),
                    ],
                  ),
                  if (parcel.checkedAt != null)
                    Text('Checked ${timeAgo(parcel.checkedAt!)}', style: theme.textTheme.bodySmall),
                  if (parcel.orderId != null && widget.onOpenOrder != null) ...[
                    const SizedBox(height: 12),
                    OutlinedButton(
                      onPressed: () => widget.onOpenOrder!(parcel.orderId!),
                      child: const Text('Open order'),
                    ),
                  ],
                ],
              ),
            ),
          ),
          const SizedBox(height: 24),
          Text('Scans', style: theme.textTheme.titleMedium?.copyWith(fontSize: 17)),
          const SizedBox(height: 12),
          if (parcel.scans.isEmpty)
            const Text(
              'No scans yet. If this stays empty after a few days, India Post may not have turned on tracking '
              'for your Customer ID. Ask your India Post office.',
            )
          else
            Card(
              child: Padding(
                padding: const EdgeInsets.fromLTRB(16, 16, 16, 0),
                child: Column(
                  children: [
                    for (final (index, scan) in parcel.scans.indexed)
                      _ScanRow(scan, newest: index == 0, last: index == parcel.scans.length - 1),
                  ],
                ),
              ),
            ),
        ],
      ),
      bottomNavigationBar: !widget.canRefresh
          ? null
          : BottomBar(
              child: FilledButton.icon(
                onPressed: _asking ? null : _refresh,
                icon: const Icon(Icons.refresh),
                label: Text(_asking ? 'Asking India Post' : 'Check for new scans'),
              ),
            ),
    );
  }
}

class _ScanRow extends StatelessWidget {
  const _ScanRow(this.scan, {required this.newest, required this.last});
  final Scan scan;
  final bool newest, last;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context), scheme = theme.colorScheme;
    return IntrinsicHeight(
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          SizedBox(
            width: 16,
            child: Column(
              children: [
                const SizedBox(height: 5),
                Container(
                  width: 12,
                  height: 12,
                  decoration: BoxDecoration(
                    shape: BoxShape.circle,
                    color: newest ? scheme.onSurface : null,
                    border: Border.all(color: newest ? scheme.onSurface : scheme.outline, width: 2),
                  ),
                ),
                if (!last) Expanded(child: Container(width: 2, color: scheme.outlineVariant)),
              ],
            ),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Padding(
              padding: const EdgeInsets.only(bottom: 16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(scan.what, style: TextStyle(fontWeight: newest ? FontWeight.w700 : FontWeight.w500)),
                  Text(
                    [?scan.office, if (scan.at != null) DateFormat('d MMM, h:mm a').format(scan.at!)].join(' · '),
                    style: theme.textTheme.bodySmall,
                  ),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}
