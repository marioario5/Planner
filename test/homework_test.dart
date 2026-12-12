// The assignments screen: the pure rules (homework_model.dart) and the real widget against a fake server.
// The state table these tests follow is at the top of lib/homework_model.dart.

import 'dart:async';

import 'package:cozy_planner/homework_model.dart';
import 'package:cozy_planner/homework_screen.dart';
import 'package:cozy_planner/homework_service.dart';
import 'package:cozy_planner/tasks_service.dart' show TasksException;
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:google_fonts/google_fonts.dart';

const today = '2026-12-10'; // a Thursday

HwItem item(String id, String title, String? due, {String? subject, int? minutes, int? split, bool done = false, String? note}) =>
    HwItem(id: id, title: title, subject: subject, due: due, minutes: minutes, split: split, done: done, note: note);

/// An in-memory server. [online] false makes every call fail the way a dead connection does.
class FakeApi implements HomeworkApi {
  FakeApi(List<HwItem> items, {this.note = ''}) : items = [...items];

  final List<HwItem> items;
  String note;
  bool online = true;
  Completer<void>? gate; // when set, fetch waits for it (to look at the loading state)
  final List<String> calls = [];
  final List<Map<String, dynamic>> saved = [];

  HwSnapshot _snap() => HwSnapshot(
        today: today,
        open: [for (final i in items) if (!i.done) i],
        recentlyDone: [for (final i in items) if (i.done) i],
        note: note,
      );

  void _need() {
    if (!online) throw const TasksException("can't reach the server");
  }

  @override
  Future<HwSnapshot> fetch() async {
    calls.add('fetch');
    if (gate != null) await gate!.future;
    _need();
    return _snap();
  }

  @override
  Future<HwSnapshot> save(String id, Map<String, dynamic> fields) async {
    calls.add('save $id');
    _need();
    saved.add({'id': id, ...fields});
    final at = items.indexWhere((i) => i.id == id);
    final prev = at >= 0 ? items[at] : null;
    final next = HwItem(
      id: id,
      title: (fields['title'] as String?) ?? prev!.title,
      subject: fields.containsKey('subject') ? fields['subject'] as String? : prev?.subject,
      due: fields.containsKey('due') ? fields['due'] as String? : prev?.due,
      minutes: fields.containsKey('minutes') ? fields['minutes'] as int? : prev?.minutes,
      split: fields.containsKey('split') ? fields['split'] as int? : prev?.split,
      note: fields.containsKey('note') ? fields['note'] as String? : prev?.note,
      done: (fields['done'] as bool?) ?? prev?.done ?? false,
    );
    if (at >= 0) {
      items[at] = next;
    } else {
      items.add(next);
    }
    return _snap();
  }

  @override
  Future<HwSnapshot> delete(String id) async {
    calls.add('delete $id');
    _need();
    items.removeWhere((i) => i.id == id);
    return _snap();
  }

  @override
  Future<HwSnapshot> saveNote(String text) async {
    calls.add('note');
    _need();
    note = text.trim();
    return _snap();
  }
}

