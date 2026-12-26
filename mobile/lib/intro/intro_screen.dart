import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:intl/intl.dart';

import '../core/brand.dart';
import '../core/theme.dart';
import '../orders/models.dart';
import '../orders/order_tile.dart';

/// Shown once, before the first sign-in.
class IntroScreen extends StatefulWidget {
  const IntroScreen({super.key, required this.onTurnOnAlerts, required this.onNotNow, required this.onDone});
  final Future<void> Function() onTurnOnAlerts;
  final VoidCallback onNotNow;
  final VoidCallback onDone;

  @override
  State<IntroScreen> createState() => _IntroScreenState();
}

class _IntroScreenState extends State<IntroScreen> {
  static const _pages = [
    (
      title: 'An order comes in. Your phone tells you.',
      body: 'PostBus chimes and vibrates for new orders from Shopify, WooCommerce and your PostBus store.',
      scene: _AlertScene.new,
    ),
    (
      title: 'Book it from where you are',
      body: 'Check the address and weight, then book with India Post. The tracking number appears on the same screen.',
      scene: _BookScene.new,
    ),
    (
      title: 'Turn on order alerts',
      body: 'Your phone will ask for permission. You can change the sound, vibration and quiet hours later in the app.',
      scene: _SettingsScene.new,
    ),
  ];

  final _controller = PageController();
  int _page = 0;
  bool _busy = false;

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  void _go(int page) => MediaQuery.disableAnimationsOf(context)
      ? _controller.jumpToPage(page)
      : _controller.animateToPage(page, duration: const Duration(milliseconds: 320), curve: Curves.easeOutCubic);

  Future<void> _turnOn() async {
    if (_busy) return;
    setState(() => _busy = true);
    try {
      await widget.onTurnOnAlerts();
    } catch (_) {
      // Settings in the app shows how to turn alerts on later.
    }
    if (mounted) widget.onDone();
  }

  @override
  Widget build(BuildContext context) {
    final last = _page == _pages.length - 1;
    return PopScope(
      canPop: _page == 0,
      onPopInvokedWithResult: (popped, _) {
        if (!popped) _go(_page - 1);
      },
      child: Scaffold(
        body: SafeArea(
          child: Column(children: [
            const Padding(
              padding: EdgeInsets.fromLTRB(24, 16, 24, 0),
              child: Align(alignment: Alignment.centerLeft, child: PostBusLogo(height: 40)),
            ),
            Expanded(
              child: PageView.builder(
                controller: _controller,
                itemCount: _pages.length,
                onPageChanged: (page) => setState(() => _page = page),
                itemBuilder: (context, index) {
                  final page = _pages[index];
                  return _Page(title: page.title, body: page.body, scene: page.scene(playing: index == _page));
                },
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(24, 8, 24, 12),
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 420),
                child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                  _Steps(count: _pages.length, current: _page),
                  const SizedBox(height: 20),
                  FilledButton(
                    onPressed: _busy ? null : (last ? _turnOn : () => _go(_page + 1)),
                    child: Text(last ? 'Turn on alerts' : 'Next'),
                  ),
                  const SizedBox(height: 4),
                  TextButton(
                    onPressed: _busy
                        ? null
                        : () {
                            if (last) widget.onNotNow();
                            widget.onDone();
                          },
                    child: Text(last ? 'Not now' : 'Skip to sign in'),
                  ),
                ]),
              ),
            ),
          ]),
        ),
      ),
    );
  }
}

class _Steps extends StatelessWidget {
  const _Steps({required this.count, required this.current});
  final int count, current;

  @override
  Widget build(BuildContext context) => Semantics(
        label: 'Page ${current + 1} of $count',
        child: Row(children: [
          for (var i = 0; i < count; i++)
            AnimatedContainer(
              duration: const Duration(milliseconds: 220),
              margin: const EdgeInsets.only(right: 6),
              width: i == current ? 24 : 8,
              height: 8,
              decoration: BoxDecoration(
                color: i == current ? brand : Theme.of(context).colorScheme.outlineVariant,
                borderRadius: BorderRadius.circular(4),
              ),
            ),
        ]),
      );
}

