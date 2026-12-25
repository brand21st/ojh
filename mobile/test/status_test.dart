import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:postbus_mobile/core/api_client.dart';
import 'package:postbus_mobile/core/theme.dart';
import 'package:postbus_mobile/status/india_post_status.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  Map<String, dynamic>? answer;
  bool offline = false;
  final told = <String>[];
  const down = {'state': 'down', 'since': '2026-12-25T01:00:00.000Z'};
  const back = {'state': 'recovered', 'since': '2026-12-25T12:00:00.000Z', 'downSince': '2026-12-25T01:00:00.000Z'};

  Future<IndiaPostStatus> start(WidgetTester tester) async {
    final status = IndiaPostStatus(
      api: ApiClient(
        baseUrl: 'https://example.test',
        readToken: ({bool refresh = false}) async => 't',
        client: MockClient((_) async {
          if (offline) throw http.ClientException('offline');
          return http.Response(
            jsonEncode({
              'success': true,
              'data': {'indiaPost': answer},
            }),
            200,
          );
        }),
      ),
      prefs: await SharedPreferences.getInstance(),
      notify: (notice) async => told.add(notice.title),
    )..start();
    await tester.pumpWidget(
      MaterialApp(
        theme: buildTheme(Brightness.light),
        home: Scaffold(body: IndiaPostBanner(status)),
      ),
    );
    await tester.pump();
    return status;
  }

  setUp(() {
    SharedPreferences.setMockInitialValues({});
    answer = null;
    offline = false;
    told.clear();
  });

  testWidgets('shows an outage within a minute, keeps it offline, then says when it is back', (tester) async {
    final status = await start(tester);
    expect(find.textContaining('India Post is'), findsNothing);

    answer = down;
    await tester.pump(const Duration(minutes: 1));
    await tester.pump();
    expect(find.text('India Post is not responding'), findsOneWidget);
    expect(find.byTooltip('Dismiss'), findsNothing);

    offline = true;
    await tester.pump(const Duration(minutes: 1));
    await tester.pump();
    expect(find.text('India Post is not responding'), findsOneWidget);

    offline = false;
    answer = back;
    await tester.pump(const Duration(minutes: 1));
    await tester.pump();
    expect(find.text('India Post is working again'), findsOneWidget);
    await tester.tap(find.byTooltip('Dismiss'));
    await tester.pump(const Duration(minutes: 2));
    await tester.pump();
    expect(find.text('India Post is working again'), findsNothing);

    answer = {...down, 'since': '2026-12-26T01:00:00.000Z'};
    await tester.pump(const Duration(minutes: 1));
    await tester.pump();
    expect(find.text('India Post is not responding'), findsOneWidget);
    expect(told, isEmpty, reason: 'the banner is enough while the app is on screen');
    status.dispose();
  });

  testWidgets('sends one phone notification per change while the app is in the background', (tester) async {
    final status = await start(tester);
    status.didChangeAppLifecycleState(AppLifecycleState.paused);
    answer = down;
    await tester.pump(const Duration(minutes: 1));
    await tester.pump(const Duration(minutes: 1));
    answer = back;
    await tester.pump(const Duration(minutes: 1));
    await tester.pump();
    expect(told, ['India Post is not responding', 'India Post is working again']);
    status.dispose();
  });
}
