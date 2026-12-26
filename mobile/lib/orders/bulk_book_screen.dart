import 'package:flutter/material.dart';

import '../core/api_client.dart';
import '../core/ui.dart';
import 'booking_check.dart';
import 'models.dart';
import 'orders_api.dart';

/// Checks the chosen orders, shows what will and will not be booked, and books after one press.
/// Closes with a message for the seller once orders were sent, or an empty one when the outcome is not known.
class BulkBookScreen extends StatefulWidget {
  const BulkBookScreen({super.key, required this.chosen, required this.orders, required this.onOpen, this.banner});
  final List<Order> chosen;
  final OrdersApi orders;
  final Future<void> Function(Order order) onOpen;
  final Widget? banner;

  @override
  State<BulkBookScreen> createState() => _BulkBookScreenState();
}

class _BulkBookScreenState extends State<BulkBookScreen> {
  late final _chosen = {for (final order in widget.chosen) order.id: order};
  BookingCheck? _found;
  String? _problem;
  bool _sending = false;

  /// The orders may or may not have been sent, so this page must not send them again.
  bool _unknown = false;

  @override
  void initState() {
    super.initState();
    _check();
  }

  Future<void> _check() async {
    setState(() {
      _found = null;
      _problem = null;
    });
    try {
      final found = await widget.orders.checkBooking(_chosen.keys.toList());
      if (mounted) setState(() => _found = found);
    } on ApiException catch (failure) {
      if (mounted) setState(() => _problem = failure.message);
    }
  }

  Future<void> _open(Order order) async {
    await widget.onOpen(order);
    if (!mounted) return;
    setState(() => _found = null);
    try {
      final now = await widget.orders.get(order.id);
      // Booked, or being booked, from its own page meanwhile.
      if (now.canBook) {
        _chosen[order.id] = now;
      } else {
        _chosen.remove(order.id);
      }
    } on ApiException {
      // The check below says what is wrong.
    }
    if (!mounted) return;
    if (_chosen.isEmpty) return Navigator.pop(context);
    await _check();
  }

  Future<void> _book(List<String> ready) async {
    if (_sending) return;
    setState(() => _sending = true);
    try {
      final sent = await widget.orders.bookMany(ready);
      if (!mounted) return;
      final left = ready.length - sent;
      Navigator.pop(
        context,
        left > 0
            ? '$sent of ${ready.length} orders sent to India Post. Check the others in the list.'
            : '${_orders(sent)} sent to India Post.',
      );
    } on ApiException catch (failure) {
      if (!mounted) return;
      setState(() {
        _sending = false;
        _unknown = failure.outcomeUnknown;
        _problem = failure.outcomeUnknown
            ? '${failure.message} The bookings may still have gone through. Check the orders before trying again.'
            : failure.message;
      });
    }
  }

  static String _orders(int count) => count == 1 ? '1 order' : '$count orders';

  @override
  Widget build(BuildContext context) {
    final found = _found;
    return PopScope(
      // Leaving while the orders are being sent would hide whether they were.
      canPop: !_sending && !_unknown,
      onPopInvokedWithResult: (left, _) {
        if (!left && _unknown) Navigator.pop(context, '');
      },
      child: Scaffold(
        appBar: AppBar(title: const Text('Check and book')),
        bottomNavigationBar: _bar(found),
        body: Column(
          children: [
            ?widget.banner,
            Expanded(
              child: found == null && _problem == null
                  ? const SkeletonList(height: 72)
                  : ListView(padding: const EdgeInsets.all(16), children: _content(context, found)),
            ),
          ],
        ),
      ),
    );
  }

  List<Widget> _content(BuildContext context, BookingCheck? found) {
    final ready = [for (final id in found?.ready ?? const <String>[]) _chosen[id]!];
    final cod = ready.where((order) => order.isCod).length;
    return [
      if (_problem != null) _ProblemCard(_problem!),
      if (found != null && found.shopProblems.isNotEmpty)
        _ProblemCard(
          '${found.shopProblems.join(' ')}\nThis is in your shop settings. Fix it on the PostBus website, then check again.',
        ),
      if (found != null && found.problems.isNotEmpty) ...[
        _Heading('${_orders(found.problems.length)} to fix', "These won't be booked. Tap one to fix it."),
        for (final MapEntry(key: id, value: problem) in found.problems.entries)
          _Row(
            order: _chosen[id]!,
            detail: problem,
            isProblem: true,
            onTap: _sending || _unknown ? null : () => _open(_chosen[id]!),
          ),
        const SizedBox(height: 12),
      ],
      if (ready.isNotEmpty) ...[
        _Heading('${_orders(ready.length)} ready', cod == 0 ? null : '$cod cash on delivery'),
        for (final order in ready) _Row(order: order, detail: '${formatMoney(order.total)} · ${order.paymentLabel}'),
      ],
    ];
  }

  Widget? _bar(BookingCheck? found) {
    if (_unknown) {
      return BottomBar(
        child: FilledButton(onPressed: () => Navigator.pop(context, ''), child: const Text('Go to the orders')),
      );
    }
    final ready = found?.ready ?? const <String>[];
    if (_problem != null || (found != null && ready.isEmpty)) {
      return BottomBar(
        child: OutlinedButton(onPressed: _check, child: const Text('Check again')),
      );
    }
    if (found == null) return null;
    return BottomBar(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            'India Post charges apply.',
            textAlign: TextAlign.center,
            style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant),
          ),
          const SizedBox(height: 8),
          FilledButton(
            onPressed: _sending ? null : () => _book(ready),
            child: Text(_sending ? 'Sending…' : 'Book ${ready.length} now'),
          ),
        ],
      ),
    );
  }
}

class _Heading extends StatelessWidget {
  const _Heading(this.title, this.detail);
  final String title;
  final String? detail;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Semantics(header: true, child: Text(title, style: theme.textTheme.titleMedium)),
          if (detail != null)
            Text(detail!, style: theme.textTheme.bodyMedium?.copyWith(color: theme.colorScheme.onSurfaceVariant)),
        ],
      ),
    );
  }
}

class _Row extends StatelessWidget {
  const _Row({required this.order, required this.detail, this.isProblem = false, this.onTap});
  final Order order;
  final String detail;
  final bool isProblem;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: Card(
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: onTap,
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
            child: Row(
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        [order.number, order.displayName, ?order.address?.city].join(' · '),
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: theme.textTheme.titleSmall,
                      ),
                      const SizedBox(height: 2),
                      Text(
                        detail,
                        style: theme.textTheme.bodyMedium?.copyWith(
                          color: isProblem ? theme.colorScheme.error : theme.colorScheme.onSurfaceVariant,
                        ),
                      ),
                    ],
                  ),
                ),
                if (isProblem) Icon(Icons.chevron_right, color: theme.colorScheme.onSurfaceVariant),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _ProblemCard extends StatelessWidget {
  const _ProblemCard(this.message);
  final String message;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Container(
      margin: const EdgeInsets.only(bottom: 16),
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(color: scheme.errorContainer, borderRadius: BorderRadius.circular(14)),
      child: Semantics(
        liveRegion: true,
        child: Text(message, style: TextStyle(color: scheme.onErrorContainer)),
      ),
    );
  }
}
