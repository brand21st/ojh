import 'package:flutter/material.dart';

/// A titled card, with an Edit button when it can be changed.
class Section extends StatelessWidget {
  const Section({super.key, required this.title, required this.child, this.icon, this.onEdit});
  final String title;
  final IconData? icon;
  final Widget child;
  final VoidCallback? onEdit;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Card(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 4, 16, 16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            ConstrainedBox(
              constraints: const BoxConstraints(minHeight: 48),
              child: Row(
                children: [
                  if (icon != null) ...[
                    Icon(icon, size: 20, color: theme.colorScheme.onSurfaceVariant),
                    const SizedBox(width: 8),
                  ],
                  Expanded(
                    child: Semantics(header: true, child: Text(title, style: theme.textTheme.titleMedium)),
                  ),
                  if (onEdit != null) TextButton(onPressed: onEdit, child: const Text('Edit')),
                ],
              ),
            ),
            child,
          ],
        ),
      ),
    );
  }
}
