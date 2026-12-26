import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../core/api_client.dart';
import '../core/theme.dart';
import '../core/ui.dart';
import '../orders/models.dart';
import '../orders/order_tile.dart';
import '../orders/orders_api.dart';
import 'dashboard_api.dart';

class DashboardScreen extends StatefulWidget {
  const DashboardScreen({
    super.key,
    required this.title,
    required this.workspaceId,
    required this.dashboard,
    required this.orders,
    required this.changes,
    required this.onOpen,
    required this.onShowTab,
    required this.onSettings,
    this.banner,
  });

  final String title, workspaceId;
  final DashboardApi dashboard;
  final OrdersApi orders;
  final Stream<void> changes;
  final void Function(Order order) onOpen;
  final void Function(OrderTab tab) onShowTab;
  final VoidCallback onSettings;
  final Widget? banner;

  @override
  State<DashboardScreen> createState() => _DashboardScreenState();
}

class _DashboardScreenState extends State<DashboardScreen> {
  static const _ranges = [7, 30, 90];
  static const _salesEvery = Duration(minutes: 5);

  StreamSubscription<void>? _changes;
  int _days = _ranges.first;
  int _run = 0;
  DateTime? _salesAt;
  bool _firstLoadDone = false;
  String? _error;

  // Raw answers, so they can be saved and shown at the next start.
  Map<String, dynamic> _data = {};

  // Starts with "orders:" so signing out wipes it with the saved orders.
  String get _cacheKey => 'orders:${widget.workspaceId}:dashboard';

  @override
  void initState() {
    super.initState();
    _changes = widget.changes.listen((_) => _refresh());
    _showSaved().whenComplete(_refresh);
  }

  @override
  void dispose() {
    _changes?.cancel();
    super.dispose();
  }

  Future<void> _showSaved() async {
    final prefs = await SharedPreferences.getInstance();
    final saved = prefs.getString(_cacheKey);
    if (saved == null || !mounted) return;
    setState(() => _data = jsonDecode(saved) as Map<String, dynamic>);
  }

