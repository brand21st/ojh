import 'package:flutter_test/flutter_test.dart';
import 'package:postbus_mobile/alerts/alert_settings.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  final night = DateTime.utc(2026, 12, 25, 17); // 10:30 PM in India
  final afternoon = DateTime.utc(2026, 12, 25, 10);

  Future<AlertSettings> settings() async {
    SharedPreferences.setMockInitialValues({});
    return AlertSettings(await SharedPreferences.getInstance());
  }

  test('says nothing while a new order plays the chime', () async {
    expect((await settings()).silentReason(night), isNull);
  });

  test('says until when quiet hours keep orders silent', () async {
    final quiet = await settings();
    await quiet.update(quietOn: true);
    expect(quiet.silentReason(night), 'Quiet hours are on now. New orders make no sound until 7:00 AM.');
    expect(quiet.silentReason(afternoon), isNull);
    await quiet.update(quietTo: 12 * 60 + 5);
    expect(quiet.silentReason(night), endsWith('until 12:05 PM.'));
  });

  test('sound switched off is the reason even inside quiet hours', () async {
    final off = await settings();
    await off.update(quietOn: true, sound: false);
    expect(off.silentReason(night), 'Sound is off. New orders arrive silently.');
    expect(off.silentReason(afternoon), 'Sound is off. New orders arrive silently.');
  });
}
