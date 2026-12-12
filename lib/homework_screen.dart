import 'package:flutter/material.dart';

import 'homework_controller.dart';
import 'homework_model.dart';
import 'homework_service.dart';
import 'palette.dart';

// See the state table at the top of homework_model.dart. This file only draws the controller's state and forwards taps.

const Color _cOverdue = Color(0xFFB5483D);

/// The second screen: every assignment, grouped by when it is due, with add / edit / tick / delete and a note for the planner.
class HomeworkScreen extends StatefulWidget {
  const HomeworkScreen({super.key, this.api = const HomeworkService(), this.clock});

  final HomeworkApi api;
  final DateTime Function()? clock;

  @override
  State<HomeworkScreen> createState() => _HomeworkScreenState();
}

class _HomeworkScreenState extends State<HomeworkScreen> {
  late final HomeworkController _c = HomeworkController(widget.api, clock: widget.clock);
  final TextEditingController _noteText = TextEditingController();
  final FocusNode _noteFocus = FocusNode();
  bool _showDone = false;
  String _syncedNote = '';

  @override
  void initState() {
    super.initState();
    _c.addListener(_syncNote);
    _noteFocus.addListener(() {
      if (!_noteFocus.hasFocus) _saveNote();
    });
    _c.load();
  }

  @override
  void dispose() {
    _c.removeListener(_syncNote);
    _c.dispose();
    _noteText.dispose();
    _noteFocus.dispose();
    super.dispose();
  }

  /// Puts the server's note in the field when it changes, unless he is typing in it right now.
  void _syncNote() {
    if (_c.note != _syncedNote && !_noteFocus.hasFocus) {
      _syncedNote = _c.note;
      _noteText.text = _c.note;
    }
  }

  Future<void> _saveNote() async {
    final text = _noteText.text;
    final err = await _c.saveNote(text);
    if (err == null) _syncedNote = text.trim();
  }

  Future<void> _openForm([HwItem? item]) async {
    await Navigator.of(context).push(MaterialPageRoute<void>(
      builder: (_) => HomeworkFormPage(controller: _c, item: item),
    ));
  }