class _Page extends StatelessWidget {
  const _Page({required this.title, required this.body, required this.scene});
  final String title, body;
  final Widget scene;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return LayoutBuilder(
      builder: (context, box) => SingleChildScrollView(
        child: ConstrainedBox(
          constraints: BoxConstraints(minHeight: box.maxHeight),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            // The scene is a picture of the app: it is drawn at one size and shrinks to fit.
            ExcludeSemantics(
              child: IgnorePointer(
                child: SizedBox(
                  height: (box.maxHeight * 0.62).clamp(170, 420),
                  width: double.infinity,
                  child: ClipRect(
                    child: Stack(children: [
                      Positioned(
                        right: -130,
                        top: 0,
                        child: Transform.rotate(
                          angle: -0.14,
                          child: Postmark(
                            word: 'POSTBUS',
                            date: DateFormat('d MMM').format(DateTime.now()).toUpperCase(),
                            color: brand.withValues(alpha: 0.16),
                            size: 150,
                          ),
                        ),
                      ),
                      Align(
                        alignment: const Alignment(0, 0.6),
                        child: FittedBox(
                          fit: BoxFit.scaleDown,
                          child: MediaQuery.withNoTextScaling(
                            child: SizedBox(width: (box.maxWidth - 48).clamp(300, 420), height: 230, child: scene),
                          ),
                        ),
                      ),
                    ]),
                  ),
                ),
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(24, 8, 24, 8),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Semantics(
                  header: true,
                  child: Text(title,
                      style: theme.textTheme.headlineMedium
                          ?.copyWith(fontWeight: FontWeight.w700, height: 1.15, letterSpacing: -0.5)),
                ),
                const SizedBox(height: 10),
                Text(body,
                    style: theme.textTheme.bodyLarge?.copyWith(color: theme.colorScheme.onSurfaceVariant)),
              ]),
            ),
          ]),
        ),
      ),
    );
  }
}

/// Plays once each time its page comes on screen; shows the final picture when motion is turned off.
abstract class _Scene extends StatefulWidget {
  const _Scene({required this.playing});
  final bool playing;
  Duration get length;
  Widget paint(BuildContext context, double t);

  @override
  State<_Scene> createState() => _SceneState();
}

class _SceneState extends State<_Scene> with SingleTickerProviderStateMixin {
  late final _controller = AnimationController(vsync: this, duration: widget.length);

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _play();
  }

  @override
  void didUpdateWidget(_Scene old) {
    super.didUpdateWidget(old);
    if (old.playing != widget.playing) _play();
  }

  void _play() {
    if (MediaQuery.disableAnimationsOf(context)) {
      _controller.value = 1;
    } else if (widget.playing) {
      _controller.forward(from: 0);
    }
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) =>
      AnimatedBuilder(animation: _controller, builder: (context, _) => widget.paint(context, _controller.value));
}

double _part(double t, double from, double to, [Curve curve = Curves.easeOutCubic]) =>
    curve.transform(((t - from) / (to - from)).clamp(0, 1));

Order _sample(String number, String name, String city, int total, {bool booked = false, bool cod = true}) =>
    Order.fromJson({
      'id': number,
      'orderNumber': number,
      'status': booked ? 'BOOKED' : 'READY',
      'paymentStatus': cod ? 'COD' : 'PAID',
      'totalAmount': total,
      'createdAt': DateTime.now().toUtc().toIso8601String(),
      'shippingAddress': {'name': name, 'city': city},
    });

class _AlertScene extends _Scene {
  const _AlertScene({required super.playing});
  @override
  Duration get length => const Duration(milliseconds: 1700);

