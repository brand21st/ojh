import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

/// PostBus rose. Kept for the one main action on a screen, so it always means "do this".
const brand = Color(0xFFE11D48);

/// The dark block that carries the number to act on.
const navy = Color(0xFF0F1B33);

/// What a state means, apart from which screen shows it.
enum Tone {
  info(Color(0xFFE8EFFE), Color(0xFF1D4ED8), Color(0xFF1B2F5C), Color(0xFFB4CBFF)),
  warn(Color(0xFFFEF3D7), Color(0xFF8A4B08), Color(0xFF3D2C0C), Color(0xFFFBD47A)),
  moving(Color(0xFFDFF5F7), Color(0xFF0B6274), Color(0xFF0C3742), Color(0xFF7FE0EE)),
  good(Color(0xFFE2F7EB), Color(0xFF076A43), Color(0xFF0E3829), Color(0xFF7EE2B0)),
  bad(Color(0xFFFDE8E8), Color(0xFFB01C1C), Color(0xFF47191D), Color(0xFFFDB4B4)),
  quiet(Color(0xFFEDF0F5), Color(0xFF475569), Color(0xFF263349), Color(0xFFCBD5E1));

  const Tone(this._back, this._ink, this._backDark, this._inkDark);
  final Color _back, _ink, _backDark, _inkDark;

  Color back(Brightness brightness) => brightness == Brightness.dark ? _backDark : _back;
  Color ink(Brightness brightness) => brightness == Brightness.dark ? _inkDark : _ink;
}

/// See-through phone bars, so a screen's own colour runs to the edge of the glass.
SystemUiOverlayStyle systemBars(Brightness brightness) {
  final dark = brightness == Brightness.dark;
  return (dark ? SystemUiOverlayStyle.light : SystemUiOverlayStyle.dark).copyWith(
    statusBarColor: Colors.transparent,
    systemNavigationBarColor: Colors.transparent,
    systemNavigationBarContrastEnforced: false,
    systemNavigationBarIconBrightness: dark ? Brightness.light : Brightness.dark,
  );
}

