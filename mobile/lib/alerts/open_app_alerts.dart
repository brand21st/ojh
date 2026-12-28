import 'dart:async';

import '../orders/models.dart';

/// A push that reached the open app. [orderId] is null for a group of orders.
typedef PushAlert = ({String title, String body, String? orderId, int count});

/// Decides what the open app alerts for, so each order sounds once.
///
/// Live sync is first. The phone never shows a push by itself while the app is open, so an order that
/// live sync left to push (the app was behind another screen) is alerted here when its push arrives
/// after the seller is back.
class OpenAppAlerts {
  OpenAppAlerts({
    required this.load,
    required this.showOrders,
    required this.showPush,
    this.now = DateTime.now,
  });

  final Future<Order> Function(String id) load;
  final Future<void> Function(List<Order> orders) showOrders;
  final Future<void> Function(PushAlert push) showPush;
  final DateTime Function() now;

  // The server sends within a minute; a push for an order alerted before this is about other orders.
  static const _pushDelay = Duration(minutes: 2);

  final _alerted = <String, DateTime>{};
  final _waiting = <String>{};
  final _pushTimers = <Timer>{};
  Timer? _liveTimer;
  bool _closed = false;

  /// Live sync saw a new order.
  void live(String id) {
    if (_closed || _alerted.containsKey(id)) return;
    _alerted[id] = now();
    _waiting.add(id);
    // Orders that land together share one sound.
    _liveTimer ??= Timer(const Duration(milliseconds: 1500), _showWaiting);
  }

  Future<void> _showWaiting() async {
    _liveTimer = null;
    final ids = _waiting.toList();
    _waiting.clear();
    final loaded = <Order>[];
    for (final id in ids.take(4)) {
      try {
        loaded.add(await load(id));
      } catch (_) {
        // Not readable by this member, or offline. Its push may still alert.
        _alerted.remove(id);
      }
    }
    if (loaded.isEmpty || _closed) return;
    if (ids.length > 4) loaded.addAll(List.filled(ids.length - 4, loaded.last));
    await showOrders(loaded);
  }

  /// A push arrived while the app is open.
  void push(PushAlert push) {
    if (_closed) return;
    // Live sync may be a moment behind the push.
    late final Timer timer;
    timer = Timer(const Duration(seconds: 3), () {
      _pushTimers.remove(timer);
      if (_alreadyAlerted(push)) return;
      final id = push.orderId;
      if (id != null) _alerted[id] = now();
      unawaited(showPush(push));
    });
    _pushTimers.add(timer);
  }

  bool _alreadyAlerted(PushAlert push) {
    if (push.orderId != null) return _alerted.containsKey(push.orderId);
    final since = now().subtract(_pushDelay);
    return _alerted.values.where((time) => time.isAfter(since)).length >= push.count;
  }

  void close() {
    _closed = true;
    _liveTimer?.cancel();
    for (final timer in _pushTimers) {
      timer.cancel();
    }
    _pushTimers.clear();
  }
}
