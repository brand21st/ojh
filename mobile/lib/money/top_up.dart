import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../core/api_client.dart';
import '../core/theme.dart';
import '../core/ui.dart';
import '../orders/models.dart';
import 'money_api.dart';
import 'payments.dart';

const paidButNotShown = 'Payment received. It can take a few minutes to show here. Do not pay again.';

/// A sheet that takes one payment. It cannot be closed by accident while the payment runs.
Future<Paid?> _show(BuildContext context, Widget sheet) => showModalBottomSheet<Paid>(
  context: context,
  isScrollControlled: true,
  useSafeArea: true,
  enableDrag: false,
  builder: (_) => sheet,
);

Future<Paid?> showRechargeSheet(BuildContext context, {required Payments payments, required RechargeLimits limits}) =>
    _show(context, _RechargeSheet(payments: payments, limits: limits));

Future<Paid?> showCreditsSheet(BuildContext context, {required Payments payments, required List<CreditPack> packs}) =>
    _show(context, _CreditsSheet(payments: payments, packs: packs));

/// More AI credits: a wallet recharge when AI is paid from the wallet, else a pack of credits.
Future<Paid?> topUpCredits(
  BuildContext context, {
  required MoneyApi money,
  required Payments payments,
  required AiCredits credits,
}) async {
  if (!credits.fromWallet) return showCreditsSheet(context, payments: payments, packs: credits.packs);
  final wallet = await money.wallet();
  if (wallet.frozen) throw ApiException('Your wallet is on hold. Contact PostBus support.', status: 409);
  if (!context.mounted) return null;
  return showRechargeSheet(context, payments: payments, limits: wallet.limits);
}

/// Runs one payment at a time and keeps its problem on the sheet, so the seller can try again there.
mixin _Paying<T extends StatefulWidget> on State<T> {
  bool _paying = false;
  String? _error;

  Future<void> _pay(Future<Paid> Function() payment) async {
    if (_paying) return;
    setState(() {
      _paying = true;
      _error = null;
    });
    String? problem;
    try {
      final paid = await payment();
      if (!mounted) return;
      if (paid != Paid.closed) return Navigator.of(context).pop(paid);
      problem = 'Payment not finished. If money left your account, wait a few minutes before trying again.';
    } on ApiException catch (failure) {
      problem = failure.message;
    }
    if (!mounted) return;
    setState(() {
      _paying = false;
      _error = problem;
    });
  }

  Widget _sheet({required String title, required List<Widget> children, required Widget button}) => PopScope(
    canPop: !_paying,
    child: Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(context).bottom),
      child: SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          mainAxisSize: MainAxisSize.min,
          children: [
            Row(
              children: [
                Expanded(child: Text(title, style: Theme.of(context).textTheme.titleLarge)),
                IconButton(
                  tooltip: 'Close',
                  icon: const Icon(Icons.close),
                  onPressed: _paying ? null : () => Navigator.of(context).pop(),
                ),
              ],
            ),
            const SizedBox(height: 8),
            ...children,
            if (_error != null) ...[
              const SizedBox(height: 12),
              Text(_error!, style: TextStyle(color: Theme.of(context).colorScheme.error)),
            ],
            const SizedBox(height: 16),
            button,
            const SizedBox(height: 8),
            Text(
              'Paid securely through Razorpay.',
              textAlign: TextAlign.center,
              style: Theme.of(context).textTheme.bodySmall,
            ),
          ],
        ),
      ),
    ),
  );
}

class _RechargeSheet extends StatefulWidget {
  const _RechargeSheet({required this.payments, required this.limits});
  final Payments payments;
  final RechargeLimits limits;

  @override
  State<_RechargeSheet> createState() => _RechargeSheetState();
}

class _RechargeSheetState extends State<_RechargeSheet> with _Paying {
  late final _amount = TextEditingController(
    text: widget.limits.presets.isEmpty ? '' : '${widget.limits.presets[widget.limits.presets.length ~/ 2] ~/ 100}',
  );

  @override
  void dispose() {
    _amount.dispose();
    super.dispose();
  }

  void _choose(int paise) => setState(() => _amount.text = '${paise ~/ 100}');

