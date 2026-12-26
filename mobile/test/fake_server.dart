import 'dart:convert';

import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:postbus_mobile/core/api_client.dart';
export 'package:postbus_mobile/core/api_client.dart' show Json;

/// Answers by "METHOD path" and keeps what was asked. An answer may be data, a [Refusal] or a function giving either.
class FakeServer {
  final answers = <String, Object?>{};
  final asked = <String>[];
  final sent = <String, List<Json>>{};

  late final api = ApiClient(
    baseUrl: 'https://example.test',
    readToken: ({bool refresh = false}) async => 't',
    client: MockClient((request) async {
      final name = '${request.method} ${request.url.path.replaceFirst('/api/v1/', '')}';
      asked.add(request.url.hasQuery ? '$name?${request.url.query}' : name);
      if (request.body.isNotEmpty) sent.putIfAbsent(name, () => []).add(jsonDecode(request.body) as Json);
      var answer = answers.containsKey(name) ? answers[name] : const Refusal(404, 'Not found.');
      if (answer is Function) answer = await (answer as dynamic)();
      if (answer is Refusal && answer.status == 0) throw http.ClientException('offline');
      return http.Response(
        jsonEncode(
          answer is Refusal ? {'success': false, 'message': answer.message} : {'success': true, 'data': answer},
        ),
        answer is Refusal ? answer.status : 200,
        headers: {'content-type': 'application/json; charset=utf-8'},
      );
    }),
  );
}

class Refusal {
  const Refusal(this.status, this.message);
  const Refusal.offline() : this(0, '');
  final int status;
  final String message;
}
