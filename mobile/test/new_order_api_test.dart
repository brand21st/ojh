import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:postbus_mobile/core/api_client.dart';
import 'package:postbus_mobile/orders/models.dart';
import 'package:postbus_mobile/orders/new_order/draft.dart';
import 'package:postbus_mobile/orders/new_order/new_order_api.dart';

typedef Answer = (int status, Object? data);

void main() {
  late List<http.Request> sent;
  late Map<String, Answer> answers;

  /// Answers "METHOD path" from [answers]; anything else is a 404.
  NewOrderApi api() => NewOrderApi(
    ApiClient(
      baseUrl: 'https://example.test',
      readToken: ({bool refresh = false}) async => 't',
      client: MockClient((request) async {
        sent.add(request);
        final (status, data) =
            answers['${request.method} ${request.url.path.replaceFirst('/api/v1/', '')}'] ?? (404, 'Not found.');
        return http.Response(
          jsonEncode(status < 300 ? {'success': true, 'data': data} : {'success': false, 'message': data}),
          status,
          headers: {'content-type': 'application/json; charset=utf-8'},
        );
      }),
    ),
    settle: Duration.zero,
  );

  setUp(() {
    sent = [];
    answers = {};
  });

  OrderDraft draft() => OrderDraft(requestId: 'r1')
    ..address = const Address(name: 'Anjali', phone: '9876543210')
    ..items = [const DraftItem(title: 'Soap', quantity: 1, unitPrice: 10)];
  int posts() => sent.where((request) => request.method == 'POST').length;

  test('creates the order the draft describes', () async {
    answers['POST orders'] = (200, {'id': 'o9'});
    expect(await api().create(draft(), book: true), 'o9');
    expect(jsonDecode(sent.single.body), draft().toJson(book: true));
  });

  test('finds the order that was saved although the answer was lost', () async {
    answers = {
      'POST orders': (502, 'Bad gateway'),
      'GET orders': (
        200,
        {
          'items': [
            {'id': 'o1'},
            {'id': 'o2'},
          ],
        },
      ),
      'GET orders/o1': (200, {'id': 'o1', 'metadata': null}),
      'GET orders/o2': (
        200,
        {
          'id': 'o2',
          'metadata': {'appRequestId': 'r1'},
        },
      ),
    };
    expect(await api().create(draft(), book: true), 'o2');
    expect(posts(), 1);
    expect(sent[1].url.queryParameters, {'source': 'MANUAL', 'page': '1', 'pageSize': '5'});
  });

  test('a repeat looks for the order before it sends anything', () async {
    answers = {
      'POST orders': (502, 'Bad gateway'),
      'GET orders': (200, {'items': []}),
    };
    final server = api();
    await expectLater(server.create(draft(), book: true), throwsA(isA<CreateUnknown>()));

    answers['GET orders'] = (
      200,
      {
        'items': [
          {'id': 'o3'},
        ],
      },
    );
    answers['GET orders/o3'] = (
      200,
      {
        'id': 'o3',
        'metadata': {'appRequestId': 'r1'},
      },
    );
    expect(await server.create(draft(), book: true), 'o3');
    expect(posts(), 1);
  });

  test('a repeat sends nothing while it cannot look', () async {
    answers = {'POST orders': (502, 'Bad gateway'), 'GET orders': (503, 'Down.')};
    final server = api();
    await expectLater(server.create(draft(), book: true), throwsA(isA<CreateUnknown>()));
    await expectLater(server.create(draft(), book: true), throwsA(isA<CreateUnknown>()));
    expect(posts(), 1);
  });

  test('a repeat sends again once the order is known to be missing', () async {
    answers = {
      'POST orders': (502, 'Bad gateway'),
      'GET orders': (200, {'items': []}),
    };
    final server = api();
    await expectLater(server.create(draft(), book: true), throwsA(isA<CreateUnknown>()));
    answers['POST orders'] = (200, {'id': 'o4'});
    expect(await server.create(draft(), book: true), 'o4');
  });

  test('a refusal is final and shows the reason', () async {
    answers['POST orders'] = (422, 'Shirt does not support COD orders.');
    await expectLater(
      api().create(draft(), book: true),
      throwsA(isA<ApiException>().having((e) => e.message, 'message', 'Shirt does not support COD orders.')),
    );
    expect(sent, hasLength(1));
  });

  test('offers only the services the seller has a contract for', () async {
    answers = {
      'GET order-defaults': (200, {'paymentStatus': 'COD', 'extraCodCharge': 40}),
      'GET integrations/india-post': (
        200,
        {
          'contracts': [
            {'serviceCode': 'BUSINESS_PARCEL', 'contractId': '41', 'label': 'Business Parcel', 'isActive': true},
            {'serviceCode': 'SP_INLAND_PARCEL', 'contractId': '', 'isActive': true},
          ],
          'defaultServiceCode': 'SP_INLAND_PARCEL',
        },
      ),
    };
    final defaults = await api().defaults();
    expect(defaults.payment, DraftPayment.cod);
    expect(defaults.extraCod, 40);
    expect(defaults.services, [(code: 'BUSINESS_PARCEL', label: 'Business Parcel')]);
    expect(defaults.serviceCode, 'BUSINESS_PARCEL');
  });

  test('the workspace choice wins over the default service', () async {
    answers['GET integrations/india-post'] = (
      200,
      {'contracts': [], 'defaultServiceCode': 'SP_INLAND_PARCEL', 'bookingServiceOverride': 'BUSINESS_PARCEL'},
    );
    final defaults = await api().defaults();
    expect(defaults.services.map((service) => service.code), ['SP_INLAND_PARCEL', 'BUSINESS_PARCEL']);
    expect(defaults.serviceCode, 'BUSINESS_PARCEL');
  });

  test('works without any saved defaults', () async {
    final defaults = await api().defaults();
    expect(defaults.payment, isNull);
    expect(defaults.extraCod, 0);
    expect(defaults.services, hasLength(2));
    expect(defaults.serviceCode, 'SP_INLAND_PARCEL');
  });

  test('reads products with what is left to sell', () async {
    answers['GET products'] = (
      200,
      {
        'items': [
          {
            'id': 'p1',
            'name': 'Soap',
            'price': 99.5,
            'weightGrams': 150,
            'onHand': 12,
            'reserved': 2,
            'codAdvancePercent': 10,
            'imageUrls': ['https://img/1', 'https://img/2'],
          },
        ],
      },
    );
    final product = (await api().products('so')).single;
    expect((product.name, product.price, product.stock, product.imageUrl), ('Soap', 99.5, 10, 'https://img/1'));
    expect((product.weightGrams, product.codAdvancePercent), (150, 10));
    expect(sent.single.url.queryParameters, {'active': 'true', 'page': '1', 'pageSize': '50', 'q': 'so'});
  });

  test('names a variant with its options', () async {
    answers['GET products'] = (
      200,
      {
        'items': [
          {
            'id': 'p1',
            'name': 'Shirt red m',
            'price': 1,
            'group': {
              'name': 'Shirt',
              'options': [
                {'name': 'Size'},
                {'name': 'Colour'},
                {'name': 'Cut'},
              ],
            },
            'optionValues': {'Colour': 'Red', 'Size': 'M'},
          },
        ],
      },
    );
    expect((await api().products('')).single.name, 'Shirt - M / Red');
    expect(sent.single.url.queryParameters.keys, isNot(contains('q')));
  });

  test('reads, saves, uses and removes saved sizes', () async {
    const row = {
      'id': 'b1',
      'name': 'Saree',
      'weightGrams': 600,
      'lengthCm': 30,
      'widthCm': 25,
      'heightCm': 5,
      'serviceCode': 'BUSINESS_PARCEL',
    };
    answers = {
      'GET shipment-presets': (200, [row]),
      'POST shipment-presets': (200, row),
      'DELETE shipment-presets/b1': (200, {'id': 'b1'}),
      'POST shipment-presets/b1/use': (500, 'No.'),
    };
    final server = api();
    final preset = (await server.presets()).single;
    expect((preset.name, preset.box.sizeLabel, preset.box.presetId), ('Saree', '30×25×5 cm', 'b1'));
    await server.savePreset('Saree', preset.box);
    expect(jsonDecode(sent.last.body), {...row}..remove('id'));
    await server.usedPreset('b1'); // Only sorts the list, so a failure stays quiet.
    await server.deletePreset('b1');
    expect(sent.last.method, 'DELETE');
  });

  test('reads an address from a message', () async {
    answers['POST orders/whatsapp-parse'] = (
      200,
      {
        'fields': {'name': 'Anjali', 'pincode': '682001', 'line2': ''},
        'source': 'ai',
        'creditsRemaining': 41,
      },
    );
    final found = await api().readAddress('Anjali 682001', 'k1');
    expect((found.address.name, found.address.pincode, found.address.line2), ('Anjali', '682001', null));
    expect(found.creditsLeft, 41);
    expect(jsonDecode(sent.single.body), {'text': 'Anjali 682001', 'idempotencyKey': 'k1'});
  });

  test('finds the place of a PIN code', () async {
    answers['GET auth/pincode'] = (
      200,
      {
        'pincode': '682001',
        'offices': [
          {'name': 'Kochi', 'city': 'Ernakulam', 'state': 'Kerala'},
        ],
      },
    );
    expect(await api().place('682001'), (city: 'Ernakulam', state: 'Kerala'));
    answers['GET auth/pincode'] = (200, {'pincode': '682001', 'offices': []});
    expect(await api().place('682001'), isNull);
  });
}
