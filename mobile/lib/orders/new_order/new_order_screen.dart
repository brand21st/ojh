import 'package:flutter/material.dart';
import 'package:uuid/uuid.dart';

import '../../auth/session.dart';
import '../../core/api_client.dart';
import '../../core/ui.dart';
import '../../money/money_api.dart';
import '../../money/payments.dart';
import '../../money/top_up.dart';
import '../address_fields.dart';
import '../box_picker.dart';
import '../edit_sheets.dart';
import '../models.dart';
import '../section.dart';
import 'ai_address_card.dart';
import 'draft.dart';
import 'new_order_api.dart';
import 'product_picker.dart';

class NewOrderScreen extends StatefulWidget {
  const NewOrderScreen({
    super.key,
    required this.api,
    required this.workspace,
    required this.onCreated,
    this.banner,
    this.money,
    this.payments,
  });
  static const routeName = 'new-order';

  final NewOrderApi api;
  final Workspace workspace;
  final void Function(String orderId, String? problem) onCreated;
  final Widget? banner;

  /// Show the AI credits left and take a payment for more.
  final MoneyApi? money;
  final Payments? payments;

  @override
  State<NewOrderScreen> createState() => _NewOrderScreenState();
}

class _NewOrderScreenState extends State<NewOrderScreen> {
  final _draft = OrderDraft(requestId: const Uuid().v4());
  final _form = GlobalKey<FormState>();
  final _address = AddressController();
  final _paid = TextEditingController(), _extra = TextEditingController();
  List<Service> _services = const [];
  bool _paymentChosen = false;

  /// Set from the first tap until the answer, so a second tap cannot send another order.
  bool _busy = false, _sending = false;