ThemeData buildTheme(Brightness brightness) {
  final dark = brightness == Brightness.dark;
  final ink = dark ? const Color(0xFFF1F5F9) : const Color(0xFF0F172A);
  final muted = dark ? const Color(0xFFA9B5C7) : const Color(0xFF536074);
  final card = dark ? const Color(0xFF141E31) : Colors.white;
  final page = dark ? const Color(0xFF0A111F) : const Color(0xFFF4F6F9);
  final line = dark ? const Color(0xFF263349) : const Color(0xFFE1E6ED);
  final scheme = ColorScheme.fromSeed(seedColor: brand, brightness: brightness).copyWith(
    primary: dark ? const Color(0xFFFF8FA3) : const Color(0xFFC8143C),
    onPrimary: dark ? const Color(0xFF3F0413) : Colors.white,
    secondary: ink,
    onSecondary: dark ? const Color(0xFF0F172A) : Colors.white,
    secondaryContainer: line,
    onSecondaryContainer: ink,
    error: Tone.bad.ink(brightness),
    onError: dark ? const Color(0xFF3B0A0A) : Colors.white,
    errorContainer: Tone.bad.back(brightness),
    onErrorContainer: Tone.bad.ink(brightness),
    surface: page,
    surfaceContainerLowest: card,
    surfaceContainerLow: card,
    surfaceContainer: card,
    surfaceContainerHigh: card,
    surfaceContainerHighest: line,
    onSurface: ink,
    onSurfaceVariant: muted,
    outline: dark ? const Color(0xFF6B7A93) : const Color(0xFF8592A6),
    outlineVariant: line,
    surfaceTint: Colors.transparent,
  );
  final shape = RoundedRectangleBorder(borderRadius: BorderRadius.circular(12));
  OutlineInputBorder edge(Color color, [double width = 1]) => OutlineInputBorder(
    borderRadius: BorderRadius.circular(12),
    borderSide: BorderSide(color: color, width: width),
  );
  WidgetStateProperty<Color?> chosen(Color? on, Color? off) =>
      WidgetStateProperty.resolveWith((states) => states.contains(WidgetState.selected) ? on : off);

  final base = ThemeData(brightness: brightness).textTheme.apply(bodyColor: ink, displayColor: ink);
  final label = TextStyle(
    fontFamily: base.labelLarge?.fontFamily,
    fontSize: 15,
    fontWeight: FontWeight.w600,
    letterSpacing: 0,
  );
  final text = base.copyWith(
    headlineMedium: base.headlineMedium?.copyWith(fontWeight: FontWeight.w700, letterSpacing: -0.5),
    titleLarge: base.titleLarge?.copyWith(fontSize: 20, fontWeight: FontWeight.w700, letterSpacing: -0.2),
    titleMedium: base.titleMedium?.copyWith(fontSize: 16, fontWeight: FontWeight.w700, letterSpacing: -0.1),
    titleSmall: base.titleSmall?.copyWith(fontSize: 14, fontWeight: FontWeight.w600, letterSpacing: 0),
    bodyLarge: base.bodyLarge?.copyWith(letterSpacing: 0),
    bodyMedium: base.bodyMedium?.copyWith(fontSize: 15, height: 1.4, letterSpacing: 0),
    bodySmall: base.bodySmall?.copyWith(fontSize: 13, height: 1.35, letterSpacing: 0, color: muted),
  );

  return ThemeData(
    colorScheme: scheme,
    textTheme: text,
    scaffoldBackgroundColor: page,
    dividerTheme: DividerThemeData(color: line, thickness: 1, space: 1),
    appBarTheme: AppBarTheme(
      backgroundColor: card,
      surfaceTintColor: Colors.transparent,
      scrolledUnderElevation: 0,
      centerTitle: false,
      titleTextStyle: text.titleLarge,
      iconTheme: IconThemeData(color: ink),
      actionsIconTheme: IconThemeData(color: muted),
      shape: Border(bottom: BorderSide(color: line)),
      systemOverlayStyle: systemBars(brightness),
    ),
    tabBarTheme: TabBarThemeData(
      labelColor: ink,
      unselectedLabelColor: muted,
      labelStyle: label,
      unselectedLabelStyle: label.copyWith(fontWeight: FontWeight.w500),
      indicatorColor: brand,
      indicatorSize: TabBarIndicatorSize.label,
      dividerColor: line,
    ),
    navigationBarTheme: NavigationBarThemeData(
      backgroundColor: card,
      elevation: 0,
      height: 68,
      indicatorColor: dark ? const Color(0xFF47142A) : const Color(0xFFFDE6EB),
      iconTheme: WidgetStateProperty.resolveWith(
        (states) => IconThemeData(color: states.contains(WidgetState.selected) ? scheme.primary : muted),
      ),
      labelTextStyle: WidgetStateProperty.resolveWith(
        (states) => label.copyWith(
          fontSize: 12,
          fontWeight: states.contains(WidgetState.selected) ? FontWeight.w700 : FontWeight.w500,
          color: states.contains(WidgetState.selected) ? ink : muted,
        ),
      ),
    ),
    cardTheme: CardThemeData(
      elevation: 0,
      margin: EdgeInsets.zero,
      color: card,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(14),
        side: BorderSide(color: line),
      ),
    ),
    listTileTheme: ListTileThemeData(
      iconColor: muted,
      selectedColor: ink,
      titleTextStyle: text.bodyMedium?.copyWith(fontWeight: FontWeight.w600),
      subtitleTextStyle: text.bodySmall,
    ),
    inputDecorationTheme: InputDecorationTheme(
      filled: true,
      fillColor: card,
      errorMaxLines: 3,
      hintStyle: TextStyle(color: muted),
      labelStyle: TextStyle(color: muted),
      // Focus is dark, not rose, so it is never mistaken for a mistake in the field.
      floatingLabelStyle: WidgetStateTextStyle.resolveWith(
        (states) => TextStyle(color: states.contains(WidgetState.error) ? scheme.error : ink),
      ),
      border: edge(scheme.outline),
      enabledBorder: edge(scheme.outline),
      disabledBorder: edge(line),
      focusedBorder: edge(ink, 2),
      errorBorder: edge(scheme.error),
      focusedErrorBorder: edge(scheme.error, 2),
    ),
    textSelectionTheme: TextSelectionThemeData(
      cursorColor: ink,
      selectionHandleColor: brand,
      selectionColor: brand.withValues(alpha: 0.22),
    ),
    filledButtonTheme: FilledButtonThemeData(
      style: FilledButton.styleFrom(
        minimumSize: const Size(64, 52),
        shape: shape,
        backgroundColor: brand,
        foregroundColor: Colors.white,
        textStyle: label.copyWith(fontSize: 16),
      ),
    ),
    outlinedButtonTheme: OutlinedButtonThemeData(
      style: OutlinedButton.styleFrom(
        minimumSize: const Size(64, 48),
        shape: shape,
        backgroundColor: card,
        foregroundColor: ink,
        side: BorderSide(color: scheme.outline.withValues(alpha: 0.6)),
        textStyle: label,
      ),
    ),
    textButtonTheme: TextButtonThemeData(
      style: TextButton.styleFrom(textStyle: label, shape: shape),
    ),
    floatingActionButtonTheme: FloatingActionButtonThemeData(
      backgroundColor: brand,
      foregroundColor: Colors.white,
      elevation: 3,
      highlightElevation: 4,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
      extendedTextStyle: label,
    ),
    segmentedButtonTheme: SegmentedButtonThemeData(
      style: ButtonStyle(
        minimumSize: const WidgetStatePropertyAll(Size(0, 48)),
        shape: WidgetStatePropertyAll(shape),
        side: WidgetStatePropertyAll(BorderSide(color: scheme.outline.withValues(alpha: 0.6))),
        textStyle: WidgetStatePropertyAll(label),
        backgroundColor: chosen(scheme.secondary, card),
        foregroundColor: chosen(scheme.onSecondary, ink),
      ),
    ),
    chipTheme: ChipThemeData(
      backgroundColor: card,
      selectedColor: scheme.secondary,
      checkmarkColor: scheme.onSecondary,
      side: BorderSide(color: scheme.outline.withValues(alpha: 0.6)),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 8),
      labelStyle: label.copyWith(
        fontSize: 14,
        color: WidgetStateColor.resolveWith(
          (states) => states.contains(WidgetState.selected) ? scheme.onSecondary : ink,
        ),
      ),
    ),
    switchTheme: SwitchThemeData(
      thumbColor: chosen(Colors.white, scheme.outline),
      trackColor: chosen(const Color(0xFF0B8457), line),
      trackOutlineColor: chosen(Colors.transparent, scheme.outline),
    ),
    progressIndicatorTheme: ProgressIndicatorThemeData(color: brand, linearTrackColor: line),
    snackBarTheme: SnackBarThemeData(
      behavior: SnackBarBehavior.floating,
      backgroundColor: scheme.secondary,
      contentTextStyle: text.bodyMedium?.copyWith(color: scheme.onSecondary),
      shape: shape,
    ),
    dialogTheme: DialogThemeData(
      backgroundColor: card,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(20)),
      titleTextStyle: text.titleLarge,
      contentTextStyle: text.bodyMedium,
    ),
    bottomSheetTheme: BottomSheetThemeData(
      backgroundColor: card,
      surfaceTintColor: Colors.transparent,
      dragHandleColor: scheme.outline,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(24))),
    ),
  );
}

void showMessage(BuildContext context, String message) {
  ScaffoldMessenger.of(context)
    ..hideCurrentSnackBar()
    ..showSnackBar(SnackBar(content: Text(message)));
}
