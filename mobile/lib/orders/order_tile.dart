import 'package:flutter/material.dart';
import 'package:intl/intl.dart';

import '../core/theme.dart';
import 'models.dart';

class StageChip extends StatelessWidget {
  const StageChip(this.stage, {super.key});
  final OrderStage stage;

  @override
  Widget build(BuildContext context) {
    final dark = Theme.of(context).brightness == Brightness.dark;
    final (label, icon, color) = switch (stage) {
      OrderStage.toBook => ('To book', Icons.inventory_2_outlined, brand),
      OrderStage.booking => ('Booking', Icons.sync, const Color(0xFFB45309)),
      OrderStage.booked => ('Booked', Icons.check_circle_outline, const Color(0xFF047857)),
      OrderStage.delivered => ('Delivered', Icons.home_outlined, const Color(0xFF047857)),
      OrderStage.failed => ('Needs a fix', Icons.error_outline, const Color(0xFFB91C1C)),
      OrderStage.cancelled => ('Cancelled', Icons.block, const Color(0xFF52525B)),
    };
    final ink = dark ? Color.lerp(color, Colors.white, 0.55)! : color;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
      decoration: BoxDecoration(
        color: color.withValues(alpha: dark ? 0.25 : 0.1),
        borderRadius: BorderRadius.circular(99),
      ),
      child: Row(mainAxisSize: MainAxisSize.min, children: [
        Icon(icon, size: 14, color: ink),
        const SizedBox(width: 4),
        Text(label, style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: ink)),
      ]),
    );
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
  const OrderTile({super.key, required this.order, required this.onTap});
  final Order order;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final muted = TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant, fontSize: 13);
    return Card(
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.all(14),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Row(children: [
              Expanded(
                child: Text(order.number,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 16)),
              ),
              const SizedBox(width: 8),
              StageChip(order.stage),
            ]),
            const SizedBox(height: 6),
            Text([order.displayName, ?order.address?.city].join(', '), maxLines: 1, overflow: TextOverflow.ellipsis),
            const SizedBox(height: 6),
            Row(children: [
              Text(formatMoney(order.total), style: const TextStyle(fontWeight: FontWeight.w600)),
              Text(' · ${order.paymentLabel}', style: muted),
              const Spacer(),
              if (order.createdAt != null) Text(timeAgo(order.createdAt!), style: muted),
            ]),
            if (order.stage == OrderStage.failed && order.shipment?.lastError != null) ...[
              const SizedBox(height: 8),
              Text(order.shipment!.lastError!,
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(color: Theme.of(context).colorScheme.error, fontSize: 13)),
            ],
          ]),
        ),
      ),
    );
  }
}
