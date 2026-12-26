import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../core/api_client.dart';
import '../core/search_field.dart';
import '../core/theme.dart';
import '../core/ui.dart';
import '../documents/paged_list.dart';
import '../orders/models.dart';
import '../orders/new_order/product_picker.dart' show ProductImage;
import '../orders/order_tile.dart';
import 'inventory_api.dart';

({String label, Tone tone}) _look(StockItem item) => item.isOut
    ? (label: 'Out of stock', tone: Tone.bad)
    : item.isLow
    ? (label: '${formatCount(item.available)} left', tone: Tone.warn)
    : (label: '${formatCount(item.available)} in stock', tone: Tone.good);

/// Every product with the stock that can still be sold.
class InventoryScreen extends StatefulWidget {
  const InventoryScreen({super.key, required this.inventory, required this.canChange});
  final InventoryApi inventory;
  final bool canChange;

  @override
  State<InventoryScreen> createState() => _InventoryScreenState();
}

class _InventoryScreenState extends State<InventoryScreen> {
  final _changes = StreamController<void>.broadcast();
  StockSummary? _summary;
  String _search = '';
  StockFilter _filter = StockFilter.all;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _changes.close();
    super.dispose();
  }

  Future<void> _load() async {
    try {
      final summary = await widget.inventory.summary();
      if (mounted) setState(() => _summary = summary);
    } on ApiException {
      // The list below shows the problem and has its own Try again.
    }
  }

  Future<void> _open(StockItem item) async {
    final changed = await Navigator.of(context).push<bool>(
      MaterialPageRoute(
        builder: (_) => ProductScreen(item: item, inventory: widget.inventory, canChange: widget.canChange),
      ),
    );
    if (changed != true || !mounted) return;
    _changes.add(null);
    await _load();
  }

  @override
  Widget build(BuildContext context) {
    final summary = _summary;
    return Scaffold(
      appBar: AppBar(title: const Text('Inventory')),
      body: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
            child: SearchField(hint: 'Product name or SKU', onSearch: (text) => setState(() => _search = text)),
          ),
          Expanded(
            child: PagedList<StockItem>(
              key: ValueKey((_search, _filter)),
              changes: _changes.stream,
              onRefresh: _load,
              load: (page) => widget.inventory.items(page, search: _search, filter: _filter),
              empty: _search.isNotEmpty
                  ? 'No product matches "$_search".'
                  : _filter == StockFilter.all
                  ? 'No products yet. Add or import them on the website.'
                  : 'No products here.',
              emptyIcon: Icons.inventory_outlined,
              header: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Wrap(
                    spacing: 8,
                    runSpacing: 8,
                    children: [
                      for (final filter in StockFilter.values)
                        ChoiceChip(
                          label: Text(switch (filter) {
                            _ when summary == null => filter.label,
                            StockFilter.all => '${filter.label} ${formatCount(summary.products)}',
                            StockFilter.low => '${filter.label} ${formatCount(summary.low)}',
                            StockFilter.out => '${filter.label} ${formatCount(summary.out)}',
                          }),
                          showCheckmark: false,
                          selected: filter == _filter,
                          onSelected: (_) => setState(() => _filter = filter),
                        ),
                    ],
                  ),
                  if (summary != null) ...[
                    const SizedBox(height: 12),
                    Text('${formatCount(summary.units)} units in stock', style: Theme.of(context).textTheme.bodySmall),
                  ],
                ],
              ),
              row: (item) => _StockTile(item, onTap: () => _open(item)),
            ),
          ),
        ],
      ),
    );
  }
}

class _StockTile extends StatelessWidget {
  const _StockTile(this.item, {required this.onTap});
  final StockItem item;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context), look = _look(item);
    return Card(
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Row(
            children: [
              ProductImage(item.product.imageUrl),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      item.product.name,
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: theme.textTheme.titleMedium,
                    ),
                    const SizedBox(height: 4),
                    Text(
                      [formatMoney(item.product.price), ?item.product.sku, if (!item.active) 'Hidden'].join(' · '),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: theme.textTheme.bodySmall,
                    ),
                    const SizedBox(height: 8),
                    StatusPill(look.label, tone: look.tone),
                  ],
                ),
              ),
              const Icon(Icons.chevron_right),
            ],
          ),
        ),
      ),
    );
  }
}

/// One product: its stock, a way to change it and what changed before.
class ProductScreen extends StatefulWidget {
  const ProductScreen({super.key, required this.item, required this.inventory, required this.canChange});
  final StockItem item;
  final InventoryApi inventory;
  final bool canChange;

  @override
  State<ProductScreen> createState() => _ProductScreenState();
}

class _ProductScreenState extends State<ProductScreen> {
  final _changes = StreamController<void>.broadcast();
  late StockItem _item = widget.item;
  bool _changed = false;

  @override
  void dispose() {
    _changes.close();
    super.dispose();
  }

  Future<void> _load() async {
    try {
      final item = await widget.inventory.item(_item.product.id);
      if (mounted) setState(() => _item = item);
    } on ApiException {
      // The last known stock stays.
    }
  }

