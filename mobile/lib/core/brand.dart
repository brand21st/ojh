import 'dart:math' as math;

import 'package:flutter/material.dart';

class PostBusLogo extends StatelessWidget {
  const PostBusLogo({super.key, this.height = 44});
  final double height;

  @override
  Widget build(BuildContext context) => Image.asset(
        Theme.of(context).brightness == Brightness.dark ? 'assets/logo_dark.webp' : 'assets/logo.webp',
        height: height,
        fit: BoxFit.contain,
        alignment: Alignment.centerLeft,
        semanticLabel: 'PostBus',
      );
}

/// A cancellation mark: a double ring with a word and a date, and wavy lines trailing off to the right.
class Postmark extends StatelessWidget {
  const Postmark({super.key, required this.word, required this.date, required this.color, this.size = 120, this.waves = true});
  final String word, date;
  final Color color;
  final double size;
  final bool waves;

  @override
  Widget build(BuildContext context) => ExcludeSemantics(
        child: CustomPaint(
          size: Size(waves ? size * 2.1 : size, size),
          painter: _PostmarkPainter(word, date, color, waves),
        ),
      );
}

class _PostmarkPainter extends CustomPainter {
  const _PostmarkPainter(this.word, this.date, this.color, this.waves);
  final String word, date;
  final Color color;
  final bool waves;

  @override
  void paint(Canvas canvas, Size size) {
    final ring = size.height;
    final center = Offset(ring / 2, ring / 2);
    final line = Paint()
      ..color = color
      ..style = PaintingStyle.stroke
      ..strokeWidth = ring * 0.025;
    canvas.drawCircle(center, ring * 0.485, line);
    canvas.drawCircle(center, ring * 0.40, line..strokeWidth = ring * 0.012);

    void text(String value, double fontSize, double y, FontWeight weight) {
      final painter = TextPainter(
        text: TextSpan(
          text: value,
          style: TextStyle(color: color, fontSize: fontSize, fontWeight: weight, letterSpacing: fontSize * 0.06, height: 1),
        ),
        textDirection: TextDirection.ltr,
      )..layout();
      painter.paint(canvas, Offset(center.dx - painter.width / 2, y - painter.height / 2));
      painter.dispose();
    }

    text(word, ring * 0.145, center.dy - ring * 0.05, FontWeight.w800);
    text(date, ring * 0.095, center.dy + ring * 0.12, FontWeight.w600);

    if (!waves) return;
    line.strokeWidth = ring * 0.022;
    for (var row = 0; row < 5; row++) {
      final y = ring * (0.22 + row * 0.14);
      final start = center.dx + math.sqrt(math.max(0, math.pow(ring * 0.5, 2) - math.pow(y - center.dy, 2))) + ring * 0.03;
      final path = Path();
      for (var x = start; x <= size.width; x += 2) {
        final point = Offset(x, y + math.sin((x - ring) / ring * math.pi * 4.4) * ring * 0.028);
        x == start ? path.moveTo(point.dx, point.dy) : path.lineTo(point.dx, point.dy);
      }
      canvas.drawPath(path, line);
    }
  }

  @override
  bool shouldRepaint(_PostmarkPainter old) =>
      old.word != word || old.date != date || old.color != color || old.waves != waves;
}
