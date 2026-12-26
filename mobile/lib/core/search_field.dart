import 'dart:async';

import 'package:flutter/material.dart';

/// Searches once typing pauses.
class SearchField extends StatefulWidget {
  const SearchField({super.key, required this.hint, required this.onSearch});
  final String hint;
  final ValueChanged<String> onSearch;

  @override
  State<SearchField> createState() => _SearchFieldState();
}

class _SearchFieldState extends State<SearchField> {
  Timer? _typing;

  @override
  void dispose() {
    _typing?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => TextField(
    textInputAction: TextInputAction.search,
    decoration: InputDecoration(hintText: widget.hint, prefixIcon: const Icon(Icons.search), isDense: true),
    onChanged: (text) {
      _typing?.cancel();
      _typing = Timer(const Duration(milliseconds: 350), () => widget.onSearch(text.trim()));
    },
  );
}
