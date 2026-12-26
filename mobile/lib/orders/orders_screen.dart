import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../core/api_client.dart';
import '../core/theme.dart';
import '../core/ui.dart';
import 'bulk_book_screen.dart';
import 'live_sync.dart';
import 'models.dart';
import 'order_tile.dart';
import 'orders_api.dart';

class OrdersScreen extends StatefulWidget {
  const OrdersScreen({
    super.key,
    required this.title,
    required this.orders,
    required this.live,
    required this.onOpen,
    required this.onSettings,
    this.onNew,
    this.canBook = false,
    this.banner,
  });

  final String title;
  final OrdersApi orders;
  final LiveSync live;

  /// Opens an order; ends when its page closes.
  final Future<void> Function(Order order) onOpen;
  final VoidCallback onSettings;

  /// Starts a new order; null when this member may not create one.
  final VoidCallback? onNew;

  /// Whether this member may choose orders and book them together.
  final bool canBook;
  final Widget? banner;

  @override
  State<OrdersScreen> createState() => OrdersScreenState();
}

class OrdersScreenState extends State<OrdersScreen> with SingleTickerProviderStateMixin {
  late final _tabs = TabController(length: OrderTab.values.length, vsync: this);
  final _search = TextEditingController();
  Timer? _typing;
  String _query = '';
  bool _searching = false;
  final _toBook = GlobalKey<_OrderListState>();

  /// The orders chosen to be booked together, by id; null when not choosing.
  Map<String, Order>? _picked;
  bool _pickingAll = false;

  /// The server takes 500, but this many is still a list a person can look through.
  static const mostAtOnce = 100;

  /// Leaves choosing; false when nothing was being chosen, so Back can do its usual work.
  bool stopPicking() {
    if (_picked == null) return false;
    setState(() => _picked = null);
    return true;
  }

  void _startPicking([Order? order]) => setState(() => _picked = {if (order != null && order.canBook) order.id: order});

  void _pick(Order order) {
    final picked = _picked!;
    if (picked.containsKey(order.id)) {
      setState(() => picked.remove(order.id));
    } else if (!order.canBook) {
      showMessage(context, '${order.number} is already being booked.');
    } else if (picked.length >= mostAtOnce) {
      showMessage(context, 'Book up to $mostAtOnce orders at a time.');
    } else {
      setState(() => picked[order.id] = order);
    }
  }

  Future<void> _pickAll() async {
    if (_pickingAll) return;
    setState(() => _pickingAll = true);
    final found = await _toBook.currentState!.bookable(mostAtOnce);
    if (!mounted) return;
    setState(() {
      _pickingAll = false;
      if (_picked != null) _picked = {for (final order in found.orders) order.id: order};
    });
    if (_picked != null && found.more) showMessage(context, 'Book up to $mostAtOnce orders at a time.');
  }

  /// A teammate or the website may have booked a chosen order meanwhile.
  void _listChanged(List<Order> orders) {
    final picked = _picked;
    if (picked == null) return;
    setState(() {
      for (final order in orders) {
        if (!picked.containsKey(order.id)) continue;
        order.canBook ? picked[order.id] = order : picked.remove(order.id);
      }
    });
  }

  Future<void> _checkAndBook() async {
    final result = await Navigator.of(context).push(
      MaterialPageRoute<String>(
        builder: (_) => BulkBookScreen(
          chosen: _picked!.values.toList(),
          orders: widget.orders,
          onOpen: widget.onOpen,
          banner: widget.banner,
        ),
      ),
    );
    if (!mounted) return;
    unawaited(_toBook.currentState?.refresh());
    if (result == null) return;
    setState(() => _picked = null);
    if (result.isNotEmpty) showMessage(context, result);
  }

  /// Leaves any search and opens [tab]; the dashboard's totals lead here.
  void showTab(OrderTab tab) {
    if (_searching) _toggleSearch();
    stopPicking();
    _tabs.index = tab.index;
  }

  void _toggleSearch() => setState(() {
    _searching = !_searching;
    _typing?.cancel();
    _search.clear();
    _query = '';
  });

  @override
  void dispose() {
    _tabs.dispose();
    _typing?.cancel();
    _search.dispose();
    super.dispose();
  }

  void _setQuery(String value) {
    _typing?.cancel();
    _typing = Timer(const Duration(milliseconds: 350), () {
      if (mounted) setState(() => _query = value.trim());
    });
  }

  AppBar _pickingBar(int count) => AppBar(
    leading: IconButton(tooltip: 'Stop selecting', icon: const Icon(Icons.close), onPressed: stopPicking),
    title: Text('$count selected', overflow: TextOverflow.ellipsis),
    actions: [
      TextButton(onPressed: _pickingAll ? null : _pickAll, child: Text(_pickingAll ? 'Selecting…' : 'Select all')),
      const SizedBox(width: 8),
    ],
  );

