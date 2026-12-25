import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../core/api_client.dart';
import 'models.dart';

Future<bool?> showConfirmBooking(BuildContext context, Order order) {
  return showModalBottomSheet<bool>(
    context: context,
    showDragHandle: true,
    isScrollControlled: true,
    builder: (context) => SafeArea(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(24, 0, 24, 16),
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Text('Book ${order.number} with India Post?',
              style: Theme.of(context).textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w700)),
          const SizedBox(height: 12),
          Text([
            order.displayName,
            [?order.address?.city, ?order.address?.pincode].join(' '),
          ].where((part) => part.isNotEmpty).join(', ')),
          const SizedBox(height: 4),
          Text([
            if (order.weightGrams > 0) '${order.weightGrams} g',
            order.isCod && (order.codAmount ?? 0) > 0
                ? 'Collect ${formatMoney(order.codAmount)}'
                : order.paymentLabel,
          ].join(' · ')),
          const SizedBox(height: 8),
          Text('India Post charges apply.', style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant)),
          const SizedBox(height: 20),
          FilledButton(onPressed: () => Navigator.pop(context, true), child: const Text('Book now')),
          const SizedBox(height: 8),
          TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Not yet')),
        ]),
      ),
    ),
  );
}

Future<bool?> showEditWeight(BuildContext context, int current, Future<void> Function(int grams) save) {
  final field = TextEditingController(text: current > 0 ? '$current' : '');
  return _showForm(
    context,
    title: 'Parcel weight',
    fields: [
      TextFormField(
        controller: field,
        autofocus: true,
        decoration: const InputDecoration(labelText: 'Weight with packing', suffixText: 'g'),
        keyboardType: TextInputType.number,
        inputFormatters: [FilteringTextInputFormatter.digitsOnly, LengthLimitingTextInputFormatter(5)],
        validator: (value) => (int.tryParse(value ?? '') ?? 0) > 0 ? null : 'Enter the weight in grams.',
      ),
    ],
    save: () => save(int.parse(field.text)),
  );
}

Future<bool?> showEditAddress(BuildContext context, Address address, Future<void> Function(Address address) save) {
  final name = TextEditingController(text: address.name);
  final phone = TextEditingController(text: address.phone);
  final line1 = TextEditingController(text: address.line1);
  final line2 = TextEditingController(text: address.line2);
  final line3 = TextEditingController(text: address.line3);
  final city = TextEditingController(text: address.city);
  final state = TextEditingController(text: address.state);
  final pincode = TextEditingController(text: address.pincode);

  Widget field(TextEditingController controller, String label,
          {String? Function(String value)? check, TextInputType? type, int? digits}) =>
      TextFormField(
        controller: controller,
        decoration: InputDecoration(labelText: label),
        keyboardType: type,
        textInputAction: TextInputAction.next,
        textCapitalization: TextCapitalization.words,
        inputFormatters: digits == null
            ? null
            : [FilteringTextInputFormatter.digitsOnly, LengthLimitingTextInputFormatter(digits)],
        validator: check == null ? null : (value) => check((value ?? '').trim()),
      );
  String? Function(String) atLeast(int length, String message) => (value) => value.length >= length ? null : message;

  return _showForm(
    context,
    title: 'Delivery address',
    fields: [
      field(name, 'Name', check: atLeast(2, 'Enter the name.')),
      field(phone, 'Mobile number',
          type: TextInputType.phone,
          digits: 10,
          check: (value) => RegExp(r'^[6-9]\d{9}$').hasMatch(value) ? null : 'Enter a 10-digit mobile number.'),
      field(line1, 'House, street', check: atLeast(3, 'Enter the house and street.')),
      field(line2, 'Area (optional)'),
      field(line3, 'Landmark (optional)'),
      field(pincode, 'PIN code',
          type: TextInputType.number,
          digits: 6,
          check: (value) => RegExp(r'^\d{6}$').hasMatch(value) ? null : 'Enter the 6-digit PIN code.'),
      field(city, 'City', check: atLeast(2, 'Enter the city.')),
      field(state, 'State', check: atLeast(2, 'Enter the state.')),
    ],
    save: () => save(Address(
      name: name.text.trim(),
      phone: phone.text.trim(),
      line1: line1.text.trim(),
      line2: line2.text.trim(),
      line3: line3.text.trim(),
      city: city.text.trim(),
      state: state.text.trim(),
      pincode: pincode.text.trim(),
    )),
  );
}

Future<bool?> _showForm(
  BuildContext context, {
  required String title,
  required List<Widget> fields,
  required Future<void> Function() save,
}) =>
    showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: true,
      builder: (_) => _FormSheet(title: title, fields: fields, save: save),
    );

class _FormSheet extends StatefulWidget {
  const _FormSheet({required this.title, required this.fields, required this.save});
  final String title;
  final List<Widget> fields;
  final Future<void> Function() save;

  @override
  State<_FormSheet> createState() => _FormSheetState();
}

class _FormSheetState extends State<_FormSheet> {
  final _form = GlobalKey<FormState>();
  bool _saving = false;
  String? _error;

  Future<void> _save() async {
    if (!_form.currentState!.validate()) return;
    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      await widget.save();
      if (mounted) Navigator.pop(context, true);
    } on ApiException catch (failure) {
      if (mounted) {
        setState(() {
          _saving = false;
          _error = failure.message;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) => Padding(
        padding: EdgeInsets.fromLTRB(24, 0, 24, MediaQuery.viewInsetsOf(context).bottom + 16),
        child: Form(
          key: _form,
          child: SingleChildScrollView(
            child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              Text(widget.title,
                  style: Theme.of(context).textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w700)),
              const SizedBox(height: 16),
              for (final field in widget.fields) Padding(padding: const EdgeInsets.only(bottom: 12), child: field),
              if (_error != null)
                Padding(
                  padding: const EdgeInsets.only(bottom: 12),
                  child: Text(_error!, style: TextStyle(color: Theme.of(context).colorScheme.error)),
                ),
              FilledButton(onPressed: _saving ? null : _save, child: Text(_saving ? 'Saving' : 'Save')),
            ]),
          ),
        ),
      );
}
