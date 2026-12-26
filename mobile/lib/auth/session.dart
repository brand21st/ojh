import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

import '../core/api_client.dart';

/// Keeps the login in the Android Keystore / iOS Keychain instead of plain app storage.
class SecureSessionStorage extends LocalStorage {
  const SecureSessionStorage();
  static const _store = FlutterSecureStorage();
  static const _key = 'postbus_session';

  @override
  Future<void> initialize() async {}
  @override
  Future<String?> accessToken() async {
    try {
      return await _store.read(key: _key);
    } catch (_) {
      // Unreadable after a phone restore: signing in again is the only fix.
      await _store.delete(key: _key);
      return null;
    }
  }

  @override
  Future<bool> hasAccessToken() async => await accessToken() != null;
  @override
  Future<void> persistSession(String persistSessionString) => _store.write(key: _key, value: persistSessionString);
  @override
  Future<void> removePersistedSession() => _store.delete(key: _key);
}

class Workspace {
  const Workspace({required this.id, required this.name, required this.permissions});

  factory Workspace.fromMe(Map<String, dynamic> me) {
    final organization = me['organization'] as Map<String, dynamic>?;
    if (organization == null) throw ApiException('Your account has no workspace yet. Finish setup on postbus.in.', status: 403);
    return Workspace(
      id: organization['id'].toString(),
      name: organization['name']?.toString() ?? 'PostBus',
      permissions: (me['permissions'] as List? ?? const []).map((item) => '$item').toSet(),
    );
  }

  final String id, name;
  final Set<String> permissions;
  bool get canBook => permissions.contains('shipments.write');
  bool get canEdit => permissions.contains('orders.write');
}

enum SessionState { loading, signedOut, signedIn, error }

class AppSession extends ChangeNotifier {
  AppSession(String baseUrl) {
    api = ApiClient(baseUrl: baseUrl, readToken: _readToken);
    _subscription = _auth.onAuthStateChange.listen(
      (event) => _onAuth(event.event, event.session),
      onError: (_) {}, // A failed background refresh while offline; the next request tries again.
    );
  }

  late final ApiClient api;
  late final StreamSubscription<AuthState> _subscription;
  GoTrueClient get _auth => Supabase.instance.client.auth;

  /// Runs while the login still works, so the phone can stop its alerts.
  Future<void> Function()? beforeSignOut;

  SessionState state = SessionState.loading;
  Workspace? workspace;
  String? error;
  String? get email => _auth.currentUser?.email;
  String? _userId;
  static const _workspaceKey = 'workspace';

  Future<String?> _readToken({bool refresh = false}) async {
    final session = _auth.currentSession;
    if (session == null) return null;
    if (!refresh && !session.isExpired) return session.accessToken;
    try {
      return (await _auth.refreshSession()).session?.accessToken;
    } on AuthRetryableFetchException {
      throw ApiException('No internet connection.');
    } on AuthException catch (failure) {
      // Only a login the server ended is signed out; a busy server is not the seller's problem.
      if (!const {'400', '401', '403', '404'}.contains(failure.statusCode)) {
        throw ApiException('PostBus is not available right now. Try again.');
      }
      await _auth.signOut(scope: SignOutScope.local);
      return null;
    }
  }

  void _onAuth(AuthChangeEvent event, Session? session) {
    if (session == null) {
      _userId = null;
      workspace = null;
      _set(SessionState.signedOut);
    } else if (session.user.id != _userId) {
      _userId = session.user.id;
      unawaited(loadWorkspace());
    }
  }

  Future<void> loadWorkspace() async {
    final prefs = await SharedPreferences.getInstance();
    if (workspace == null) {
      final saved = prefs.getString(_workspaceKey);
      if (saved != null) {
        // Open at once with what was known last time, then check it.
        final json = jsonDecode(saved) as Map<String, dynamic>;
        if (json['user'] == _userId) workspace = Workspace.fromMe(json);
      }
      _set(workspace == null ? SessionState.loading : SessionState.signedIn);
    }
    try {
      final me = await api.get('/api/v1/me') as Map<String, dynamic>;
      workspace = Workspace.fromMe(me);
      await prefs.setString(
        _workspaceKey,
        jsonEncode({'user': _userId, 'organization': me['organization'], 'permissions': me['permissions']}),
      );
      _set(SessionState.signedIn);
    } on ApiException catch (failure) {
      if (_auth.currentSession == null) return;
      error = failure.message;
      if (workspace == null) _set(SessionState.error);
    }
  }

  Future<void> signInWithPassword(String email, String password) async {
    try {
      await _auth.signInWithPassword(email: email.trim(), password: password);
    } on AuthRetryableFetchException {
      throw ApiException('No internet connection.');
    } on AuthException catch (failure) {
      throw ApiException(
        failure.code == 'invalid_credentials' ? 'The email or password is not right.' : failure.message,
        status: 401,
      );
    }
  }

  Future<({String id, int resendAfter})> requestCode(String phone) async {
    final data = await api.post('/api/auth/otp/request', {'purpose': 'LOGIN', 'phone': phone}, signedIn: false)
        as Map<String, dynamic>;
    return (id: data['challengeId'].toString(), resendAfter: (data['resendAfterSeconds'] as num?)?.toInt() ?? 60);
  }

  Future<void> signInWithCode({required String challengeId, required String phone, required String code}) async {
    final data = await api.post(
      '/api/auth/otp/verify',
      {'challenge_id': challengeId, 'phone': phone, 'purpose': 'LOGIN', 'otp': code},
      signedIn: false,
    ) as Map<String, dynamic>;
    final session = data['session'];
    if (session is! Map) {
      throw ApiException('This number has no PostBus account yet. Create one on postbus.in first.', status: 404);
    }
    await _auth.setSession(session['refreshToken'].toString());
  }

  Future<void> signOut() async {
    try {
      await beforeSignOut?.call().timeout(const Duration(seconds: 6));
    } catch (_) {
      // Offline: still sign out here. The server drops the phone when its push token stops working.
    }
    await _auth.signOut(scope: SignOutScope.local);
    // Customer names and addresses must not stay for the next person.
    final prefs = await SharedPreferences.getInstance();
    for (final key in prefs.getKeys().where((key) => key == _workspaceKey || key.startsWith('orders:'))) {
      await prefs.remove(key);
    }
  }

  void _set(SessionState next) {
    state = next;
    notifyListeners();
  }

  @override
  void dispose() {
    _subscription.cancel();
    super.dispose();
  }
}
