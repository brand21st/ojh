import 'package:flutter/foundation.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// Must match modules/mobile/message.ts. Android fixes a channel's sound and vibration once it is
/// created, so each combination is its own channel.
enum AlertChannel {
  soundAndVibrate('orders_sound_vibrate', 'New orders'),
  sound('orders_sound', 'New orders (sound only)'),
  vibrate('orders_vibrate', 'New orders (vibrate only)'),
  silent('orders_silent', 'New orders (silent)');

  const AlertChannel(this.id, this.label);
  final String id;
  final String label;
  bool get hasSound => this == soundAndVibrate || this == sound;
  bool get hasVibration => this == soundAndVibrate || this == vibrate;
}

class AlertSettings extends ChangeNotifier {
  AlertSettings(this._prefs);
  final SharedPreferences _prefs;

  static const defaultQuietFrom = 22 * 60;
  static const defaultQuietTo = 7 * 60;

  bool get sound => _prefs.getBool('alert_sound') ?? true;
  bool get vibrate => _prefs.getBool('alert_vibrate') ?? true;
  bool get quietOn => _prefs.getBool('alert_quiet') ?? false;

  /// Minutes after midnight, India time.
  int get quietFrom => _prefs.getInt('alert_quiet_from') ?? defaultQuietFrom;
  int get quietTo => _prefs.getInt('alert_quiet_to') ?? defaultQuietTo;

  Future<void> update({bool? sound, bool? vibrate, bool? quietOn, int? quietFrom, int? quietTo}) async {
    if (sound != null) await _prefs.setBool('alert_sound', sound);
    if (vibrate != null) await _prefs.setBool('alert_vibrate', vibrate);
    if (quietOn != null) await _prefs.setBool('alert_quiet', quietOn);
    if (quietFrom != null) await _prefs.setInt('alert_quiet_from', quietFrom);
    if (quietTo != null) await _prefs.setInt('alert_quiet_to', quietTo);
    notifyListeners();
  }

  AlertChannel channelAt(DateTime time) {
    if (quietOn && isQuiet(quietFrom, quietTo, time)) return AlertChannel.silent;
    if (sound) return vibrate ? AlertChannel.soundAndVibrate : AlertChannel.sound;
    return vibrate ? AlertChannel.vibrate : AlertChannel.silent;
  }

  /// Why a new order would make no sound right now, or null when it plays the chime.
  String? silentReason(DateTime now) {
    if (!sound) return 'Sound is off. New orders arrive silently.';
    if (!quietOn || !isQuiet(quietFrom, quietTo, now)) return null;
    final hour = quietTo ~/ 60, minute = '${quietTo % 60}'.padLeft(2, '0');
    final clock = '${hour % 12 == 0 ? 12 : hour % 12}:$minute ${hour < 12 ? 'AM' : 'PM'}';
    return 'Quiet hours are on now. New orders make no sound until $clock.';
  }

  static bool isQuiet(int from, int to, DateTime time) {
    if (from == to) return false;
    final utc = time.toUtc();
    final minute = (utc.hour * 60 + utc.minute + 330) % 1440;
    return from < to ? minute >= from && minute < to : minute >= from || minute < to;
  }
}