  @override
  Widget build(BuildContext context) {
    final picked = _picked;
    return Scaffold(
      bottomNavigationBar: picked == null || picked.isEmpty
          ? null
          : BottomBar(
              child: FilledButton(
                onPressed: _pickingAll ? null : _checkAndBook,
                child: Text('Check and book ${picked.length}'),
              ),
            ),
      appBar: picked != null
          ? _pickingBar(picked.length)
          : AppBar(
              title: _searching
                  ? TextField(
                      controller: _search,
                      autofocus: true,
                      textInputAction: TextInputAction.search,
                      decoration: const InputDecoration(
                        hintText: 'Order number',
                        filled: false,
                        border: InputBorder.none,
                        enabledBorder: InputBorder.none,
                        focusedBorder: InputBorder.none,
                      ),
                      onChanged: _setQuery,
                    )
                  : Text(widget.title, overflow: TextOverflow.ellipsis),
              actions: [
                IconButton(
                  tooltip: _searching ? 'Close search' : 'Search orders',
                  icon: Icon(_searching ? Icons.close : Icons.search),
                  onPressed: _toggleSearch,
                ),
                IconButton(
                  tooltip: 'Alerts and account',
                  icon: const Icon(Icons.settings_outlined),
                  onPressed: widget.onSettings,
                ),
              ],
              bottom: _searching
                  ? null
                  : TabBar(
                      controller: _tabs,
                      isScrollable: true,
                      tabAlignment: TabAlignment.start,
                      tabs: [for (final tab in OrderTab.values) Tab(text: tab.label)],
                    ),
            ),
      floatingActionButton: widget.onNew == null || _searching || picked != null
          ? null
          : FloatingActionButton.extended(
              onPressed: widget.onNew,
              icon: const Icon(Icons.add),
              label: const Text('New order'),
            ),
      body: Column(
        children: [
          ?widget.banner,
          Expanded(
            // A search looks through every order, whatever tab was open.
            child: _searching
                ? _OrderList(key: const ValueKey('search'), tab: OrderTab.all, query: _query, screen: widget)
                : TabBarView(
                    controller: _tabs,
                    physics: picked == null ? null : const NeverScrollableScrollPhysics(),
                    children: [
                      for (final tab in OrderTab.values)
                        if (tab == OrderTab.toBook && widget.canBook)
                          _OrderList(
                            key: _toBook,
                            tab: tab,
                            query: '',
                            screen: widget,
                            picked: picked,
                            onStartPicking: _startPicking,
                            onPick: _pick,
                            onChanged: _listChanged,
                          )
                        else
                          _OrderList(key: PageStorageKey(tab), tab: tab, query: '', screen: widget),
                    ],
                  ),
          ),
        ],
      ),
    );
  }
}

class _OrderList extends StatefulWidget {
  const _OrderList({
    super.key,
    required this.tab,
    required this.query,
    required this.screen,
    this.picked,
    this.onStartPicking,
    this.onPick,
    this.onChanged,
  });
  final OrderTab tab;
  final String query;
  final OrdersScreen screen;

  /// The chosen orders; null when not choosing. The three calls below are set only where choosing is possible.
  final Map<String, Order>? picked;
  final void Function([Order? order])? onStartPicking;
  final void Function(Order order)? onPick;
  final void Function(List<Order> orders)? onChanged;

  @override
  State<_OrderList> createState() => _OrderListState();
}

class _OrderListState extends State<_OrderList> with AutomaticKeepAliveClientMixin {
  final _scroll = ScrollController();
  StreamSubscription<void>? _changes;
  List<Order>? _orders;
  int _total = 0;
  int _pages = 1;
  int _run = 0;
  bool _stale = false;
  String? _error;

  @override
  bool get wantKeepAlive => true;
  String get _cacheKey => 'orders:${widget.screen.live.workspaceId}:${widget.tab.name}';

  @override
  void initState() {
    super.initState();
    _scroll.addListener(() {
      if (_scroll.position.extentAfter < 500) _loadMore();
    });
    _changes = widget.screen.live.changes.listen((_) => refresh());
    _showSaved().whenComplete(refresh);
  }

  @override
  void didUpdateWidget(_OrderList old) {
    super.didUpdateWidget(old);
    if (old.query != widget.query) {
      _orders = null;
      _pages = 1;
      refresh();
    }
  }

  @override
  void dispose() {
    _changes?.cancel();
    _scroll.dispose();
    super.dispose();
  }