void main() {
  group('rules (homework_model.dart)', () {
    test('sections: boundaries between overdue, today, tomorrow, this week, later and no date', () {
      HwGroupKind g(String? due) => groupOf(item('x', 't', due), today);
      expect(g('2026-12-09'), HwGroupKind.overdue);
      expect(g('2026-12-10'), HwGroupKind.today);
      expect(g('2026-12-11'), HwGroupKind.tomorrow);
      expect(g('2026-12-12'), HwGroupKind.thisWeek);
      expect(g('2026-12-17'), HwGroupKind.thisWeek); // 7 days out is still this week
      expect(g('2026-12-18'), HwGroupKind.later);
      expect(g(null), HwGroupKind.noDate);
    });

    test('grouping keeps section order, hides empty sections and sorts by due date inside one', () {
      final groups = groupItems([
        item('a', 'later', '2027-01-04'),
        item('b', 'late', '2026-12-01'),
        item('c', 'wk2', '2026-12-14'),
        item('d', 'wk1', '2026-12-12'),
        item('e', 'none', null),
        item('f', 'done one', '2026-12-10', done: true),
      ], today);
      expect(groups.map((x) => x.kind), [HwGroupKind.overdue, HwGroupKind.thisWeek, HwGroupKind.later, HwGroupKind.noDate]);
      expect(groups[1].items.map((i) => i.id), ['d', 'c']);
    });

    test('due labels', () {
      expect(dueLabel('2026-12-10', today), 'Today');
      expect(dueLabel('2026-12-11', today), 'Tomorrow');
      expect(dueLabel('2026-12-18', today), 'Fri Dec 18');
      expect(dueLabel('2026-12-08', today), '2d overdue');
      expect(dueLabel(null, today), 'no date');
    });

    test('minutes: formatting and parsing', () {
      expect(formatMinutes(80), '1h 20m');
      expect(formatMinutes(60), '1h');
      expect(formatMinutes(45), '45m');
      expect(formatMinutes(null), '');
      expect(parseMinutes('25'), 25);
      expect(parseMinutes('1h 20m'), 80);
      expect(parseMinutes('1h'), 60);
      expect(parseMinutes('1:20'), 80);
      expect(parseMinutes('45m'), 45);
      expect(parseMinutes('0'), isNull);
      expect(parseMinutes('abc'), isNull);
      expect(parseMinutes('999'), isNull);
    });

    test('summary and the badge count: due tomorrow or sooner, overdue included', () {
      final open = [item('a', 'x', '2026-12-09', minutes: 30), item('b', 'y', '2026-12-11', minutes: 90), item('c', 'z', '2026-12-20'), item('d', 'w', null, minutes: 15)];
      final s = summarize(open, today);
      expect(s.open, 4);
      expect(s.flagged, 2);
      expect(s.totalMinutes, 135);
      expect(s.unestimated, 1);
      expect(s.nextDue, '1d overdue');
      expect(flaggedCount(open, today), 2);
    });

    test('a class keeps its color, and the form validates', () {
      expect(subjectColor('AP Chem'), subjectColor('  ap chem '));
      expect(HwDraft().validate(), 'needs a title');
      expect(HwDraft(title: 'x', minutes: 0).validate(), isNotNull);
      expect(HwDraft(title: 'x', minutes: 45).validate(), isNull);
      expect(HwDraft(title: ' Packet ', subject: '').toFields(), {'title': 'Packet', 'subject': null, 'due': null, 'minutes': null, 'split': null, 'note': null});
      expect(newHomeworkId(DateTime.fromMillisecondsSinceEpoch(1700000000000)), startsWith('hw-'));
    });
  });

  group('the screen', () {
    setUpAll(() => GoogleFonts.config.allowRuntimeFetching = false);

    void ignoreFontErrors() {
      final original = FlutterError.onError;
      FlutterError.onError = (details) {
        if (details.exceptionAsString().toLowerCase().contains('font')) return;
        original?.call(details);
      };
      addTearDown(() => FlutterError.onError = original);
    }

    Future<void> open(WidgetTester tester, FakeApi api) async {
      ignoreFontErrors();
      await tester.binding.setSurfaceSize(const Size(420, 1600));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      await tester.pumpWidget(MaterialApp(home: HomeworkScreen(api: api, clock: () => DateTime(2026, 12, 10, 12))));
      await tester.pumpAndSettle();
    }

    List<HwItem> sample() => [
          item('late', 'Reading quiz', '2026-12-08', subject: 'English', minutes: 20),
          item('now', 'Chem packet', '2026-12-10', subject: 'AP Chem', minutes: 80, split: 5),
          item('tmr', 'Stats worksheet', '2026-12-11', subject: 'AP Stats', minutes: 45),
          item('wk', 'Lab report', '2026-12-15', subject: 'AP Chem', minutes: 90, split: 2),
          item('far', 'Essay draft', '2027-01-04', subject: 'English'),
          item('nodate', 'Someday thing', null),
          item('fin', 'Old worksheet', '2026-12-09', subject: 'AP Stats', done: true),
        ];

    testWidgets('shows loading first, then the sections in order with the right rows', (tester) async {
      final api = FakeApi(sample())..gate = Completer<void>();
      ignoreFontErrors();
      await tester.binding.setSurfaceSize(const Size(420, 1600));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      await tester.pumpWidget(MaterialApp(home: HomeworkScreen(api: api, clock: () => DateTime(2026, 12, 10, 12))));
      await tester.pump();
      expect(find.byKey(const Key('hw-loading')), findsOneWidget);
      api.gate!.complete();
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('hw-loading')), findsNothing);

      for (final k in ['overdue', 'today', 'tomorrow', 'thisWeek', 'later', 'noDate']) {
        expect(find.byKey(Key('hw-section-$k')), findsOneWidget, reason: k);
      }
      double y(String k) => tester.getTopLeft(find.byKey(Key('hw-section-$k'))).dy;
      expect(y('overdue') < y('today') && y('today') < y('tomorrow') && y('tomorrow') < y('thisWeek') && y('thisWeek') < y('later') && y('later') < y('noDate'), isTrue);
      expect(find.descendant(of: find.byKey(const Key('hw-row-late')), matching: find.text('2d overdue')), findsOneWidget);
      expect(find.text('1h 20m'), findsOneWidget);
      expect(find.text('Chem packet'), findsOneWidget);
      expect(find.text('Old worksheet'), findsNothing); // done items are collapsed
    });

    testWidgets('empty list says so, and hides the empty sections', (tester) async {
      await open(tester, FakeApi([]));
      expect(find.text('Nothing due. Enjoy it.'), findsOneWidget);
      expect(find.byKey(const Key('hw-section-today')), findsNothing);
    });

    testWidgets('an offline first load shows the message and RETRY brings the list in', (tester) async {
      final api = FakeApi(sample())..online = false;
      await open(tester, api);
      expect(find.byKey(const Key('hw-error')), findsOneWidget);
      expect(find.text("can't reach the server"), findsOneWidget);
      api.online = true;
      await tester.tap(find.byKey(const Key('hw-retry')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('hw-error')), findsNothing);
      expect(find.text('Chem packet'), findsOneWidget);
    });

    testWidgets('ticking moves the row to Done at once; unticking from Done puts it back in its section', (tester) async {
      final api = FakeApi(sample());
      await open(tester, api);
      await tester.tap(find.byKey(const Key('hw-check-now')));
      await tester.pumpAndSettle();
      expect(api.calls, contains('save now'));
      expect(api.saved.last, {'id': 'now', 'done': true});
      expect(find.text('Chem packet'), findsNothing);
      expect(find.byKey(const Key('hw-section-today')), findsNothing); // its section is empty now
      expect(find.textContaining('DONE, LAST 7 DAYS (2)'), findsOneWidget);

      await tester.tap(find.byKey(const Key('hw-done-header')));
      await tester.pumpAndSettle();
      expect(find.text('Chem packet'), findsOneWidget);
      await tester.tap(find.byKey(const Key('hw-check-now')));
      await tester.pumpAndSettle();
      expect(api.saved.last, {'id': 'now', 'done': false});
      expect(find.byKey(const Key('hw-section-today')), findsOneWidget);
    });

    testWidgets('a tick the server refuses snaps back with a message', (tester) async {
      final api = FakeApi(sample());
      await open(tester, api);
      api.online = false;
      await tester.tap(find.byKey(const Key('hw-check-now')));
      await tester.pumpAndSettle();
      expect(find.text('Chem packet'), findsOneWidget);
      expect(find.byKey(const Key('hw-section-today')), findsOneWidget);
      expect(find.byKey(const Key('hw-message')), findsOneWidget);
      expect(find.textContaining("couldn't tick that"), findsOneWidget);
    });

    testWidgets('adding: title, class chip, due chip and estimate chip are sent, and the row appears', (tester) async {
      final api = FakeApi(sample());
      await open(tester, api);
      await tester.tap(find.byKey(const Key('hw-add')));
      await tester.pumpAndSettle();
      await tester.enterText(find.byKey(const Key('hw-title')), 'History reading');
      await tester.tap(find.byKey(const Key('hw-class-English')));
      await tester.tap(find.byKey(const Key('hw-due-2026-12-11')));
      await tester.tap(find.byKey(const Key('hw-min-30')));
      await tester.tap(find.byKey(const Key('hw-split-4')));
      await tester.pump();
      await tester.tap(find.byKey(const Key('hw-save')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('hw-title')), findsNothing); // the form closed
      expect(find.text('History reading'), findsOneWidget);
      final sent = api.saved.last;
      expect(sent['id'], startsWith('hw-'));
      expect(sent, containsPair('title', 'History reading'));
      expect(sent, containsPair('subject', 'English'));
      expect(sent, containsPair('due', '2026-12-11'));
      expect(sent, containsPair('minutes', 30));
      expect(sent, containsPair('split', 4));
    });

    testWidgets('saving with no title stays on the form and says why', (tester) async {
      final api = FakeApi(sample());
      await open(tester, api);
      await tester.tap(find.byKey(const Key('hw-add')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('hw-save')));
      await tester.pumpAndSettle();
      expect(find.text('needs a title'), findsOneWidget);
      expect(find.byKey(const Key('hw-title')), findsOneWidget);
      expect(api.calls.where((c) => c.startsWith('save')), isEmpty);
    });

    testWidgets('a failed save keeps the form open with everything typed, and the retry works', (tester) async {
      final api = FakeApi(sample());
      await open(tester, api);
      await tester.tap(find.byKey(const Key('hw-add')));
      await tester.pumpAndSettle();
      await tester.enterText(find.byKey(const Key('hw-title')), 'Typed and precious');
      await tester.enterText(find.byKey(const Key('hw-custom')), '1h 20m');
      await tester.pump();
      api.online = false;
      await tester.tap(find.byKey(const Key('hw-save')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('hw-form-error')), findsOneWidget);
      expect(find.text('Typed and precious'), findsOneWidget); // still in the field
      expect(find.byKey(const Key('hw-title')), findsOneWidget);
      api.online = true;
      await tester.tap(find.byKey(const Key('hw-save')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('hw-title')), findsNothing);
      expect(find.text('Typed and precious'), findsOneWidget);
      expect(api.saved.last, containsPair('minutes', 80));
    });

    testWidgets('a bad custom estimate blocks saving', (tester) async {
      final api = FakeApi(sample());
      await open(tester, api);
      await tester.tap(find.byKey(const Key('hw-add')));
      await tester.pumpAndSettle();
      await tester.enterText(find.byKey(const Key('hw-title')), 'x');
      await tester.enterText(find.byKey(const Key('hw-custom')), 'soon');
      await tester.pump();
      expect(find.text('try 45, 1h 20m or 1:20'), findsOneWidget);
      await tester.tap(find.byKey(const Key('hw-save')));
      await tester.pumpAndSettle();
      expect(api.calls.where((c) => c.startsWith('save')), isEmpty);
    });

    testWidgets('editing opens the form filled in, and saving updates that row in place', (tester) async {
      final api = FakeApi(sample());
      await open(tester, api);
      await tester.tap(find.byKey(const Key('hw-row-tmr')));
      await tester.pumpAndSettle();
      expect(find.text('Stats worksheet'), findsOneWidget);
      expect(find.text('EDIT ASSIGNMENT'), findsOneWidget);
      await tester.enterText(find.byKey(const Key('hw-title')), 'Stats worksheet 2');
      await tester.tap(find.byKey(const Key('hw-save')));
      await tester.pumpAndSettle();
      expect(api.saved.last, containsPair('id', 'tmr'));
      expect(find.text('Stats worksheet 2'), findsOneWidget);
      expect(find.text('Stats worksheet'), findsNothing);
    });

    testWidgets('delete asks first: KEEP leaves it, DELETE removes it, an offline delete keeps it with a message', (tester) async {
      final api = FakeApi(sample());
      await open(tester, api);
      await tester.tap(find.byKey(const Key('hw-delete-far')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('hw-delete-no')));
      await tester.pumpAndSettle();
      expect(find.text('Essay draft'), findsOneWidget);
      expect(api.calls.where((c) => c.startsWith('delete')), isEmpty);

      api.online = false;
      await tester.tap(find.byKey(const Key('hw-delete-far')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('hw-delete-yes')));
      await tester.pumpAndSettle();
      expect(find.text('Essay draft'), findsOneWidget);
      expect(find.byKey(const Key('hw-message')), findsOneWidget);

      api.online = true;
      await tester.tap(find.byKey(const Key('hw-delete-far')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('hw-delete-yes')));
      await tester.pumpAndSettle();
      expect(find.text('Essay draft'), findsNothing);
      expect(api.items.any((i) => i.id == 'far'), isFalse);
    });

    testWidgets('the note for the planner saves from the button, and a failed save keeps the text', (tester) async {
      final api = FakeApi(sample(), note: 'old note');
      await open(tester, api);
      final field = find.byKey(const Key('hw-note'));
      await tester.ensureVisible(field);
      expect(find.text('old note'), findsOneWidget);
      await tester.enterText(field, 'tired this week');
      api.online = false;
      await tester.tap(find.byKey(const Key('hw-note-save')));
      await tester.pumpAndSettle();
      expect(find.text('tired this week'), findsOneWidget);
      expect(find.textContaining("couldn't save the note"), findsOneWidget);
      api.online = true;
      await tester.tap(find.byKey(const Key('hw-note-save')));
      await tester.pumpAndSettle();
      expect(api.note, 'tired this week');
    });

    testWidgets('the summary strip counts open items, those due tomorrow or sooner, and the total estimate', (tester) async {
      await open(tester, FakeApi(sample()));
      final strip = find.byKey(const Key('hw-summary'));
      expect(find.descendant(of: strip, matching: find.text('6')), findsOneWidget); // open
      expect(find.descendant(of: strip, matching: find.text('3')), findsOneWidget); // overdue + today + tomorrow
      expect(find.descendant(of: strip, matching: find.text('3h 55m')), findsOneWidget); // 20+80+45+90
    });
  });
}
