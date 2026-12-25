import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:intl/intl.dart';
import 'package:share_plus/share_plus.dart';
import 'package:url_launcher/url_launcher.dart';

import '../auth/session.dart';
import '../core/api_client.dart';
import '../core/theme.dart';
import 'box_picker.dart';
import 'edit_sheets.dart';
import 'live_sync.dart';
import 'models.dart';
import 'new_order/draft.dart';
import 'new_order/new_order_api.dart';
import 'order_tile.dart';
import 'orders_api.dart';
import 'section.dart';

class OrderScreen extends StatefulWidget {
  const OrderScreen({
    super.key,
    required this.orderId,
    required this.orders,
    required this.newOrder,
    required this.workspace,
    required this.changes,
    this.initial,
    this.banner,
    this.onOpenLabel,
  });

  final String orderId;
  final Order? initial;
  final OrdersApi orders;

  /// Saved box sizes and PIN lookup.
  final NewOrderApi newOrder;
  final Workspace workspace;
  final Stream<void> changes;
  final Widget? banner;

  /// Opens the label of a booked parcel; null when this member may not see labels.
  final void Function(Order order)? onOpenLabel;

  static Route<void> route(
    String orderId, {
    Order? initial,
    required OrdersApi orders,
    required NewOrderApi newOrder,
    required Workspace workspace,
    required LiveSync live,
    Widget? banner,
    void Function(Order order)? onOpenLabel,
  }) => MaterialPageRoute(
    builder: (_) => OrderScreen(
      orderId: orderId,
      initial: initial,
      orders: orders,
      newOrder: newOrder,
      workspace: workspace,
      changes: live.changes,
      banner: banner,
      onOpenLabel: onOpenLabel,
    ),
  );

  @override
  State<OrderScreen> createState() => _OrderScreenState();
}

class _OrderScreenState extends State<OrderScreen> {
  late Order? _order = widget.initial;
  StreamSubscription<void>? _changes;
  Timer? _poll;
  String? _loadError;
  String? _bookError;
  bool _sending = false;
  int _run = 0;

  @override
  void initState() {
    super.initState();
    _changes = widget.changes.listen((_) => _load());
    _load();
  }

  @override
  void dispose() {
    _changes?.cancel();
    _poll?.cancel();
    super.dispose();
  }

  Future<void> _load() async {
    final run = ++_run;
    try {
      final order = await widget.orders.get(widget.orderId);
      if (!mounted || run != _run) return;
      final wasBooking = _order?.stage == OrderStage.booking;
      setState(() {
        _order = order;
        _loadError = null;
        if (order.stage != OrderStage.toBook) _bookError = null;
      });
      if (wasBooking && order.stage == OrderStage.booked) {
        HapticFeedback.mediumImpact();
        showMessage(context, '${order.number} is booked.');
      }
    } on ApiException catch (failure) {
      if (mounted && run == _run) setState(() => _loadError = failure.message);
    }
    // Live sync normally reports the result; this covers a dropped line while India Post answers.
    _poll?.cancel();
    if (mounted && _order?.stage == OrderStage.booking) _poll = Timer(const Duration(seconds: 4), _load);
  }

  Future<void> _book(Order order) async {
    final agreed = await showConfirmBooking(
      context,
      title: 'Book ${order.number} with India Post?',
      to: [
        order.displayName,
        [?order.address?.city, ?order.address?.pincode].join(' '),
      ].where((part) => part.isNotEmpty).join(', '),
      parcel: [
        if (order.weightGrams > 0) '${order.weightGrams} g',
        order.isCod && (order.codAmount ?? 0) > 0 ? 'Collect ${formatMoney(order.codAmount)}' : order.paymentLabel,
      ].join(' · '),
    );
    if (agreed != true || !mounted || _sending) return;
    setState(() {
      _sending = true;
      _bookError = null;
    });
    try {
      await widget.orders.book(order.id);
      if (mounted) showMessage(context, 'Sent to India Post.');
    } on ApiException catch (failure) {
      // Never send again by itself: the first request may have booked the parcel.
      if (mounted) {
        setState(
          () => _bookError = failure.outcomeUnknown
              ? '${failure.message} The booking may still have gone through. Check the status here before trying again.'
              : failure.message,
        );
      }
    }
    await _load();
    if (mounted) setState(() => _sending = false);
  }

  Future<void> _edit(Future<bool?> Function() open) async {
    final saved = await open();
    if (saved == true && mounted) {
      showMessage(context, 'Saved.');
      if (mounted) setState(() => _bookError = null);
      await _load();
    }
  }

