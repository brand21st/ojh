import 'dart:async';

import 'package:flutter/material.dart';
import 'package:intl/intl.dart';

import '../core/api_client.dart';
import '../core/theme.dart';
import '../core/ui.dart';
import '../documents/paged_list.dart';
import '../documents/pdf_screen.dart';
import '../orders/models.dart';
import '../orders/order_tile.dart';
import 'money_api.dart';
import 'payments.dart';
import 'top_up.dart';

/// The balance, what it was spent on and the recharges.
class WalletScreen extends StatefulWidget {
  const WalletScreen({super.key, required this.money, required this.payments});
  final MoneyApi money;
  final Payments payments;

  @override
  State<WalletScreen> createState() => _WalletScreenState();
}

class _WalletScreenState extends State<WalletScreen> {
  final _changes = StreamController<void>.broadcast();
  Wallet? _wallet;
  String? _error;
  bool _showRecharges = false;
  EntryKind _kind = EntryKind.all;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _changes.close();
    super.dispose();
  }

  Future<void> _load() async {
    try {
      final wallet = await widget.money.wallet();
      if (mounted) {
        setState(() {
          _wallet = wallet;
          _error = null;
        });
      }
    } on ApiException catch (failure) {
      if (mounted) setState(() => _error = failure.message);
    }
  }

  Future<void> _recharge(Wallet wallet) async {
    final paid = await showRechargeSheet(context, payments: widget.payments, limits: wallet.limits);
    if (!mounted) return;
    tellPaid(context, paid, 'Wallet recharged.');
    // Closing the sheet can still follow a payment that went through, so the balance is always read again.
    await _load();
    if (mounted) _changes.add(null);
  }

  void _openInvoice(Recharge recharge) => Navigator.of(context).push(
    PdfScreen.route(
      title: recharge.invoice!,
      fileName: recharge.invoice!,
      load: () => widget.money.rechargeInvoice(recharge.id),
    ),
  );

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Wallet')),
    body: _showRecharges
        ? PagedList<Recharge>(
            key: const ValueKey('recharges'),
            header: _header(context),
            onRefresh: _load,
            changes: _changes.stream,
            load: widget.money.recharges,
            empty: 'No recharges yet.',
            emptyIcon: Icons.account_balance_wallet_outlined,
            row: _rechargeRow,
          )
        : PagedList<WalletEntry>(
            key: ValueKey(_kind),
            header: _header(context),
            onRefresh: _load,
            changes: _changes.stream,
            load: (page) => widget.money.entries(_kind, page),
            empty: 'Nothing here yet.',
            emptyIcon: Icons.account_balance_wallet_outlined,
            row: _entryRow,
          ),
  );

  Widget _header(BuildContext context) {
    final wallet = _wallet;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (wallet == null && _error != null)
          Notice(_error!, icon: Icons.cloud_off, onRetry: _load)
        else if (wallet == null)
          const Skeleton(height: 172)
        else
          _Balance(wallet, onRecharge: wallet.canRecharge && !wallet.frozen ? () => _recharge(wallet) : null),
        const SizedBox(height: 16),
        SegmentedButton<bool>(
          showSelectedIcon: false,
          segments: const [
            ButtonSegment(value: false, label: Text('Activity')),
            ButtonSegment(value: true, label: Text('Recharges')),
          ],
          selected: {_showRecharges},
          onSelectionChanged: (picked) => setState(() => _showRecharges = picked.first),
        ),
        if (!_showRecharges) ...[
          const SizedBox(height: 12),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: [
              for (final kind in EntryKind.values)
                ChoiceChip(
                  label: Text(kind.label),
                  showCheckmark: false,
                  selected: kind == _kind,
                  onSelected: (_) => setState(() => _kind = kind),
                ),
            ],
          ),
        ],
      ],
    );
  }

  Widget _entryRow(WalletEntry entry) {
    final added = entry.amount > 0;
    return DocumentTile(
      title: entry.label,
      icon: switch (entry.service) {
        'whatsapp' => Icons.chat_outlined,
        'ai' => Icons.auto_awesome_outlined,
        _ => added ? Icons.add : Icons.account_balance_wallet_outlined,
      },
      detail: [
        if (entry.description != entry.label) ?entry.description,
        if (entry.date != null) timeAgo(entry.date!),
        'Balance ${formatMoney(entry.balance)}',
      ].join('\n'),
      trailing: '${added ? '+' : '−'}${formatMoney(entry.amount.abs())}',
    );
  }

  Widget _rechargeRow(Recharge recharge) {
    final (label, tone) = switch (recharge.status) {
      'PAID' => ('Paid', Tone.good),
      'FAILED' => ('Failed', Tone.bad),
      'REFUNDED' => ('Refunded', Tone.quiet),
      'PARTIALLY_REFUNDED' => ('Part refunded', Tone.quiet),
      _ => ('Not finished', Tone.quiet),
    };
    return DocumentTile(
      title: formatMoney(recharge.amount),
      status: label,
      tone: tone,
      icon: Icons.account_balance_wallet_outlined,
      detail: [
        if (recharge.date != null) DateFormat('d MMM yyyy, h:mm a').format(recharge.date!),
        if (recharge.status == 'FAILED') ?recharge.failure,
      ].join('\n'),
      onTap: recharge.invoice == null ? null : () => _openInvoice(recharge),
      actions: [
        if (recharge.invoice != null)
          OutlinedButton(onPressed: () => _openInvoice(recharge), child: const Text('Open invoice')),
      ],
    );
  }
}

class _Balance extends StatelessWidget {
  const _Balance(this.wallet, {this.onRecharge});
  final Wallet wallet;
  final VoidCallback? onRecharge;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final note = wallet.frozen
        ? 'Your wallet is on hold. Contact PostBus support.'
        : wallet.available <= 0
        ? 'WhatsApp messages and AI stop until you recharge.'
        : wallet.low
        ? 'Your balance is low.'
        : null;
    const soft = Color(0xFFB9C4D8);
    return Card(
      color: navy,
      child: Padding(
        padding: const EdgeInsets.all(20),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            const Text('Available balance', style: TextStyle(color: soft)),
            const SizedBox(height: 4),
            Text(
              formatMoney(wallet.available),
              style: theme.textTheme.headlineMedium?.copyWith(color: Colors.white, fontFeatures: steadyDigits),
            ),
            const SizedBox(height: 4),
            Text(
              'Spent ${formatMoney(wallet.monthSpend)} this month'
              '${wallet.held > 0 ? '. ${formatMoney(wallet.held)} held for messages being sent' : ''}',
              style: const TextStyle(color: soft, fontSize: 13),
            ),
            if (note != null) ...[
              const SizedBox(height: 12),
              Row(
                children: [
                  const Icon(Icons.error_outline, size: 20, color: Color(0xFFFBD47A)),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(note, style: const TextStyle(color: Color(0xFFFBD47A))),
                  ),
                ],
              ),
            ],
            const SizedBox(height: 16),
            if (onRecharge != null)
              FilledButton.icon(onPressed: onRecharge, icon: const Icon(Icons.add), label: const Text('Recharge'))
            else if (!wallet.canRecharge)
              const Text('Only the workspace owner can recharge.', style: TextStyle(color: soft, fontSize: 13)),
          ],
        ),
      ),
    );
  }
}