  @override
  Widget build(BuildContext context) {
    final paise = (int.tryParse(_amount.text) ?? 0) * 100;
    final problem = _amount.text.isEmpty ? null : widget.limits.problem(paise);
    final split = gstSplit(paise, widget.limits.gstRateBps);
    final ready = paise > 0 && problem == null;
    return _sheet(
      title: 'Recharge wallet',
      children: [
        Wrap(
          spacing: 8,
          runSpacing: 8,
          children: [
            for (final preset in widget.limits.presets)
              ChoiceChip(
                label: Text(formatMoney(preset / 100)),
                showCheckmark: false,
                selected: preset == paise,
                onSelected: _paying ? null : (_) => _choose(preset),
              ),
          ],
        ),
        const SizedBox(height: 16),
        TextField(
          controller: _amount,
          enabled: !_paying,
          keyboardType: TextInputType.number,
          inputFormatters: [FilteringTextInputFormatter.digitsOnly, LengthLimitingTextInputFormatter(7)],
          decoration: InputDecoration(labelText: 'Amount', prefixText: '₹ ', errorText: problem),
          onChanged: (_) => setState(() {}),
        ),
        if (ready) ...[
          const SizedBox(height: 16),
          MoneyLine('Goes into your wallet', split.wallet / 100, strong: true),
          MoneyLine(
            'GST ${widget.limits.gstRateBps / 100 == widget.limits.gstRateBps ~/ 100 ? widget.limits.gstRateBps ~/ 100 : widget.limits.gstRateBps / 100}%',
            split.gst / 100,
          ),
        ],
      ],
      button: FilledButton(
        onPressed: ready && !_paying ? () => _pay(() => widget.payments.recharge(paise)) : null,
        child: Text(_paying ? 'Opening payment' : (ready ? 'Pay ${formatMoney(paise / 100)}' : 'Pay')),
      ),
    );
  }
}

class _CreditsSheet extends StatefulWidget {
  const _CreditsSheet({required this.payments, required this.packs});
  final Payments payments;
  final List<CreditPack> packs;

  @override
  State<_CreditsSheet> createState() => _CreditsSheetState();
}

class _CreditsSheetState extends State<_CreditsSheet> with _Paying {
  late CreditPack? _pack = widget.packs.where((pack) => pack.recommended).firstOrNull ?? widget.packs.firstOrNull;

  @override
  Widget build(BuildContext context) {
    final pack = _pack;
    return _sheet(
      title: 'Buy AI credits',
      children: [
        if (widget.packs.isEmpty) const Text('AI credits are not on sale right now.'),
        for (final option in widget.packs)
          Padding(
            padding: const EdgeInsets.only(bottom: 8),
            child: ChoiceCard(
              selected: option.id == pack?.id,
              onTap: _paying ? null : () => setState(() => _pack = option),
              title: '${formatCount(option.credits)} credits',
              detail: option.recommended ? 'Most popular' : null,
              trailing: formatMoney(option.price),
            ),
          ),
      ],
      button: FilledButton(
        onPressed: pack == null || _paying ? null : () => _pay(() => widget.payments.credits(pack.id)),
        child: Text(_paying ? 'Opening payment' : (pack == null ? 'Pay' : 'Pay ${formatMoney(pack.price)}')),
      ),
    );
  }
}

/// A label with its amount at the end of the line.
class MoneyLine extends StatelessWidget {
  const MoneyLine(this.label, this.amount, {super.key, this.strong = false});
  final String label;
  final num amount;
  final bool strong;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.symmetric(vertical: 4),
    child: Row(
      children: [
        Expanded(child: Text(label)),
        const SizedBox(width: 12),
        Text(
          formatMoney(amount),
          style: TextStyle(fontWeight: strong ? FontWeight.w700 : FontWeight.w500, fontFeatures: steadyDigits),
        ),
      ],
    ),
  );
}

/// One choice out of a few, with a round mark so it does not rely on colour.
class ChoiceCard extends StatelessWidget {
  const ChoiceCard({super.key, required this.selected, required this.title, this.detail, this.trailing, this.onTap});
  final bool selected;
  final String title;
  final String? detail, trailing;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context), scheme = theme.colorScheme;
    return Semantics(
      selected: selected,
      inMutuallyExclusiveGroup: true,
      child: Card(
        clipBehavior: Clip.antiAlias,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(14),
          side: BorderSide(color: selected ? scheme.onSurface : scheme.outlineVariant, width: selected ? 2 : 1),
        ),
        child: InkWell(
          onTap: onTap,
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Row(
              children: [
                Icon(
                  selected ? Icons.radio_button_checked : Icons.radio_button_off,
                  size: 22,
                  color: selected ? scheme.onSurface : scheme.outline,
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(title, style: theme.textTheme.titleMedium),
                      if (detail != null) Text(detail!, style: theme.textTheme.bodySmall),
                    ],
                  ),
                ),
                if (trailing != null) ...[
                  const SizedBox(width: 12),
                  Text(
                    trailing!,
                    style: const TextStyle(fontWeight: FontWeight.w700, fontFeatures: steadyDigits),
                  ),
                ],
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// What to say after a payment sheet closes; null when nothing was paid.
void tellPaid(BuildContext context, Paid? paid, String done) {
  if (paid == Paid.done) showMessage(context, done);
  if (paid == Paid.checking) showMessage(context, paidButNotShown);
}