  Future<void> _confirmDelete(HwItem item) async {
    final yes = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: cPaper,
        shape: RoundedRectangleBorder(side: const BorderSide(color: cInk, width: 2), borderRadius: BorderRadius.circular(0)),
        title: Text('DELETE THIS?', style: px(8, cInk)),
        content: Text(item.title, style: px(6, cInkLight, height: 1.8)),
        actions: [
          TextButton(key: const Key('hw-delete-no'), onPressed: () => Navigator.pop(ctx, false), child: Text('KEEP', style: px(7, cInkLight))),
          TextButton(key: const Key('hw-delete-yes'), onPressed: () => Navigator.pop(ctx, true), child: Text('DELETE', style: px(7, _cOverdue))),
        ],
      ),
    );
    if (yes == true) await _c.remove(item.id);
  }

  @override
  Widget build(BuildContext context) {
    return AnimatedBuilder(
      animation: _c,
      builder: (context, _) => Scaffold(
        backgroundColor: cBg,
        body: SafeArea(
          child: Column(children: [
            _header(),
            if (_c.state == HwLoad.ready) _summary(),
            if (_c.message != null) _banner(_c.message!),
            Expanded(child: _body()),
          ]),
        ),
        bottomNavigationBar: SafeArea(
          child: Container(
            color: cBg,
            padding: const EdgeInsets.fromLTRB(20, 8, 20, 14),
            child: GestureDetector(
              key: const Key('hw-add'),
              behavior: HitTestBehavior.opaque,
              onTap: () => _openForm(),
              child: Container(
                width: double.infinity,
                padding: const EdgeInsets.symmetric(vertical: 14),
                decoration: BoxDecoration(color: const Color(0xFF4A3728), border: Border.all(color: const Color(0xFF2E1A08), width: 2)),
                child: Text('[ + ADD ]', textAlign: TextAlign.center, style: px(8, cPaper, letterSpacing: 1)),
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _header() => Padding(
        padding: const EdgeInsets.fromLTRB(12, 12, 16, 8),
        child: Row(children: [
          GestureDetector(
            key: const Key('hw-back'),
            behavior: HitTestBehavior.opaque,
            onTap: () => Navigator.of(context).maybePop(),
            child: Container(
              width: 38,
              height: 38,
              decoration: BoxDecoration(color: cPaper, border: Border.all(color: cInk, width: 2)),
              child: const Icon(Icons.arrow_back, size: 18, color: cInk),
            ),
          ),
          const SizedBox(width: 12),
          Expanded(child: Text('ASSIGNMENTS', style: px(10, cInk, letterSpacing: 1))),
        ]),
      );

  Widget _summary() {
    final s = summarize(_c.open, _c.today);
    final total = formatMinutes(s.totalMinutes);
    Widget stat(String label, String value, {Color color = cInk}) => Expanded(
          child: Column(children: [
            Text(label, style: px(5, cInkLight)),
            const SizedBox(height: 6),
            Text(value, textAlign: TextAlign.center, style: px(8, color, height: 1.4)),
          ]),
        );
    return Container(
      key: const Key('hw-summary'),
      margin: const EdgeInsets.fromLTRB(16, 4, 16, 8),
      padding: const EdgeInsets.symmetric(vertical: 12, horizontal: 8),
      decoration: BoxDecoration(color: cPaper, border: Border.all(color: cInk, width: 2)),
      child: Row(children: [
        stat('OPEN', '${s.open}'),
        stat('DUE TOMORROW', '${s.flagged}', color: s.flagged > 0 ? _cOverdue : cInk),
        stat('NEXT', s.nextDue ?? '-'),
        stat('TOTAL', total.isEmpty ? '-' : total),
      ]),
    );
  }

  Widget _banner(String text) => GestureDetector(
        key: const Key('hw-message'),
        onTap: _c.clearMessage,
        child: Container(
          width: double.infinity,
          margin: const EdgeInsets.fromLTRB(16, 0, 16, 8),
          padding: const EdgeInsets.all(10),
          decoration: BoxDecoration(color: cRose.withValues(alpha: 0.55), border: Border.all(color: _cOverdue, width: 2)),
          child: Text(text, style: px(5, cInk, height: 1.8)),
        ),
      );

  Widget _body() {
    switch (_c.state) {
      case HwLoad.loading:
        return Center(child: Text('loading...', key: const Key('hw-loading'), style: px(7, cInkLight)));
      case HwLoad.error:
        return Center(
          child: Padding(
            padding: const EdgeInsets.all(28),
            child: Column(mainAxisSize: MainAxisSize.min, children: [
              Text(_c.error ?? 'something went wrong', key: const Key('hw-error'), textAlign: TextAlign.center, style: px(6, _cOverdue, height: 2)),
              const SizedBox(height: 18),
              GestureDetector(
                key: const Key('hw-retry'),
                onTap: _c.load,
                child: Container(
                  padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 12),
                  decoration: BoxDecoration(color: cPaper, border: Border.all(color: cInk, width: 2)),
                  child: Text('[ RETRY ]', style: px(7, cInk)),
                ),
              ),
            ]),
          ),
        );
      case HwLoad.ready:
        return _list();
    }
  }

  Widget _list() {
    final groups = groupItems(_c.open, _c.today);
    final children = <Widget>[];
    if (groups.isEmpty) {
      children.add(Padding(
        padding: const EdgeInsets.symmetric(vertical: 36),
        child: Text('Nothing due. Enjoy it.', key: const Key('hw-empty'), textAlign: TextAlign.center, style: px(7, cInkLight, height: 2)),
      ));
    }
    for (final g in groups) {
      children.add(_sectionHeader(g));
      for (final i in g.items) {
        children.add(_HwRow(
          item: i,
          today: _c.today,
          onToggle: () => _c.toggle(i.id),
          onEdit: () => _openForm(i),
          onDelete: () => _confirmDelete(i),
        ));
      }
    }
    children.add(const SizedBox(height: 12));
    children.add(_doneSection());
    children.add(const SizedBox(height: 16));
    children.add(_noteBox());
    children.add(const SizedBox(height: 24));
    return RefreshIndicator(
      color: cInk,
      backgroundColor: cPaper,
      onRefresh: _c.load,
      child: ListView(
        key: const Key('hw-list'),
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.symmetric(horizontal: 16),
        children: children,
      ),
    );
  }

  Widget _sectionHeader(HwGroup g) {
    final color = g.kind == HwGroupKind.overdue ? _cOverdue : cInk;
    return Padding(
      key: Key('hw-section-${g.kind.name}'),
      padding: const EdgeInsets.only(top: 12, bottom: 6),
      child: Row(children: [
        Container(width: 6, height: 14, color: color),
        const SizedBox(width: 8),
        Text('${hwGroupTitles[g.kind]} (${g.items.length})', style: px(7, color)),
      ]),
    );
  }

  Widget _doneSection() {
    final n = _c.done.length;
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      GestureDetector(
        key: const Key('hw-done-header'),
        behavior: HitTestBehavior.opaque,
        onTap: () => setState(() => _showDone = !_showDone),
        child: Padding(
          padding: const EdgeInsets.symmetric(vertical: 8),
          child: Text('${_showDone ? '▾' : '▸'} DONE, LAST 7 DAYS ($n)', style: px(6, cInkLight)),
        ),
      ),
      if (_showDone && n == 0) Padding(padding: const EdgeInsets.only(bottom: 8), child: Text('nothing ticked off yet', style: px(5, cInkLight))),
      if (_showDone)
        for (final i in _c.done)
          _HwRow(item: i, today: _c.today, onToggle: () => _c.toggle(i.id), onEdit: () => _openForm(i), onDelete: () => _confirmDelete(i)),
    ]);
  }

  Widget _noteBox() => Container(
        padding: const EdgeInsets.all(12),
        decoration: BoxDecoration(color: cPaper, border: Border.all(color: cInk, width: 2)),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text('NOTE FOR THE PLANNER', style: px(6, cInk)),
          const SizedBox(height: 4),
          Text('anything the planner should know (tired this week, a test coming)', style: px(4, cInkLight, height: 1.8)),
          const SizedBox(height: 8),
          TextField(
            key: const Key('hw-note'),
            controller: _noteText,
            focusNode: _noteFocus,
            minLines: 3,
            maxLines: 6,
            maxLength: 1000,
            style: px(6, cInk, height: 1.8),
            decoration: const InputDecoration(border: OutlineInputBorder(borderRadius: BorderRadius.zero), isDense: true, counterText: ''),
          ),
          const SizedBox(height: 8),
          GestureDetector(
            key: const Key('hw-note-save'),
            onTap: () {
              _noteFocus.unfocus();
              _saveNote();
            },
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 9),
              decoration: BoxDecoration(color: cSage, border: Border.all(color: cInk, width: 2)),
              child: Text('[ SAVE NOTE ]', style: px(6, cInk)),
            ),
          ),
        ]),
      );
}

