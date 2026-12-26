import 'dart:async';

import 'package:flutter/material.dart';

import '../core/api_client.dart';
import '../core/theme.dart';
import '../core/ui.dart';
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
            ? const SkeletonList(height: 88)
            : Notice(_error!, icon: Icons.cloud_off, onRetry: _refresh),
      );
    }
    return RefreshIndicator(
      onRefresh: _refresh,
      child: ListView(
        controller: _scroll,
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.fromLTRB(16, 16, 16, 32),
        children: [
          if (_error != null)
            Padding(
              padding: const EdgeInsets.only(bottom: 10),
              child: Text(_error!, style: TextStyle(color: Theme.of(context).colorScheme.error)),
            ),
          if (items.isEmpty)
            Padding(
              padding: const EdgeInsets.only(top: 80),
              child: Notice(widget.empty, icon: Icons.description_outlined),
            ),
          for (final item in items) Padding(padding: const EdgeInsets.only(bottom: 12), child: widget.row(item)),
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
    this.tone = Tone.quiet,
    this.icon,
    this.detail = '',
    this.trailing,
    this.onTap,
    this.actions = const [],
  });
  final String title, detail;
  final String? status, trailing;
  final Tone tone;
  final IconData? icon;
  final VoidCallback? onTap;
  final List<Widget> actions;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Card(
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              if (icon != null) ...[IconTile(icon!), const SizedBox(width: 12)],
              Expanded(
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
                            style: theme.textTheme.titleMedium,
                          ),
                        ),
                        if (status != null) ...[const SizedBox(width: 8), StatusPill(status!, tone: tone)],
                      ],
                    ),
                    if (detail.isNotEmpty || trailing != null) ...[
                      const SizedBox(height: 4),
                      Row(
                        children: [
                          Expanded(child: Text(detail, style: theme.textTheme.bodySmall)),
                          if (trailing != null)
                            Text(
                              trailing!,
                              style: const TextStyle(fontWeight: FontWeight.w700, fontFeatures: steadyDigits),
                            ),
                        ],
                      ),
                    ],
                    if (actions.isNotEmpty) ...[
                      const SizedBox(height: 12),
                      Wrap(spacing: 8, runSpacing: 8, children: actions),
                    ],
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