  Future<void> _showSaved() async {
    final prefs = await SharedPreferences.getInstance();
    final saved = prefs.getString(_cacheKey);
    if (saved == null || !mounted) return;
    setState(() {
      _orders = (jsonDecode(saved) as List).whereType<Map<String, dynamic>>().map(Order.fromJson).toList();
      _total = _orders!.length;
      _stale = true;
    });
  }

  /// Reads every page already on screen again, so the list never jumps or loses its place.
  Future<void> refresh() async {
    if (!mounted) return;
    final run = ++_run;
    try {
      final pages = await Future.wait([
        for (var page = 1; page <= _pages; page++)
          widget.screen.orders.list(widget.tab, page: page, search: widget.query),
      ]);
      if (!mounted || run != _run) return;
      setState(() {
        _orders = _unique(pages.expand((page) => page.orders));
        _total = pages.first.total;
        _stale = false;
        _error = null;
      });
      widget.onChanged?.call(_orders!);
      if (widget.query.isEmpty) {
        final prefs = await SharedPreferences.getInstance();
        await prefs.setString(_cacheKey, jsonEncode(pages.first.raw));
      }
    } on ApiException catch (failure) {
      if (mounted && run == _run) setState(() => _error = failure.message);
    }
  }

  static List<Order> _unique(Iterable<Order> orders) => {for (final order in orders) order.id: order}.values.toList();

  /// The first [most] orders that can be booked, reading further pages as needed.
  Future<({List<Order> orders, bool more})> bookable(int most) async {
    List<Order> found() => [...?_orders?.where((order) => order.canBook)];
    while (found().length <= most) {
      final before = _orders?.length ?? 0;
      await _loadMore();
      if ((_orders?.length ?? 0) <= before) break;
    }
    return (orders: found().take(most).toList(), more: found().length > most);
  }

  Future<void>? _more;
  Future<void> _loadMore() => _more ??= _readMore().whenComplete(() => _more = null);

  Future<void> _readMore() async {
    final orders = _orders;
    if (_stale || orders == null || orders.length >= _total) return;
    final run = _run;
    try {
      final next = await widget.screen.orders.list(widget.tab, page: _pages + 1, search: widget.query);
      if (!mounted || run != _run) return;
      setState(() {
        _pages += 1;
        _orders = _unique([...orders, ...next.orders]);
        _total = next.orders.isEmpty ? orders.length : next.total;
      });
    } on ApiException catch (failure) {
      if (mounted) setState(() => _error = failure.message);
    }
  }

  @override
  Widget build(BuildContext context) {
    super.build(context);
    final orders = _orders;
    if (orders == null) {
      return _error == null ? const SkeletonList() : Notice(_error!, icon: Icons.cloud_off, onRetry: refresh);
    }
    return RefreshIndicator(
      onRefresh: refresh,
      child: ListView.separated(
        // The other lists carry this key themselves; it keeps the place while a search is open.
        key: widget.onPick == null ? null : PageStorageKey(widget.tab),
        controller: _scroll,
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.fromLTRB(16, 4, 16, 96),
        itemCount: orders.isEmpty ? 1 : orders.length + 1,
        separatorBuilder: (_, _) => const SizedBox(height: 12),
        itemBuilder: (context, index) {
          if (index == 0 && _error != null) {
            return Text(
              '$_error Showing the last orders this phone saw.',
              style: TextStyle(color: Theme.of(context).colorScheme.error),
            );
          }
          if (orders.isEmpty) {
            return Padding(
              padding: const EdgeInsets.only(top: 80),
              child: Notice(
                widget.query.isNotEmpty
                    ? 'No order matches "${widget.query}".'
                    : widget.tab == OrderTab.toBook
                    ? 'Nothing to book. New orders appear here by themselves.'
                    : 'No orders here yet.',
                icon: widget.query.isNotEmpty ? Icons.search_off : Icons.inbox_outlined,
              ),
            );
          }
          final picked = widget.picked, onPick = widget.onPick;
          if (index == 0) {
            if (onPick == null || picked != null || _stale) return const SizedBox.shrink();
            return Row(
              children: [
                Expanded(child: Text('${formatCount(_total)} to book', style: Theme.of(context).textTheme.bodyMedium)),
                TextButton(onPressed: () => widget.onStartPicking!(), child: const Text('Select')),
              ],
            );
          }
          final order = orders[index - 1];
          return OrderTile(
            order: order,
            picked: picked?.containsKey(order.id),
            onTap: () => picked == null ? widget.screen.onOpen(order) : onPick!(order),
            onLongPress: onPick == null || picked != null || !order.canBook
                ? null
                : () => widget.onStartPicking!(order),
          );
        },
      ),
    );
  }
}
