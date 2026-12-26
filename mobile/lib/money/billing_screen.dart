import 'dart:async';

import 'package:flutter/material.dart';
import 'package:intl/intl.dart';

import '../core/api_client.dart';
import '../core/theme.dart';
import '../core/ui.dart';
import '../documents/paged_list.dart';
import '../documents/pdf_screen.dart';
import '../orders/models.dart';
import '../orders/section.dart';
import 'money_api.dart';
import 'payments.dart';
import 'top_up.dart';

String _day(DateTime date) => DateFormat('d MMM yyyy').format(date);

/// The plan, the orders used, AI credits and paying for a plan.
class BillingScreen extends StatefulWidget {
  const BillingScreen({super.key, required this.money, required this.payments, required this.permissions});
  final MoneyApi money;
  final Payments payments;
  final Set<String> permissions;

  @override
  State<BillingScreen> createState() => _BillingScreenState();
}

class _BillingScreenState extends State<BillingScreen> {
  Billing? _billing;
  AiCredits? _credits;
  String? _error, _planId;
  bool _yearly = false, _busy = false;

  bool get _owner => widget.permissions.contains('org.billing');

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() => Future.wait([_loadPlan(), _loadCredits()]);

  Future<void> _loadPlan() async {
    try {
      final billing = await widget.money.billing();
      if (!mounted) return;
      setState(() {
        if (_billing == null) _yearly = billing.yearly;
        _billing = billing;
        _error = null;
        _planId ??=
            billing.plans.where((plan) => plan.id == billing.plan?.id).firstOrNull?.id ?? billing.plans.firstOrNull?.id;
      });
    } on ApiException catch (failure) {
      if (mounted) setState(() => _error = failure.message);
    }
  }

  Future<void> _loadCredits() async {
    if (!widget.permissions.contains('orders.read')) return;
    try {
      final credits = await widget.money.credits();
      if (mounted) setState(() => _credits = credits);
    } on ApiException {
      // The plan still shows without them.
    }
  }

  Future<void> _pay(Future<Paid> Function() payment, String done) async {
    if (_busy) return;
    setState(() => _busy = true);
    try {
      final paid = await payment();
      if (!mounted) return;
      if (paid == Paid.closed) {
        showMessage(
          context,
          'Payment not finished. If money left your account, wait a few minutes before trying again.',
        );
      }
      tellPaid(context, paid, done);
    } on ApiException catch (failure) {
      if (mounted) showMessage(context, failure.message);
    }
    await _load();
    if (mounted) setState(() => _busy = false);
  }

