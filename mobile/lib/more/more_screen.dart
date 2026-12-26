import 'package:flutter/material.dart';

import '../core/ui.dart';

enum MorePage {
  tracking('Tracking', 'Where your parcels are', Icons.local_shipping_outlined, 'tracking.read'),
  packing('Packing', 'Scan labels to mark orders packed', Icons.qr_code_scanner, 'packing.scan'),
  inventory('Inventory', 'Products and stock', Icons.inventory_outlined, 'products.read'),
  wallet('Wallet', 'Balance, recharge and spending', Icons.account_balance_wallet_outlined, null),
  billing('Billing', 'Your plan, orders used and invoices', Icons.credit_card_outlined, null),
  settings('Alerts and account', 'Sound, quiet hours, sign out', Icons.settings_outlined, null);

  const MorePage(this.title, this.detail, this.icon, this.permission);
  final String title, detail;
  final IconData icon;

  /// What a member needs to open it; null when everyone may.
  final String? permission;
}

class MoreScreen extends StatelessWidget {
  const MoreScreen({super.key, required this.permissions, required this.onOpen, this.banner});
  final Set<String> permissions;
  final void Function(MorePage page) onOpen;
  final Widget? banner;

  static const _groups = [
    [MorePage.tracking, MorePage.packing, MorePage.inventory],
    [MorePage.wallet, MorePage.billing],
    [MorePage.settings],
  ];

  @override
  Widget build(BuildContext context) {
    final groups = [
      for (final group in _groups)
        [
          for (final page in group)
            if (page.permission == null || permissions.contains(page.permission)) page,
        ],
    ].where((group) => group.isNotEmpty);
    return Scaffold(
      appBar: AppBar(title: const Text('More')),
      body: Column(
        children: [
          ?banner,
          Expanded(
            child: ListView(
              padding: const EdgeInsets.fromLTRB(16, 16, 16, 32),
              children: [
                for (final group in groups)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 16),
                    child: Card(
                      clipBehavior: Clip.antiAlias,
                      child: Column(
                        children: [
                          for (final (index, page) in group.indexed) ...[
                            if (index > 0) const Divider(indent: 68),
                            ListTile(
                              minTileHeight: 68,
                              leading: IconTile(page.icon),
                              title: Text(page.title),
                              subtitle: Text(page.detail),
                              trailing: const Icon(Icons.chevron_right),
                              onTap: () => onOpen(page),
                            ),
                          ],
                        ],
                      ),
                    ),
                  ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}
