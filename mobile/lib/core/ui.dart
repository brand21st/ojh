import 'package:flutter/material.dart';

import 'theme.dart';

/// Numbers that line up under each other and do not jump while they change.
const steadyDigits = [FontFeature.tabularFigures()];

class StatusPill extends StatelessWidget {
  const StatusPill(this.label, {super.key, this.tone = Tone.quiet, this.icon});
  final String label;
  final Tone tone;
  final IconData? icon;

  @override
  Widget build(BuildContext context) {
    final brightness = Theme.of(context).brightness, ink = tone.ink(brightness);
    return Container(
      // Leaves room for the title beside it, even on a small phone with large text.
      constraints: const BoxConstraints(maxWidth: 176),
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
      decoration: BoxDecoration(color: tone.back(brightness), borderRadius: BorderRadius.circular(8)),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (icon != null) ...[Icon(icon, size: 14, color: ink), const SizedBox(width: 4)],
          Flexible(
            child: Text(
              label,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(fontSize: 12, height: 1.3, fontWeight: FontWeight.w600, color: ink),
            ),
          ),
        ],
      ),
    );
  }
}

/// A small tinted square that carries an icon beside its words.
class IconTile extends StatelessWidget {
  const IconTile(this.icon, {super.key, this.tone = Tone.quiet, this.size = 40});
  final IconData icon;
  final Tone tone;
  final double size;

  @override
  Widget build(BuildContext context) {
    final brightness = Theme.of(context).brightness;
    return Container(
      width: size,
      height: size,
      decoration: BoxDecoration(color: tone.back(brightness), borderRadius: BorderRadius.circular(size / 4)),
      child: Icon(icon, size: size / 2, color: tone.ink(brightness)),
    );
  }
}

/// An empty list or a problem, with what to do about it.
class Notice extends StatelessWidget {
  const Notice(this.message, {super.key, this.icon = Icons.inbox_outlined, this.onRetry});
  final String message;
  final IconData icon;
  final VoidCallback? onRetry;

  @override
  Widget build(BuildContext context) => Center(
    child: SingleChildScrollView(
      padding: const EdgeInsets.all(24),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          IconTile(icon, size: 64),
          const SizedBox(height: 16),
          ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 300),
            child: Text(message, textAlign: TextAlign.center),
          ),
          if (onRetry != null) ...[
            const SizedBox(height: 16),
            OutlinedButton(onPressed: onRetry, child: const Text('Try again')),
          ],
        ],
      ),
    ),
  );
}

/// A grey shape where content is about to appear.
class Skeleton extends StatelessWidget {
  const Skeleton({super.key, required this.height});
  final double height;

  @override
  Widget build(BuildContext context) => Semantics(
    label: 'Loading',
    child: Container(
      height: height,
      decoration: BoxDecoration(
        color: Theme.of(context).colorScheme.outlineVariant.withValues(alpha: 0.6),
        borderRadius: BorderRadius.circular(14),
      ),
    ),
  );
}

class SkeletonList extends StatelessWidget {
  const SkeletonList({super.key, this.height = 116});
  final double height;

  @override
  Widget build(BuildContext context) => ListView.separated(
    physics: const NeverScrollableScrollPhysics(),
    padding: const EdgeInsets.all(16),
    itemCount: 6,
    separatorBuilder: (_, _) => const SizedBox(height: 12),
    itemBuilder: (_, _) => Skeleton(height: height),
  );
}

/// Buttons fixed under a page, set apart from what scrolls behind them.
class BottomBar extends StatelessWidget {
  const BottomBar({super.key, required this.child});
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return DecoratedBox(
      decoration: BoxDecoration(
        color: scheme.surfaceContainerLowest,
        border: Border(top: BorderSide(color: scheme.outlineVariant)),
      ),
      child: SafeArea(minimum: const EdgeInsets.fromLTRB(16, 12, 16, 12), top: false, child: child),
    );
  }
}
