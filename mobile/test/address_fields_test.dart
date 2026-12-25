import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:postbus_mobile/core/api_client.dart';
import 'package:postbus_mobile/orders/address_fields.dart';
import 'package:postbus_mobile/orders/models.dart';
import 'package:postbus_mobile/orders/new_order/ai_address_card.dart';
import 'package:postbus_mobile/orders/new_order/new_order_api.dart';

typedef Place = ({String city, String state});

Future<void> show(WidgetTester tester, Widget child) => tester.pumpWidget(
  MaterialApp(
    home: Scaffold(
      body: SingleChildScrollView(child: Form(child: child)),
    ),
  ),
);

Finder input(String label) => find.widgetWithText(TextFormField, label);

void main() {
  group('address fields', () {
    test('fill changes only what was found', () {
      final address = AddressController(const Address(name: 'Old', line1: '12 MG Road'));
      address.fill(const Address(name: 'Anjali', pincode: '682001'));
      expect(address.value.name, 'Anjali');
      expect(address.value.line1, '12 MG Road');
      expect(address.value.pincode, '682001');
    });

    test('isEmpty until something is typed', () {
      final address = AddressController();
      expect(address.isEmpty, isTrue);
      address.fill(const Address(city: 'Kochi'));
      expect(address.isEmpty, isFalse);
    });

    testWidgets('a full PIN fills the city and state once', (tester) async {
      final asked = <String>[];
      final address = AddressController();
      await show(
        tester,
        AddressFields(
          controller: address,
          place: (pin) async {
            asked.add(pin);
            return (city: 'Ernakulam', state: 'Kerala');
          },
        ),
      );
      await tester.enterText(input('PIN code'), '68200');
      await tester.enterText(input('PIN code'), '682001');
      await tester.pump();
      expect(asked, ['682001']);
      expect(address.value.city, 'Ernakulam');
      expect(address.value.state, 'Kerala');
    });

    testWidgets('a late answer for an older PIN is ignored', (tester) async {
      final answers = {'682001': Completer<Place?>(), '560001': Completer<Place?>()};
      final address = AddressController();
      await show(tester, AddressFields(controller: address, place: (pin) => answers[pin]!.future));
      await tester.enterText(input('PIN code'), '682001');
      await tester.enterText(input('PIN code'), '560001');
      answers['560001']!.complete((city: 'Bengaluru', state: 'Karnataka'));
      await tester.pump();
      answers['682001']!.complete((city: 'Ernakulam', state: 'Kerala'));
      await tester.pump();
      expect(address.value.city, 'Bengaluru');
    });

    testWidgets('a failed lookup changes nothing', (tester) async {
      final address = AddressController(const Address(city: 'Kochi', state: 'Kerala'));
      await show(tester, AddressFields(controller: address, place: (_) async => throw ApiException('No internet.')));
      await tester.enterText(input('PIN code'), '682001');
      await tester.pump();
      expect(address.value.city, 'Kochi');
      expect(find.text('No internet.'), findsNothing);
      expect(tester.takeException(), isNull);
    });

    testWidgets('keeps the city AI found and looks up only what is missing', (tester) async {
      final address = AddressController();
      await show(tester, AddressFields(controller: address, place: (_) async => (city: 'Ernakulam', state: 'Kerala')));
      address.fill(const Address(city: 'Kochi', pincode: '682001'));
      await tester.pump();
      expect(address.value.city, 'Kochi');
      expect(address.value.state, 'Kerala');
    });

    testWidgets('a pasted number loses its country code', (tester) async {
      final address = AddressController();
      await show(tester, AddressFields(controller: address));
      await tester.enterText(input('Mobile number'), '+91 98765 43210');
      expect(address.value.phone, '9876543210');
      address.fill(const Address(phone: '09876501234'));
      expect(address.value.phone, '9876501234');
    });

    testWidgets('long lines are kept whole', (tester) async {
      final address = AddressController();
      await show(tester, AddressFields(controller: address));
      await tester.enterText(input('House, street'), 'x' * 120);
      expect(address.value.line1, 'x' * 120);
    });
  });

  group('AI card', () {
    late List<(String, String)> asked;
    late List<Address> found;
    setUp(() {
      asked = [];
      found = [];
    });

    Future<void> card(WidgetTester tester, Future<AiAddress> Function() answer) => show(
      tester,
      AiAddressCard(
        read: (text, key) {
          asked.add((text, key));
          return answer();
        },
        onFound: found.add,
      ),
    );
    final button = find.widgetWithText(FilledButton, 'Fill with AI');
    bool enabled(WidgetTester tester) => tester.widget<FilledButton>(find.byType(FilledButton)).onPressed != null;

    testWidgets('fills once and says how many credits are left', (tester) async {
      final answer = Completer<AiAddress>();
      await card(tester, () => answer.future);
      expect(enabled(tester), isFalse);
      await tester.enterText(find.byType(TextField), 'Anjali 682001');
      await tester.pump();
      await tester.tap(button);
      await tester.pump();
      expect(enabled(tester), isFalse);
      answer.complete(const AiAddress(Address(name: 'Anjali'), 41));
      await tester.pump();
      expect(asked.single.$1, 'Anjali 682001');
      expect(found.single.name, 'Anjali');
      expect(find.text('Filled. Check it before saving. 41 AI credits left.'), findsOneWidget);
      expect(find.text('Anjali 682001'), findsNothing);
    });

    testWidgets('says when there is no address in the text', (tester) async {
      await card(tester, () async => const AiAddress(Address(), 40));
      await tester.enterText(find.byType(TextField), 'hello');
      await tester.pump();
      await tester.tap(button);
      await tester.pump();
      expect(find.text('No address found in that text. Type it below.'), findsOneWidget);
      expect(found, isEmpty);
    });

    testWidgets('a refusal shows its reason and keeps the text', (tester) async {
      await card(tester, () async => throw ApiException("You're out of AI Credits.", status: 402));
      await tester.enterText(find.byType(TextField), 'Anjali');
      await tester.pump();
      await tester.tap(button);
      await tester.pump();
      expect(find.text("You're out of AI Credits."), findsOneWidget);
      expect(find.text('Anjali'), findsOneWidget);
      await tester.tap(button);
      await tester.pump();
      expect(asked[0].$2, isNot(asked[1].$2));
    });

    testWidgets('a retry after a lost answer is not charged twice', (tester) async {
      await card(tester, () async => throw ApiException('No internet connection.'));
      await tester.enterText(find.byType(TextField), 'Anjali');
      await tester.pump();
      await tester.tap(button);
      await tester.pump();
      await tester.tap(button);
      await tester.pump();
      expect(asked[0].$2, asked[1].$2);
      await tester.enterText(find.byType(TextField), 'Anjali Kochi');
      await tester.pump();
      await tester.tap(button);
      await tester.pump();
      expect(asked[2].$2, isNot(asked[0].$2));
    });

    testWidgets('pastes from the clipboard', (tester) async {
      tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
        SystemChannels.platform,
        (call) async => call.method == 'Clipboard.getData' ? {'text': 'Copied address'} : null,
      );
      await card(tester, () async => const AiAddress(Address(), 1));
      await tester.tap(find.text('Paste'));
      await tester.pump();
      expect(find.text('Copied address'), findsOneWidget);
      expect(enabled(tester), isTrue);
    });
  });
}
