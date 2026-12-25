import 'dart:async';

import 'package:flutter/widgets.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

import '../alerts/alert_service.dart';
import 'models.dart';
import 'orders_api.dart';

/// Listens to the workspace's orders. [changes] fires (at most every half second) when anything about
/// an order changes, on this phone, a teammate's phone or the website.
class LiveSync with WidgetsBindingObserver {
  LiveSync({required this.workspaceId, required this.orders, required this.alerts});

  final String workspaceId;
  final OrdersApi orders;
  final AlertService alerts;
  final _changes = StreamController<void>.broadcast();
  final connected = ValueNotifier<bool>(false);
  final _newOrderIds = <String>{};
  RealtimeChannel? _channel;
  Timer? _changeTimer;
  Timer? _alertTimer;
  bool _onScreen = true;
  bool _closed = false;

  Stream<void> get changes => _changes.stream;

  void start() {
    WidgetsBinding.instance.addObserver(this);
    final mine = PostgresChangeFilter(
      type: PostgresChangeFilterType.eq,
      column: 'organization_id',
      value: workspaceId,
    );
    _channel = Supabase.instance.client
        .channel('mobile:$workspaceId')
        .onPostgresChanges(
          event: PostgresChangeEvent.all,
          schema: 'public',
          table: 'orders',
          filter: mine,
          callback: (_) => _changed(),
        )
        .onPostgresChanges(
          event: PostgresChangeEvent.all,
          schema: 'public',
          table: 'shipments',
          filter: mine,
          callback: (_) => _changed(),
        )
        .onPostgresChanges(
          event: PostgresChangeEvent.insert,
          schema: 'public',
          table: 'mobile_order_alerts',
          filter: mine,
          callback: (payload) => _newOrder(payload.newRecord['order_id']?.toString()),
        );
    _channel!.subscribe((status, error) {
      if (_closed) return;
      final live = status == RealtimeSubscribeStatus.subscribed;
      // Anything that happened while the line was down was missed, so read the list again.
      if (live && !connected.value) _changed();
      connected.value = live;
    });
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    final onScreen = state == AppLifecycleState.resumed;
    if (onScreen && !_onScreen) _changed();
    _onScreen = onScreen;
  }

  void _changed() {
    _changeTimer ??= Timer(const Duration(milliseconds: 500), () {
      _changeTimer = null;
      if (!_closed) _changes.add(null);
    });
  }

  void _newOrder(String? orderId) {
    if (orderId == null) return;
    // Push reaches phones where the app is not on screen; alerting here too would sound twice.
    if (!_onScreen && alerts.pushStarted) return;
    _newOrderIds.add(orderId);
    // Orders that land together share one sound.
    _alertTimer ??= Timer(const Duration(milliseconds: 1500), () async {
      _alertTimer = null;
      final ids = _newOrderIds.toList();
      _newOrderIds.clear();
      final loaded = <Order>[];
      for (final id in ids.take(4)) {
        try {
          loaded.add(await orders.get(id));
        } catch (_) {
          // Not readable by this member, or offline.
        }
      }
      if (loaded.isEmpty || _closed) return;
      if (ids.length > 4) loaded.addAll(List.filled(ids.length - 4, loaded.last));
      await alerts.showOrders(loaded);
    });
  }

  Future<void> close() async {
    _closed = true;
    WidgetsBinding.instance.removeObserver(this);
    _changeTimer?.cancel();
    _alertTimer?.cancel();
    final channel = _channel;
    if (channel != null) await Supabase.instance.client.removeChannel(channel);
    await _changes.close();
  }
}
