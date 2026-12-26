import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

import 'alerts/alert_service.dart';
import 'alerts/alert_settings.dart';
import 'app.dart';
import 'auth/session.dart';
import 'core/config.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  if (!AppConfig.isComplete) {
    runApp(const MaterialApp(
      home: Scaffold(
        body: Center(
          child: Padding(
            padding: EdgeInsets.all(24),
            child: Text('This build has no server settings. Run it with --dart-define-from-file (see README).'),
          ),
        ),
      ),
    ));
    return;
  }
  await Supabase.initialize(
    url: AppConfig.supabaseUrl,
    publishableKey: AppConfig.supabaseAnonKey,
    authOptions: const FlutterAuthClientOptions(localStorage: SecureSessionStorage()),
    // Without push, the live connection is the only way an alert can reach a phone while the app is
    // in the background, so keep it. With push, let it drop and save battery.
    realtimeLifecycleOptions:
        AppConfig.pushConfigured ? const RealtimeLifecycleOptions() : const RealtimeLifecycleOptions.manual(),
  );
  final prefs = await SharedPreferences.getInstance();
  final alerts = AlertService(prefs, AlertSettings(prefs));
  await alerts.init();
  runApp(PostBusApp(session: AppSession(AppConfig.apiBaseUrl), alerts: alerts, prefs: prefs));
}