  Future<void> _stop() async {
    final stop = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Stop monthly payments?'),
        content: const Text('Your plan stays active until the current period ends.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Keep them')),
          TextButton(onPressed: () => Navigator.pop(context, true), child: const Text('Stop payments')),
        ],
      ),
    );
    if (stop != true || _busy || !mounted) return;
    setState(() => _busy = true);
    try {
      await widget.money.stopMonthly();
      if (mounted) showMessage(context, 'Monthly payments stopped.');
    } on ApiException catch (failure) {
      if (mounted) showMessage(context, failure.message);
    }
    await _load();
    if (mounted) setState(() => _busy = false);
  }

  Future<void> _buyCredits(AiCredits credits) async {
    final paid = await showCreditsSheet(context, payments: widget.payments, packs: credits.packs);
    if (!mounted) return;
    tellPaid(context, paid, 'AI credits added.');
    await _load();
  }

  @override
  Widget build(BuildContext context) {
    final billing = _billing;
    return Scaffold(
      appBar: AppBar(title: const Text('Billing')),
      body: billing == null
          ? (_error == null ? const SkeletonList(height: 140) : Notice(_error!, icon: Icons.cloud_off, onRetry: _load))
          : RefreshIndicator(
              onRefresh: _load,
              child: ListView(
                physics: const AlwaysScrollableScrollPhysics(),
                padding: const EdgeInsets.fromLTRB(16, 16, 16, 32),
                children: [
                  if (_error != null) ...[
                    Text(_error!, style: TextStyle(color: Theme.of(context).colorScheme.error)),
                    const SizedBox(height: 12),
                  ],
                  _current(context, billing),
                  if (billing.monthly.on || billing.monthly.failed) ...[
                    const SizedBox(height: 12),
                    _monthly(billing.monthly),
                  ],
                  if (_credits case final credits?) ...[const SizedBox(height: 12), _aiCredits(credits)],
                  const SizedBox(height: 12),
                  Card(
                    clipBehavior: Clip.antiAlias,
                    child: ListTile(
                      leading: const IconTile(Icons.receipt_long_outlined),
                      title: const Text('Plan invoices'),
                      trailing: const Icon(Icons.chevron_right),
                      onTap: () => Navigator.of(
                        context,
                      ).push(MaterialPageRoute<void>(builder: (_) => _PlanInvoices(widget.money))),
                    ),
                  ),
                  if (billing.plans.isNotEmpty) ...[
                    const SizedBox(height: 24),
                    Text('Plans', style: Theme.of(context).textTheme.titleMedium?.copyWith(fontSize: 17)),
                    const SizedBox(height: 12),
                    SegmentedButton<bool>(
                      showSelectedIcon: false,
                      segments: const [
                        ButtonSegment(value: false, label: Text('Monthly')),
                        ButtonSegment(value: true, label: Text('Yearly')),
                      ],
                      selected: {_yearly},
                      onSelectionChanged: (picked) => setState(() => _yearly = picked.first),
                    ),
                    const SizedBox(height: 12),
                    for (final plan in billing.plans)
                      Padding(padding: const EdgeInsets.only(bottom: 12), child: _planCard(context, billing, plan)),
                    if (billing.withGst) Text('Prices include GST.', style: Theme.of(context).textTheme.bodySmall),
                  ],
                ],
              ),
            ),
      bottomNavigationBar: billing == null ? null : _payBar(context, billing),
    );
  }

  Widget _current(BuildContext context, Billing billing) {
    final muted = Theme.of(context).textTheme.bodySmall;
    final (label, tone) = billing.plan == null || billing.ended
        ? ('Ended', Tone.bad)
        : billing.trial
        ? ('Free trial', Tone.info)
        : billing.status == 'ACTIVE'
        ? ('Active', Tone.good)
        : ('Check payment', Tone.warn);
    final limit = billing.limit, end = billing.endsAt;
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                Expanded(child: Text(billing.plan?.name ?? 'No plan', style: Theme.of(context).textTheme.titleLarge)),
                const SizedBox(width: 8),
                StatusPill(label, tone: tone),
              ],
            ),
            if (end != null) ...[
              const SizedBox(height: 4),
              Text(
                billing.ended
                    ? 'Ended on ${_day(end)}'
                    : billing.monthly.on && !billing.trial
                    ? 'Next payment on ${_day(end)}'
                    : 'Until ${_day(end)}',
                style: muted,
              ),
            ],
            const SizedBox(height: 16),
            Text(
              limit == null
                  ? '${formatCount(billing.used)} orders used'
                  : '${formatCount(billing.used)} of ${formatCount(limit)} orders used',
              style: const TextStyle(fontWeight: FontWeight.w600, fontFeatures: steadyDigits),
            ),
            if (limit != null && limit > 0) ...[
              const SizedBox(height: 8),
              LinearProgressIndicator(
                value: (billing.used / limit).clamp(0, 1).toDouble(),
                minHeight: 8,
                borderRadius: BorderRadius.circular(4),
                color: billing.used >= limit
                    ? Theme.of(context).colorScheme.error
                    : Theme.of(context).colorScheme.secondary,
              ),
              if (billing.used >= limit) ...[
                const SizedBox(height: 8),
                Text(
                  'You have used all your orders. Choose a bigger plan to book more.',
                  style: TextStyle(color: Theme.of(context).colorScheme.error),
                ),
              ],
            ],
          ],
        ),
      ),
    );
  }

  Widget _monthly(MonthlyPayments monthly) {
    final amount = monthly.amount == null
        ? null
        : '${formatMoney(monthly.amount)} a month${monthly.planName == null ? '' : ' for ${monthly.planName}'}.';
    final words = switch (monthly.status) {
      'halted' => 'We could not collect your payment. Pay for a plan below.',
      'paused' => 'Monthly payments are paused. Contact support if you did not ask for this.',
      'pending' => 'The last payment did not go through. We will try again soon.',
      'authenticated' when monthly.startAt != null =>
        '${amount ?? ''} First payment on ${_day(monthly.startAt!)}.'.trim(),
      _ => amount ?? 'Taken automatically every month.',
    };
    return Section(
      title: 'Monthly payments',
      icon: Icons.event_repeat,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(words),
          if (_owner) ...[
            const SizedBox(height: 12),
            OutlinedButton(onPressed: _busy ? null : _stop, child: const Text('Stop monthly payments')),
          ],
        ],
      ),
    );
  }

  Widget _aiCredits(AiCredits credits) => Section(
    title: 'AI credits',
    icon: Icons.auto_awesome_outlined,
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(
          '${formatCount(credits.left)} left${credits.fromWallet ? ', paid from your wallet' : ''}',
          style: const TextStyle(fontWeight: FontWeight.w600, fontFeatures: steadyDigits),
        ),
        if (_owner && !credits.fromWallet && credits.packs.isNotEmpty) ...[
          const SizedBox(height: 12),
          OutlinedButton(onPressed: _busy ? null : () => _buyCredits(credits), child: const Text('Buy AI credits')),
        ],
      ],
    ),
  );

  Widget _planCard(BuildContext context, Billing billing, Plan plan) => ChoiceCard(
    selected: plan.id == _planId,
    onTap: _busy ? null : () => setState(() => _planId = plan.id),
    title: plan.name,
    detail: [
      if (plan.id == billing.plan?.id && !billing.ended) 'Your plan now',
      'Up to ${formatCount(plan.orders)} orders a month',
      ...plan.features.where((line) => !line.toLowerCase().startsWith('up to ')).take(4),
    ].join('\n'),
    trailing: '${formatMoney(plan.price(yearly: _yearly))}\n${_yearly ? 'a year' : 'a month'}',
  );

  /// One pay button for the chosen plan. No button when a payment could only be a mistake.
  Widget? _payBar(BuildContext context, Billing billing) {
    final plan = billing.plans.where((plan) => plan.id == _planId).firstOrNull;
    if (plan == null || !billing.open) return null;
    final muted = Theme.of(context).textTheme.bodySmall;
    Widget words(String text) => BottomBar(
      child: Text(text, textAlign: TextAlign.center, style: muted),
    );
    if (!_owner) return words('Only the workspace owner can pay for a plan.');
    if (billing.monthly.on) return words('Stop monthly payments to change plan.');
    final covered = billing.covers(plan, yearly: _yearly);
    final repeats = !_yearly && billing.monthly.available;
    if (covered && !repeats) return words('This is your plan now.');
    final price = formatMoney(plan.price(yearly: _yearly));
    // Free days or a paid month finish first; the server takes the first monthly payment after them.
    final end = billing.endsAt;
    final later = repeats && !billing.ended && end != null && end.difference(DateTime.now()) > const Duration(hours: 1);
    return BottomBar(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          FilledButton(
            onPressed: _busy
                ? null
                : () => repeats
                      ? _pay(() => widget.payments.monthly(plan.id, plan.name), 'Monthly payments are on.')
                      : _pay(() => widget.payments.plan(plan.id, yearly: _yearly), 'Your plan is active.'),
            child: Text(
              _busy
                  ? 'Please wait'
                  : later
                  ? 'Start monthly payments'
                  : repeats
                  ? 'Pay $price every month'
                  : 'Pay $price for one ${_yearly ? 'year' : 'month'}',
            ),
          ),
          if (repeats) ...[
            const SizedBox(height: 4),
            if (!covered)
              TextButton(
                onPressed: _busy
                    ? null
                    : () => _pay(() => widget.payments.plan(plan.id, yearly: false), 'Your plan is active.'),
                child: const Text('Pay for one month only'),
              ),
            Text(
              later
                  ? '$price every month. First payment on ${_day(end)}. Stop anytime.'
                  : 'Renews every month. Stop anytime.',
              textAlign: TextAlign.center,
              style: muted,
            ),
          ],
        ],
      ),
    );
  }
}

class _PlanInvoices extends StatelessWidget {
  const _PlanInvoices(this.money);
  final MoneyApi money;

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Plan invoices')),
    body: PagedList<PlanInvoice>(
      changes: const Stream.empty(),
      load: money.planInvoices,
      empty: 'No plan invoices yet.',
      row: (invoice) {
        final name = invoice.number ?? invoice.title;
        return DocumentTile(
          title: name,
          icon: Icons.receipt_long_outlined,
          detail: [?invoice.plan, if (invoice.date != null) _day(invoice.date!)].join(' · '),
          trailing: formatMoney(invoice.amount),
          onTap: () => Navigator.of(
            context,
          ).push(PdfScreen.route(title: name, fileName: name, load: () => money.planInvoice(invoice.paymentId))),
        );
      },
    ),
  );
}
