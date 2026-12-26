import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../core/api_client.dart';
import '../core/theme.dart';
import '../core/ui.dart';
import 'new_order/draft.dart';
import 'new_order/new_order_api.dart';

const _standard = [
  (name: 'Small Box', length: 15, width: 10, height: 5),
  (name: 'Medium Box', length: 20, width: 15, height: 10),
  (name: 'Apparel / Polybag', length: 25, width: 20, height: 5),
  (name: 'Large Box', length: 30, width: 25, height: 15),
];
const _maxPresets = 12;

/// Chooses the parcel's box: a saved size, a standard one or the seller's own numbers.
Future<ParcelBox?> showBoxPicker(
  BuildContext context, {
  required NewOrderApi api,
  ParcelBox? current,
  required int suggestedWeight,
  required List<String> services,
  required String serviceCode,
}) => showModalBottomSheet<ParcelBox>(
  context: context,
  isScrollControlled: true,
  useSafeArea: true,
  showDragHandle: true,
  builder: (_) => _BoxPicker(
    api: api,
    current: current,
    suggestedWeight: suggestedWeight,
    services: services,
    serviceCode: serviceCode,
  ),
);

String _short(num value) => value == value.roundToDouble() ? '${value.round()}' : '$value';

class _BoxPicker extends StatefulWidget {
  const _BoxPicker({
    required this.api,
    required this.current,
    required this.suggestedWeight,
    required this.services,
    required this.serviceCode,
  });
  final NewOrderApi api;
  final ParcelBox? current;
  final int suggestedWeight;
  final List<String> services;
  final String serviceCode;

  @override
  State<_BoxPicker> createState() => _BoxPickerState();
}

