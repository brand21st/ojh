import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:postbus_mobile/core/api_client.dart';
import 'package:postbus_mobile/core/theme.dart';
import 'package:postbus_mobile/orders/box_picker.dart';
import 'package:postbus_mobile/orders/new_order/draft.dart';
import 'package:postbus_mobile/orders/new_order/new_order_api.dart';

typedef Json = Map<String, dynamic>;

Json preset(String id, String name, {String service = 'BUSINESS_PARCEL'}) => {
  'id': id,
  'name': name,
  'weightGrams': 750,
  'lengthCm': 22,
  'widthCm': 16,
  'heightCm': 8.5,
  'serviceCode': service,
};

void main() {
  late List<Json> presets;
  late List<String> calls;
  late bool offline;
  (int, Object?)? saveAnswer;
  ParcelBox? chosen;

  setUp(() {
    presets = [preset('b1', 'Saree box')];
    calls = [];
    offline = false;
    saveAnswer = null;
    chosen = null;
  });

  NewOrderApi api() => NewOrderApi(
    ApiClient(
      baseUrl: 'https://example.test',
      readToken: ({bool refresh = false}) async => 't',
      client: MockClient((request) async {
        final path = request.url.path.replaceFirst('/api/v1/', '');
        calls.add('${request.method} $path');
        (int, Object?) answer;
        if (offline) {
          answer = (500, 'Could not load pack sizes.');
        } else if (request.method == 'POST' && path == 'shipment-presets') {
          final body = jsonDecode(request.body) as Json;
          answer = saveAnswer ?? (200, {...body, 'id': 'b2'});
          if (answer.$1 == 200) presets.insert(0, answer.$2 as Json);
        } else if (request.method == 'DELETE') {
          presets.removeWhere((row) => path.endsWith('${row['id']}'));
          answer = (200, {});
        } else {
          answer = (200, presets);
        }
        return http.Response(
          jsonEncode(answer.$1 < 300 ? {'success': true, 'data': answer.$2} : {'success': false, 'message': answer.$2}),
          answer.$1,
          headers: {'content-type': 'application/json; charset=utf-8'},
        );
      }),
    ),
  );

  Future<void> open(
    WidgetTester tester, {
    ParcelBox? current,
    int suggested = 0,
    List<String> services = const ['SP_INLAND_PARCEL', 'BUSINESS_PARCEL'],
  }) async {
    tester.view.physicalSize = const Size(400, 1400);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(
      MaterialApp(
        theme: buildTheme(Brightness.light),
        home: Builder(
          builder: (context) => TextButton(
            onPressed: () async => chosen = await showBoxPicker(
              context,
              api: api(),
              current: current,
              suggestedWeight: suggested,
              services: services,
              serviceCode: 'SP_INLAND_PARCEL',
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
  String text(WidgetTester tester, String label) => tester.widget<TextFormField>(input(label)).controller!.text;
  Future<void> tap(WidgetTester tester, String label) async {
    await tester.tap(find.text(label));
    await tester.pumpAndSettle();
  }

  Future<void> size(WidgetTester tester, String weight, String length, String width, String height) async {
    await tester.enterText(input('Weight with packing'), weight);
    await tester.enterText(input('Length'), length);
    await tester.enterText(input('Width'), width);
    await tester.enterText(input('Height'), height);
    await tester.pumpAndSettle();
  }

  testWidgets('a saved size fills everything and is used', (tester) async {
    await open(tester);
    expect(find.text('22×16×8.5 cm · 750 g'), findsOneWidget);
    await tap(tester, 'Saree box');
    expect(text(tester, 'Height'), '8.5');
    await tap(tester, 'Use this box');
    expect(chosen!.sizeLabel, '22×16×8.5 cm');
    expect(chosen!.weightGrams, 750);
    expect(chosen!.presetId, 'b1');
    expect(chosen!.serviceCode, 'BUSINESS_PARCEL');
    expect(calls, contains('POST shipment-presets/b1/use'));
  });

  testWidgets('keeps the service when the workspace does not have the saved one', (tester) async {
    await open(tester, services: const ['SP_INLAND_PARCEL']);
    await tap(tester, 'Saree box');
    await tap(tester, 'Use this box');
    expect(chosen!.serviceCode, 'SP_INLAND_PARCEL');
  });

  testWidgets('a standard size keeps the weight; the suggestion fills it first', (tester) async {
    await open(tester, suggested: 600);
    expect(text(tester, 'Weight with packing'), '600');
    await tap(tester, 'Medium Box');
    await tap(tester, 'Use this box');
    expect(chosen!.weightGrams, 600);
    expect(chosen!.sizeLabel, '20×15×10 cm');
    expect(chosen!.presetId, isNull);
  });

  testWidgets('starts from the current box and forgets the saved size once changed', (tester) async {
    const current = ParcelBox(
      weightGrams: 900,
      lengthCm: 22,
      widthCm: 16,
      heightCm: 8.5,
      serviceCode: 'SP_INLAND_PARCEL',
      presetId: 'b1',
    );
    await open(tester, current: current, suggested: 600);
    expect(text(tester, 'Weight with packing'), '900');
    await tester.enterText(input('Length'), '23');
    await tap(tester, 'Use this box');
    expect(chosen!.presetId, isNull);
    expect(chosen!.lengthCm, 23);
  });

  testWidgets('refuses a size India Post does not take', (tester) async {
    await open(tester);
    await size(tester, '500', '20', '8', '5');
    await tap(tester, 'Use this box');
    expect(find.text('Width must be between 9 and 150 cm.'), findsOneWidget);
    expect(chosen, isNull);
  });

  testWidgets('saves the size under a name and selects it', (tester) async {
    await open(tester);
    await size(tester, '500', '20', '12', '5');
    await tap(tester, 'Save this size');
    await tester.enterText(find.widgetWithText(TextField, 'Name'), 'Mug box');
    await tap(tester, 'Save');
    expect(find.text('Mug box'), findsOneWidget);
    await tap(tester, 'Use this box');
    expect(chosen!.presetId, 'b2');
  });

  testWidgets('shows why a size was not saved', (tester) async {
    saveAnswer = (409, 'You already have a pack size with that name.');
    await open(tester);
    await size(tester, '500', '20', '12', '5');
    await tap(tester, 'Save this size');
    await tester.enterText(find.widgetWithText(TextField, 'Name'), 'Saree box');
    await tap(tester, 'Save');
    expect(find.text('You already have a pack size with that name.'), findsOneWidget);
  });

  testWidgets('with twelve saved sizes it asks to remove one first', (tester) async {
    presets = [for (var i = 0; i < 12; i++) preset('x$i', 'Size $i')];
    await open(tester);
    await tester.scrollUntilVisible(find.textContaining('You have 12'), 200, scrollable: find.byType(Scrollable).first);
    expect(find.text('You have 12 saved sizes. Remove one to save another.'), findsOneWidget);
    expect(find.text('Save this size'), findsNothing);
  });

  testWidgets('removes a saved size only after asking', (tester) async {
    await open(tester);
    await tester.tap(find.byTooltip('Remove Saree box'));
    await tester.pumpAndSettle();
    expect(find.text('Your whole team uses this list.'), findsOneWidget);
    await tap(tester, 'Keep');
    expect(find.text('Saree box'), findsOneWidget);
    await tester.tap(find.byTooltip('Remove Saree box'));
    await tester.pumpAndSettle();
    await tap(tester, 'Remove');
    expect(find.text('Saree box'), findsNothing);
    expect(calls, contains('DELETE shipment-presets/b1'));
  });

  testWidgets('works without the saved list and can load it again', (tester) async {
    offline = true;
    await open(tester, suggested: 300);
    expect(find.text('Could not load pack sizes.'), findsOneWidget);
    offline = false;
    await tap(tester, 'Try again');
    expect(find.text('Saree box'), findsOneWidget);
    await tap(tester, 'Small Box');
    await tap(tester, 'Use this box');
    expect(chosen!.sizeLabel, '15×10×5 cm');
  });

  testWidgets('fits a small phone with large text', (tester) async {
    await open(tester);
    tester.view.physicalSize = const Size(320, 568);
    tester.platformDispatcher.textScaleFactorTestValue = 1.6;
    addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
  });
}