  /// Each part shows as soon as it arrives; one slow part never holds up the rest.
  Future<void> _refresh({bool everything = false}) async {
    if (!mounted) return;
    final run = ++_run;
    String? problem;

    Future<void> part(String key, Future<Object?> Function() load, {bool latestOnly = true}) async {
      try {
        final value = await load();
        if (mounted && (!latestOnly || run == _run)) setState(() => _data[key] = value);
      } on ApiException catch (failure) {
        problem ??= failure.message;
      }
    }

    // The sales sums read the whole year on the server, so not on every order change.
    final salesDue = everything || _salesAt == null || DateTime.now().difference(_salesAt!) > _salesEvery;
    final days = _days;
    await Future.wait([
      part('toBook', () async => (await widget.orders.list(OrderTab.toBook, pageSize: 1)).total),
      part('recent', () async => (await widget.orders.list(OrderTab.all, pageSize: 5)).raw),
      part('totals:$days', () => widget.dashboard.totals(days)),
      if (salesDue)
        part('sales', () async {
          final sales = await widget.dashboard.sales();
          _salesAt = DateTime.now();
          return sales;
        }, latestOnly: false),
    ]);
    if (!mounted || run != _run) return;
    setState(() {
      _error = problem;
      _firstLoadDone = true;
    });
    if (problem == null) {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setString(_cacheKey, jsonEncode(_data));
    }
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final toBook = _data['toBook'] as int?;
    final totals = _data['totals:$_days'];
    final sales = _data['sales'];
    final recent = (_data['recent'] as List?)?.whereType<Map<String, dynamic>>().map(Order.fromJson).toList();
    final waiting = !_firstLoadDone;

    return Scaffold(
      appBar: AppBar(
        titleSpacing: 16,
        toolbarHeight: 64,
        title: Row(
          children: [
            _Monogram(widget.title),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(widget.title, maxLines: 1, overflow: TextOverflow.ellipsis),
                  Text(
                    DateFormat('EEEE, d MMMM').format(DateTime.now()),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: Theme.of(context).textTheme.bodySmall,
                  ),
                ],
              ),
            ),
          ],
        ),
        actions: [
          IconButton(
            tooltip: 'Alerts and account',
            icon: const Icon(Icons.settings_outlined),
            onPressed: widget.onSettings,
          ),
        ],
      ),
      body: Column(
        children: [
          ?widget.banner,
          Expanded(
            child: RefreshIndicator(
              onRefresh: () => _refresh(everything: true),
              child: ListView(
                physics: const AlwaysScrollableScrollPhysics(),
                padding: const EdgeInsets.fromLTRB(16, 16, 16, 32),
                children: [
                  if (_error != null)
                    Padding(
                      padding: const EdgeInsets.only(bottom: 12),
                      child: Text(
                        _data.isEmpty ? '$_error Pull down to try again.' : '$_error Some numbers may be old.',
                        style: TextStyle(color: scheme.error),
                      ),
                    ),
                  if (toBook != null || waiting)
                    _ToBookCard(count: toBook, onTap: () => widget.onShowTab(OrderTab.toBook)),
                  const SizedBox(height: 24),
                  const _Heading('Your parcels'),
                  const SizedBox(height: 12),
                  SegmentedButton<int>(
                    showSelectedIcon: false,
                    segments: [for (final days in _ranges) ButtonSegment(value: days, label: Text('$days days'))],
                    selected: {_days},
                    onSelectionChanged: (picked) {
                      setState(() => _days = picked.first);
                      _refresh();
                    },
                  ),
                  const SizedBox(height: 12),
                  if (totals is Map<String, dynamic>)
                    _TotalsGrid(totals: Totals.fromJson(totals), days: _days, onShowTab: widget.onShowTab)
                  else if (_error == null)
                    const Skeleton(height: 320),
                  if (sales is Map<String, dynamic>) ...[
                    const SizedBox(height: 24),
                    _SalesCard(Sales.fromJson(sales)),
                  ] else if (waiting) ...[
                    const SizedBox(height: 24),
                    const Skeleton(height: 180),
                  ],
                  if (recent != null) ...[
                    const SizedBox(height: 20),
                    Row(
                      children: [
                        const Expanded(child: _Heading('Latest orders')),
                        TextButton(onPressed: () => widget.onShowTab(OrderTab.all), child: const Text('See all')),
                      ],
                    ),
                    const SizedBox(height: 4),
                    if (recent.isEmpty) const Notice('No orders yet. New orders appear here by themselves.'),
                    for (final order in recent)
                      Padding(
                        padding: const EdgeInsets.only(bottom: 12),
                        child: OrderTile(order: order, onTap: () => widget.onOpen(order)),
                      ),
                  ],
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _Heading extends StatelessWidget {
  const _Heading(this.text);
  final String text;

  @override
  Widget build(BuildContext context) => Semantics(
    header: true,
    child: Text(text, style: Theme.of(context).textTheme.titleMedium?.copyWith(fontSize: 17)),
  );
}

/// The first letters of the workspace name.
class _Monogram extends StatelessWidget {
  const _Monogram(this.name);
  final String name;

  @override
  Widget build(BuildContext context) {
    final words = name.trim().split(RegExp(r'\s+')).where((word) => word.isNotEmpty);
    final brightness = Theme.of(context).brightness;
    return ExcludeSemantics(
      child: DecoratedBox(
        decoration: BoxDecoration(
          color: brightness == Brightness.dark ? Tone.info.back(brightness) : navy,
          borderRadius: BorderRadius.circular(12),
        ),
        child: SizedBox.square(
          dimension: 40,
          child: Center(
            child: MediaQuery.withNoTextScaling(
              child: Text(
                words.take(2).map((word) => word.characters.first.toUpperCase()).join(),
                style: const TextStyle(color: Colors.white, fontSize: 15, fontWeight: FontWeight.w700),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// The one thing to act on, so it is the only filled block on the page.
class _ToBookCard extends StatelessWidget {
  const _ToBookCard({required this.count, required this.onTap});
  final int? count;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    if (count == null) return const Skeleton(height: 104);
    final done = count == 0;
    final theme = Theme.of(context), dark = theme.brightness == Brightness.dark;
    final ink = done ? theme.colorScheme.onSurface : Colors.white;
    return Card(
      clipBehavior: Clip.antiAlias,
      color: done ? null : (dark ? Tone.info.back(theme.brightness) : navy),
      child: InkWell(
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.all(20),
          child: Row(
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    if (!done)
                      Text(
                        formatCount(count!),
                        style: TextStyle(
                          fontSize: 44,
                          height: 1.1,
                          letterSpacing: -1,
                          fontWeight: FontWeight.w700,
                          fontFeatures: steadyDigits,
                          color: ink,
                        ),
                      ),
                    Text(
                      done ? 'Nothing waiting to be booked' : (count == 1 ? 'order to book' : 'orders to book'),
                      style: TextStyle(fontSize: 16, fontWeight: FontWeight.w600, color: ink),
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 12),
              if (done)
                const IconTile(Icons.check, tone: Tone.good, size: 48)
              else
                Container(
                  width: 48,
                  height: 48,
                  decoration: const BoxDecoration(color: brand, shape: BoxShape.circle),
                  child: const Icon(Icons.arrow_forward, color: Colors.white),
                ),
            ],
          ),
        ),
      ),
    );
  }
}

class _TotalsGrid extends StatelessWidget {
  const _TotalsGrid({required this.totals, required this.days, required this.onShowTab});
  final Totals totals;
  final int days;
  final void Function(OrderTab tab) onShowTab;

  @override
  Widget build(BuildContext context) {
    final change = totals.orders.change;
    final note = switch (change) {
      null => 'in the last $days days',
      0 => 'same as the $days days before',
      > 0 => '$change% more than the $days days before',
      _ => '${-change}% fewer than the $days days before',
    };
    Widget pair(Widget left, Widget right) => IntrinsicHeight(
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Expanded(child: left),
          const SizedBox(width: 12),
          Expanded(child: right),
        ],
      ),
    );
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _TotalCard(
          label: 'Orders',
          icon: Icons.shopping_bag_outlined,
          tone: Tone.info,
          value: totals.orders.value,
          note: note,
          onTap: () => onShowTab(OrderTab.all),
        ),
        const SizedBox(height: 12),
        pair(
          _TotalCard(
            label: 'Booked or shipped',
            icon: Icons.inventory_2_outlined,
            tone: Tone.quiet,
            value: totals.shipped,
            onTap: () => onShowTab(OrderTab.booked),
          ),
          _TotalCard(
            label: 'In transit',
            icon: Icons.local_shipping_outlined,
            tone: Tone.moving,
            value: totals.inTransit,
            onTap: () => onShowTab(OrderTab.booked),
          ),
        ),
        const SizedBox(height: 12),
        pair(
          _TotalCard(
            label: 'Delivered',
            icon: Icons.check_circle_outline,
            tone: Tone.good,
            value: totals.delivered,
            onTap: () => onShowTab(OrderTab.delivered),
          ),
          _TotalCard(
            label: 'Booking failed',
            icon: Icons.error_outline,
            tone: totals.failed > 0 ? Tone.bad : Tone.quiet,
            value: totals.failed,
            onTap: () => onShowTab(OrderTab.toBook),
          ),
        ),
      ],
    );
  }
}

class _TotalCard extends StatelessWidget {
  const _TotalCard({
    required this.label,
    required this.icon,
    required this.tone,
    required this.value,
    required this.onTap,
    this.note,
  });
  final String label;
  final IconData icon;
  final Tone tone;
  final int value;
  final String? note;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Card(
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  IconTile(icon, tone: tone, size: 32),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Text(label, style: theme.textTheme.bodySmall?.copyWith(fontWeight: FontWeight.w500)),
                  ),
                ],
              ),
              const SizedBox(height: 12),
              Text(
                formatCount(value),
                style: TextStyle(
                  fontSize: 28,
                  height: 1.1,
                  letterSpacing: -0.5,
                  fontWeight: FontWeight.w700,
                  fontFeatures: steadyDigits,
                  color: tone == Tone.bad ? theme.colorScheme.error : null,
                ),
              ),
              if (note != null) ...[const SizedBox(height: 4), Text(note!, style: theme.textTheme.bodySmall)],
            ],
          ),
        ),
      ),
    );
  }
}

