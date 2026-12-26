import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../core/api_client.dart';
import 'models.dart';

typedef PlaceLookup = Future<({String city, String state})?> Function(String pin);

/// Digits of an Indian mobile number, without the country code or leading zero of a pasted one.
String _mobileDigits(String text) {
  final digits = text.replaceAll(RegExp(r'\D'), '');
  if (digits.length >= 12 && digits.startsWith('91')) return digits.substring(2, 12);
  if (digits.length == 11 && digits.startsWith('0')) return digits.substring(1);
  return digits;
}

class AddressController {
  AddressController([Address? initial]) {
    if (initial != null) fill(initial);
  }

  final name = TextEditingController(), phone = TextEditingController();
  final line1 = TextEditingController(), line2 = TextEditingController(), line3 = TextEditingController();
  final city = TextEditingController(), state = TextEditingController(), pincode = TextEditingController();

  late final _all = [name, phone, line1, line2, line3, city, state, pincode];
  bool _filling = false;

  /// Tells when any field changes.
  late final Listenable changes = Listenable.merge(_all);

  Address get value => Address(
    name: name.text.trim(),
    phone: phone.text.trim(),
    line1: line1.text.trim(),
    line2: line2.text.trim(),
    line3: line3.text.trim(),
    city: city.text.trim(),
    state: state.text.trim(),
    pincode: pincode.text.trim(),
  );

  bool get isEmpty => _all.every((field) => field.text.trim().isEmpty);

  /// Replaces the fields that were found and leaves the others as typed.
  void fill(Address found) {
    void put(TextEditingController field, String? text) {
      if (text != null && text.isNotEmpty) field.text = text;
    }

    _filling = true;
    put(name, found.name);
    put(phone, found.phone == null ? null : _mobileDigits(found.phone!));
    put(line1, found.line1);
    put(line2, found.line2);
    put(line3, found.line3);
    put(city, found.city);
    put(state, found.state);
    put(pincode, found.pincode);
    _filling = false;
  }

  void dispose() {
    for (final field in _all) {
      field.dispose();
    }
  }
}

/// The delivery address inputs, for a surrounding [Form].
class AddressFields extends StatefulWidget {
  const AddressFields({super.key, required this.controller, this.place});
  final AddressController controller;

  /// Finds the city and state of a PIN code.
  final PlaceLookup? place;

  @override
  State<AddressFields> createState() => _AddressFieldsState();
}

class _AddressFieldsState extends State<AddressFields> {
  late String _pin;

  @override
  void initState() {
    super.initState();
    _pin = widget.controller.pincode.text;
    widget.controller.pincode.addListener(_onPin);
  }

  @override
  void dispose() {
    widget.controller.pincode.removeListener(_onPin);
    super.dispose();
  }

  Future<void> _onPin() async {
    final address = widget.controller, pin = address.pincode.text;
    if (pin == _pin) return;
    _pin = pin;
    final place = widget.place;
    if (place == null || !_pinPattern.hasMatch(pin)) return;
    final onlyMissing = address._filling;
    try {
      final found = await place(pin);
      if (!mounted || found == null || _pin != pin) return;
      void put(TextEditingController field, String text) {
        if (text.isNotEmpty && (!onlyMissing || field.text.trim().isEmpty)) field.text = text;
      }

      put(address.city, found.city);
      put(address.state, found.state);
    } on ApiException {
      // The seller types the city instead.
    }
  }

  static final _pinPattern = RegExp(r'^[1-9]\d{5}$');
  static final _mobilePattern = RegExp(r'^[6-9]\d{9}$');

  static final _mobileInput = TextInputFormatter.withFunction((old, next) {
    final digits = _mobileDigits(next.text);
    if (digits == next.text) return digits.length > 12 ? old : next;
    return TextEditingValue(
      text: digits,
      selection: TextSelection.collapsed(offset: digits.length),
    );
  });

  @override
  Widget build(BuildContext context) {
    final address = widget.controller;
    String? Function(String) atLeast(int length, String message) =>
        (value) => value.length >= length ? null : message;
    Widget field(
      TextEditingController controller,
      String label, {
      String? Function(String value)? check,
      TextInputType? type,
      List<TextInputFormatter>? formatters,
    }) => Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: TextFormField(
        controller: controller,
        decoration: InputDecoration(labelText: label),
        keyboardType: type,
        textInputAction: TextInputAction.next,
        textCapitalization: TextCapitalization.words,
        inputFormatters: formatters,
        validator: check == null ? null : (value) => check((value ?? '').trim()),
      ),
    );

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        field(address.name, 'Name', check: atLeast(2, 'Enter the name.')),
        field(
          address.phone,
          'Mobile number',
          type: TextInputType.phone,
          formatters: [_mobileInput],
          check: (value) => _mobilePattern.hasMatch(value) ? null : 'Enter a 10-digit mobile number.',
        ),
        field(address.line1, 'House, street', check: atLeast(3, 'Enter the house and street.')),
        field(address.line2, 'Area (optional)'),
        field(address.line3, 'Landmark (optional)'),
        Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Expanded(
              child: field(
                address.pincode,
                'PIN code',
                type: TextInputType.number,
                formatters: [FilteringTextInputFormatter.digitsOnly, LengthLimitingTextInputFormatter(6)],
                check: (value) => _pinPattern.hasMatch(value) ? null : 'Enter the 6-digit PIN code.',
              ),
            ),
            const SizedBox(width: 12),
            Expanded(child: field(address.city, 'City', check: atLeast(2, 'Enter the city.'))),
          ],
        ),
        field(address.state, 'State', check: atLeast(2, 'Enter the state.')),
      ],
    );
  }
}
