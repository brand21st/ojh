import 'dart:async';
import 'dart:io';

import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';
import 'package:package_info_plus/package_info_plus.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:uuid/uuid.dart';

import '../core/api_client.dart';
import '../core/config.dart';
import '../core/theme.dart';
import '../orders/models.dart';
import 'alert_settings.dart';
import 'open_app_alerts.dart';

/// Shows new order alerts and registers this phone for push.
///
/// While the app is on screen the alert comes from live sync. Once it is not, push takes over when
/// Firebase is set up; without Firebase, live sync keeps alerting only until the phone pauses the app.
class AlertService {
  AlertService(this._prefs, this.settings);

  final SharedPreferences _prefs;
  final AlertSettings settings;
  final _plugin = FlutterLocalNotificationsPlugin();
  final _opened = StreamController<String?>.broadcast();
  final _pushed = StreamController<PushAlert>.broadcast();
  StreamSubscription<String>? _tokenChanges;
  int _nextId = 1;
  bool _pushStarted = false;

  bool get pushStarted => _pushStarted;

  /// Tapped alerts: an order id, or null for a group.
  Stream<String?> get opened => _opened.stream;

  /// Pushes that arrive while the app is open. The phone does not show those by itself.
  Stream<PushAlert> get pushed => _pushed.stream;

  /// Set when a tap started the app. Read once.
  ({String? orderId})? launchAlert;

  Future<void> init() async {
    await _plugin.initialize(
      settings: const InitializationSettings(
        android: AndroidInitializationSettings('ic_stat_order'),
        iOS: DarwinInitializationSettings(
          requestAlertPermission: false,
          requestBadgePermission: false,
          requestSoundPermission: false,
        ),
      ),
      onDidReceiveNotificationResponse: (response) => _opened.add(_orderId(response.payload)),
    );
    final launch = await _plugin.getNotificationAppLaunchDetails();
    if (launch?.didNotificationLaunchApp ?? false) {
      launchAlert = (orderId: _orderId(launch!.notificationResponse?.payload));
    }
    final android = _plugin.resolvePlatformSpecificImplementation<AndroidFlutterLocalNotificationsPlugin>();
    for (final channel in AlertChannel.values) {
      await android?.createNotificationChannel(_androidChannel(channel));
    }
    await android?.createNotificationChannel(_statusChannel);
    await _startPush();
  }

  static final _vibration = Int64List.fromList([0, 350, 180, 350]);
  static const _sound = RawResourceAndroidNotificationSound('order_alert');

  AndroidNotificationChannel _androidChannel(AlertChannel channel) => AndroidNotificationChannel(
    channel.id,
    channel.label,
    importance: channel == AlertChannel.silent ? Importance.low : Importance.max,
    playSound: channel.hasSound,
    sound: channel.hasSound ? _sound : null,
    enableVibration: channel.hasVibration,
    vibrationPattern: channel.hasVibration ? _vibration : null,
  );

  static FirebaseOptions? get _firebaseOptions {
    final apiKey = Platform.isIOS ? AppConfig.firebaseApiKeyIos : AppConfig.firebaseApiKeyAndroid;
    final appId = Platform.isIOS ? AppConfig.firebaseAppIdIos : AppConfig.firebaseAppIdAndroid;
    if (apiKey == '' ||
        appId == '' ||
        AppConfig.firebaseProjectId == '' ||
        AppConfig.firebaseSenderId == '') {
      return null;
    }
    return FirebaseOptions(
      apiKey: apiKey,
      appId: appId,
      messagingSenderId: AppConfig.firebaseSenderId,
      projectId: AppConfig.firebaseProjectId,
    );
  }

  Future<void> _startPush() async {
    final options = _firebaseOptions;
    if (options == null) return;
    try {
      await Firebase.initializeApp(options: options);
      FirebaseMessaging.onMessageOpenedApp.listen(
        (message) => _opened.add(_orderId(message.data['orderId'])),
      );
      FirebaseMessaging.onMessage.listen((message) {
        final title = message.notification?.title;
        if (message.data['type'] != 'new_order' || title == null) return;
        _pushed.add((
          title: title,
          body: message.notification?.body ?? '',
          orderId: _orderId(message.data['orderId']),
          count: int.tryParse('${message.data['count']}') ?? 1,
        ));
      });
      final first = await FirebaseMessaging.instance.getInitialMessage();
      if (first != null) launchAlert = (orderId: _orderId(first.data['orderId']));
      _pushStarted = true;
    } catch (error) {
      debugPrint('Push is off: $error');
    }
  }

  static String? _orderId(Object? value) {
    final id = value?.toString() ?? '';
    return id.isEmpty ? null : id;
  }

  /// True once the seller was asked, or said "Not now". After that only the settings screen asks.
  bool get permissionAnswered => _prefs.getBool('alerts_asked') ?? false;
  Future<void> declinePermission() => _prefs.setBool('alerts_asked', true);