class _SalesCard extends StatefulWidget {
  const _SalesCard(this.sales);
  final Sales sales;

  @override
  State<_SalesCard> createState() => _SalesCardState();
}

class _SalesCardState extends State<_SalesCard> {
  int? _picked;

  @override
  Widget build(BuildContext context) {
    final sales = widget.sales;
    final muted = TextStyle(fontSize: 13, color: Theme.of(context).colorScheme.onSurfaceVariant);
    if (!sales.complete) {
      return Card(
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const _Heading('Order value'),
              const SizedBox(height: 6),
              Text('You have too many orders this year for PostBus to add up here.', style: muted),
            ],
          ),
        ),
      );
    }
    final picked = _picked != null && _picked! < sales.days.length ? sales.days[_picked!] : null;
    String count(int orders) => orders == 1 ? '1 order' : '${formatCount(orders)} orders';
    Widget figure(String label, Period period) => Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(label, style: muted),
        FittedBox(
          fit: BoxFit.scaleDown,
          child: Text(
            formatMoney(period.value.round()),
            style: const TextStyle(
              fontSize: 22,
              letterSpacing: -0.3,
              fontWeight: FontWeight.w700,
              fontFeatures: steadyDigits,
            ),
          ),
        ),
        Text(count(period.orders), style: muted),
      ],
    );
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const _Heading('Order value'),
            const SizedBox(height: 12),
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Expanded(child: figure('Today', sales.today)),
                const SizedBox(width: 12),
                Expanded(child: figure('This month', sales.month)),
              ],
            ),
            if (sales.days.length > 1 && sales.month.value > 0) ...[
              const SizedBox(height: 16),
              Text(
                picked == null
                    ? 'Each day this month. Touch a bar to see it.'
                    : 'Day ${picked.label}: ${formatMoney(picked.value.round())}, ${count(picked.orders)}',
                style: muted,
              ),
              const SizedBox(height: 8),
              _DayBars(days: sales.days, picked: _picked, onPick: (index) => setState(() => _picked = index)),
            ],
          ],
        ),
      ),
    );
  }
}

