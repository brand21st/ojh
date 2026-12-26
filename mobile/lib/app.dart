import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'alerts/alert_service.dart';
import 'alerts/settings_screen.dart';
import 'auth/login_screen.dart';
import 'auth/session.dart';
import 'core/api_client.dart';
import 'core/theme.dart';
import 'dashboard/dashboard_api.dart';
import 'dashboard/dashboard_screen.dart';
import 'documents/documents_api.dart';
import 'documents/documents_screen.dart';
import 'documents/pdf_screen.dart';
import 'intro/intro_screen.dart';
import 'inventory/inventory_api.dart';
import 'inventory/inventory_screen.dart';
import 'money/billing_screen.dart';
import 'money/money_api.dart';
import 'money/payments.dart';
import 'money/wallet_screen.dart';
import 'more/more_screen.dart';
import 'orders/live_sync.dart';
import 'orders/models.dart';
import 'orders/new_order/new_order_api.dart';
import 'orders/new_order/new_order_screen.dart';
import 'orders/order_screen.dart';
import 'orders/orders_api.dart';
import 'orders/orders_screen.dart';
import 'packing/packing_api.dart';
import 'packing/packing_screen.dart';
import 'status/india_post_status.dart';
import 'tracking/tracking_api.dart';
import 'tracking/tracking_screen.dart';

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
    // The phone's own bars show the app behind them, on screens with no top bar too.
    builder: (context, child) {
      return AnnotatedRegion<SystemUiOverlayStyle>(value: systemBars(Theme.of(context).brightness), child: child!);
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
        SessionState.signedIn => HomeShell(
          key: ValueKey(session.workspace!.id),
          session: session,
          alerts: alerts,
          prefs: widget.prefs,
        ),
      },
    ),
  );
}

/// Everything that lives while one workspace is open: live sync, alerts, the dashboard and the orders.
class HomeShell extends StatefulWidget {
  const HomeShell({super.key, required this.session, required this.alerts, required this.prefs});
  final SharedPreferences prefs;
  final AppSession session;
  final AlertService alerts;

  @override
  State<HomeShell> createState() => _HomeShellState();
}

class _HomeShellState extends State<HomeShell> {
  late final _orders = OrdersApi(widget.session.api);
  late final _newOrder = NewOrderApi(widget.session.api);
  late final _live = LiveSync(workspaceId: widget.session.workspace!.id, orders: _orders, alerts: widget.alerts);
  late final NavigatorState _navigator = Navigator.of(context);
  late final _dashboard = DashboardApi(widget.session.api);
  final _ordersKey = GlobalKey<OrdersScreenState>();
  late final _documents = DocumentsApi(widget.session.api);
  late final _indiaPost = IndiaPostStatus(
    api: widget.session.api,
    prefs: widget.prefs,
    notify: (notice) => widget.alerts.showIndiaPost(notice.title, notice.body),
  );
  late final _money = MoneyApi(widget.session.api);
  late final _payments = Payments(widget.session.api, const RazorpayCheckout());
  int _page = 0;

  // The documents load on the first visit, not at every start.
  bool _documentsOpened = false;
  StreamSubscription<String?>? _opened;