  Future<bool> askPermission() async {
    await _prefs.setBool('alerts_asked', true);
    if (Platform.isAndroid) {
      final android = _plugin.resolvePlatformSpecificImplementation<AndroidFlutterLocalNotificationsPlugin>();
      return await android?.requestNotificationsPermission() ?? false;
    }
    final ios = _plugin.resolvePlatformSpecificImplementation<IOSFlutterLocalNotificationsPlugin>();
    return await ios?.requestPermissions(alert: true, sound: true, badge: true) ?? false;
  }

  Future<bool> isAllowed() async {
    if (!Platform.isAndroid) return true;
    final android = _plugin.resolvePlatformSpecificImplementation<AndroidFlutterLocalNotificationsPlugin>();
    return await android?.areNotificationsEnabled() ?? true;
  }

  Future<void> showOrders(List<Order> orders) {
    if (orders.length > 1) {
      final numbers = orders.take(3).map((order) => order.number).join(', ');
      return _show('${orders.length} new orders', orders.length > 3 ? '$numbers and more' : numbers, null);
    }
    final order = orders.single;
    final body = [
      order.displayName,
      ?order.address?.city,
      if (order.total > 0) formatMoney(order.total),
      order.paymentLabel,
    ].join(' · ');
    return _show('New order ${order.number}', body, order.id);
  }

  Future<void> showPush(PushAlert push) => _show(push.title, push.body, push.orderId);

  Future<void> showTest() =>
      _show('New order #1042', 'This is a test. A real order looks and sounds like this.', null);

  static const _statusChannel = AndroidNotificationChannel(
    'india_post_status',
    'India Post status',
    description: 'When India Post stops responding and when it is back.',
  );

  /// India Post went down or came back. Uses the phone's normal sound, never the order chime.
  Future<void> showIndiaPost(String title, String body) {
    final quiet = settings.channelAt(DateTime.now()) == AlertChannel.silent;
    final channel = quiet ? _androidChannel(AlertChannel.silent) : _statusChannel;
    return _plugin.show(
      id: _statusId,
      title: title,
      body: body,
      payload: '',
      notificationDetails: NotificationDetails(
        android: AndroidNotificationDetails(
          channel.id,
          channel.name,
          importance: channel.importance,
          color: brand,
          styleInformation: BigTextStyleInformation(body),
        ),
        iOS: DarwinNotificationDetails(presentSound: !quiet),
      ),
    );
  }

  // One id, so "working again" replaces "not responding".
  static const _statusId = 0;

  Future<void> _show(String title, String body, String? orderId) {
    final channel = settings.channelAt(DateTime.now());
    return _plugin.show(
      id: _nextId++,
      title: title,
      body: body,
      payload: orderId ?? '',
      notificationDetails: NotificationDetails(
        android: AndroidNotificationDetails(
          channel.id,
          channel.label,
          importance: channel == AlertChannel.silent ? Importance.low : Importance.max,
          priority: channel == AlertChannel.silent ? Priority.low : Priority.high,
          category: AndroidNotificationCategory.event,
          color: brand,
          playSound: channel.hasSound,
          sound: channel.hasSound ? _sound : null,
          enableVibration: channel.hasVibration,
          vibrationPattern: channel.hasVibration ? _vibration : null,
        ),
        iOS: DarwinNotificationDetails(
          presentSound: channel.hasSound,
          sound: channel.hasSound ? 'order_alert.caf' : null,
        ),
      ),
    );
  }

  String get _deviceId {
    var id = _prefs.getString('device_id');
    if (id == null) {
      id = const Uuid().v4();
      unawaited(_prefs.setString('device_id', id));
    }
    return id;
  }

  /// Tells the server about this phone. Runs at sign-in, when settings change and when the token changes.
  Future<void> register(ApiClient api) async {
    String? token;
    if (_pushStarted) {
      try {
        // The server sends to registration tokens, which Firebase still supports.
        // ignore: deprecated_member_use
        token = await FirebaseMessaging.instance.getToken();
      } catch (error) {
        debugPrint('No push token yet: $error');
      }
      // ignore: deprecated_member_use
      _tokenChanges ??= FirebaseMessaging.instance.onTokenRefresh.listen((_) => register(api).ignore());
    }
    await api.put('/api/v1/mobile/devices', {
      'deviceId': _deviceId,
      'platform': Platform.isIOS ? 'ios' : 'android',
      'pushToken': token,
      'sound': settings.sound,
      'vibrate': settings.vibrate,
      'quietFrom': settings.quietOn ? settings.quietFrom : null,
      'quietTo': settings.quietOn ? settings.quietTo : null,
      'appVersion': (await PackageInfo.fromPlatform()).version,
    });
  }

  Future<void> unregister(ApiClient api) async {
    await _tokenChanges?.cancel();
    _tokenChanges = null;
    await _plugin.cancelAll();
    await api.delete('/api/v1/mobile/devices/$_deviceId');
  }
}
