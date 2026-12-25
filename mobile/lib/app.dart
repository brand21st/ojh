import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'alerts/alert_service.dart';
import 'alerts/settings_screen.dart';
import 'auth/login_screen.dart';
import 'auth/session.dart';
import 'core/theme.dart';
import 'dashboard/dashboard_api.dart';
import 'dashboard/dashboard_screen.dart';
import 'intro/intro_screen.dart';
import 'orders/live_sync.dart';
import 'orders/models.dart';
import 'orders/order_screen.dart';
import 'orders/orders_api.dart';
import 'orders/orders_screen.dart';

class PostBusApp extends StatefulWidget {
  const PostBusApp({super.key, required this.session, required this.alerts, required this.prefs});
  final AppSession session;
  final AlertService alerts;
  final SharedPreferences prefs;

  @override
  State<PostBusApp> createState() => _PostBusAppState();
}

class _PostBusAppState extends State<PostBusApp> {
  AppSession get session => widget.session;
  AlertService get alerts => widget.alerts;
  late bool _introSeen = widget.prefs.getBool('intro_seen') ?? false;

  void _finishIntro() {
    unawaited(widget.prefs.setBool('intro_seen', true));
    setState(() => _introSeen = true);
  }

  @override
  Widget build(BuildContext context) => MaterialApp(
    title: 'PostBus',
    theme: buildTheme(Brightness.light),
    darkTheme: buildTheme(Brightness.dark),
    // The phone's own bars take the page colour instead of grey and black.
    builder: (context, child) {
      final dark = Theme.of(context).brightness == Brightness.dark;
      return AnnotatedRegion<SystemUiOverlayStyle>(
        value: (dark ? SystemUiOverlayStyle.light : SystemUiOverlayStyle.dark).copyWith(
          statusBarColor: Colors.transparent,
          systemNavigationBarColor: Theme.of(context).colorScheme.surface,
          systemNavigationBarIconBrightness: dark ? Brightness.light : Brightness.dark,
        ),
        child: child!,
      );
    },
    home: ListenableBuilder(
      listenable: session,
      builder: (context, _) => switch (session.state) {
        SessionState.loading => const Scaffold(body: Center(child: CircularProgressIndicator())),
        SessionState.signedOut when !_introSeen => IntroScreen(
          onTurnOnAlerts: alerts.askPermission,
          onNotNow: alerts.declinePermission,
          onDone: _finishIntro,
        ),
        SessionState.signedOut => LoginScreen(session: session),
        SessionState.error => Scaffold(
          body: Center(
            child: Padding(
              padding: const EdgeInsets.all(24),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(session.error ?? 'PostBus is not available right now.', textAlign: TextAlign.center),
                  const SizedBox(height: 16),
                  FilledButton(onPressed: session.loadWorkspace, child: const Text('Try again')),
                  TextButton(onPressed: session.signOut, child: const Text('Sign out')),
                ],
              ),
            ),
          ),
        ),
        SessionState.signedIn => HomeShell(key: ValueKey(session.workspace!.id), session: session, alerts: alerts),
      },
    ),
  );
}

/// Everything that lives while one workspace is open: live sync, alerts, the dashboard and the orders.
class HomeShell extends StatefulWidget {
  const HomeShell({super.key, required this.session, required this.alerts});
  final AppSession session;
  final AlertService alerts;

  @override
  State<HomeShell> createState() => _HomeShellState();
}

class _HomeShellState extends State<HomeShell> {
  late final _orders = OrdersApi(widget.session.api);
  late final _live = LiveSync(workspaceId: widget.session.workspace!.id, orders: _orders, alerts: widget.alerts);
  late final NavigatorState _navigator = Navigator.of(context);
  late final _dashboard = DashboardApi(widget.session.api);
  final _ordersKey = GlobalKey<OrdersScreenState>();
  int _page = 0;
  StreamSubscription<String?>? _opened;

  @override
  void initState() {
    super.initState();
    _live.start();
    widget.session.beforeSignOut = () => widget.alerts.unregister(widget.session.api);
    _opened = widget.alerts.opened.listen(_openAlert);
    WidgetsBinding.instance.addPostFrameCallback((_) async {
      final launch = widget.alerts.launchAlert;
      widget.alerts.launchAlert = null;
      if (launch != null) _openAlert(launch.orderId);
      if (!widget.alerts.permissionAnswered) await widget.alerts.askPermission();
      try {
        await widget.alerts.register(widget.session.api);
      } catch (_) {
        // Offline. The next start registers; live sync alerts meanwhile.
      }
    });
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _navigator; // Read while mounted; dispose needs it after sign-out.
  }

  @override
  void dispose() {
    _opened?.cancel();
    widget.session.beforeSignOut = null;
    unawaited(_live.close());
    final navigator = _navigator;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (navigator.mounted) navigator.popUntil((route) => route.isFirst);
    });
    super.dispose();
  }

  void _openAlert(String? orderId) {
    if (!mounted) return;
    _navigator.popUntil((route) => route.isFirst);
    if (orderId != null) _openOrder(orderId);
  }

  void _openOrder(String id, [Order? order]) {
    _navigator.push(
      OrderScreen.route(id, initial: order, orders: _orders, workspace: widget.session.workspace!, live: _live),
    );
  }

  void _showTab(OrderTab tab) {
    _ordersKey.currentState?.showTab(tab);
    setState(() => _page = 1);
  }

  void _openSettings() => _navigator.push(
    MaterialPageRoute(
      builder: (_) => SettingsScreen(session: widget.session, alerts: widget.alerts),
    ),
  );

  @override
  Widget build(BuildContext context) {
    final title = widget.session.workspace?.name ?? 'PostBus';
    return PopScope(
      // Back from the orders returns to the dashboard before it leaves the app.
      canPop: _page == 0,
      onPopInvokedWithResult: (left, _) {
        if (!left) setState(() => _page = 0);
      },
      child: Scaffold(
        body: IndexedStack(
          index: _page,
          children: [
            DashboardScreen(
              title: title,
              workspaceId: widget.session.workspace!.id,
              dashboard: _dashboard,
              orders: _orders,
              changes: _live.changes,
              onOpen: (order) => _openOrder(order.id, order),
              onShowTab: _showTab,
              onSettings: _openSettings,
              banner: _banner,
            ),
            OrdersScreen(
              key: _ordersKey,
              title: 'Orders',
              orders: _orders,
              live: _live,
              onOpen: (order) => _openOrder(order.id, order),
              onSettings: _openSettings,
              banner: _banner,
            ),
          ],
        ),
        bottomNavigationBar: NavigationBar(
          selectedIndex: _page,
          onDestinationSelected: (page) => setState(() => _page = page),
          destinations: const [
            NavigationDestination(
              icon: Icon(Icons.space_dashboard_outlined),
              selectedIcon: Icon(Icons.space_dashboard),
              label: 'Dashboard',
            ),
            NavigationDestination(
              icon: Icon(Icons.inventory_2_outlined),
              selectedIcon: Icon(Icons.inventory_2),
              label: 'Orders',
            ),
          ],
        ),
      ),
    );
  }

  Widget get _banner => ValueListenableBuilder<bool>(
    valueListenable: _live.connected,
    builder: (context, live, _) => live
        ? const SizedBox.shrink()
        : Container(
            width: double.infinity,
            color: Theme.of(context).colorScheme.outlineVariant,
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 6),
            child: const Text('Connecting to live updates', style: TextStyle(fontSize: 13)),
          ),
  );
}
