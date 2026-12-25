/// Set at build time: `flutter run --dart-define-from-file=config/staging.json`.
/// These are the same public values the website sends to every browser; no secrets belong here.
class AppConfig {
  static const apiBaseUrl = String.fromEnvironment('API_BASE_URL');
  static const supabaseUrl = String.fromEnvironment('SUPABASE_URL');
  static const supabaseAnonKey = String.fromEnvironment('SUPABASE_ANON_KEY');

  // From the Firebase console. Empty = no push; alerts then work only while the app is running.
  static const firebaseProjectId = String.fromEnvironment('FIREBASE_PROJECT_ID');
  static const firebaseSenderId = String.fromEnvironment('FIREBASE_SENDER_ID');
  static const firebaseApiKeyAndroid = String.fromEnvironment('FIREBASE_API_KEY_ANDROID');
  static const firebaseAppIdAndroid = String.fromEnvironment('FIREBASE_APP_ID_ANDROID');
  static const firebaseApiKeyIos = String.fromEnvironment('FIREBASE_API_KEY_IOS');
  static const firebaseAppIdIos = String.fromEnvironment('FIREBASE_APP_ID_IOS');

  static bool get pushConfigured => firebaseProjectId != '';

  static bool get isComplete => apiBaseUrl != '' && supabaseUrl != '' && supabaseAnonKey != '';
}