class _HwRow extends StatelessWidget {
  const _HwRow({required this.item, required this.today, required this.onToggle, required this.onEdit, required this.onDelete});

  final HwItem item;
  final String today;
  final VoidCallback onToggle;
  final VoidCallback onEdit;
  final VoidCallback onDelete;

  @override
  Widget build(BuildContext context) {
    final overdue = !item.done && isOverdue(item, today);
    final dim = item.done ? cInkLight.withValues(alpha: 0.6) : cInk;
    final est = formatMinutes(item.minutes);
    return GestureDetector(
      key: Key('hw-row-${item.id}'),
      behavior: HitTestBehavior.opaque,
      onTap: onEdit,
      child: Container(
        margin: const EdgeInsets.only(bottom: 8),
        decoration: BoxDecoration(
          color: cPaper,
          border: Border.all(color: overdue ? _cOverdue : cInk, width: 2),
          boxShadow: const [BoxShadow(color: cPaperShadow, offset: Offset(3, 3))],
        ),
        child: IntrinsicHeight(
          child: Row(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Container(width: 6, color: subjectColor(item.subject)),
            GestureDetector(
              key: Key('hw-check-${item.id}'),
              behavior: HitTestBehavior.opaque,
              onTap: onToggle,
              child: Padding(
                padding: const EdgeInsets.fromLTRB(12, 12, 10, 12),
                child: Container(
                  width: 24,
                  height: 24,
                  decoration: BoxDecoration(
                    shape: BoxShape.circle,
                    color: item.done ? cSage : Colors.transparent,
                    border: Border.all(color: cInk, width: 2),
                  ),
                  child: item.done ? const Icon(Icons.check, size: 14, color: cInk) : null,
                ),
              ),
            ),
            Expanded(
              child: Padding(
                padding: const EdgeInsets.symmetric(vertical: 10),
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(item.title, style: px(7, dim, height: 1.5, decoration: item.done ? TextDecoration.lineThrough : null)),
                  const SizedBox(height: 8),
                  Wrap(spacing: 8, runSpacing: 6, crossAxisAlignment: WrapCrossAlignment.center, children: [
                    if ((item.subject ?? '').isNotEmpty)
                      Container(
                        padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 4),
                        decoration: BoxDecoration(color: subjectColor(item.subject), border: Border.all(color: cInk, width: 1)),
                        child: Text(item.subject!, style: px(5, cInk, height: 1.2)),
                      ),
                    if (!item.done) Text(dueLabel(item.due, today), style: px(5, overdue ? _cOverdue : cInkLight, height: 1.2)),
                    if (est.isNotEmpty) Text(est, style: px(5, cInkLight, height: 1.2)),
                    if (item.split != null) _Dots(item.split!),
                  ]),
                  if ((item.note ?? '').isNotEmpty) ...[
                    const SizedBox(height: 6),
                    Text(item.note!, style: px(4, cInkLight, height: 1.7)),
                  ],
                ]),
              ),
            ),
            GestureDetector(
              key: Key('hw-delete-${item.id}'),
              behavior: HitTestBehavior.opaque,
              onTap: onDelete,
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 10),
                child: Icon(Icons.delete_outline, size: 18, color: cInkLight.withValues(alpha: 0.7)),
              ),
            ),
          ]),
        ),
      ),
    );
  }
}

