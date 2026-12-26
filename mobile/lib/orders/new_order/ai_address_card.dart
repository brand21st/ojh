import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:uuid/uuid.dart';

import '../../core/api_client.dart';
import '../models.dart';
import 'new_order_api.dart';

/// Paste what the customer wrote; AI sorts it into the address fields.
class AiAddressCard extends StatefulWidget {
  const AiAddressCard({super.key, required this.read, required this.onFound});
  final Future<AiAddress> Function(String text, String key) read;
  final void Function(Address found) onFound;

  @override
  State<AiAddressCard> createState() => _AiAddressCardState();
}

class _AiAddressCardState extends State<AiAddressCard> {
  final _text = TextEditingController();
  bool _reading = false, _failed = false;
  String? _message;

  /// The text and key of a request whose answer was lost. Sending the same key again is not charged again.
  (String text, String key)? _lost;

  @override
  void initState() {
    super.initState();
    _text.addListener(() => setState(() {}));
  }

  @override
  void dispose() {
    _text.dispose();
    super.dispose();
  }

  Future<void> _paste() async {
    final copied = (await Clipboard.getData(Clipboard.kTextPlain))?.text?.trim() ?? '';
    if (mounted && copied.isNotEmpty) _text.text = copied.length > 4000 ? copied.substring(0, 4000) : copied;
  }

  Future<void> _read() async {
    final text = _text.text.trim();
    final key = _lost?.$1 == text ? _lost!.$2 : const Uuid().v4();
    FocusScope.of(context).unfocus();
    setState(() {
      _reading = true;
      _message = null;
    });
    var failed = true;
    String message;
    try {
      final answer = await widget.read(text, key);
      if (!mounted) return;
      _lost = null;
      final found = answer.address;
      if (found.oneLine.isEmpty && found.name == null && found.phone == null) {
        message = 'No address found in that text. Type it below.';
      } else {
        widget.onFound(found);
        _text.clear();
        failed = false;
        message = 'Filled. Check it before saving. ${answer.creditsLeft} AI credits left.';
      }
    } on ApiException catch (failure) {
      _lost = failure.outcomeUnknown ? (text, key) : null;
      message = failure.message;
    }
    if (!mounted) return;
    setState(() {
      _reading = false;
      _failed = failed;
      _message = message;
    });
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Card(
      margin: EdgeInsets.zero,
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                const Icon(Icons.auto_awesome_outlined, size: 20),
                const SizedBox(width: 8),
                Expanded(child: Text("Paste the customer's message", style: theme.textTheme.titleMedium)),
                TextButton(onPressed: _reading ? null : _paste, child: const Text('Paste')),
              ],
            ),
            const SizedBox(height: 8),
            TextField(
              controller: _text,
              enabled: !_reading,
              minLines: 2,
              maxLines: 5,
              inputFormatters: [LengthLimitingTextInputFormatter(4000)],
              decoration: const InputDecoration(hintText: 'Name, address, PIN code, mobile number'),
            ),
            const SizedBox(height: 12),
            FilledButton(
              // Dark, because booking is this screen's one main action.
              style: FilledButton.styleFrom(
                minimumSize: const Size(64, 48),
                backgroundColor: theme.colorScheme.secondary,
                foregroundColor: theme.colorScheme.onSecondary,
              ),
              onPressed: _reading || _text.text.trim().isEmpty ? null : _read,
              child: Text(_reading ? 'Reading' : 'Fill with AI'),
            ),
            if (_message != null)
              Padding(
                padding: const EdgeInsets.only(top: 8),
                child: Text(
                  _message!,
                  style: TextStyle(color: _failed ? theme.colorScheme.error : theme.colorScheme.onSurfaceVariant),
                ),
              ),
          ],
        ),
      ),
    );
  }
}
