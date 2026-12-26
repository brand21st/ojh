import 'dart:typed_data';

import '../core/api_client.dart';
import '../documents/documents_api.dart';
import '../orders/models.dart';

num _num(Object? value) => value is num ? value : num.tryParse('${value ?? ''}') ?? 0;
String? _text(Object? value) {
  final text = value?.toString().trim() ?? '';
  return text.isEmpty ? null : text;
}

DateTime? _date(Object? value) => DateTime.tryParse('${value ?? ''}')?.toLocal();
Iterable<Json> _rows(Object? value) => (value as List? ?? const []).whereType<Json>();

/// The wallet counts in millionths of a rupee.
num _rupees(Object? micros) => _num(micros) / 1000000;

/// What a recharge puts in the wallet and what goes to GST, in paise. The same rounding as the server.
({int wallet, int gst}) gstSplit(int paise, int rateBps) {
  final whole = 10000 + rateBps;
  final wallet = (paise * 10000 + whole ~/ 2) ~/ whole;
  return (wallet: wallet, gst: paise - wallet);
}

class RechargeLimits {
  RechargeLimits.fromJson(Json json)
    : presets = [for (final paise in json['presetsPaise'] as List? ?? const []) _num(paise).round()],
      min = _num(json['minPaise']).round(),
      max = _num(json['maxPaise']).round(),
      gstRateBps = _num(json['gstRateBps'] ?? 1800).round();

  /// All in paise.
  final List<int> presets;
  final int min, max, gstRateBps;

  String? problem(int paise) {
    if (paise < min) return 'The smallest recharge is ${formatMoney(min / 100)}.';
    if (max > 0 && paise > max) return 'The largest recharge is ${formatMoney(max / 100)}.';
    return null;
  }
}

class Wallet {
  Wallet.fromJson(Json json)
    : available = _rupees(json['availableMicros'] ?? json['balanceMicros']),
      held = _rupees(json['reservedMicros']),
      monthSpend = _rupees(json['monthSpendMicros']),
      monthRecharged = _rupees(json['monthRechargedMicros']),
      low = json['lowBalance'] == true,
      frozen = json['walletStatus'] == 'FROZEN',
      canRecharge = json['canRecharge'] == true,
      limits = RechargeLimits.fromJson(json['recharge'] as Json? ?? const {});

  final num available, held, monthSpend, monthRecharged;
  final bool low, frozen, canRecharge;
  final RechargeLimits limits;
}

enum EntryKind {
  all('all', 'All'),
  recharge('recharge', 'Added'),
  whatsapp('whatsapp', 'WhatsApp'),
  ai('ai', 'AI');

  const EntryKind(this.code, this.label);
  final String code, label;
}

class WalletEntry {
  WalletEntry.fromJson(Json json)
    : type = _text(json['type'])?.toUpperCase() ?? '',
      service = _text(json['service'])?.toLowerCase() ?? '',
      label = _text(json['label']) ?? 'Wallet',
      description = _text(json['description']),
      amount = _rupees(json['amountMicros']),
      balance = _rupees(json['balanceAfterMicros']),
      date = _date(json['date']);

  final String type, service, label;
  final String? description;
  final num amount, balance;
  final DateTime? date;
}

class Recharge {
  Recharge.fromJson(Json json)
    : id = '${json['id']}',
      amount = _num(json['amountPaise']) / 100,
      status = _text(json['status'])?.toUpperCase() ?? '',
      method = _text(json['method']),
      failure = _text(json['failureReason']),
      invoice = _text(json['invoiceNumber']),
      date = _date(json['paidAt'] ?? json['createdAt']);

  final String id, status;
  final num amount;
  final String? method, failure, invoice;
  final DateTime? date;
}

class CreditPack {
  CreditPack.fromJson(Json json)
    : id = '${json['id']}',
      credits = _num(json['credits']).round(),
      price = _num(json['pricePaise']) / 100,
      recommended = json['isRecommended'] == true;

  final String id;
  final int credits;
  final num price;
  final bool recommended;
}

class AiCredits {
  const AiCredits._(this.left, this.fromWallet, this.packs);
  AiCredits.fromJson(Json json)
    : left = _num(json['remaining']).round(),
      fromWallet = json['walletBilled'] == true,
      packs = _rows(json['packages']).map(CreditPack.fromJson).toList();

  final int left;
  AiCredits withLeft(int left) => AiCredits._(left, fromWallet, packs);

  /// AI is paid from the wallet, so a recharge is what adds more.
  final bool fromWallet;
  final List<CreditPack> packs;
}

class Plan {
  Plan.fromJson(Json json)
    : id = '${json['id']}',
      name = _text(json['name']) ?? 'Plan',
      description = _text(json['description']),
      monthly = _num(json['monthlyPricePaise']) / 100,
      yearly = _num(json['yearlyPricePaise']) / 100,
      orders = _num(json['monthlyOrderLimit']).round(),
      features = [for (final line in json['features'] as List? ?? const []) ?_text(line)];