/// Five squares, [n] filled: how well the assignment splits into smaller blocks.
class _Dots extends StatelessWidget {
  const _Dots(this.n);
  final int n;

  @override
  Widget build(BuildContext context) => Row(mainAxisSize: MainAxisSize.min, children: [
        for (var i = 1; i <= 5; i++)
          Container(
            width: 6,
            height: 6,
            margin: const EdgeInsets.only(right: 2),
            decoration: BoxDecoration(color: i <= n ? cInk : Colors.transparent, border: Border.all(color: cInk, width: 1)),
          ),
      ]);
}

// ─────────────────────────────── add / edit form (its own page) ───────────────────────────────

class HomeworkFormPage extends StatefulWidget {
  const HomeworkFormPage({super.key, required this.controller, this.item});

  final HomeworkController controller;
  final HwItem? item; // null = a new assignment

  @override
  State<HomeworkFormPage> createState() => _HomeworkFormPageState();
}

class _HomeworkFormPageState extends State<HomeworkFormPage> {
  late final HwDraft _draft = widget.item == null ? HwDraft() : HwDraft.from(widget.item!);
  late final TextEditingController _title = TextEditingController(text: _draft.title);
  late final TextEditingController _subject = TextEditingController(text: _draft.subject);
  late final TextEditingController _custom = TextEditingController(text: _isPreset(_draft.minutes) ? '' : (_draft.minutes?.toString() ?? ''));
  late final TextEditingController _note = TextEditingController(text: _draft.note);
  static const _presets = [15, 30, 45, 60, 90];
  bool _saving = false;
  // Made once per form: pressing SAVE again after a timeout re-sends the same id, so the server updates instead of adding a duplicate.
  late final String _newId = newHomeworkId(DateTime.now());
  String? _error;
  String? _customError;

