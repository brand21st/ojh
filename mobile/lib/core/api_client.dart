import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:http/http.dart' as http;

class ApiException implements Exception {
  ApiException(this.message, {this.status = 0, this.code, this.details});

  final String message;
  final int status;
  final String? code;
  final Map<String, dynamic>? details;

  bool get isOffline => status == 0;

  /// The server may have finished the work even though no answer reached the phone.
  bool get outcomeUnknown => status == 0 || status == 502 || status == 504;

  @override
  String toString() => message;
}

/// Gives the current access token; with [refresh] it must get a new one first.
typedef TokenReader = Future<String?> Function({bool refresh});

class ApiClient {
  ApiClient({required this.baseUrl, required this.readToken, http.Client? client}) : _http = client ?? http.Client();

  final String baseUrl;
  final TokenReader readToken;
  final http.Client _http;

  Future<dynamic> get(String path, [Map<String, String>? query]) => _send('GET', path, query: query);
  Future<dynamic> post(String path, Object body, {bool signedIn = true}) =>
      _send('POST', path, body: body, signedIn: signedIn);
  Future<dynamic> patch(String path, Object body) => _send('PATCH', path, body: body);
  Future<dynamic> put(String path, Object body) => _send('PUT', path, body: body);
  Future<dynamic> delete(String path) => _send('DELETE', path);

  Future<dynamic> _send(
    String method,
    String path, {
    Map<String, String>? query,
    Object? body,
    bool signedIn = true,
    bool retried = false,
  }) async {
    final request = http.Request(method, Uri.parse('$baseUrl$path').replace(queryParameters: query));
    request.headers['x-postbus-app'] = '1';
    request.headers['Accept'] = 'application/json';
    if (signedIn) {
      final token = await readToken(refresh: retried);
      if (token == null) throw ApiException('Please sign in again.', status: 401);
      request.headers['Authorization'] = 'Bearer $token';
    }
    if (body != null) {
      request.headers['Content-Type'] = 'application/json';
      request.body = jsonEncode(body);
    }

    http.Response response;
    try {
      // Booking answers after India Post does, which can be slow.
      final limit = method == 'GET' ? const Duration(seconds: 25) : const Duration(seconds: 90);
      response = await _http.send(request).then(http.Response.fromStream).timeout(limit);
    } on TimeoutException {
      throw ApiException('PostBus is taking too long to answer.');
    } on SocketException {
      throw ApiException('No internet connection.');
    } on http.ClientException {
      throw ApiException('No internet connection.');
    }

    // 401 means the server did nothing, so one more try is safe for every method.
    if (response.statusCode == 401 && signedIn && !retried) {
      return _send(method, path, query: query, body: body, retried: true);
    }
    return _unwrap(response);
  }

  dynamic _unwrap(http.Response response) {
    Map<String, dynamic>? envelope;
    try {
      final decoded = jsonDecode(utf8.decode(response.bodyBytes));
      if (decoded is Map<String, dynamic>) envelope = decoded;
    } on FormatException {
      envelope = null;
    }
    if (response.statusCode < 300 && envelope != null && envelope['success'] == true) return envelope['data'];

    final errors = envelope?['errors'];
    final first = errors is List && errors.isNotEmpty && errors.first is Map ? errors.first as Map : const {};
    final details = first['details'];
    throw ApiException(
      _fieldMessage(details) ?? envelope?['message'] as String? ?? 'PostBus is not available right now. Try again.',
      status: response.statusCode,
      code: first['code'] as String?,
      details: details is Map<String, dynamic> ? details : null,
    );
  }

  /// Field checks answer "Please check the highlighted fields."; show what is actually wrong.
  static String? _fieldMessage(Object? details) {
    if (details is! Map || details['fieldErrors'] is! Map) return null;
    for (final value in (details['fieldErrors'] as Map).values) {
      if (value is List && value.isNotEmpty) return value.first.toString();
    }
    return null;
  }
}
