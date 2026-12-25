import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../../core/api_client.dart';
import '../models.dart';
import 'draft.dart';
import 'new_order_api.dart';

/// Picks an inventory product or takes a typed item. Without [search] only the typed item is offered.
Future<DraftItem?> showProductPicker(BuildContext context, {Future<List<Product>> Function(String search)? search}) =>
    showModalBottomSheet<DraftItem>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: true,
      builder: (_) => _ProductPicker(search: search),
    );

class _ProductPicker extends StatefulWidget {
  const _ProductPicker({this.search});
  final Future<List<Product>> Function(String search)? search;

  @override
  State<_ProductPicker> createState() => _ProductPickerState();
}

class _ProductPickerState extends State<_ProductPicker> {
  final _query = TextEditingController();
  Timer? _wait;
  int _request = 0;
  late bool _typing = widget.search == null;
  List<Product>? _products;
  String? _error;

  @override
  void initState() {
    super.initState();
    if (widget.search != null) _load();
  }

  @override
  void dispose() {
    _wait?.cancel();
    _query.dispose();
    super.dispose();
  }

  void _onQuery(String _) {
    _wait?.cancel();
    _wait = Timer(const Duration(milliseconds: 350), _load);
  }

  Future<void> _load() async {
    final request = ++_request;
    setState(() => _error = null);
    try {
      final found = await widget.search!(_query.text.trim());
      if (mounted && request == _request) setState(() => _products = found);
    } on ApiException catch (failure) {
      if (mounted && request == _request) {
        setState(() {
          _products = null;
          _error = failure.message;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) => Padding(
    padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(context).bottom),
    child: _typing
        ? _TypedItem(onBack: widget.search == null ? null : () => setState(() => _typing = false))
        : FractionallySizedBox(heightFactor: 1, child: _list(context)),
  );

  Widget _list(BuildContext context) {
    final products = _products;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(24, 0, 24, 8),
          child: TextField(
            controller: _query,
            onChanged: _onQuery,
            textInputAction: TextInputAction.search,
            decoration: const InputDecoration(labelText: 'Search products', prefixIcon: Icon(Icons.search)),
          ),
        ),
        ListTile(
          contentPadding: const EdgeInsets.symmetric(horizontal: 24),
          leading: const Icon(Icons.edit_outlined),
          title: const Text('Type an item'),
          subtitle: const Text('For something not in your inventory'),
          onTap: () => setState(() => _typing = true),
        ),
        const Divider(height: 1),
        Expanded(
          child: _error != null
              ? _Notice(_error!, onRetry: _load)
              : products == null
              ? const Center(child: CircularProgressIndicator())
              : products.isEmpty
              ? const _Notice('No products found.')
              : ListView.builder(
                  itemCount: products.length,
                  itemBuilder: (context, index) {
                    final product = products[index];
                    return ListTile(
                      contentPadding: const EdgeInsets.symmetric(horizontal: 24),
                      leading: ProductImage(product.imageUrl),
                      title: Text(product.name, maxLines: 2, overflow: TextOverflow.ellipsis),
                      subtitle: Text(
                        [
                          formatMoney(product.price),
                          product.stock > 0 ? '${formatCount(product.stock)} in stock' : 'Out of stock',
                          ?product.sku,
                        ].join(' · '),
                      ),
                      onTap: () => Navigator.pop(
                        context,
                        DraftItem(
                          productId: product.id,
                          title: product.name,
                          quantity: 1,
                          unitPrice: product.price,
                          weightGrams: product.weightGrams,
                          codAdvancePercent: product.codAdvancePercent,
                        ),
                      ),
                    );
                  },
                ),
        ),
      ],
    );
  }
}

class ProductImage extends StatelessWidget {
  const ProductImage(this.url, {super.key});
  final String? url;

  @override
  Widget build(BuildContext context) {
    final empty = ColoredBox(
      color: Theme.of(context).colorScheme.surfaceContainerHighest,
      child: const Icon(Icons.inventory_2_outlined, size: 20),
    );
    return ClipRRect(
      borderRadius: BorderRadius.circular(8),
      child: SizedBox.square(
        dimension: 44,
        child: url?.startsWith('https://') == true
            ? Image.network(url!, fit: BoxFit.cover, cacheWidth: 132, errorBuilder: (_, _, _) => empty)
            : empty,
      ),
    );
  }
}

class _Notice extends StatelessWidget {
  const _Notice(this.message, {this.onRetry});
  final String message;
  final VoidCallback? onRetry;

  @override
  Widget build(BuildContext context) => Center(
    child: SingleChildScrollView(
      padding: const EdgeInsets.all(24),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Text(message, textAlign: TextAlign.center),
          if (onRetry != null) TextButton(onPressed: onRetry, child: const Text('Try again')),
        ],
      ),
    ),
  );
}

class _TypedItem extends StatefulWidget {
  const _TypedItem({this.onBack});
  final VoidCallback? onBack;

  @override
  State<_TypedItem> createState() => _TypedItemState();
}

class _TypedItemState extends State<_TypedItem> {
  final _form = GlobalKey<FormState>();
  final _name = TextEditingController(), _price = TextEditingController(), _weight = TextEditingController();

  @override
  void dispose() {
    _name.dispose();
    _price.dispose();
    _weight.dispose();
    super.dispose();
  }

  void _add() {
    if (!_form.currentState!.validate()) return;
    Navigator.pop(
      context,
      DraftItem(
        title: _name.text.trim(),
        quantity: 1,
        unitPrice: num.parse(_price.text),
        weightGrams: int.tryParse(_weight.text) ?? 0,
      ),
    );
  }

  @override
  Widget build(BuildContext context) => SingleChildScrollView(
    padding: const EdgeInsets.fromLTRB(24, 0, 24, 16),
    child: Form(
      key: _form,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              if (widget.onBack != null)
                IconButton(onPressed: widget.onBack, tooltip: 'Back to products', icon: const Icon(Icons.arrow_back)),
              Expanded(
                child: Text(
                  'Type an item',
                  style: Theme.of(context).textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w700),
                ),
              ),
            ],
          ),
          const SizedBox(height: 16),
          TextFormField(
            controller: _name,
            autofocus: true,
            textInputAction: TextInputAction.next,
            textCapitalization: TextCapitalization.sentences,
            decoration: const InputDecoration(labelText: 'Item name'),
            validator: (value) => (value ?? '').trim().isEmpty ? 'Enter the item name.' : null,
          ),
          const SizedBox(height: 12),
          TextFormField(
            controller: _price,
            textInputAction: TextInputAction.next,
            keyboardType: const TextInputType.numberWithOptions(decimal: true),
            inputFormatters: [moneyInput],
            decoration: const InputDecoration(labelText: 'Price', prefixText: '₹ '),
            validator: (value) => num.tryParse(value ?? '') == null ? 'Enter the price.' : null,
          ),
          const SizedBox(height: 12),
          TextFormField(
            controller: _weight,
            keyboardType: TextInputType.number,
            inputFormatters: [FilteringTextInputFormatter.digitsOnly, LengthLimitingTextInputFormatter(5)],
            decoration: const InputDecoration(labelText: 'Weight of one (optional)', suffixText: 'g'),
          ),
          const SizedBox(height: 16),
          FilledButton(onPressed: _add, child: const Text('Add item')),
        ],
      ),
    ),
  );
}

/// Rupees with up to two decimals.
final moneyInput = TextInputFormatter.withFunction(
  (old, next) => RegExp(r'^\d{0,7}(\.\d{0,2})?$').hasMatch(next.text) ? next : old,
);
