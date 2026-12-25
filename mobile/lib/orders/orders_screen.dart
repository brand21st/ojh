import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../core/api_client.dart';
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
    this.banner,
  });

  final String title;
  final OrdersApi orders;
  final LiveSync live;
  final void Function(Order order) onOpen;
  final VoidCallback onSettings;

  /// Starts a new order; null when this member may not create one.
  final VoidCallback? onNew;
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

  /// Leaves any search and opens [tab]; the dashboard's totals lead here.
  void showTab(OrderTab tab) {
    if (_searching) _toggleSearch();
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

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: _searching
            ? TextField(
                controller: _search,
                autofocus: true,
                textInputAction: TextInputAction.search,
                decoration: const InputDecoration(hintText: 'Order number', filled: false, border: InputBorder.none),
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
      floatingActionButton: widget.onNew == null || _searching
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
                    children: [
                      for (final tab in OrderTab.values)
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
  const _OrderList({super.key, required this.tab, required this.query, required this.screen});
  final OrderTab tab;
  final String query;
  final OrdersScreen screen;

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
  bool _loadingMore = false;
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
    _changes = widget.screen.live.changes.listen((_) => _refresh());
    _showSaved().whenComplete(_refresh);
  }

  @override
  void didUpdateWidget(_OrderList old) {
    super.didUpdateWidget(old);
    if (old.query != widget.query) {
      _orders = null;
      _pages = 1;
      _refresh();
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
  Future<void> _refresh() async {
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
      if (widget.query.isEmpty) {
        final prefs = await SharedPreferences.getInstance();
        await prefs.setString(_cacheKey, jsonEncode(pages.first.raw));
      }
    } on ApiException catch (failure) {
      if (mounted && run == _run) setState(() => _error = failure.message);
    }
  }

  static List<Order> _unique(Iterable<Order> orders) => {for (final order in orders) order.id: order}.values.toList();

  Future<void> _loadMore() async {
    final orders = _orders;
    if (_loadingMore || _stale || orders == null || orders.length >= _total) return;
    _loadingMore = true;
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
    } finally {
      _loadingMore = false;
    }
  }

  @override
  Widget build(BuildContext context) {
    super.build(context);
    final orders = _orders;
    if (orders == null) {
      return _error == null
          ? const Center(child: CircularProgressIndicator())
          : _Notice(
              icon: Icons.cloud_off,
              title: _error!,
              action: OutlinedButton(onPressed: _refresh, child: const Text('Try again')),
            );
    }
    return RefreshIndicator(
      onRefresh: _refresh,
      child: ListView.separated(
        controller: _scroll,
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 96),
        itemCount: orders.isEmpty ? 1 : orders.length + 1,
        separatorBuilder: (_, _) => const SizedBox(height: 10),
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
              child: _Notice(
                icon: Icons.inbox_outlined,
                title: widget.query.isNotEmpty
                    ? 'No order matches "${widget.query}".'
                    : widget.tab == OrderTab.toBook
                    ? 'Nothing to book. New orders appear here by themselves.'
                    : 'No orders here yet.',
              ),
            );
          }
          if (index == 0) return const SizedBox.shrink();
          final order = orders[index - 1];
          return OrderTile(order: order, onTap: () => widget.screen.onOpen(order));
        },
      ),
    );
  }
}

class _Notice extends StatelessWidget {
  const _Notice({required this.icon, required this.title, this.action});
  final IconData icon;
  final String title;
  final Widget? action;

  @override
  Widget build(BuildContext context) => Center(
    child: Padding(
      padding: const EdgeInsets.all(24),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(icon, size: 40, color: Theme.of(context).colorScheme.onSurfaceVariant),
          const SizedBox(height: 12),
          Text(title, textAlign: TextAlign.center),
          if (action != null) ...[const SizedBox(height: 16), action!],
        ],
      ),
    ),
  );
}