  final String id, name;
  final String? description;
  final num monthly, yearly;
  final int orders;
  final List<String> features;

  num price({required bool yearly}) => yearly ? this.yearly : monthly;
}

/// Payments that repeat every month until they are stopped.
class MonthlyPayments {
  MonthlyPayments.fromJson(Json json)
    : available = json['available'] == true,
      on = json['on'] == true,
      status = _text(json['status']),
      planName = _text(json['planName']),
      amount = json['amountPaise'] == null ? null : _num(json['amountPaise']) / 100,
      startAt = _date(json['startAt']);

  final bool available, on;
  final String? status, planName;
  final num? amount;
  final DateTime? startAt;
  bool get failed => status == 'halted' || status == 'paused';
}

class Billing {
  Billing.fromJson(Json json, Json plans)
    : open = json['configured'] == true,
      plan = json['plan'] is Json ? Plan.fromJson(json['plan'] as Json) : null,
      status = _text((json['subscription'] as Json?)?['status'])?.toUpperCase(),
      yearly = (json['subscription'] as Json?)?['billingCycle'] == 'yearly',
      ended = (json['subscription'] as Json?)?['coverageEnded'] == true,
      endsAt = _date(
        (json['subscription'] as Json?)?['currentPeriodEnd'] ??
            (json['subscription'] as Json?)?['trialEnd'] ??
            (json['subscription'] as Json?)?['expiresAt'],
      ),
      monthly = MonthlyPayments.fromJson(json['autopay'] as Json? ?? const {}),
      used = _num((json['usage'] as Json?)?['quantity']).round(),
      limit = (json['usage'] as Json?)?['limit'] == null ? null : _num((json['usage'] as Json)['limit']).round(),
      plans = _rows(plans['plans']).map(Plan.fromJson).toList(),
      withGst = plans['gstInclusiveLabel'] == true;

  final bool open, yearly, ended, withGst;
  final Plan? plan;
  final String? status;
  final DateTime? endsAt;
  final MonthlyPayments monthly;
  final int used;
  final int? limit;
  final List<Plan> plans;
  bool get trial => status == 'TRIAL' && !ended;

  /// Already paid for exactly this, so paying again would only be a mistake.
  bool covers(Plan plan, {required bool yearly}) =>
      plan.id == this.plan?.id && yearly == this.yearly && !trial && !ended;
}

class PlanInvoice {
  PlanInvoice.fromJson(Json json)
    : paymentId = '${json['paymentId']}',
      number = _text(json['invoiceNumber']),
      title = _text(json['documentTitle']) ?? 'Invoice',
      plan = _text(json['planName']),
      amount = _num(json['grossPaise']) / 100,
      date = _date(json['invoiceDate'] ?? json['paidAt'] ?? json['createdAt']);

  final String paymentId, title;
  final String? number, plan;
  final num amount;
  final DateTime? date;
}

class MoneyApi {
  const MoneyApi(this._api);
  final ApiClient _api;
  static const _size = 20;

  Future<Json> _read(String path, [Map<String, String>? query]) async => await _api.get('/api/v1/$path', query) as Json;
  Map<String, String> _page(int page) => {'page': '$page', 'pageSize': '$_size'};

  Future<Wallet> wallet() async => Wallet.fromJson(await _read('wallet'));

  Future<DocumentPage<WalletEntry>> entries(EntryKind kind, int page) async {
    final data = await _read('wallet/transactions', {'type': kind.code, ..._page(page)});
    return DocumentPage(_rows(data['entries']).map(WalletEntry.fromJson).toList(), _num(data['total']).round());
  }

  Future<DocumentPage<Recharge>> recharges(int page) async {
    final data = await _read('wallet/recharges', _page(page));
    return DocumentPage(_rows(data['recharges']).map(Recharge.fromJson).toList(), _num(data['total']).round());
  }

  Future<Uint8List> rechargeInvoice(String id) => _api.file('/api/v1/wallet/recharges/$id/invoice');

  Future<AiCredits> credits() async => AiCredits.fromJson(await _read('ai-credits'));

  Future<Billing> billing() async {
    final (mine, plans) = await (_read('billing/subscription'), _read('billing/plans')).wait;
    return Billing.fromJson(mine, plans);
  }

  Future<void> stopMonthly() => _api.post('/api/v1/billing/autopay/stop', const {});

  Future<DocumentPage<PlanInvoice>> planInvoices(int page) async {
    final data = await _read('billing/tax-invoices', {'status': 'ISSUED', ..._page(page)});
    return DocumentPage(_rows(data['documents']).map(PlanInvoice.fromJson).toList(), _num(data['total']).round());
  }

  Future<Uint8List> planInvoice(String paymentId) => _api.file('/api/v1/billing/tax-invoices/$paymentId/pdf');
}
