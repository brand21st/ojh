import '../core/api_client.dart';
import 'models.dart';

enum OrderTab {
  toBook('To book', 'IMPORTED,READY,PROCESSING,FAILED'),
  booked('Booked', 'BOOKED,SHIPPED,IN_TRANSIT'),
  delivered('Delivered', 'DELIVERED'),
  all('All', null);

  const OrderTab(this.label, this.statuses);
  final String label;
  final String? statuses;
}

class OrderPage {
  const OrderPage(this.orders, this.total, this.raw);
  final List<Order> orders;
  final int total;
  final List<Map<String, dynamic>> raw;
}

class OrdersApi {
  OrdersApi(this._api);
  final ApiClient _api;
  static const pageSize = 20;

  Future<OrderPage> list(OrderTab tab, {int page = 1, String search = '', int pageSize = OrdersApi.pageSize}) async {
    final data = await _api.get('/api/v1/orders', {
      'page': '$page',
      'pageSize': '$pageSize',
      'statuses': ?tab.statuses,
      if (search.isNotEmpty) 'q': search,
    }) as Map<String, dynamic>;
    final raw = (data['items'] as List? ?? const []).whereType<Map<String, dynamic>>().toList();
    return OrderPage(raw.map(Order.fromJson).toList(), (data['total'] as num?)?.toInt() ?? raw.length, raw);
  }

  Future<Order> get(String id) async => Order.fromJson(await _api.get('/api/v1/orders/$id') as Map<String, dynamic>);

  /// The same call as the website's Ship button: the server guards against booking an order twice.
  Future<void> book(String orderId) => _api.post('/api/v1/shipments', {
        'orderIds': [orderId],
      });

  Future<void> saveAddress(String orderId, Address address) => _api.patch('/api/v1/orders/$orderId/address', {
        'name': address.name,
        'phone': address.phone,
        'line1': address.line1,
        'line2': address.line2 ?? '',
        'line3': address.line3 ?? '',
        'city': address.city,
        'state': address.state,
        'pincode': address.pincode,
        'country': 'IN',
      });

  Future<void> saveWeight(Order order, int grams) => _api.patch('/api/v1/orders/${order.id}/weights', {
        'parcelWeightMode': 'manual',
        'parcelWeightGrams': grams,
        'lineItems': [
          for (final item in order.items)
            if (item.id != null) {'id': item.id, 'weightGrams': item.weightGrams ?? 0},
        ],
      });
}
