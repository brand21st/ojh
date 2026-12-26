import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:intl/intl.dart';
import 'package:url_launcher/url_launcher.dart';

import '../core/api_client.dart';
import '../core/brand.dart';
import '../core/config.dart';
import '../core/theme.dart';
import 'session.dart';

class LoginScreen extends StatefulWidget {
  const LoginScreen({super.key, required this.session});
  final AppSession session;

  @override
  State<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends State<LoginScreen> {
  final _form = GlobalKey<FormState>();
  final _phone = TextEditingController();
  final _code = TextEditingController();
  final _email = TextEditingController();
  final _password = TextEditingController();
  bool _useEmail = false;
  bool _showPassword = false;
  bool _busy = false;
  String? _challengeId;
  Timer? _resendTimer;
  int _resendIn = 0;
  String? _error;

  @override
  void dispose() {
    _resendTimer?.cancel();
    for (final controller in [_phone, _code, _email, _password]) {
      controller.dispose();
    }
    super.dispose();
  }

  Future<void> _run(Future<void> Function() work) async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await work();
    } on ApiException catch (failure) {
      if (mounted) setState(() => _error = failure.message);
    } catch (_) {
      if (mounted) setState(() => _error = 'Could not sign in. Try again.');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _sendCode() => _run(() async {
        final sent = await widget.session.requestCode(_phone.text.trim());
        if (!mounted) return;
        setState(() {
          _challengeId = sent.id;
          _code.clear();
          _resendIn = sent.resendAfter;
        });
        _resendTimer?.cancel();
        _resendTimer = Timer.periodic(const Duration(seconds: 1), (timer) {
          setState(() => _resendIn--);
          if (_resendIn <= 0) timer.cancel();
        });
      });

  void _open(String path) =>
      launchUrl(Uri.parse('${AppConfig.apiBaseUrl}$path'), mode: LaunchMode.externalApplication);

  void _submit() {
    if (!_form.currentState!.validate()) return;
    FocusScope.of(context).unfocus();
    if (_useEmail) {
      _run(() async {
        await widget.session.signInWithPassword(_email.text, _password.text);
        TextInput.finishAutofillContext();
      });
    } else if (_challengeId == null) {
      _sendCode();
    } else {
      _run(() => widget.session.signInWithCode(
            challengeId: _challengeId!,
            phone: _phone.text.trim(),
            code: _code.text.trim(),
          ));
    }
  }

  void _switch(bool email) => setState(() {
        _useEmail = email;
        _challengeId = null;
        _error = null;
      });

  @override
  Widget build(BuildContext context) {
    final waitingForCode = !_useEmail && _challengeId != null;
    return PopScope(
      canPop: !waitingForCode,
      onPopInvokedWithResult: (popped, _) {
        if (!popped && !_busy) _switch(false);
      },
      child: Scaffold(
        body: Stack(children: [
          Positioned(
            right: -130,
            top: 28,
            child: Transform.rotate(
              angle: -0.14,
              child: Postmark(
                word: 'POSTBUS',
                date: DateFormat('d MMM').format(DateTime.now()).toUpperCase(),
                color: brand.withValues(alpha: 0.14),
                size: 150,
              ),
            ),
          ),
          SafeArea(
            child: LayoutBuilder(
              builder: (context, box) => SingleChildScrollView(
                child: ConstrainedBox(
                  constraints: BoxConstraints(minHeight: box.maxHeight),
                  child: Center(
                    child: ConstrainedBox(
                      constraints: BoxConstraints(maxWidth: 468, minHeight: box.maxHeight),
                      child: Padding(
                        padding: const EdgeInsets.fromLTRB(24, 16, 24, 12),
                        child: Form(
                          key: _form,
                          child: AutofillGroup(
                            child: Column(
                              mainAxisAlignment: MainAxisAlignment.spaceBetween,
                              crossAxisAlignment: CrossAxisAlignment.stretch,
                              children: [
                                Column(
                                  crossAxisAlignment: CrossAxisAlignment.stretch,
                                  children: waitingForCode ? _codeStep(context) : _signInStep(context),
                                ),
                                if (!waitingForCode)
                                  Padding(
                                    padding: const EdgeInsets.only(top: 24),
                                    child: TextButton(
                                      onPressed: () => _open('/register'),
                                      child: const Text('New to PostBus? Create an account', textAlign: TextAlign.center),
                                    ),
                                  ),
                              ],
                            ),
                          ),
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            ),
          ),
        ]),
      ),
    );
  }

  List<Widget> _heading(BuildContext context, String title, String body) {
    final theme = Theme.of(context);
    return [
      Semantics(
        header: true,
        child: Text(title,
            style: theme.textTheme.headlineMedium?.copyWith(fontWeight: FontWeight.w700, letterSpacing: -0.5)),
      ),
      const SizedBox(height: 8),
      Text(body, style: theme.textTheme.bodyLarge?.copyWith(color: theme.colorScheme.onSurfaceVariant)),
      const SizedBox(height: 28),
    ];
  }

  List<Widget> _signInStep(BuildContext context) => [
        const Align(alignment: Alignment.centerLeft, child: PostBusLogo(height: 40)),
        const SizedBox(height: 72),
        ..._heading(context, 'Welcome back', 'Sign in to see your orders and book them.'),
        SegmentedButton<bool>(
          showSelectedIcon: false,
          style: SegmentedButton.styleFrom(
            minimumSize: const Size(0, 48),
            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
          ),
          segments: const [
            ButtonSegment(value: false, label: Text('WhatsApp')),
            ButtonSegment(value: true, label: Text('Email')),
          ],
          selected: {_useEmail},
          onSelectionChanged: _busy ? null : (value) => _switch(value.single),
        ),
        const SizedBox(height: 20),
        if (_useEmail) ...[
          TextFormField(
            key: const ValueKey('email'),
            controller: _email,
            decoration: const InputDecoration(labelText: 'Email'),
            keyboardType: TextInputType.emailAddress,
            textInputAction: TextInputAction.next,
            autofillHints: const [AutofillHints.username],
            autocorrect: false,
            validator: (value) => (value ?? '').contains('@') ? null : 'Enter your email.',
          ),
          const SizedBox(height: 12),
          TextFormField(
            key: const ValueKey('password'),
            controller: _password,
            decoration: InputDecoration(
              labelText: 'Password',
              suffixIcon: IconButton(
                tooltip: _showPassword ? 'Hide password' : 'Show password',
                icon: Icon(_showPassword ? Icons.visibility_off : Icons.visibility),
                onPressed: () => setState(() => _showPassword = !_showPassword),
              ),
            ),
            obscureText: !_showPassword,
            autofillHints: const [AutofillHints.password],
            onFieldSubmitted: (_) => _submit(),
            validator: (value) => (value ?? '').isEmpty ? 'Enter your password.' : null,
          ),
          Align(
            alignment: Alignment.centerRight,
            child: TextButton(onPressed: () => _open('/forgot-password'), child: const Text('Forgot password?')),
          ),
        ] else ...[
          TextFormField(
            key: const ValueKey('phone'),
            controller: _phone,
            decoration: const InputDecoration(
              labelText: 'WhatsApp number',
              prefixText: '+91 ',
              helperText: 'We send a 6-digit code to this number.',
            ),
            keyboardType: TextInputType.phone,
            autofillHints: const [AutofillHints.telephoneNumberNational],
            inputFormatters: [FilteringTextInputFormatter.digitsOnly, LengthLimitingTextInputFormatter(10)],
            onFieldSubmitted: (_) => _submit(),
            validator: (value) =>
                RegExp(r'^[6-9]\d{9}$').hasMatch(value ?? '') ? null : 'Enter your 10-digit WhatsApp number.',
          ),
          const SizedBox(height: 16),
        ],
        ..._errorLine(context),
        _submitButton(_useEmail ? 'Sign in' : 'Send code on WhatsApp'),
      ];

  List<Widget> _codeStep(BuildContext context) => [
        Align(
          alignment: Alignment.centerLeft,
          child: IconButton(
            tooltip: 'Use another number',
            icon: const Icon(Icons.arrow_back),
            onPressed: _busy ? null : () => _switch(false),
          ),
        ),
        const SizedBox(height: 64),
        ..._heading(context, 'Enter the code', 'We sent it to +91 ${_phone.text.trim()} on WhatsApp.'),
        _CodeField(controller: _code, onChanged: (value) {
          if (value.length == 6) _submit();
        }),
        const SizedBox(height: 20),
        ..._errorLine(context),
        _submitButton('Sign in'),
        const SizedBox(height: 4),
        TextButton(
          onPressed: _busy || _resendIn > 0 ? null : _sendCode,
          child: Text(_resendIn > 0 ? 'Send the code again in $_resendIn s' : 'Send the code again'),
        ),
      ];

  List<Widget> _errorLine(BuildContext context) => [
        if (_error != null) ...[
          Semantics(
            liveRegion: true,
            child: Text(_error!, style: TextStyle(color: Theme.of(context).colorScheme.error)),
          ),
          const SizedBox(height: 16),
        ],
      ];

  Widget _submitButton(String label) => FilledButton(
        onPressed: _busy ? null : _submit,
        child: _busy
            ? const SizedBox.square(dimension: 20, child: CircularProgressIndicator(strokeWidth: 2))
            : Text(label),
      );
}

/// Six boxes drawn over one real text field, so paste, autofill and screen readers keep working.
class _CodeField extends StatefulWidget {
  const _CodeField({required this.controller, required this.onChanged});
  final TextEditingController controller;
  final ValueChanged<String> onChanged;

  @override
  State<_CodeField> createState() => _CodeFieldState();
}

class _CodeFieldState extends State<_CodeField> {
  final _focus = FocusNode();

  @override
  void dispose() {
    _focus.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return FormField<String>(
      validator: (_) => widget.controller.text.length == 6 ? null : 'Enter all 6 digits.',
      builder: (field) => Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Stack(children: [
          ExcludeSemantics(
            child: ListenableBuilder(
              listenable: Listenable.merge([widget.controller, _focus]),
              builder: (context, _) {
                final code = widget.controller.text;
                return Row(children: [
                  for (var i = 0; i < 6; i++) ...[
                    if (i > 0) const SizedBox(width: 8),
                    Expanded(
                      child: Container(
                        height: 60,
                        alignment: Alignment.center,
                        decoration: BoxDecoration(
                          color: scheme.surfaceContainerLowest,
                          borderRadius: BorderRadius.circular(12),
                          border: _focus.hasFocus && i == code.length.clamp(0, 5)
                              ? Border.all(color: scheme.onSurface, width: 2)
                              : Border.all(color: field.hasError ? scheme.error : scheme.outline),
                        ),
                        child: MediaQuery.withClampedTextScaling(
                          maxScaleFactor: 1.3,
                          child: Text(i < code.length ? code[i] : '',
                              style: const TextStyle(fontSize: 24, fontWeight: FontWeight.w700)),
                        ),
                      ),
                    ),
                  ],
                ]);
              },
            ),
          ),
          Positioned.fill(
            child: Semantics(
              label: '6-digit code',
              child: TextField(
                key: const ValueKey('code'),
                controller: widget.controller,
                focusNode: _focus,
                autofocus: true,
                showCursor: false,
                expands: true,
                maxLines: null,
                style: const TextStyle(color: Colors.transparent),
                decoration: const InputDecoration(border: InputBorder.none, enabledBorder: InputBorder.none, focusedBorder: InputBorder.none, filled: false),
                keyboardType: TextInputType.number,
                autofillHints: const [AutofillHints.oneTimeCode],
                inputFormatters: [FilteringTextInputFormatter.digitsOnly, LengthLimitingTextInputFormatter(6)],
                onChanged: widget.onChanged,
              ),
            ),
          ),
        ]),
        if (field.hasError) ...[
          const SizedBox(height: 8),
          Text(field.errorText!, style: TextStyle(color: scheme.error, fontSize: 13)),
        ],
      ]),
    );
  }
}