class _BoxPickerState extends State<_BoxPicker> {
  final _weight = TextEditingController(), _length = TextEditingController();
  final _width = TextEditingController(), _height = TextEditingController();
  late String _service = widget.current?.serviceCode ?? widget.serviceCode;
  String? _presetId, _error, _loadError;
  List<BoxPreset>? _presets;
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    final current = widget.current;
    if (current != null) {
      _show(current);
    } else if (widget.suggestedWeight > 0) {
      _weight.text = '${widget.suggestedWeight}';
    }
    _load();
  }

  @override
  void dispose() {
    for (final field in [_weight, _length, _width, _height]) {
      field.dispose();
    }
    super.dispose();
  }

  void _show(ParcelBox box) {
    _weight.text = box.weightGrams > 0 ? '${box.weightGrams}' : '';
    _length.text = _short(box.lengthCm);
    _width.text = _short(box.widthCm);
    _height.text = _short(box.heightCm);
    _presetId = box.presetId;
    if (widget.services.contains(box.serviceCode)) _service = box.serviceCode;
    _error = null;
  }

  ParcelBox get _box {
    num read(TextEditingController field) => num.tryParse(field.text) ?? 0;
    return ParcelBox(
      weightGrams: read(_weight).round(),
      lengthCm: read(_length),
      widthCm: read(_width),
      heightCm: read(_height),
      serviceCode: _service,
      presetId: _presetId,
    );
  }

  Future<void> _load() async {
    setState(() => _loadError = null);
    try {
      final presets = await widget.api.presets();
      if (mounted) setState(() => _presets = presets);
    } on ApiException catch (failure) {
      if (mounted) setState(() => _loadError = failure.message);
    }
  }

  void _use() {
    final box = _box, problem = box.problem;
    if (problem != null) {
      setState(() => _error = problem);
      return;
    }
    if (box.presetId != null) widget.api.usedPreset(box.presetId!);
    Navigator.pop(context, box);
  }

  Future<void> _change(Future<void> Function() work) async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await work();
    } on ApiException catch (failure) {
      if (mounted) setState(() => _error = failure.message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _save() async {
    final box = _box, problem = box.problem;
    if (problem != null) {
      setState(() => _error = problem);
      return;
    }
    final name = await showDialog<String>(context: context, builder: (_) => const _NameDialog());
    if (name == null || !mounted) return;
    await _change(() async {
      final saved = await widget.api.savePreset(name, box);
      if (!mounted) return;
      setState(() {
        _presets = [saved, ...?_presets];
        _show(saved.box);
      });
    });
  }

  Future<void> _remove(BoxPreset preset) async {
    final agreed = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text('Remove "${preset.name}"?'),
        content: const Text('Your whole team uses this list.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Keep')),
          TextButton(onPressed: () => Navigator.pop(context, true), child: const Text('Remove')),
        ],
      ),
    );
    if (agreed != true || !mounted) return;
    await _change(() async {
      await widget.api.deletePreset(preset.id);
      if (!mounted) return;
      setState(() {
        _presets = _presets?.where((other) => other.id != preset.id).toList();
        if (_presetId == preset.id) _presetId = null;
      });
    });
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context), presets = _presets;
    final heading = theme.textTheme.titleSmall;
    return Padding(
      padding: EdgeInsets.fromLTRB(24, 0, 24, MediaQuery.viewInsetsOf(context).bottom + 16),
      child: SingleChildScrollView(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text('Box', style: theme.textTheme.titleLarge),
            const SizedBox(height: 16),
            Text('Saved sizes', style: heading),
            if (_loadError != null) ...[
              const SizedBox(height: 8),
              Text(_loadError!),
              Align(
                alignment: Alignment.centerLeft,
                child: TextButton(onPressed: _load, child: const Text('Try again')),
              ),
            ] else if (presets == null)
              const Padding(padding: EdgeInsets.symmetric(vertical: 16), child: LinearProgressIndicator())
            else if (presets.isEmpty)
              const Padding(padding: EdgeInsets.only(top: 8), child: Text('None yet. Enter a size below and save it.'))
            else
              for (final preset in presets)
                ListTile(
                  contentPadding: EdgeInsets.zero,
                  selected: _presetId == preset.id,
                  leading: IconTile(
                    _presetId == preset.id ? Icons.check : Icons.inventory_2_outlined,
                    tone: _presetId == preset.id ? Tone.good : Tone.quiet,
                  ),
                  title: Text(preset.name),
                  subtitle: Text('${preset.box.sizeLabel} · ${preset.box.weightGrams} g'),
                  trailing: IconButton(
                    tooltip: 'Remove ${preset.name}',
                    icon: const Icon(Icons.delete_outline),
                    onPressed: _busy ? null : () => _remove(preset),
                  ),
                  onTap: () => setState(() => _show(preset.box)),
                ),
            const SizedBox(height: 16),
            Text('Standard sizes', style: heading),
            const SizedBox(height: 8),
            Wrap(
              spacing: 8,
              children: [
                for (final size in _standard)
                  ActionChip(
                    label: Text(size.name),
                    onPressed: () => setState(() {
                      _length.text = '${size.length}';
                      _width.text = '${size.width}';
                      _height.text = '${size.height}';
                      _presetId = _error = null;
                    }),
                  ),
              ],
            ),
            const SizedBox(height: 16),
            Text('Size and weight', style: heading),
            const SizedBox(height: 8),
            _number(_weight, 'Weight with packing', 'g', whole: true),
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Expanded(child: _number(_length, 'Length', 'cm')),
                const SizedBox(width: 8),
                Expanded(child: _number(_width, 'Width', 'cm')),
                const SizedBox(width: 8),
                Expanded(child: _number(_height, 'Height', 'cm')),
              ],
            ),
            if (_error != null)
              Padding(
                padding: const EdgeInsets.only(bottom: 12),
                child: Semantics(
                  liveRegion: true,
                  child: Text(_error!, style: TextStyle(color: theme.colorScheme.error)),
                ),
              ),
            FilledButton(onPressed: _busy ? null : _use, child: const Text('Use this box')),
            const SizedBox(height: 8),
            if ((presets?.length ?? 0) >= _maxPresets)
              const Text('You have $_maxPresets saved sizes. Remove one to save another.', textAlign: TextAlign.center)
            else if (_presetId == null)
              TextButton(onPressed: _busy ? null : _save, child: const Text('Save this size')),
          ],
        ),
      ),
    );
  }

  Widget _number(TextEditingController field, String label, String unit, {bool whole = false}) => Padding(
    padding: const EdgeInsets.only(bottom: 12),
    child: TextFormField(
      controller: field,
      keyboardType: TextInputType.numberWithOptions(decimal: !whole),
      textInputAction: TextInputAction.next,
      inputFormatters: [FilteringTextInputFormatter.allow(RegExp(whole ? r'^\d{0,5}' : r'^\d{0,3}(\.\d?)?'))],
      decoration: InputDecoration(labelText: label, suffixText: unit),
      // Changed numbers are no longer the saved size.
      onChanged: (_) => setState(() => _presetId = _error = null),
    ),
  );
}

class _NameDialog extends StatefulWidget {
  const _NameDialog();

  @override
  State<_NameDialog> createState() => _NameDialogState();
}

class _NameDialogState extends State<_NameDialog> {
  final _name = TextEditingController();

  @override
  void dispose() {
    _name.dispose();
    super.dispose();
  }

  void _done() {
    final name = _name.text.trim();
    if (name.isNotEmpty) Navigator.pop(context, name);
  }

  @override
  Widget build(BuildContext context) => AlertDialog(
    title: const Text('Save this size'),
    content: TextField(
      controller: _name,
      autofocus: true,
      maxLength: 40,
      textCapitalization: TextCapitalization.sentences,
      decoration: const InputDecoration(labelText: 'Name', helperText: 'Your whole team can use it.'),
      onSubmitted: (_) => _done(),
    ),
    actions: [
      TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
      TextButton(onPressed: _done, child: const Text('Save')),
    ],
  );
}