  /// The last answer was lost: the order may exist exactly as it stands, so it must not change here.
  bool _unknown = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _loadDefaults();
  }

  @override
  void dispose() {
    _address.dispose();
    _paid.dispose();
    _extra.dispose();
    super.dispose();
  }

  Future<void> _loadDefaults() async {
    final defaults = await widget.api.defaults();
    if (!mounted) return;
    setState(() {
      _services = defaults.services;
      if (!_draft.serviceChosen) _draft.serviceCode = defaults.serviceCode;
      if (_paymentChosen) return;
      _draft.payment = defaults.payment ?? _draft.payment;
      if (defaults.extraCod > 0 && _extra.text.isEmpty) {
        final extra = defaults.extraCod;
        _extra.text = extra == extra.roundToDouble() ? '${extra.round()}' : '$extra';
      }
    });
  }

  bool get _isEmpty => _address.isEmpty && _draft.items.isEmpty && _draft.box == null;

  void _readForm() {
    _draft
      ..address = _address.value
      ..amountPaid = num.tryParse(_paid.text) ?? 0
      ..extraCod = num.tryParse(_extra.text) ?? 0;
  }

  Future<void> _topUp(AiCredits credits) async {
    FocusManager.instance.primaryFocus?.unfocus();
    final paid = await topUpCredits(context, money: widget.money!, payments: widget.payments!, credits: credits);
    if (mounted) tellPaid(context, paid, credits.fromWallet ? 'Wallet recharged.' : 'AI credits added.');
  }

  Future<void> _addItem() async {
    FocusManager.instance.primaryFocus?.unfocus(); // Else the keyboard comes back when the sheet closes.
    final item = await showProductPicker(
      context,
      search: widget.workspace.permissions.contains('products.read') ? widget.api.products : null,
    );
    if (item == null || !mounted) return;
    final same = item.productId == null
        ? -1
        : _draft.items.indexWhere((existing) => existing.productId == item.productId);
    _changeItems(() {
      _error = null;
      if (same < 0) {
        _draft.items.add(item);
      } else {
        _draft.items[same] = _draft.items[same].copyWith(quantity: _draft.items[same].quantity + 1);
      }
    });
  }

  /// A box weight that was only the items' own weight follows them; the seller's own number stays.
  void _changeItems(VoidCallback change) => setState(() {
    final before = _draft.itemsWeight, box = _draft.box;
    change();
    if (box != null && box.weightGrams == before && _draft.itemsWeight > 0) {
      _draft.box = box.withWeight(_draft.itemsWeight);
    }
  });

  Future<void> _chooseBox() async {
    FocusManager.instance.primaryFocus?.unfocus();
    final box = await showBoxPicker(
      context,
      api: widget.api,
      current: _draft.box,
      suggestedWeight: _draft.itemsWeight,
      services: [for (final service in _services) service.code],
      serviceCode: _draft.serviceCode,
    );
    if (box == null || !mounted) return;
    setState(() {
      _error = null;
      _draft.box = box;
      if (box.serviceCode != _draft.serviceCode) {
        _draft.serviceCode = box.serviceCode;
        _draft.serviceChosen = true;
      }
    });
  }

  Future<void> _submit({required bool book}) async {
    if (_busy) return;
    _busy = true;
    try {
      FocusManager.instance.primaryFocus?.unfocus();
      _readForm();
      final wrong = _form.currentState!.validateGranularly();
      if (wrong.isNotEmpty) {
        setState(() => _error = 'Some address details are missing.');
        await Scrollable.ensureVisible(
          wrong.first.context,
          alignment: 0.2,
          duration: const Duration(milliseconds: 250),
        );
        return;
      }
      final problem = _draft.problem;
      setState(() => _error = problem);
      if (problem != null) return;
      if (book && await _confirm() != true) return;
      if (!mounted) return;
      setState(() => _sending = true);
      final made = await widget.api.create(_draft, book: book);
      if (mounted) widget.onCreated(made.id, made.problem);
    } on CreateUnknown {
      _fail(
        'No answer from PostBus. The order may have been saved. '
        'Check Orders, or press again: it will not be created twice.',
        unknown: true,
      );
    } on ApiException catch (failure) {
      _fail(failure.message);
    } finally {
      _busy = false;
    }
  }

  void _fail(String message, {bool unknown = false}) {
    if (!mounted) return;
    setState(() {
      _sending = false;
      _unknown = unknown;
      _error = message;
    });
  }

  Future<bool?> _confirm() {
    final weight = _draft.box?.weightGrams ?? _draft.itemsWeight, collect = _draft.collect;
    return showConfirmBooking(
      context,
      title: 'Create and book with India Post?',
      to: '${_draft.address.name}, ${_draft.address.city} ${_draft.address.pincode}',
      parcel: [
        if (weight > 0) '$weight g',
        collect > 0 ? 'Collect ${formatMoney(collect)}' : _draft.payment.label,
      ].join(' · '),
    );
  }

  Future<void> _onBack(bool left, Object? _) async {
    if (left || _sending) return;
    final navigator = Navigator.of(context);
    final leave = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Leave without saving?'),
        content: Text(
          _unknown ? 'This order may already be saved. Check Orders.' : 'What you filled in here will be lost.',
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Stay')),
          TextButton(onPressed: () => Navigator.pop(context, true), child: const Text('Leave')),
        ],
      ),
    );
    if (leave == true && mounted) navigator.pop();
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    // Typing decides whether leaving loses something.
    listenable: Listenable.merge([_address.changes, _paid, _extra]),
    builder: (context, _) {
      _readForm();
      return PopScope(
        canPop: !_sending && _isEmpty,
        onPopInvokedWithResult: _onBack,
        child: Scaffold(
          appBar: AppBar(title: const Text('New order')),
          body: Column(
            children: [
              ?widget.banner,
              Expanded(
                child: IgnorePointer(
                  ignoring: _sending,
                  child: SingleChildScrollView(
                    padding: const EdgeInsets.all(16),
                    child: IgnorePointer(ignoring: _unknown, child: _fields(context)),
                  ),
                ),
              ),
            ],
          ),
          bottomNavigationBar: _bar(context),
        ),
      );
    },
  );

  Widget _fields(BuildContext context) => Form(
    key: _form,
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        AiAddressCard(
          read: widget.api.readAddress,
          credits: widget.workspace.permissions.contains('orders.read') ? widget.money?.credits : null,
          onTopUp:
              widget.money != null && widget.payments != null && widget.workspace.permissions.contains('org.billing')
              ? _topUp
              : null,
          onFound: (found) => _unknown || _sending ? null : _address.fill(found),
        ),
        const SizedBox(height: 12),
        Section(
          title: 'Deliver to',
          icon: Icons.location_on_outlined,
          child: Padding(
            padding: const EdgeInsets.only(top: 8),
            child: AddressFields(controller: _address, place: widget.api.place),
          ),
        ),
        const SizedBox(height: 12),
        Section(title: 'Items', icon: Icons.shopping_bag_outlined, child: _items(context)),
        const SizedBox(height: 12),
        Section(title: 'Payment', icon: Icons.payments_outlined, child: _payment()),
        const SizedBox(height: 12),
        Section(title: 'Parcel', icon: Icons.inventory_2_outlined, child: _parcel()),
        const SizedBox(height: 12),
        Section(
          title: 'Total',
          icon: Icons.receipt_long_outlined,
          child: Column(
            children: [
              _Amount('Order total', _draft.total, strong: true),
              if (_draft.collect > 0) _Amount('Collect on delivery', _draft.collect),
            ],
          ),
        ),
      ],
    ),
  );

  Widget _items(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      for (final (index, item) in _draft.items.indexed)
        Padding(
          padding: const EdgeInsets.only(bottom: 8),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(item.title, maxLines: 2, overflow: TextOverflow.ellipsis),
              Wrap(
                alignment: WrapAlignment.spaceBetween,
                crossAxisAlignment: WrapCrossAlignment.center,
                children: [
                  Text('${formatMoney(item.unitPrice)} each'),
                  Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      IconButton(
                        tooltip: 'One less',
                        icon: const Icon(Icons.remove_circle_outline),
                        onPressed: item.quantity > 1 ? () => _setQuantity(index, item.quantity - 1) : null,
                      ),
                      Text('${item.quantity}', style: const TextStyle(fontWeight: FontWeight.w600)),
                      IconButton(
                        tooltip: 'One more',
                        icon: const Icon(Icons.add_circle_outline),
                        onPressed: () => _setQuantity(index, item.quantity + 1),
                      ),
                      IconButton(
                        tooltip: 'Remove ${item.title}',
                        icon: const Icon(Icons.delete_outline),
                        onPressed: () => _changeItems(() => _draft.items.removeAt(index)),
                      ),
                    ],
                  ),
                ],
              ),
            ],
          ),
        ),
      OutlinedButton.icon(onPressed: _addItem, icon: const Icon(Icons.add), label: const Text('Add item')),
    ],
  );

  void _setQuantity(int index, int quantity) =>
      _changeItems(() => _draft.items[index] = _draft.items[index].copyWith(quantity: quantity));

  Widget _payment() => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      Wrap(
        spacing: 8,
        children: [
          for (final payment in DraftPayment.values)
            ChoiceChip(
              label: Text(payment.label),
              selected: _draft.payment == payment,
              onSelected: (_) => setState(() {
                _paymentChosen = true;
                _draft.payment = payment;
              }),
            ),
        ],
      ),
      if (_draft.payment == DraftPayment.cod) _money(_extra, 'Extra COD charge'),
      if (_draft.payment == DraftPayment.partial) _money(_paid, 'Amount already paid'),
    ],
  );

  Widget _money(TextEditingController controller, String label) => Padding(
    padding: const EdgeInsets.only(top: 12),
    child: TextFormField(
      controller: controller,
      keyboardType: const TextInputType.numberWithOptions(decimal: true),
      inputFormatters: [moneyInput],
      decoration: InputDecoration(labelText: label, prefixText: '₹ '),
    ),
  );

  Widget _parcel() => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      Text(
        _draft.box == null
            ? 'Not set. PostBus uses your default box.'
            : '${_draft.box!.weightGrams} g · ${_draft.box!.sizeLabel}',
      ),
      const SizedBox(height: 8),
      OutlinedButton.icon(
        onPressed: _chooseBox,
        icon: const Icon(Icons.inventory_2_outlined),
        label: Text(_draft.box == null ? 'Choose box' : 'Change box'),
      ),
      const SizedBox(height: 8),
      if (_services.length > 1)
        Wrap(
          spacing: 8,
          children: [
            for (final service in _services)
              ChoiceChip(
                label: Text(service.label),
                selected: _draft.serviceCode == service.code,
                onSelected: (_) => setState(() {
                  _draft.serviceChosen = true;
                  _draft.serviceCode = service.code;
                  _draft.box = _draft.box?.withService(service.code);
                }),
              ),
          ],
        ),
    ],
  );

  Widget _bar(BuildContext context) => BottomBar(
    child: Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (_error != null)
          Padding(
            padding: const EdgeInsets.only(bottom: 8),
            child: Semantics(
              liveRegion: true,
              child: Text(_error!, style: TextStyle(color: Theme.of(context).colorScheme.error)),
            ),
          ),
        if (_sending) const Padding(padding: EdgeInsets.only(bottom: 8), child: LinearProgressIndicator()),
        // Side by side, unless large text needs the whole width.
        Builder(
          builder: (context) {
            final save = OutlinedButton(
              style: OutlinedButton.styleFrom(minimumSize: const Size(64, 52)),
              onPressed: _sending ? null : () => _submit(book: false),
              child: const Text('Save, book later', textAlign: TextAlign.center),
            );
            if (!widget.workspace.canBook) return save;
            final book = FilledButton(
              onPressed: _sending ? null : () => _submit(book: true),
              child: const Text('Create and book', textAlign: TextAlign.center),
            );
            final roomy = MediaQuery.sizeOf(context).width / MediaQuery.textScalerOf(context).scale(1) >= 350;
            return roomy
                ? Row(
                    children: [
                      Expanded(child: save),
                      const SizedBox(width: 12),
                      Expanded(child: book),
                    ],
                  )
                : Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [book, const SizedBox(height: 8), save],
                  );
          },
        ),
      ],
    ),
  );
}

class _Amount extends StatelessWidget {
  const _Amount(this.label, this.value, {this.strong = false});
  final String label;
  final num value;
  final bool strong;

  @override
  Widget build(BuildContext context) => Row(
    children: [
      Expanded(child: Text(label)),
      Text(
        formatMoney(value),
        style: TextStyle(fontWeight: strong ? FontWeight.w700 : FontWeight.w600, fontSize: strong ? 18 : null),
      ),
    ],
  );
}