  static ParcelBox? _boxOf(Order order) {
    final shipment = order.shipment;
    final length = shipment?.lengthCm ?? 0, width = shipment?.widthCm ?? 0, height = shipment?.heightCm ?? 0;
    if (length <= 0 || width <= 0 || height <= 0) return null;
    return ParcelBox(
      weightGrams: order.weightGrams,
      lengthCm: length,
      widthCm: width,
      heightCm: height,
      serviceCode: shipment?.serviceCode ?? '',
    );
  }

  Future<void> _editBox(Order order) async {
    final box = await showBoxPicker(
      context,
      api: widget.newOrder,
      current: _boxOf(order),
      suggestedWeight: order.weightGrams,
      // The size is saved on its own; the order keeps its service.
      services: const [],
      serviceCode: order.shipment?.serviceCode ?? '',
    );
    if (box == null || !mounted) return;
    try {
      await widget.orders.saveBox(order, box);
      if (!mounted) return;
      showMessage(context, 'Saved.');
      setState(() => _bookError = null);
    } on ApiException catch (failure) {
      if (mounted) showMessage(context, failure.message);
    }
    if (mounted) await _load();
  }

  @override
  Widget build(BuildContext context) {
    final order = _order;
    return Scaffold(
      appBar: AppBar(title: Text(order?.number ?? 'Order')),
      body: Column(
        children: [
          ?widget.banner,
          Expanded(
            child: order == null
                ? Center(
                    child: _loadError == null
                        ? const CircularProgressIndicator()
                        : Padding(
                            padding: const EdgeInsets.all(24),
                            child: Column(
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                Text(_loadError!, textAlign: TextAlign.center),
                                const SizedBox(height: 16),
                                OutlinedButton(onPressed: _load, child: const Text('Try again')),
                              ],
                            ),
                          ),
                  )
                : RefreshIndicator(
                    onRefresh: _load,
                    child: ListView(
                      physics: const AlwaysScrollableScrollPhysics(),
                      padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
                      children: _sections(context, order),
                    ),
                  ),
          ),
        ],
      ),
      bottomNavigationBar: order == null || !order.canBook ? null : _bookBar(context, order),
    );
  }

  Widget _bookBar(BuildContext context, Order order) {
    final allowed = widget.workspace.canBook;
    return SafeArea(
      minimum: const EdgeInsets.fromLTRB(16, 8, 16, 12),
      child: allowed
          ? FilledButton.icon(
              onPressed: _sending ? null : () => _book(order),
              icon: _sending
                  ? const SizedBox.square(dimension: 18, child: CircularProgressIndicator(strokeWidth: 2))
                  : const Icon(Icons.local_shipping_outlined),
              label: Text(
                _sending
                    ? 'Sending to India Post'
                    : order.stage == OrderStage.failed
                    ? 'Book again'
                    : 'Book with India Post',
              ),
            )
          : const Text(
              'Your role can view orders but not book them. Ask the workspace owner.',
              textAlign: TextAlign.center,
            ),
    );
  }

  List<Widget> _sections(BuildContext context, Order order) {
    final scheme = Theme.of(context).colorScheme;
    final muted = TextStyle(color: scheme.onSurfaceVariant);
    final canEdit = widget.workspace.canEdit && order.canBook;
    final address = order.address;
    final problem = _bookError ?? (order.stage == OrderStage.failed ? order.shipment?.lastError : null) ?? _loadError;
    final tracking = order.stage == OrderStage.booked || order.stage == OrderStage.delivered
        ? order.shipment?.trackingNumber
        : null;

    return [
      Row(
        children: [
          StageChip(order.stage),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              [
                order.sourceLabel,
                if (order.createdAt != null) DateFormat('d MMM, h:mm a').format(order.createdAt!),
              ].where((part) => part.isNotEmpty).join(' · '),
              style: muted,
            ),
          ),
        ],
      ),
      const SizedBox(height: 12),
      if (problem != null) ...[
        Semantics(
          liveRegion: true,
          child: Container(
            padding: const EdgeInsets.all(14),
            decoration: BoxDecoration(color: scheme.errorContainer, borderRadius: BorderRadius.circular(12)),
            child: Text(problem, style: TextStyle(color: scheme.onErrorContainer)),
          ),
        ),
        const SizedBox(height: 12),
      ],
      if (order.stage == OrderStage.booking) ...[
        const LinearProgressIndicator(),
        const SizedBox(height: 8),
        Text('India Post is working on this. You can leave this screen.', style: muted),
        const SizedBox(height: 12),
      ],
      if (tracking != null) ...[
        Section(
          title: 'Tracking number',
          child: Row(
            children: [
              Expanded(
                child: SelectableText(
                  tracking,
                  style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w700, letterSpacing: 0.5),
                ),
              ),
              IconButton(
                tooltip: 'Copy tracking number',
                icon: const Icon(Icons.copy),
                onPressed: () {
                  Clipboard.setData(ClipboardData(text: tracking));
                  showMessage(context, 'Copied.');
                },
              ),
              IconButton(
                tooltip: 'Share tracking number',
                icon: const Icon(Icons.share_outlined),
                onPressed: () => SharePlus.instance.share(
                  ShareParams(
                    text: 'Your order ${order.number} is on its way with India Post. Tracking number: $tracking',
                  ),
                ),
              ),
            ],
          ),
        ),
        if (widget.onOpenLabel != null) ...[
          const SizedBox(height: 10),
          OutlinedButton.icon(
            onPressed: () => widget.onOpenLabel!(order),
            icon: const Icon(Icons.print_outlined, size: 18),
            label: const Text('Open label'),
          ),
        ],
        const SizedBox(height: 12),
      ],
      Section(
        title: 'Deliver to',
        onEdit: canEdit
            ? () => _edit(
                () => showEditAddress(context, address ?? const Address(), (value) {
                  return widget.orders.saveAddress(order.id, value);
                }, place: widget.newOrder.place),
              )
            : null,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(order.displayName, style: const TextStyle(fontWeight: FontWeight.w600)),
            const SizedBox(height: 4),
            Text(address?.oneLine.isNotEmpty == true ? address!.oneLine : 'No address on this order.'),
            if (order.phone != null) ...[
              const SizedBox(height: 10),
              Wrap(
                spacing: 8,
                runSpacing: 8,
                children: [
                  OutlinedButton.icon(
                    onPressed: () => _open('tel:+91${_digits(order.phone!)}'),
                    icon: const Icon(Icons.call_outlined, size: 18),
                    label: Text(order.phone!),
                  ),
                  OutlinedButton.icon(
                    onPressed: () => _open('https://wa.me/91${_digits(order.phone!)}'),
                    icon: const Icon(Icons.chat_outlined, size: 18),
                    label: const Text('WhatsApp'),
                  ),
                ],
              ),
            ],
          ],
        ),
      ),
      const SizedBox(height: 12),
      Section(
        title: 'Payment',
        child: Row(
          children: [
            Expanded(
              child: Text(
                order.isCod && (order.codAmount ?? 0) > 0
                    ? '${order.paymentLabel}, collect ${formatMoney(order.codAmount)}'
                    : order.paymentLabel,
              ),
            ),
            Text(formatMoney(order.total), style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 18)),
          ],
        ),
      ),
      const SizedBox(height: 12),
      Section(
        title: 'Parcel',
        onEdit: canEdit ? () => _editBox(order) : null,
        child: Text(
          order.weightGrams > 0
              ? '${order.weightGrams} g · ${_boxOf(order)?.sizeLabel ?? 'your default box'}'
              : _boxOf(order)?.sizeLabel ?? 'Not set. PostBus uses your default box.',
        ),
      ),
      const SizedBox(height: 12),
      Section(
        title: order.items.length == 1 ? '1 item' : '${order.items.length} items',
        child: Column(
          children: [
            for (final item in order.items)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 6),
                child: Row(
                  children: [
                    ClipRRect(
                      borderRadius: BorderRadius.circular(8),
                      child: SizedBox.square(
                        dimension: 44,
                        child: item.imageUrl?.startsWith('https://') == true
                            ? Image.network(
                                item.imageUrl!,
                                fit: BoxFit.cover,
                                cacheWidth: 132,
                                errorBuilder: (_, _, _) => const _NoImage(),
                              )
                            : const _NoImage(),
                      ),
                    ),
                    const SizedBox(width: 12),
                    Expanded(child: Text(item.title, maxLines: 2, overflow: TextOverflow.ellipsis)),
                    const SizedBox(width: 12),
                    Text('× ${item.quantity}', style: const TextStyle(fontWeight: FontWeight.w600)),
                  ],
                ),
              ),
          ],
        ),
      ),
    ];
  }

  static String _digits(String phone) {
    final digits = phone.replaceAll(RegExp(r'\D'), '');
    return digits.length > 10 ? digits.substring(digits.length - 10) : digits;
  }

  Future<void> _open(String url) async {
    try {
      if (await launchUrl(Uri.parse(url), mode: LaunchMode.externalApplication)) return;
    } on PlatformException {
      // Nothing on this phone can open it.
    }
    if (mounted) showMessage(context, 'No app on this phone can open that.');
  }
}

class _NoImage extends StatelessWidget {
  const _NoImage();
  @override
  Widget build(BuildContext context) => ColoredBox(
    color: Theme.of(context).colorScheme.outlineVariant,
    child: Icon(Icons.inventory_2_outlined, size: 20, color: Theme.of(context).colorScheme.onSurfaceVariant),
  );
}
