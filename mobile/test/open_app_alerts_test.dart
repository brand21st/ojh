import 'package:flutter_test/flutter_test.dart';
import 'package:postbus_mobile/alerts/open_app_alerts.dart';
import 'package:postbus_mobile/orders/models.dart';

Order order(String id) => Order.fromJson({'id': id, 'order_number': '#$id'});

void main() {
  late List<String> shown;
  late Set<String> unreadable;
  late OpenAppAlerts alerts;

  setUp(() {
    shown = [];
    unreadable = {};
    alerts = OpenAppAlerts(
      load: (id) async => unreadable.contains(id) ? throw Exception('offline') : order(id),
      showOrders: (orders) async => shown.add('live ${orders.map((order) => order.id).join(',')}'),
      showPush: (push) async => shown.add('push ${push.title}'),
      now: () => TestWidgetsFlutterBinding.instance.clock.now(),
    );
  });
  tearDown(() => alerts.close());

  PushAlert one(String id) => (title: 'New order #$id', body: '', orderId: id, count: 1);
  PushAlert group(int count) => (title: '$count new orders', body: '', orderId: null, count: count);

  testWidgets('shows a push for an order the open app was not told about', (tester) async {
    alerts.push(one('1'));
    await tester.pump(const Duration(seconds: 5));
    expect(shown, ['push New order #1']);
  });

  testWidgets('does not sound twice when live sync had the order, before or just after the push', (
    tester,
  ) async {
    alerts.live('1');
    await tester.pump(const Duration(seconds: 40));
    alerts.push(one('1'));
    alerts.push(one('2'));
    alerts.live('2');
    await tester.pump(const Duration(seconds: 5));
    expect(shown, ['live 1', 'live 2']);
  });

  testWidgets('shows a group unless every order in it was already alerted', (tester) async {
    alerts.live('1');
    alerts.live('2');
    await tester.pump(const Duration(seconds: 5));
    alerts.push(group(2));
    await tester.pump(const Duration(seconds: 5));
    expect(shown, ['live 1,2']);
    alerts.push(group(3));
    await tester.pump(const Duration(seconds: 5));
    expect(shown, ['live 1,2', 'push 3 new orders']);
  });

  testWidgets('an older alert does not hide a new group', (tester) async {
    alerts.live('1');
    alerts.live('2');
    await tester.pump(const Duration(minutes: 5));
    alerts.push(group(2));
    await tester.pump(const Duration(seconds: 5));
    expect(shown, ['live 1,2', 'push 2 new orders']);
  });

  testWidgets('the push still alerts when live sync could not read the order', (tester) async {
    unreadable = {'1'};
    alerts.live('1');
    await tester.pump(const Duration(seconds: 5));
    alerts.push(one('1'));
    await tester.pump(const Duration(seconds: 5));
    expect(shown, ['push New order #1']);
  });

  testWidgets('stays quiet after sign-out', (tester) async {
    alerts.live('1');
    alerts.push(one('2'));
    alerts.close();
    await tester.pump(const Duration(seconds: 5));
    expect(shown, isEmpty);
  });
}
