import 'package:flutter/material.dart';
import 'package:intl/intl.dart';

import '../core/theme.dart';
import '../core/ui.dart';
import 'models.dart';

({String label, IconData icon, Tone tone}) stageLook(OrderStage stage) => switch (stage) {
  OrderStage.toBook => (label: 'To book', icon: Icons.inventory_2_outlined, tone: Tone.info),
  OrderStage.booking => (label: 'Booking', icon: Icons.sync, tone: Tone.warn),
  OrderStage.booked => (label: 'Booked', icon: Icons.local_shipping_outlined, tone: Tone.moving),
  OrderStage.delivered => (label: 'Delivered', icon: Icons.check_circle_outline, tone: Tone.good),
  OrderStage.failed => (label: 'Needs a fix', icon: Icons.error_outline, tone: Tone.bad),
  OrderStage.cancelled => (label: 'Cancelled', icon: Icons.block, tone: Tone.quiet),
};

class StageChip extends StatelessWidget {
  const StageChip(this.stage, {super.key});
  final OrderStage stage;

  @override
  Widget build(BuildContext context) {
    final look = stageLook(stage);
    return StatusPill(look.label, tone: look.tone, icon: look.icon);
  }
}

String timeAgo(DateTime time, [DateTime? now]) {
  final gap = (now ?? DateTime.now()).difference(time);
  if (gap.inMinutes < 1) return 'Just now';
  if (gap.inMinutes < 60) return '${gap.inMinutes} min ago';
  if (gap.inHours < 24) return '${gap.inHours} hr ago';
  return DateFormat('d MMM, h:mm a').format(time);
}

class OrderTile extends StatelessWidget {
  const OrderTile({super.key, required this.order, required this.onTap, this.onLongPress, this.picked});
  final Order order;
  final VoidCallback onTap;
  final VoidCallback? onLongPress;

  /// Whether the order is chosen; null when the list is not being chosen from.
  final bool? picked;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context), muted = theme.textTheme.bodySmall;
    final problem = order.stage == OrderStage.failed ? order.shipment?.lastError : null;
    final picked = this.picked;
    final card = Card(
      clipBehavior: Clip.antiAlias,
      shape: picked == true
          ? RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(14),
              side: BorderSide(color: theme.colorScheme.primary, width: 2),
            )
          : null,
      child: InkWell(
        onTap: onTap,
        onLongPress: onLongPress,
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  if (picked != null) ...[
                    Icon(
                      picked ? Icons.check_circle : Icons.radio_button_unchecked,
                      color: picked ? theme.colorScheme.primary : theme.colorScheme.outline,
                    ),
                    const SizedBox(width: 12),
                  ],
                  Expanded(
                    child: Text(
                      order.number,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: theme.textTheme.titleMedium,
                    ),
                  ),
                  const SizedBox(width: 8),
                  StageChip(order.stage),
                ],
              ),
              const SizedBox(height: 4),
              Text(
                [order.displayName, ?order.address?.city].join(', '),
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: theme.textTheme.bodyMedium?.copyWith(color: theme.colorScheme.onSurfaceVariant),
              ),
              const SizedBox(height: 12),
              SizedBox(
                width: double.infinity,
                child: Wrap(
                  spacing: 8,
                  runSpacing: 4,
                  alignment: WrapAlignment.spaceBetween,
                  crossAxisAlignment: WrapCrossAlignment.center,
                  children: [
                    Wrap(
                      spacing: 8,
                      runSpacing: 4,
                      crossAxisAlignment: WrapCrossAlignment.center,
                      children: [
                        Text(
                          formatMoney(order.total),
                          style: theme.textTheme.titleMedium?.copyWith(fontFeatures: steadyDigits),
                        ),
                        if (order.paymentLabel.isNotEmpty) StatusPill(order.paymentLabel),
                      ],
                    ),
                    if (order.createdAt != null) Text(timeAgo(order.createdAt!), style: muted),
                  ],
                ),
              ),
              if (problem != null) ...[
                const SizedBox(height: 12),
                Text(
                  problem,
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: muted?.copyWith(color: theme.colorScheme.error),
                ),
              ],
            ],
          ),
        ),
      ),
    );
    if (picked == null) return card;
    return Semantics(
      selected: picked,
      child: Opacity(opacity: order.canBook ? 1 : 0.5, child: card),
    );
  }
}