  @override
  Widget paint(BuildContext context, double t) {
    final scheme = Theme.of(context).colorScheme;
    final drop = _part(t, 0.1, 0.4);
    final buzz = _part(t, 0.4, 0.75, Curves.linear);
    final arrive = _part(t, 0.55, 0.9);
    return Stack(children: [
      Positioned(
        left: 0,
        right: 0,
        top: 104,
        child: Opacity(
          opacity: arrive,
          child: Transform.translate(
            offset: Offset(0, 24 * (1 - arrive)),
            child: OrderTile(order: _sample('#1042', 'Meera Nair', 'Kochi', 749), onTap: () {}),
          ),
        ),
      ),
      Positioned(
        left: 0,
        right: 0,
        top: 0,
        child: Opacity(
          opacity: drop,
          child: Transform.translate(
            offset: Offset(math.sin(buzz * math.pi * 10) * 4 * (1 - buzz), -60 * (1 - drop)),
            child: Container(
              padding: const EdgeInsets.all(14),
              decoration: BoxDecoration(
                color: scheme.surfaceContainerLowest,
                borderRadius: BorderRadius.circular(20),
                border: Border.all(color: scheme.outlineVariant),
                boxShadow: const [BoxShadow(color: Color(0x1F000000), blurRadius: 24, offset: Offset(0, 10))],
              ),
              child: Row(children: [
                const CircleAvatar(
                  radius: 20,
                  backgroundColor: brand,
                  child: Icon(Icons.notifications_active, color: Colors.white, size: 20),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    const Text('New order #1042', style: TextStyle(fontSize: 15, fontWeight: FontWeight.w700)),
                    const SizedBox(height: 2),
                    Text('Meera Nair · Kochi · ₹749 · COD',
                        style: TextStyle(fontSize: 13, color: scheme.onSurfaceVariant)),
                  ]),
                ),
              ]),
            ),
          ),
        ),
      ),
    ]);
  }
}

class _BookScene extends _Scene {
  const _BookScene({required super.playing});
  @override
  Duration get length => const Duration(milliseconds: 2000);

  @override
  Widget paint(BuildContext context, double t) {
    final scheme = Theme.of(context).colorScheme;
    final booked = t >= 0.5;
    final press = _part(t, 0.25, 0.32) - _part(t, 0.32, 0.42);
    final stamp = _part(t, 0.42, 0.52, Curves.easeInCubic);
    final number = _part(t, 0.6, 0.8);
    return Stack(clipBehavior: Clip.none, children: [
      Positioned(
        left: 0,
        right: 0,
        top: 16,
        child: OrderTile(order: _sample('#1042', 'Meera Nair', 'Kochi', 749, booked: booked), onTap: () {}),
      ),
      Positioned(
        left: 0,
        right: 0,
        top: 140,
        child: booked
            ? Opacity(
                opacity: number,
                child: Container(
                  height: 60,
                  padding: const EdgeInsets.symmetric(horizontal: 14),
                  alignment: Alignment.centerLeft,
                  decoration: BoxDecoration(
                    color: scheme.surfaceContainerLowest,
                    borderRadius: BorderRadius.circular(16),
                    border: Border.all(color: scheme.outlineVariant),
                  ),
                  child: const Text('EY123456789IN', style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700)),
                ),
              )
            : Transform.scale(
                scale: 1 - press * 0.04,
                child: Container(
                  height: 52,
                  alignment: Alignment.center,
                  decoration: BoxDecoration(color: brand, borderRadius: BorderRadius.circular(12)),
                  child: const Text('Book with India Post',
                      style: TextStyle(color: Colors.white, fontSize: 15, fontWeight: FontWeight.w600)),
                ),
              ),
      ),
      if (stamp > 0)
        Positioned(
          right: 6,
          top: 128,
          child: Opacity(
            opacity: stamp,
            child: Transform.rotate(
              angle: -0.22,
              child: Transform.scale(
                scale: 1.7 - 0.7 * stamp,
                child: Postmark(
                  word: 'BOOKED',
                  date: DateFormat('d MMM').format(DateTime.now()).toUpperCase(),
                  color: brand,
                  size: 108,
                  waves: false,
                ),
              ),
            ),
          ),
        ),
    ]);
  }
}

class _SettingsScene extends _Scene {
  const _SettingsScene({required super.playing});
  @override
  Duration get length => const Duration(milliseconds: 1200);

  @override
  Widget paint(BuildContext context, double t) => Center(
        child: Card(
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            for (final (index, (icon, label)) in const [
              (Icons.volume_up_outlined, 'Sound'),
              (Icons.vibration, 'Vibrate'),
              (Icons.bedtime_outlined, 'Quiet hours'),
            ].indexed)
              ListTile(
                leading: Icon(icon),
                title: Text(label),
                trailing: Switch(value: index < 2 && t > 0.35 + index * 0.25, onChanged: (_) {}),
              ),
          ]),
        ),
      );
}