  Future<void> _change({required bool add}) async {
    final result = await showModalBottomSheet<(StockItem?, String)>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      enableDrag: false,
      builder: (_) => _ChangeSheet(item: _item, add: add, inventory: widget.inventory),
    );
    if (result == null || !mounted) return;
    final (item, message) = result;
    setState(() {
      _changed = true;
      _item = item ?? _item;
    });
    showMessage(context, message);
    if (item == null) await _load();
    if (mounted) _changes.add(null);
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context), item = _item, look = _look(item);
    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (left, _) {
        if (!left) Navigator.of(context).pop(_changed);
      },
      child: Scaffold(
        appBar: AppBar(title: const Text('Product')),
        body: PagedList<StockChange>(
          changes: _changes.stream,
          onRefresh: _load,
          load: (page) => widget.inventory.changes(item.product.id, page),
          empty: 'No stock changes yet.',
          emptyIcon: Icons.history,
          header: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(16),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Row(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          ProductImage(item.product.imageUrl),
                          const SizedBox(width: 12),
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(item.product.name, style: theme.textTheme.titleMedium),
                                const SizedBox(height: 4),
                                Text(
                                  [formatMoney(item.product.price), ?item.product.sku].join(' · '),
                                  style: theme.textTheme.bodySmall,
                                ),
                                const SizedBox(height: 8),
                                StatusPill(look.label, tone: look.tone),
                              ],
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 16),
                      _Line('In your store room', item.onHand),
                      _Line('Kept for orders', item.reserved),
                      _Line('Can be sold', item.available, strong: true),
                    ],
                  ),
                ),
              ),
              const SizedBox(height: 24),
              Text('Stock changes', style: theme.textTheme.titleMedium?.copyWith(fontSize: 17)),
            ],
          ),
          row: (change) => DocumentTile(
            title: change.label,
            icon: change.quantity > 0 ? Icons.add : Icons.remove,
            detail: [
              ?change.note,
              if (change.at != null) timeAgo(change.at!),
              if (change.left != null) '${formatCount(change.left!)} after',
            ].join(' · '),
            trailing: '${change.quantity > 0 ? '+' : '−'}${formatCount(change.quantity.abs())}',
          ),
        ),
        bottomNavigationBar: !widget.canChange
            ? null
            : BottomBar(
                child: Row(
                  children: [
                    Expanded(
                      child: OutlinedButton(
                        style: OutlinedButton.styleFrom(minimumSize: const Size(64, 52)),
                        onPressed: () => _change(add: false),
                        child: const Text('Remove stock'),
                      ),
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      child: FilledButton(onPressed: () => _change(add: true), child: const Text('Add stock')),
                    ),
                  ],
                ),
              ),
      ),
    );
  }
}

class _Line extends StatelessWidget {
  const _Line(this.label, this.value, {this.strong = false});
  final String label;
  final int value;
  final bool strong;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.symmetric(vertical: 4),
    child: Row(
      children: [
        Expanded(child: Text(label)),
        Text(
          formatCount(value),
          style: TextStyle(fontWeight: strong ? FontWeight.w700 : FontWeight.w500, fontFeatures: steadyDigits),
        ),
      ],
    ),
  );
}

class _ChangeSheet extends StatefulWidget {
  const _ChangeSheet({required this.item, required this.add, required this.inventory});
  final StockItem item;
  final bool add;
  final InventoryApi inventory;

  @override
  State<_ChangeSheet> createState() => _ChangeSheetState();
}

class _ChangeSheetState extends State<_ChangeSheet> {
  final _quantity = TextEditingController(), _note = TextEditingController();
  bool _saving = false;
  String? _error;

  @override
  void dispose() {
    _quantity.dispose();
    _note.dispose();
    super.dispose();
  }

  Future<void> _save(int quantity) async {
    if (_saving) return;
    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      final item = await widget.inventory.change(
        widget.item.product.id,
        widget.add ? quantity : -quantity,
        _note.text.trim(),
      );
      if (mounted) Navigator.of(context).pop((item, 'Stock saved.'));
    } on ApiException catch (failure) {
      if (!mounted) return;
      if (failure.outcomeUnknown || failure.status >= 500) {
        // Saving again could count it twice, so the sheet closes and the real number is read.
        Navigator.of(context).pop((null, 'No answer from PostBus. Check the stock before changing it again.'));
        return;
      }
      setState(() {
        _saving = false;
        _error = failure.message;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final quantity = int.tryParse(_quantity.text) ?? 0;
    final after = widget.item.onHand + (widget.add ? quantity : -quantity);
    final short = !widget.add && after < 0;
    return PopScope(
      canPop: !_saving,
      child: Padding(
        padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(context).bottom),
        child: SingleChildScrollView(
          padding: const EdgeInsets.fromLTRB(16, 24, 16, 24),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(widget.add ? 'Add stock' : 'Remove stock', style: Theme.of(context).textTheme.titleLarge),
              const SizedBox(height: 16),
              TextField(
                controller: _quantity,
                autofocus: true,
                enabled: !_saving,
                keyboardType: TextInputType.number,
                inputFormatters: [FilteringTextInputFormatter.digitsOnly, LengthLimitingTextInputFormatter(6)],
                decoration: InputDecoration(
                  labelText: 'How many',
                  errorText: short ? 'There are only ${formatCount(widget.item.onHand)}.' : null,
                ),
                onChanged: (_) => setState(() {}),
              ),
              const SizedBox(height: 12),
              TextField(
                controller: _note,
                enabled: !_saving,
                maxLength: 200,
                decoration: const InputDecoration(labelText: 'Note (not required)', counterText: ''),
              ),
              if (quantity > 0 && !short) ...[
                const SizedBox(height: 12),
                Text('${formatCount(widget.item.onHand)} now, ${formatCount(after)} after'),
              ],
              if (_error != null) ...[
                const SizedBox(height: 12),
                Text(_error!, style: TextStyle(color: Theme.of(context).colorScheme.error)),
              ],
              const SizedBox(height: 16),
              FilledButton(
                onPressed: _saving || quantity <= 0 || short ? null : () => _save(quantity),
                child: Text(_saving ? 'Saving' : 'Save'),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
