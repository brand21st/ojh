import 'package:flutter/material.dart';

import '../core/ui.dart';

import '../auth/session.dart';
import '../core/api_client.dart';
import '../core/theme.dart';
import 'alert_service.dart';

class SettingsScreen extends StatefulWidget {
  const SettingsScreen({super.key, required this.session, required this.alerts});
  final AppSession session;
  final AlertService alerts;

  @override
  State<SettingsScreen> createState() => _SettingsScreenState();
}

class _SettingsScreenState extends State<SettingsScreen> with WidgetsBindingObserver {
  bool _allowed = true;
  bool _leaving = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _check();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) _check(); // Back from the phone's own settings.
  }

  Future<void> _check() async {
    final allowed = await widget.alerts.isAllowed();
    if (mounted) setState(() => _allowed = allowed);
  }

  Future<void> _change({bool? sound, bool? vibrate, bool? quietOn, int? quietFrom, int? quietTo}) async {
    await widget.alerts.settings.update(
      sound: sound,
      vibrate: vibrate,
      quietOn: quietOn,
      quietFrom: quietFrom,
      quietTo: quietTo,
    );
    try {
      await widget.alerts.register(widget.session.api);
    } on ApiException catch (failure) {
      if (mounted) showMessage(context, 'Saved on this phone. ${failure.message}');
    }
  }

  Future<void> _pickTime(int minutes, void Function(int) save) async {
    final picked = await showTimePicker(
      context: context,
      initialTime: TimeOfDay(hour: minutes ~/ 60, minute: minutes % 60),
    );
    if (picked != null) save(picked.hour * 60 + picked.minute);
  }

  @override
  Widget build(BuildContext context) {
    final settings = widget.alerts.settings;
    String clock(int minutes) => TimeOfDay(hour: minutes ~/ 60, minute: minutes % 60).format(context);
    return Scaffold(
      appBar: AppBar(title: const Text('Alerts and account')),
      body: ListenableBuilder(
        listenable: settings,
        builder: (context, _) => ListView(
          padding: const EdgeInsets.fromLTRB(16, 16, 16, 32),
          children: [
            if (!_allowed) ...[
              Card(
                color: Theme.of(context).colorScheme.errorContainer,
                child: ListTile(
                  title: const Text('This phone is blocking PostBus alerts'),
                  subtitle: const Text(
                    'Tap to allow them. If nothing happens, turn on notifications for PostBus in phone settings.',
                  ),
                  onTap: () async {
                    await widget.alerts.askPermission();
                    await _check();
                  },
                ),
              ),
              const SizedBox(height: 12),
            ],
            const _Heading('New order alerts'),
            Card(
              clipBehavior: Clip.antiAlias,
              child: Column(
                children: [
                  SwitchListTile(
                    secondary: const Icon(Icons.volume_up_outlined),
                    title: const Text('Sound'),
                    subtitle: const Text('Play the PostBus chime for a new order'),
                    value: settings.sound,
                    onChanged: (value) => _change(sound: value),
                  ),
                  SwitchListTile(
                    secondary: const Icon(Icons.vibration),
                    title: const Text('Vibrate'),
                    value: settings.vibrate,
                    onChanged: (value) => _change(vibrate: value),
                  ),
                  SwitchListTile(
                    secondary: const Icon(Icons.bedtime_outlined),
                    title: const Text('Quiet hours'),
                    subtitle: const Text('Alerts still arrive, without sound or vibration'),
                    value: settings.quietOn,
                    onChanged: (value) => _change(quietOn: value),
                  ),
                  if (settings.quietOn) ...[
                    ListTile(
                      leading: const SizedBox(width: 24),
                      title: const Text('From'),
                      trailing: Text(clock(settings.quietFrom)),
                      onTap: () => _pickTime(settings.quietFrom, (value) => _change(quietFrom: value)),
                    ),
                    ListTile(
                      leading: const SizedBox(width: 24),
                      title: const Text('To'),
                      trailing: Text(clock(settings.quietTo)),
                      onTap: () => _pickTime(settings.quietTo, (value) => _change(quietTo: value)),
                    ),
                  ],
                  if (settings.silentReason(DateTime.now()) case final reason?)
                    ListTile(leading: const Icon(Icons.volume_off_outlined), title: Text(reason)),
                  ListTile(
                    leading: const Icon(Icons.notifications_active_outlined),
                    title: const Text('Send a test alert'),
                    onTap: widget.alerts.showTest,
                  ),
                ],
              ),
            ),
            const SizedBox(height: 24),
            const _Heading('Account'),
            Card(
              child: ListTile(
                leading: const IconTile(Icons.storefront_outlined),
                title: Text(widget.session.workspace?.name ?? ''),
                subtitle: widget.session.email == null ? null : Text(widget.session.email!),
              ),
            ),
            const SizedBox(height: 24),
            OutlinedButton(
              style: OutlinedButton.styleFrom(foregroundColor: Theme.of(context).colorScheme.error),
              onPressed: _leaving
                  ? null
                  : () async {
                      setState(() => _leaving = true);
                      await widget.session.signOut();
                    },
              child: Text(_leaving ? 'Signing out' : 'Sign out'),
            ),
          ],
        ),
      ),
    );
  }
}

class _Heading extends StatelessWidget {
  const _Heading(this.text);
  final String text;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.fromLTRB(4, 0, 4, 8),
    child: Semantics(header: true, child: Text(text, style: Theme.of(context).textTheme.titleSmall)),
  );
}
