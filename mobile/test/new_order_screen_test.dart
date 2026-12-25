import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:postbus_mobile/auth/session.dart';
import 'package:postbus_mobile/core/api_client.dart';
import 'package:postbus_mobile/core/theme.dart';
import 'package:postbus_mobile/orders/new_order/new_order_api.dart';
import 'package:postbus_mobile/orders/new_order/new_order_screen.dart';

typedef Json = Map<String, dynamic>;

void main() {
  late List<Json> created;
  late List<(String, Json)> after;
  late String? problem;
  late List<String> opened;
  late Json orderDefaults, indiaPost;
  late FutureOr<(int, Object?)> Function() onCreate;

  setUp(() {
    created = [];
    after = [];
    problem = null;
    opened = [];
    orderDefaults = {};
    indiaPost = {};
    onCreate = () => (200, {'id': 'new1'});
  });

  NewOrderApi api() => NewOrderApi(
    ApiClient(
      baseUrl: 'https://example.test',
      readToken: ({bool refresh = false}) async => 't',
      client: MockClient((request) async {
        final path = request.url.path.replaceFirst('/api/v1/', '');
        final (status, data) = switch ('${request.method} $path') {
          'POST orders' => await Future(() {
            created.add(jsonDecode(request.body) as Json);
            return onCreate();
          }),
          'POST shipments' || 'PATCH orders/new1/dimensions' || 'PATCH orders/new1/service' => await Future(() {
            after.add((path, jsonDecode(request.body) as Json));
            return (200, const <String, Object>{});
          }),
          'GET orders' => (200, {'items': []}),
          'GET order-defaults' => (200, orderDefaults),
          'GET integrations/india-post' => (200, indiaPost),
          'GET auth/pincode' => (
            200,
            {
              'offices': [
                {'city': 'Kochi', 'state': 'Kerala'},
              ],
            },
          ),
          'GET shipment-presets' => (200, []),
          'GET products' => (
            200,
            {
              'items': [
                {'id': 'p1', 'name': 'Shirt', 'price': 500, 'weightGrams': 300, 'onHand': 4, 'reserved': 0},
              ],
            },
          ),
          _ => (404, 'Not found.'),
        };
        return http.Response(
          jsonEncode(status < 300 ? {'success': true, 'data': data} : {'success': false, 'message': data}),
          status,
          headers: {'content-type': 'application/json; charset=utf-8'},
        );
      }),
    ),
    settle: Duration.zero,
  );

  const everything = {'orders.write', 'shipments.write', 'products.read'};

  Future<void> open(WidgetTester tester, {Set<String> permissions = everything}) async {
    await tester.pumpWidget(
      MaterialApp(
        theme: buildTheme(Brightness.light),
        home: Builder(
          builder: (context) => TextButton(
            onPressed: () => Navigator.push(
              context,
              MaterialPageRoute<void>(
                builder: (context) => NewOrderScreen(
                  api: api(),
                  workspace: Workspace(id: 'w', name: 'Shop', permissions: permissions),
                  onCreated: (id, why) {
                    problem = why;
                    opened.add(id);
                    Navigator.pushReplacement(context, MaterialPageRoute<void>(builder: (_) => Text('order $id')));
                  },
                ),
              ),
            ),
            child: const Text('open'),
          ),
        ),
      ),
    );
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
  }

  Finder input(String label) => find.widgetWithText(TextFormField, label);

  Future<void> tapOn(WidgetTester tester, Finder finder) async {
    await tester.ensureVisible(finder);
    await tester.pumpAndSettle();
    await tester.tap(finder);
    await tester.pumpAndSettle();
  }

  Future<void> addShirt(WidgetTester tester) async {
    await tapOn(tester, find.text('Add item'));
    await tester.tap(find.text('Shirt').last);
    await tester.pumpAndSettle();
  }

  Future<void> fillAddress(WidgetTester tester) async {
    await tester.enterText(input('Name'), 'Anjali');
    await tester.enterText(input('Mobile number'), '9876543210');
    await tester.enterText(input('House, street'), '12 MG Road');
    await tester.enterText(input('PIN code'), '682001');
    await tester.pumpAndSettle();
  }

  Future<void> fill(WidgetTester tester) async {
    await fillAddress(tester);
    await addShirt(tester);
  }

  testWidgets('saves an order to book later', (tester) async {
    await open(tester);
    await fill(tester);
    expect(find.text('Not set. PostBus uses your default box.'), findsOneWidget);
    await tapOn(tester, find.byTooltip('One more'));
    await tester.tap(find.text('Save, book later'));
    await tester.pumpAndSettle();
    expect(created, hasLength(1));
    expect(created.single['shipment'], {'serviceCode': 'SP_INLAND_PARCEL', 'action': 'processing'});
    expect(created.single['lineItems'], [
      {'productId': 'p1', 'quantity': 2},
    ]);
    expect((created.single['shippingAddress'] as Json)['city'], 'Kochi');
    expect(opened, ['new1']);
  });

  testWidgets('picking the same product again adds one more', (tester) async {
    await open(tester);
    await addShirt(tester);
    await addShirt(tester);
    expect(find.byTooltip('One more'), findsOneWidget);
    expect(find.text('2'), findsOneWidget);
    await tapOn(tester, find.byTooltip('Remove Shirt'));
    expect(find.byTooltip('One more'), findsNothing);
  });

  testWidgets('books only after the seller agrees', (tester) async {
    await open(tester);
    await fill(tester);
    await tapOn(tester, find.text('Cash on delivery'));
    await tester.tap(find.text('Create and book'));
    await tester.pumpAndSettle();
    expect(find.text('Anjali, Kochi 682001'), findsOneWidget);
    expect(find.text('300 g · Collect ₹500'), findsOneWidget);
    expect(find.text('India Post charges apply.'), findsOneWidget);
    await tester.tap(find.text('Not yet'));
    await tester.pumpAndSettle();
    expect(created, isEmpty);
    await tester.tap(find.text('Create and book'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Book now'));
    await tester.pumpAndSettle();
    expect(created.single['createShipment'], false);
    expect(after.single.$1, 'shipments');
    expect(problem, isNull);
    expect(created.single['paymentStatus'], 'COD');
    expect(opened, ['new1']);
  });

  testWidgets('an empty form says what is missing and sends nothing', (tester) async {
    await open(tester);
    await tester.tap(find.text('Save, book later'));
    await tester.pumpAndSettle();
    expect(find.text('Enter the name.'), findsOneWidget);
    await fillAddress(tester);
    await tester.tap(find.text('Save, book later'));
    await tester.pumpAndSettle();
    expect(find.text('Add at least one item.'), findsOneWidget);
    expect(created, isEmpty);
  });

  testWidgets('two fast taps send one order', (tester) async {
    final answer = Completer<(int, Object?)>();
    onCreate = () => answer.future;
    await open(tester);
    await fill(tester);
    await tester.tap(find.text('Save, book later'));
    await tester.tap(find.text('Save, book later'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 100));
    answer.complete((200, {'id': 'new1'}));
    await tester.pumpAndSettle();
    expect(created, hasLength(1));
  });

  testWidgets('a refusal shows the reason and keeps the form', (tester) async {
    onCreate = () => (422, 'Shirt does not support COD orders.');
    await open(tester);
    await fill(tester);
    await tester.tap(find.text('Save, book later'));
    await tester.pumpAndSettle();
    expect(find.text('Shirt does not support COD orders.'), findsOneWidget);
    expect(find.text('12 MG Road'), findsOneWidget);
    expect(find.text('Shirt'), findsOneWidget);
    expect(opened, isEmpty);
  });

  testWidgets('a lost answer keeps the form and says it will not be created twice', (tester) async {
    onCreate = () => (502, 'Bad gateway');
    await open(tester);
    await fill(tester);
    await tester.tap(find.text('Save, book later'));
    await tester.pumpAndSettle();
    expect(
      find.text(
        'No answer from PostBus. The order may have been saved. '
        'Check Orders, or press again: it will not be created twice.',
      ),
      findsOneWidget,
    );
    // Changing it now could show one thing here while another is already saved.
    await tester.tap(find.byTooltip('One more'), warnIfMissed: false);
    await tester.pumpAndSettle();
    expect(find.text('1'), findsOneWidget);
    onCreate = () => (200, {'id': 'new1'});
    await tester.tap(find.text('Save, book later'));
    await tester.pumpAndSettle();
    expect(opened, ['new1']);
  });

  testWidgets('back asks before losing a filled form', (tester) async {
    await open(tester);
    await tester.enterText(input('Name'), 'Anjali');
    await tester.pumpAndSettle();
    await tester.pageBack();
    await tester.pumpAndSettle();
    expect(find.text('Leave without saving?'), findsOneWidget);
    await tester.tap(find.text('Stay'));
    await tester.pumpAndSettle();
    expect(find.text('Anjali'), findsOneWidget);
    await tester.pageBack();
    await tester.pumpAndSettle();
    await tester.tap(find.text('Leave'));
    await tester.pumpAndSettle();
    expect(find.text('open'), findsOneWidget);
  });

  testWidgets('back leaves an empty form at once', (tester) async {
    await open(tester);
    await tester.pageBack();
    await tester.pumpAndSettle();
    expect(find.text('open'), findsOneWidget);
  });

  testWidgets('without booking rights the order can only be saved', (tester) async {
    await open(tester, permissions: {'orders.write'});
    expect(find.text('Create and book'), findsNothing);
    expect(find.text('Save, book later'), findsOneWidget);
    await tapOn(tester, find.text('Add item'));
    expect(find.text('Search products'), findsNothing);
  });

  testWidgets('starts with the saved payment, charge and service', (tester) async {
    orderDefaults = {'paymentStatus': 'COD', 'extraCodCharge': 50};
    indiaPost = {'defaultServiceCode': 'BUSINESS_PARCEL'};
    await open(tester);
    expect(tester.widget<TextFormField>(input('Extra COD charge')).controller!.text, '50');
    await fill(tester);
    await tester.tap(find.text('Save, book later'));
    await tester.pumpAndSettle();
    expect(created.single['paymentStatus'], 'COD');
    expect(created.single['extraCodCharge'], 50);
    expect((created.single['shipment'] as Json)['serviceCode'], 'BUSINESS_PARCEL');
  });

  testWidgets('the chosen box goes with the order', (tester) async {
    await open(tester);
    await fill(tester);
    await tapOn(tester, find.text('Choose box'));
    await tapOn(tester, find.text('Medium Box'));
    expect(tester.widget<TextFormField>(input('Weight with packing')).controller!.text, '300');
    await tapOn(tester, find.text('Use this box'));
    expect(find.text('300 g · 20×15×10 cm'), findsOneWidget);
    await tester.tap(find.text('Save, book later'));
    await tester.pumpAndSettle();
    expect(after.single.$1, 'orders/new1/dimensions');
    expect(after.single.$2, {'lengthCm': 20, 'widthCm': 15, 'heightCm': 10, 'boxWeightGrams': 300});
  });

  testWidgets('a box weight taken from the items follows them', (tester) async {
    await open(tester);
    await addShirt(tester);
    await tapOn(tester, find.text('Choose box'));
    await tapOn(tester, find.text('Medium Box'));
    await tapOn(tester, find.text('Use this box'));
    await tapOn(tester, find.byTooltip('One more'));
    expect(find.text('600 g · 20×15×10 cm'), findsOneWidget);
    await tapOn(tester, find.text('Change box'));
    await tester.enterText(input('Weight with packing'), '750');
    await tapOn(tester, find.text('Use this box'));
    await tapOn(tester, find.byTooltip('One less'));
    expect(find.text('750 g · 20×15×10 cm'), findsOneWidget);
  });

  testWidgets('a chosen service stays with the order', (tester) async {
    await open(tester);
    await fill(tester);
    await tapOn(tester, find.text('Business Parcel'));
    await tester.tap(find.text('Save, book later'));
    await tester.pumpAndSettle();
    expect(after.single.$1, 'orders/new1/service');
    expect(after.single.$2, {'service': 'BUSINESS_PARCEL'});
  });

  testWidgets('the keyboard stays away after a picker closes', (tester) async {
    await open(tester);
    await tester.enterText(input('Name'), 'Anjali');
    await tester.pumpAndSettle();
    expect(tester.testTextInput.isVisible, isTrue);
    await addShirt(tester);
    expect(tester.testTextInput.isVisible, isFalse);
    await tester.showKeyboard(input('Name'));
    await tester.pumpAndSettle();
    await tapOn(tester, find.text('Choose box'));
    await tapOn(tester, find.text('Medium Box'));
    await tapOn(tester, find.text('Use this box'));
    expect(tester.testTextInput.isVisible, isFalse);
  });

  testWidgets('a part paid order needs the amount', (tester) async {
    await open(tester);
    await fill(tester);
    await tapOn(tester, find.text('Part paid'));
    await tester.tap(find.text('Save, book later'));
    await tester.pumpAndSettle();
    expect(find.text('Enter how much the customer already paid.'), findsOneWidget);
    await tester.enterText(input('Amount already paid'), '200');
    await tester.pumpAndSettle();
    expect(find.text('₹300'), findsOneWidget);
    await tester.tap(find.text('Save, book later'));
    await tester.pumpAndSettle();
    expect(created.single['amountPaid'], 200);
  });

  testWidgets('fits a small phone with large text', (tester) async {
    tester.view.physicalSize = const Size(320 * 2, 568 * 2);
    tester.view.devicePixelRatio = 2;
    tester.platformDispatcher.textScaleFactorTestValue = 1.6;
    addTearDown(tester.view.reset);
    addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
    await open(tester);
    await addShirt(tester);
    expect(tester.takeException(), isNull);
  });
}