class _DayBars extends StatelessWidget {
  const _DayBars({required this.days, required this.picked, required this.onPick});
  final List<Day> days;
  final int? picked;
  final ValueChanged<int> onPick;

  @override
  Widget build(BuildContext context) {
    const height = 96.0;
    final ink = Tone.info.ink(Theme.of(context).brightness);
    final top = days.fold<num>(1, (most, day) => day.value > most ? day.value : most);
    final muted = TextStyle(fontSize: 12, color: Theme.of(context).colorScheme.onSurfaceVariant);
    return LayoutBuilder(
      builder: (context, box) {
        void pick(double x) => onPick((x / box.maxWidth * days.length).floor().clamp(0, days.length - 1));
        return Column(
          children: [
            GestureDetector(
              behavior: HitTestBehavior.opaque,
              onTapDown: (touch) => pick(touch.localPosition.dx),
              onHorizontalDragUpdate: (touch) => pick(touch.localPosition.dx),
              child: SizedBox(
                height: height,
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.end,
                  children: [
                    for (final (index, day) in days.indexed)
                      Expanded(
                        child: Container(
                          margin: const EdgeInsets.symmetric(horizontal: 1),
                          height: day.value > 0 ? (day.value / top * height).clamp(3, height).toDouble() : 1,
                          decoration: BoxDecoration(
                            color: day.value > 0
                                ? (picked == index ? brand : ink.withValues(alpha: picked == null ? 1 : 0.35))
                                : Theme.of(context).colorScheme.outlineVariant,
                            borderRadius: const BorderRadius.vertical(top: Radius.circular(3)),
                          ),
                        ),
                      ),
                  ],
                ),
              ),
            ),
            const SizedBox(height: 4),
            Row(
              children: [
                Text(days.first.label, style: muted),
                const Spacer(),
                Text(days.last.label, style: muted),
              ],
            ),
          ],
        );
      },
    );
  }
}
