import '../core/api_client.dart';

/// What the server found when it checked several orders. Checking books nothing.
class BookingCheck {
  const BookingCheck({required this.ready, required this.problems, required this.shopProblems});

  factory BookingCheck.fromJson(Json json, List<String> asked) {
    List<Json> list(String name) => (json[name] as List? ?? const []).whereType<Json>().toList();
    final ready = {
      for (final row in list('rows'))
        if (row['valid'] == true) '${row['orderId']}',
    };
    final found = <String, Set<String>>{};
    final shop = <String>{}, onlyShop = <String>{};
    for (final issue in list('issues')) {
      final id = '${issue['orderId']}', text = _plainWords(issue);
      if (issue['category'] == 'POSTBUS_CONFIG') {
        shop.add(text);
        onlyShop.add(id);
      } else {
        found.putIfAbsent(id, () => {}).add(text);
      }
    }
    return BookingCheck(
      ready: asked.where(ready.contains).toList(),
      problems: {
        for (final id in asked)
          if (!ready.contains(id) && (found.containsKey(id) || !onlyShop.contains(id)))
            id: found[id]?.join(' ') ?? 'PostBus could not check this order.',
      },
      shopProblems: shop.toList(),
    );
  }

  final List<String> ready;

  /// Order id to what must be fixed on that order.
  final Map<String, String> problems;

  /// Problems in the shop's own settings, which stop every order.
  final List<String> shopProblems;
}

const _names = {
  'receiver_name': 'Customer name',
  // The server fills the company with the customer's name, so both mean the same missing name.
  'receiver_company': 'Customer name',
  'receiver_add_line_1': 'Address line 1',
  'receiver_add_line_2': 'Address line 2',
  'receiver_city': 'City',
  'receiver_state': 'State',
  'receiver_pincode': 'PIN code',
  'receiver_mobile_no': 'Customer phone',
  'sender_name': 'Your name',
  'sender_company': 'Your business name',
  'sender_add_line_1': 'Your address line 1',
  'sender_add_line_2': 'Your address line 2',
  'sender_city': 'Your city',
  'sender_state': 'Your state',
  'sender_pincode': 'Your PIN code',
  'sender_mobile_no': 'Your phone number',
};

/// The server names fields the way India Post does ("receiver_mobile_no is required.").
String _plainWords(Json issue) {
  final field = '${issue['field']}', value = '${issue['value'] ?? ''}'.trim(), error = '${issue['error'] ?? ''}'.trim();
  final empty = value.isEmpty || value == '0';
  if (field == 'physical_weight' && empty) return 'Weight is missing.';
  if (!error.startsWith(field)) return error.isEmpty ? 'Something on this order needs a fix.' : error;
  final name = _names[field] ?? field.replaceAll('_', ' ');
  return empty ? '$name is missing.' : '$name${error.substring(field.length)}';
}
