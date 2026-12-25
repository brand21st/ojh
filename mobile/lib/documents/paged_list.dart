import 'dart:async';

import 'package:flutter/material.dart';

import '../core/api_client.dart';
import 'documents_api.dart';

/// A pull-to-refresh list that loads more as it is scrolled and reloads when [changes] fires.
class PagedList<T> extends StatefulWidget {
  const PagedList({super.key, required this.load, required this.row, required this.empty, required this.changes});
  final Future<DocumentPage<T>> Function(int page) load;
  final Widget Function(T item) row;
  final String empty;
  final Stream<void> changes;

  @override
  State<PagedList<T>> createState() => _PagedListState<T>();
}

class _PagedListState<T> extends State<PagedList<T>> with AutomaticKeepAliveClientMixin {
  final _scroll = ScrollController();
  StreamSubscription<void>? _changes;
  List<T>? _items;
  int _total = 0, _pages = 1, _run = 0;
  bool _loadingMore = false;
  String? _error;

  @override
  bool get wantKeepAlive => true;

  @override
  void initState() {
    super.initState();
    _scroll.addListener(() {
      if (_scroll.position.extentAfter < 500) _more();
    });
    _changes = widget.changes.listen((_) => _refresh());
    _refresh();
  }

  @override
  void dispose() {
    _changes?.cancel();
    _scroll.dispose();
    super.dispose();
  }

  Future<void> _refresh() async {
    final run = ++_run;
    try {
      final pages = await Future.wait([for (var page = 1; page <= _pages; page++) widget.load(page)]);
      if (!mounted || run != _run) return;
      setState(() {
        _items = [for (final page in pages) ...page.items];
        _total = pages.first.total;
        _error = null;
      });
    } on ApiException catch (failure) {
      if (mounted && run == _run) setState(() => _error = failure.message);
    }
  }

  Future<void> _more() async {
    final items = _items;
    if (_loadingMore || items == null || items.length >= _total) return;
    _loadingMore = true;
    final run = _run;
    try {
      final next = await widget.load(_pages + 1);
      if (!mounted || run != _run) return;
      setState(() {
        _pages += 1;
        _items = [...items, ...next.items];
        _total = next.items.isEmpty ? items.length : next.total;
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
    final items = _items;
    if (items == null) {
      return Center(
        child: _error == null
            ? const CircularProgressIndicator()
            : Padding(
                padding: const EdgeInsets.all(24),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Text(_error!, textAlign: TextAlign.center),
                    const SizedBox(height: 16),
                    OutlinedButton(onPressed: _refresh, child: const Text('Try again')),
                  ],
                ),
              ),
      );
    }
    return RefreshIndicator(
      onRefresh: _refresh,
      child: ListView(
        controller: _scroll,
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 32),
        children: [
          if (_error != null)
            Padding(
              padding: const EdgeInsets.only(bottom: 10),
              child: Text(_error!, style: TextStyle(color: Theme.of(context).colorScheme.error)),
            ),
          if (items.isEmpty)
            Padding(
              padding: const EdgeInsets.only(top: 80, left: 24, right: 24),
              child: Text(widget.empty, textAlign: TextAlign.center),
            ),
          for (final item in items) Padding(padding: const EdgeInsets.only(bottom: 10), child: widget.row(item)),
        ],
      ),
    );
  }
}

/// A card with a title, a status word, a line of detail and an optional line at the end.
class DocumentTile extends StatelessWidget {
  const DocumentTile({
    super.key,
    required this.title,
    this.status,
    this.detail = '',
    this.trailing,
    this.onTap,
    this.actions = const [],
  });
  final String title, detail;
  final String? status, trailing;
  final VoidCallback? onTap;
  final List<Widget> actions;

  @override
  Widget build(BuildContext context) {
    final muted = TextStyle(fontSize: 13, color: Theme.of(context).colorScheme.onSurfaceVariant);
    return Card(
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.all(14),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Expanded(
                    child: Text(
                      title,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 16),
                    ),
                  ),
                  if (status != null) ...[const SizedBox(width: 8), Text(status!, style: muted)],
                ],
              ),
              if (detail.isNotEmpty || trailing != null) ...[
                const SizedBox(height: 6),
                Row(
                  children: [
                    Expanded(child: Text(detail, style: muted)),
                    if (trailing != null) Text(trailing!, style: const TextStyle(fontWeight: FontWeight.w600)),
                  ],
                ),
              ],
              if (actions.isNotEmpty) ...[
                const SizedBox(height: 10),
                Wrap(spacing: 8, runSpacing: 8, children: actions),
              ],
            ],
          ),
        ),
      ),
    );
  }
}
