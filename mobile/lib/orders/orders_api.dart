import '../core/api_client.dart';
import 'booking_check.dart';
import 'models.dart';
import 'new_order/draft.dart';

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

/// What to tell the seller when a booking call failed.
String bookingProblem(ApiException failure) => failure.outcomeUnknown
    ? '${failure.message} The booking may still have gone through. Check the status here before trying again.'
    : failure.message;

class OrdersApi {
  OrdersApi(this._api);
  final ApiClient _api;
  static const pageSize = 20;

  Future<OrderPage> list(OrderTab tab, {int page = 1, String search = '', int pageSize = OrdersApi.pageSize}) async {
    final data =
        await _api.get('/api/v1/orders', {
              'page': '$page',
              'pageSize': '$pageSize',
              'statuses': ?tab.statuses,
              if (search.isNotEmpty) 'q': search,
            })
            as Map<String, dynamic>;
    final raw = (data['items'] as List? ?? const []).whereType<Map<String, dynamic>>().toList();
    return OrderPage(raw.map(Order.fromJson).toList(), (data['total'] as num?)?.toInt() ?? raw.length, raw);
  }

  Future<Order> get(String id) async => Order.fromJson(await _api.get('/api/v1/orders/$id') as Map<String, dynamic>);

  /// The same call as the website's Ship button: the server guards against booking an order twice.
  Future<void> book(String orderId) => _api.post('/api/v1/shipments', {
    'orderIds': [orderId],
  });

  /// Finds what would stop these orders from being booked. Books nothing.
  Future<BookingCheck> checkBooking(List<String> orderIds) async =>
      BookingCheck.fromJson(await _api.post('/api/v1/bookings/validate', {'orderIds': orderIds}) as Json, orderIds);

  /// The website's "Bulk book". Gives how many orders were sent to India Post.
  Future<int> bookMany(List<String> orderIds) async {
    final data = await _api.post('/api/v1/bookings/queue', {'orderIds': orderIds}) as Json;
    return (data['queued'] as num?)?.toInt() ?? 0;
  }

  Future<void> saveAddress(String orderId, Address address) =>
      _api.patch('/api/v1/orders/$orderId/address', address.toJson());

  /// The server puts the box on the open shipment, or starts a draft one.
  Future<void> saveBox(String orderId, ParcelBox box) => _api.patch('/api/v1/orders/$orderId/dimensions', {
    'lengthCm': box.lengthCm,
    'widthCm': box.widthCm,
    'heightCm': box.heightCm,
    'boxWeightGrams': box.weightGrams,
    'presetId': ?box.presetId,
  });
}