  @override
  void initState() {
    super.initState();
    _live.start();
    _indiaPost.start();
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
    _indiaPost.dispose();
    final navigator = _navigator;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (navigator.mounted) navigator.popUntil((route) => route.isFirst);
    });
    super.dispose();
  }

  void _openAlert(String? orderId) {
    if (!mounted) return;
    // A half-filled new order stays open underneath.
    _navigator.popUntil((route) => route.isFirst || route.settings.name == NewOrderScreen.routeName);
    if (orderId != null) _openOrder(orderId);
  }

  Future<void> _openOrder(String id, [Order? order]) => _navigator.push(_orderRoute(id, order: order));

  Route<void> _orderRoute(String id, {Order? order, String? problem}) => OrderScreen.route(
    id,
    initial: order,
    problem: problem,
    orders: _orders,
    newOrder: _newOrder,
    workspace: widget.session.workspace!,
    live: _live,
    banner: IndiaPostBanner(_indiaPost),
    onOpenLabel: widget.session.workspace!.permissions.contains('labels.read') ? _openLabel : null,
  );

  void _openNewOrder() {
    late final MaterialPageRoute<void> form;
    form = MaterialPageRoute(
      settings: const RouteSettings(name: NewOrderScreen.routeName),
      builder: (_) => NewOrderScreen(
        api: _newOrder,
        workspace: widget.session.workspace!,
        banner: IndiaPostBanner(_indiaPost),
        money: _money,
        payments: _payments,
        // An alert may have opened another order on top meanwhile; leave that one open.
        onCreated: (id, problem) => form.isCurrent
            ? _navigator.pushReplacement(_orderRoute(id, problem: problem))
            : _navigator.removeRoute(form),
      ),
    );
    _navigator.push(form);
  }

  void _openLabel(Order order) => _navigator.push(
    PdfScreen.route(
      title: 'Label ${order.number}',
      fileName: 'label-${order.shipment?.trackingNumber ?? order.number}',
      load: () async {
        final tracking = order.shipment?.trackingNumber;
        final found = await _documents.labels(1, search: tracking ?? order.number);
        final id = found.items.where((label) => label.tracking == tracking).firstOrNull?.labelId;
        if (id == null) {
          throw ApiException('No label for this order in PostBus yet. Orders shipped outside PostBus have none.');
        }
        return _documents.labelFile(id);
      },
    ),
  );

  void _showPage(int page) {
    // A search left open on another tab must not keep its keyboard here.
    FocusManager.instance.primaryFocus?.unfocus();
    setState(() {
      _page = page;
      if (page == 2) _documentsOpened = true;
    });
  }

  void _showTab(OrderTab tab) {
    _ordersKey.currentState?.showTab(tab);
    setState(() => _page = 1);
  }

  void _open(MorePage page) {
    final permissions = widget.session.workspace!.permissions;
    if (page == MorePage.settings) return _openSettings();
    _navigator.push(
      MaterialPageRoute<void>(
        builder: (_) => switch (page) {
          MorePage.wallet => WalletScreen(money: _money, payments: _payments),
          MorePage.billing => BillingScreen(money: _money, payments: _payments, permissions: permissions),
          MorePage.tracking => TrackingScreen(
            tracking: TrackingApi(widget.session.api),
            changes: _live.changes,
            canRefresh: permissions.contains('shipments.write'),
            onOpenOrder: permissions.contains('orders.read') ? _openOrder : null,
            banner: IndiaPostBanner(_indiaPost),
          ),
          MorePage.packing => PackingScreen(packing: PackingApi(widget.session.api)),
          _ => InventoryScreen(
            inventory: InventoryApi(widget.session.api),
            canChange: permissions.contains('products.write'),
          ),
        },
      ),
    );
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
        if (left || (_page == 1 && (_ordersKey.currentState?.stopPicking() ?? false))) return;
        setState(() => _page = 0);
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
              onNew: widget.session.workspace!.canEdit ? _openNewOrder : null,
              canBook: widget.session.workspace!.canBook,
              banner: _banner,
            ),
            if (_documentsOpened)
              DocumentsScreen(
                documents: _documents,
                permissions: widget.session.workspace!.permissions,
                changes: _live.changes,
                onSettings: _openSettings,
                banner: _banner,
              )
            else
              const SizedBox.shrink(),
            MoreScreen(permissions: widget.session.workspace!.permissions, onOpen: _open, banner: _banner),
          ],
        ),
        bottomNavigationBar: DecoratedBox(
          decoration: BoxDecoration(
            border: Border(top: BorderSide(color: Theme.of(context).colorScheme.outlineVariant)),
          ),
          position: DecorationPosition.foreground,
          child: NavigationBar(
            selectedIndex: _page,
            onDestinationSelected: _showPage,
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
              NavigationDestination(
                icon: Icon(Icons.description_outlined),
                selectedIcon: Icon(Icons.description),
                label: 'Documents',
              ),
              NavigationDestination(icon: Icon(Icons.menu), label: 'More'),
            ],
          ),
        ),
      ),
    );
  }

  Widget get _banner => Column(
    mainAxisSize: MainAxisSize.min,
    children: [
      IndiaPostBanner(_indiaPost),
      ValueListenableBuilder<bool>(
        valueListenable: _live.connected,
        builder: (context, live, _) => live
            ? const SizedBox.shrink()
            : Container(
                width: double.infinity,
                color: Tone.quiet.back(Theme.of(context).brightness),
                padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
                child: Text(
                  'Connecting to live updates',
                  style: TextStyle(fontSize: 13, color: Tone.quiet.ink(Theme.of(context).brightness)),
                ),
              ),
      ),
    ],
  );
}
