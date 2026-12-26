import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:postbus_mobile/auth/login_screen.dart';
import 'package:postbus_mobile/auth/session.dart';
import 'package:postbus_mobile/core/api_client.dart';
import 'package:postbus_mobile/core/theme.dart';
import 'package:postbus_mobile/intro/intro_screen.dart';

class FakeSession extends ChangeNotifier implements AppSession {
  final calls = <String>[];
  ApiException? failure;

  @override
  Future<({String id, int resendAfter})> requestCode(String phone) async {
    calls.add('request $phone');
    if (failure != null) throw failure!;
    return (id: 'c1', resendAfter: 3);
  }

  @override
  Future<void> signInWithCode({required String challengeId, required String phone, required String code}) async =>
      calls.add('code $challengeId $phone $code');

  @override
  Future<void> signInWithPassword(String email, String password) async => calls.add('password $email');

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

Future<void> show(WidgetTester tester, Widget screen, {Brightness brightness = Brightness.light}) async {
  await tester.pumpWidget(MaterialApp(theme: buildTheme(brightness), home: screen));
  await tester.pumpAndSettle();
}

void smallPhone(WidgetTester tester) {
  tester.view.physicalSize = const Size(320 * 2, 568 * 2);
  tester.view.devicePixelRatio = 2;
  tester.platformDispatcher.textScaleFactorTestValue = 1.6;
  addTearDown(tester.view.reset);
  addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
}

void main() {
  testWidgets('the intro leads to the alert permission, then finishes', (tester) async {
    var asked = 0, done = 0;
    await show(tester, IntroScreen(onTurnOnAlerts: () async => asked++, onNotNow: () {}, onDone: () => done++));
    await tester.tap(find.text('Next'));
    await tester.pumpAndSettle();
    expect(find.text('Book it from where you are'), findsOneWidget);
    await tester.tap(find.text('Next'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Turn on alerts'));
    await tester.pumpAndSettle();
    expect((asked, done), (1, 1));
  });

  testWidgets('the intro can be skipped, and back returns one page', (tester) async {
    var done = 0;
    await show(tester, IntroScreen(onTurnOnAlerts: () async {}, onNotNow: () {}, onDone: () => done++));
    await tester.tap(find.text('Next'));
    await tester.pumpAndSettle();
    await tester.binding.handlePopRoute();
    await tester.pumpAndSettle();
    expect(find.text('An order comes in. Your phone tells you.'), findsOneWidget);
    await tester.tap(find.text('Skip to sign in'));
    expect(done, 1);
  });

  testWidgets('WhatsApp sign-in sends a code, waits before sending again, and signs in at the sixth digit',
      (tester) async {
    final session = FakeSession();
    await show(tester, LoginScreen(session: session));
    await tester.enterText(find.byKey(const ValueKey('phone')), '12345');
    await tester.tap(find.text('Send code on WhatsApp'));
    await tester.pumpAndSettle();
    expect(session.calls, isEmpty);
    expect(find.text('Enter your 10-digit WhatsApp number.'), findsOneWidget);

    await tester.enterText(find.byKey(const ValueKey('phone')), '9876543210');
    await tester.tap(find.text('Send code on WhatsApp'));
    await tester.pump();
    await tester.pump();
    expect(find.text('Send the code again in 3 s'), findsOneWidget);
    await tester.pump(const Duration(seconds: 1));
    await tester.pump(const Duration(seconds: 1));
    await tester.pump(const Duration(seconds: 1));
    expect(find.text('Send the code again'), findsOneWidget);

    await tester.enterText(find.byKey(const ValueKey('code')), '123456');
    await tester.pumpAndSettle();
    expect(session.calls, ['request 9876543210', 'code c1 9876543210 123456']);
  });

  testWidgets('shows why a code could not be sent', (tester) async {
    final session = FakeSession()..failure = ApiException('Too many codes. Try again in an hour.', status: 429);
    await show(tester, LoginScreen(session: session));
    await tester.enterText(find.byKey(const ValueKey('phone')), '9876543210');
    await tester.tap(find.text('Send code on WhatsApp'));
    await tester.pumpAndSettle();
    expect(find.text('Too many codes. Try again in an hour.'), findsOneWidget);
  });

  testWidgets('email sign-in', (tester) async {
    final session = FakeSession();
    await show(tester, LoginScreen(session: session));
    await tester.tap(find.text('Email'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const ValueKey('email')), 'a@b.co');
    await tester.enterText(find.byKey(const ValueKey('password')), 'x');
    await tester.testTextInput.receiveAction(TextInputAction.done);
    await tester.pumpAndSettle();
    expect(session.calls, ['password a@b.co']);
  });

  testWidgets('both screens fit a small phone with large text, in dark mode', (tester) async {
    smallPhone(tester);
    await show(tester, IntroScreen(onTurnOnAlerts: () async {}, onNotNow: () {}, onDone: () {}), brightness: Brightness.dark);
    for (var i = 0; i < 2; i++) {
      await tester.tap(find.text('Next'));
      await tester.pumpAndSettle();
    }
    expect(tester.takeException(), isNull);
    await show(tester, LoginScreen(session: FakeSession()), brightness: Brightness.dark);
    expect(tester.takeException(), isNull);
  });
}
