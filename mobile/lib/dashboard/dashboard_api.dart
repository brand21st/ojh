import 'package:intl/intl.dart';

import '../core/api_client.dart';

/// One total for the chosen days, with the days just before for comparison.
class Metric {
  const Metric(this.value, this.change);

  factory Metric.fromJson(Object? json) => json is Map
      ? Metric((json['value'] as num?)?.toInt() ?? 0, (json['change'] as num?)?.round())
      : const Metric(0, null);

  final int value;

  /// Percent against the previous days; null when there is nothing to compare with.
  final int? change;
}

/// Orders placed in the chosen days and where they are now. This follows the order's own status, so
/// orders the seller shipped outside PostBus count too, like in the order tabs.
class Totals {
  const Totals({
    required this.orders,
    required this.shipped,
    required this.inTransit,
    required this.delivered,
    required this.failed,
  });

  factory Totals.fromJson(Map<String, dynamic> json) {
    final stages = json['stages'];
    int stage(String key) => (stages is List ? stages : const [])
        .whereType<Map>()
        .where((stage) => stage['key'] == key)
        .fold(0, (sum, stage) => sum + ((stage['count'] as num?)?.toInt() ?? 0));
    return Totals(
      orders: Metric.fromJson(json['orders']),
      shipped: stage('BOOKED') + stage('SHIPPED'),
      inTransit: stage('IN_TRANSIT'),
      delivered: stage('DELIVERED'),
      failed: Metric.fromJson(json['failed']).value,
    );
  }

  final Metric orders;
  final int shipped, inTransit, delivered, failed;
}

class Period {
  const Period(this.orders, this.value);
  factory Period.fromJson(Object? json) =>
      json is Map ? Period((json['orders'] as num?)?.toInt() ?? 0, json['revenue'] as num? ?? 0) : const Period(0, 0);

  final int orders;
  final num value;
}

class Day {
  const Day(this.label, this.orders, this.value);
  final String label;
  final int orders;
  final num value;
}

/// What orders were worth. Cancelled orders are left out by the server.
class Sales {
  const Sales({required this.today, required this.month, required this.days, required this.complete});

  factory Sales.fromJson(Map<String, dynamic> json) {
    final series = json['series'];
    final month = series is Map ? series['month'] : null;
    return Sales(
      today: Period.fromJson(json['today']),
      month: Period.fromJson(json['month']),
      days: [
        for (final day in (month is List ? month : const []).whereType<Map>())
          Day('${day['label']}', (day['orders'] as num?)?.toInt() ?? 0, day['revenue'] as num? ?? 0),
      ],
      complete: json['truncated'] != true,
    );
  }

  final Period today, month;
  final List<Day> days;

  /// The server adds up at most 5,000 orders a year, oldest first. Past that the newest are missing,
  /// so the amounts would be wrong.
  final bool complete;
}

class DashboardApi {
  DashboardApi(this._api);
  final ApiClient _api;

  Future<Map<String, dynamic>> totals(int days, [DateTime? now]) async {
    final today = now ?? DateTime.now();
    final date = DateFormat('yyyy-MM-dd');
    final range = {
      'from': date.format(DateTime(today.year, today.month, today.day - days + 1)),
      'to': date.format(today),
    };
    final [kpis, pipeline] = await Future.wait([
      _api.get('/api/v1/dashboard/kpis', range),
      _api.get('/api/v1/dashboard/pipeline', range),
    ]);
    return {...kpis as Map<String, dynamic>, 'stages': (pipeline as Map<String, dynamic>)['stages']};
  }

  Future<Map<String, dynamic>> sales() async => await _api.get('/api/v1/dashboard/analytics') as Map<String, dynamic>;
}
