import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:postbus_mobile/core/api_client.dart';

http.Response envelope(Object? data, {int status = 200, String message = 'OK', List<Object> errors = const []}) =>
    http.Response(
      jsonEncode({'success': status < 300, 'message': message, 'data': data, 'errors': errors}),
      status,
      headers: {'content-type': 'application/json; charset=utf-8'},
    );

ApiClient client(MockClientHandler handler, {List<bool>? tokenReads}) => ApiClient(
      baseUrl: 'https://example.test',
      client: MockClient(handler),
      readToken: ({bool refresh = false}) async {
        tokenReads?.add(refresh);
        return refresh ? 'new' : 'old';
      },
    );

void main() {
  test('sends the app header and login, and returns the data', () async {
    final api = client((request) async {
      expect(request.headers['x-postbus-app'], '1');
      expect(request.headers['authorization'], 'Bearer old');
      return envelope({'id': 1});
    });
    expect(await api.get('/x'), {'id': 1});
  });

  test('renews an expired login once', () async {
    final reads = <bool>[];
    final api = client(
      (request) async => request.headers['authorization'] == 'Bearer new' ? envelope('ok') : envelope(null, status: 401),
      tokenReads: reads,
    );
    expect(await api.post('/x', {}), 'ok');
    expect(reads, [false, true]);
  });

  test('stops after a second refusal', () async {
    var calls = 0;
    final api = client((_) async {
      calls++;
      return envelope(null, status: 401, message: 'Please sign in to continue.');
    });
    await expectLater(api.get('/x'), throwsA(isA<ApiException>().having((e) => e.status, 'status', 401)));
    expect(calls, 2);
  });

  test('never repeats a booking whose answer was lost', () async {
    var calls = 0;
    final api = client((_) async {
      calls++;
      throw http.ClientException('connection closed');
    });
    await expectLater(
      api.post('/api/v1/shipments', {}),
      throwsA(isA<ApiException>().having((e) => e.outcomeUnknown, 'outcomeUnknown', true)),
    );
    expect(calls, 1);
  });

  test('shows the field that is wrong', () async {
    final api = client((_) async => envelope(null, status: 422, message: 'Please check the highlighted fields.', errors: [
          {
            'code': 'VALIDATION_ERROR',
            'details': {
              'fieldErrors': {
                'pincode': ['Enter a 6-digit PIN code.']
              }
            }
          }
        ]));
    await expectLater(api.patch('/x', {}), throwsA(predicate((e) => '$e' == 'Enter a 6-digit PIN code.')));
  });

  test('copes with a proxy error page', () async {
    final api = client((_) async => http.Response('<html>Bad gateway</html>', 502));
    await expectLater(api.get('/x'), throwsA(isA<ApiException>().having((e) => e.outcomeUnknown, 'unknown', true)));
  });
}