  static bool _isPreset(int? m) => m != null && _presets.contains(m);

  @override
  void dispose() {
    _title.dispose();
    _subject.dispose();
    _custom.dispose();
    _note.dispose();
    super.dispose();
  }

  String get _today => widget.controller.today;

  Future<void> _submit() async {
    if (_saving) return;
    _draft
      ..title = _title.text
      ..subject = _subject.text
      ..note = _note.text;
    if (_customError != null) {
      setState(() => _error = 'fix the estimate first');
      return;
    }
    setState(() {
      _saving = true;
      _error = null;
    });
    final err = await widget.controller.save(widget.item?.id, _draft, clientId: _newId);
    if (!mounted) return;
    if (err == null) {
      Navigator.of(context).pop();
    } else {
      setState(() {
        _saving = false;
        _error = err;
      });
    }
  }

  Future<void> _pickDate() async {
    final base = DateTime.parse(_draft.due ?? _today);
    final picked = await showDatePicker(
      context: context,
      initialDate: base,
      firstDate: DateTime.parse(_today).subtract(const Duration(days: 30)),
      lastDate: DateTime.parse(_today).add(const Duration(days: 365)),
    );
    if (picked != null) setState(() => _draft.due = ymd(picked));
  }

  Widget _chip(String label, bool on, VoidCallback tap, {Key? key, Color? color}) => GestureDetector(
        key: key,
        onTap: tap,
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 8),
          decoration: BoxDecoration(color: on ? (color ?? cAmber) : cPaper, border: Border.all(color: cInk, width: 2)),
          child: Text(label, style: px(6, cInk, height: 1.2)),
        ),
      );

  Widget _label(String t) => Padding(padding: const EdgeInsets.only(top: 18, bottom: 8), child: Text(t, style: px(6, cInk)));

  InputDecoration _field(String hint) => InputDecoration(
        hintText: hint,
        hintStyle: px(6, cInkLight.withValues(alpha: 0.5)),
        filled: true,
        fillColor: cPaper,
        isDense: true,
        border: const OutlineInputBorder(borderRadius: BorderRadius.zero, borderSide: BorderSide(color: cInk, width: 2)),
      );

  @override
  Widget build(BuildContext context) {
    final subjects = knownSubjects([...widget.controller.open, ...widget.controller.done]);
    final today = DateTime.parse(_today);
    final quick = <(String, String)>[
      ('Today', ymd(today)),
      ('Tomorrow', ymd(today.add(const Duration(days: 1)))),
      for (var i = 2; i <= 6; i++) (dateLabel(ymd(today.add(Duration(days: i)))).split(' ').first, ymd(today.add(Duration(days: i)))),
    ];
    final dueIsQuick = _draft.due != null && quick.any((q) => q.$2 == _draft.due);
    return Scaffold(
      backgroundColor: cBg,
      body: SafeArea(
        child: Column(children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 12, 16, 4),
            child: Row(children: [
              GestureDetector(
                key: const Key('hw-cancel'),
                behavior: HitTestBehavior.opaque,
                onTap: () => Navigator.of(context).maybePop(),
                child: Container(
                  width: 38,
                  height: 38,
                  decoration: BoxDecoration(color: cPaper, border: Border.all(color: cInk, width: 2)),
                  child: const Icon(Icons.close, size: 18, color: cInk),
                ),
              ),
              const SizedBox(width: 12),
              Expanded(child: Text(widget.item == null ? 'NEW ASSIGNMENT' : 'EDIT ASSIGNMENT', style: px(9, cInk, letterSpacing: 1))),
            ]),
          ),
          Expanded(
            child: ListView(padding: const EdgeInsets.fromLTRB(16, 0, 16, 24), children: [
              _label('WHAT IS IT?'),
              TextField(key: const Key('hw-title'), controller: _title, maxLength: 120, style: px(7, cInk, height: 1.6), decoration: _field('Chapter 5 packet').copyWith(counterText: '')),
              _label('CLASS'),
              TextField(key: const Key('hw-subject'), controller: _subject, maxLength: 40, style: px(7, cInk, height: 1.6), decoration: _field('Class A').copyWith(counterText: '')),
              if (subjects.isNotEmpty) ...[
                const SizedBox(height: 8),
                Wrap(spacing: 8, runSpacing: 8, children: [
                  for (final s in subjects.take(8))
                    _chip(s, _subject.text.trim().toLowerCase() == s.toLowerCase(), () => setState(() => _subject.text = s), key: Key('hw-class-$s'), color: subjectColor(s)),
                ]),
              ],
              _label('DUE'),
              Wrap(spacing: 8, runSpacing: 8, children: [
                for (final q in quick) _chip(q.$1, _draft.due == q.$2, () => setState(() => _draft.due = q.$2), key: Key('hw-due-${q.$2}')),
                _chip(_draft.due != null && !dueIsQuick ? dateLabel(_draft.due!) : 'PICK DATE', _draft.due != null && !dueIsQuick, _pickDate, key: const Key('hw-due-pick')),
                _chip('NO DATE', _draft.due == null, () => setState(() => _draft.due = null), key: const Key('hw-due-none')),
              ]),
              _label('HOW LONG? (YOUR HONEST GUESS)'),
              Wrap(spacing: 8, runSpacing: 8, children: [
                for (final m in _presets)
                  _chip(formatMinutes(m), _draft.minutes == m, () => setState(() {
                        _draft.minutes = m;
                        _custom.clear();
                        _customError = null;
                      }), key: Key('hw-min-$m')),
              ]),
              const SizedBox(height: 8),
              TextField(
                key: const Key('hw-custom'),
                controller: _custom,
                style: px(7, cInk, height: 1.6),
                decoration: _field('or type it: 25, 1h 20m').copyWith(errorText: _customError, errorStyle: px(5, _cOverdue)),
                onChanged: (t) => setState(() {
                  if (t.trim().isEmpty) {
                    _customError = null;
                    if (!_isPreset(_draft.minutes)) _draft.minutes = null;
                    return;
                  }
                  final m = parseMinutes(t);
                  if (m == null) {
                    _customError = 'try 45, 1h 20m or 1:20';
                  } else {
                    _customError = null;
                    _draft.minutes = m;
                  }
                }),
              ),
              _label('CAN IT BE SPLIT UP?  1 = ONE SITTING, 5 = EASILY'),
              Row(children: [
                for (var n = 1; n <= 5; n++)
                  Padding(
                    padding: const EdgeInsets.only(right: 8),
                    child: _chip('$n', _draft.split == n, () => setState(() => _draft.split = _draft.split == n ? null : n), key: Key('hw-split-$n'), color: cSage),
                  ),
              ]),
              _label('NOTE (OPTIONAL)'),
              TextField(key: const Key('hw-item-note'), controller: _note, maxLength: 300, minLines: 2, maxLines: 4, style: px(6, cInk, height: 1.8), decoration: _field('anything to remember').copyWith(counterText: '')),
              if (_error != null) ...[
                const SizedBox(height: 14),
                Text(_error!, key: const Key('hw-form-error'), style: px(6, _cOverdue, height: 1.8)),
              ],
              const SizedBox(height: 20),
              GestureDetector(
                key: const Key('hw-save'),
                behavior: HitTestBehavior.opaque,
                onTap: _submit,
                child: Container(
                  width: double.infinity,
                  padding: const EdgeInsets.symmetric(vertical: 14),
                  decoration: BoxDecoration(color: _saving ? cStone : const Color(0xFF4A3728), border: Border.all(color: const Color(0xFF2E1A08), width: 2)),
                  child: Text(_saving ? 'saving...' : '[ SAVE ]', textAlign: TextAlign.center, style: px(8, cPaper, letterSpacing: 1)),
                ),
              ),
            ]),
          ),
        ]),
      ),
    );
  }
}
