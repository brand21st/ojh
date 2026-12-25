import 'dart:async';

import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../core/api_client.dart';

/// What the website's notice says: India Post is down, or came back in the last two hours.
class IndiaPostNotice {
  const IndiaPostNotice({required this.down, required this.since, this.downSince});

  static IndiaPostNotice? fromJson(Object? json) {
    if (json is! Map) return null;
    final since = DateTime.tryParse('${json['since']}')?.toLocal();
    if (since == null) return null;
    return switch (json['state']) {
      'down' => IndiaPostNotice(down: true, since: since),
      'recovered' => IndiaPostNotice(
        down: false,
        since: since,
        downSince: DateTime.tryParse('${json['downSince']}')?.toLocal(),
      ),
      _ => null,
    };
  }

  final bool down;
  final DateTime since;
  final DateTime? downSince;

  String get key => '${down ? 'down' : 'recovered'} ${since.toUtc().toIso8601String()}';
  static String time(DateTime value) => DateFormat('d MMM, h:mm a').format(value);

  String get title => down ? 'India Post is not responding' : 'India Post is working again';
  String get body => down
      ? 'Since ${time(since)}. Booking and tracking may fail until it is back. PostBus retries those bookings, so '
            'you don\'t need to book them again.'
      : '${downSince == null ? '' : 'It was down from ${time(downSince!)} to ${time(since)}. '}'
            'Waiting bookings retry on their own within 2 hours.';
}

/// Asks PostBus about India Post every minute, which is how often PostBus itself checks.
class IndiaPostStatus extends ChangeNotifier with WidgetsBindingObserver {
  IndiaPostStatus({required this.api, required this.prefs, required this.notify});

  static const every = Duration(minutes: 1);
  static const _dismissKey = 'india_post_dismissed';

  final ApiClient api;
  final SharedPreferences prefs;

  /// Shows a phone notification. Used only while the app is not on screen; on screen the banner is enough.
  final Future<void> Function(IndiaPostNotice notice) notify;

  Timer? _timer;
  bool _onScreen = true, _checking = false, _known = false, _closed = false;
  IndiaPostNotice? _latest;

  /// The notice to show, or null. A dismissed "working again" stays away; a new outage shows again.
  IndiaPostNotice? get notice {
    final latest = _latest;
    return latest != null && !latest.down && prefs.getString(_dismissKey) == latest.key ? null : latest;
  }

  void start() {
    WidgetsBinding.instance.addObserver(this);
    _timer = Timer.periodic(every, (_) => check());
    unawaited(check());
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    final onScreen = state == AppLifecycleState.resumed;
    if (onScreen && !_onScreen) unawaited(check());
    _onScreen = onScreen;
  }

  Future<void> check() async {
    if (_checking || _closed) return;
    _checking = true;
    try {
      final data = await api.get('/api/v1/service-status');
      if (_closed) return;
      final next = IndiaPostNotice.fromJson(data is Map ? data['indiaPost'] : null);
      final changed = next?.key != _latest?.key;
      final firstAnswer = !_known;
      _known = true;
      _latest = next;
      if (!changed) return;
      notifyListeners();
      if (next != null && !firstAnswer && !_onScreen) await notify(next);
    } on ApiException {
      // Offline or signed out: keep what was known and ask again in a minute.
    } finally {
      _checking = false;
    }
  }

  void dismiss() {
    final latest = _latest;
    if (latest == null) return;
    unawaited(prefs.setString(_dismissKey, latest.key));
    notifyListeners();
  }

  @override
  void dispose() {
    _closed = true;
    _timer?.cancel();
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }
}

class IndiaPostBanner extends StatelessWidget {
  const IndiaPostBanner(this.status, {super.key});
  final IndiaPostStatus status;

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: status,
    builder: (context, _) {
      final notice = status.notice;
      if (notice == null) return const SizedBox.shrink();
      final dark = Theme.of(context).brightness == Brightness.dark;
      final (back, ink) = switch ((notice.down, dark)) {
        (true, false) => (const Color(0xFFFEF2F2), const Color(0xFF7F1D1D)),
        (true, true) => (const Color(0xFF450A0A), const Color(0xFFFECACA)),
        (false, false) => (const Color(0xFFECFDF5), const Color(0xFF064E3B)),
        (false, true) => (const Color(0xFF022C22), const Color(0xFFA7F3D0)),
      };
      return Semantics(
        liveRegion: true,
        child: Container(
          width: double.infinity,
          color: back,
          padding: const EdgeInsets.fromLTRB(16, 10, 8, 10),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Padding(
                padding: const EdgeInsets.only(top: 1),
                child: Icon(
                  notice.down ? Icons.warning_amber_rounded : Icons.check_circle_outline,
                  size: 20,
                  color: ink,
                ),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      notice.title,
                      style: TextStyle(fontWeight: FontWeight.w700, color: ink),
                    ),
                    const SizedBox(height: 2),
                    Text(notice.body, style: TextStyle(fontSize: 13, color: ink)),
                  ],
                ),
              ),
              if (notice.down)
                const SizedBox(width: 8)
              else
                IconButton(
                  tooltip: 'Dismiss',
                  icon: Icon(Icons.close, size: 20, color: ink),
                  onPressed: status.dismiss,
                ),
            ],
          ),
        ),
      );
    },
  );
}
