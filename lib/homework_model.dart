// The assignments list: pure logic only (no widgets, no network), so the rules live in one testable place.
//
// STATE TABLE for the assignments screen (HomeworkScreen)
// ----------------------------------------------------------------------------------------------------------------
// screen state | what is visible                                   | taps
// loading      | header, "loading..."                              | back
// error (no data yet) | header, the message, [ RETRY ]             | RETRY reloads; back
// ready, empty | summary "0 open", "Nothing due. Enjoy it.", + ADD, note | + ADD opens the form
// ready, items | summary, sections (Overdue / Today / Tomorrow / This week / Later / No date, empty ones hidden),
//              | "Done (last 7 days)" (collapsed), planner note, + ADD
// row, open    | empty round box, title, class chip, due label, estimate, 5 dots
//              |   tap box   -> optimistic tick: row moves to Done; server failure rolls it back and shows a message
//              |   tap row   -> edit form;  trash icon -> confirm, then delete (failure keeps the row and shows a message)
// row, done    | filled box, struck-through title (only inside "Done")
//              |   tap box   -> optimistic untick: row returns to its section; failure rolls it back
// form         | title, class (chips of classes used before), due (Today/Tomorrow/weekday chips + date picker + none),
//              | estimate (15/30/45/60/90 + custom minutes), splittable 1-5, note; [ SAVE ] [ CANCEL ]
//              |   SAVE with no title -> message "needs a title"; SAVE while sending -> ignored (button shows "saving...")
//              |   server failure -> the form STAYS OPEN with everything typed and a message; success -> closes, list updates
// planner note | text area; saved on [ SAVE NOTE ] and when the field loses focus; failure keeps the text and shows a message
// refresh      | pull down on the list, or on opening; a refresh failure with data on screen keeps the data and shows a message
// ----------------------------------------------------------------------------------------------------------------

import 'dart:ui' show Color;

import 'palette.dart';

/// One assignment as the server sends it.
class HwItem {
  final String id;
  final String title;
  final String? subject;
  final String? due; // YYYY-MM-DD
  final int? minutes;
  final int? split; // 1 (one sitting) .. 5 (splits easily)
  final String? note;
  final bool done;
  final DateTime? doneAt;

  const HwItem({
    required this.id,
    required this.title,
    this.subject,
    this.due,
    this.minutes,
    this.split,
    this.note,
    this.done = false,
    this.doneAt,
  });

  factory HwItem.fromJson(Map<String, dynamic> j) => HwItem(
        id: j['id'] as String,
        title: (j['title'] as String?) ?? '',
        subject: j['subject'] as String?,
        due: j['due'] as String?,
        minutes: j['minutes'] as int?,
        split: j['split'] as int?,
        note: j['note'] as String?,
        done: (j['done'] as bool?) ?? false,
        doneAt: j['done_at'] is int ? DateTime.fromMillisecondsSinceEpoch(j['done_at'] as int) : null,
      );

  HwItem copyWith({bool? done, DateTime? doneAt, bool clearDoneAt = false}) => HwItem(
        id: id,
        title: title,
        subject: subject,
        due: due,
        minutes: minutes,
        split: split,
        note: note,
        done: done ?? this.done,
        doneAt: clearDoneAt ? null : (doneAt ?? this.doneAt),
      );
}

/// Everything GET /api/homework returns that the screen uses.
class HwSnapshot {
  final String today; // the planner day, YYYY-MM-DD
  final List<HwItem> open;
  final List<HwItem> recentlyDone;
  final String note;

  const HwSnapshot({required this.today, required this.open, required this.recentlyDone, required this.note});

  factory HwSnapshot.fromJson(Map<String, dynamic> j) => HwSnapshot(
        today: j['today'] as String,
        open: [for (final i in (j['open'] as List? ?? const [])) HwItem.fromJson(i as Map<String, dynamic>)],
        recentlyDone: [for (final i in (j['recently_done'] as List? ?? const [])) HwItem.fromJson(i as Map<String, dynamic>)],
        note: (j['note_for_planner'] as String?) ?? '',
      );

  HwSnapshot copyWith({List<HwItem>? open, List<HwItem>? recentlyDone, String? note}) => HwSnapshot(
        today: today,
        open: open ?? this.open,
        recentlyDone: recentlyDone ?? this.recentlyDone,
        note: note ?? this.note,
      );
}

DateTime _day(String ymd) {
  final p = ymd.split('-');
  return DateTime.utc(int.parse(p[0]), int.parse(p[1]), int.parse(p[2]));
}

String ymd(DateTime d) =>
    '${d.year.toString().padLeft(4, '0')}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}';

/// Whole days from [today] to [due] (negative = overdue), or null with no due date.
int? daysLeft(String? due, String today) => due == null ? null : _day(due).difference(_day(today)).inDays;

enum HwGroupKind { overdue, today, tomorrow, thisWeek, later, noDate }

const Map<HwGroupKind, String> hwGroupTitles = {
  HwGroupKind.overdue: 'OVERDUE',
  HwGroupKind.today: 'TODAY',
  HwGroupKind.tomorrow: 'TOMORROW',
  HwGroupKind.thisWeek: 'THIS WEEK',
  HwGroupKind.later: 'LATER',
  HwGroupKind.noDate: 'NO DATE',
};

HwGroupKind groupOf(HwItem i, String today) {
  final d = daysLeft(i.due, today);
  if (d == null) return HwGroupKind.noDate;
  if (d < 0) return HwGroupKind.overdue;
  if (d == 0) return HwGroupKind.today;
  if (d == 1) return HwGroupKind.tomorrow;
  if (d <= 7) return HwGroupKind.thisWeek;
  return HwGroupKind.later;
}

class HwGroup {
  final HwGroupKind kind;
  final List<HwItem> items;
  const HwGroup(this.kind, this.items);
}

int _byDue(HwItem a, HwItem b) {
  final c = (a.due ?? '9999').compareTo(b.due ?? '9999');
  return c != 0 ? c : a.title.toLowerCase().compareTo(b.title.toLowerCase());
}

/// Open items in section order; empty sections are left out; inside a section the soonest due comes first.
List<HwGroup> groupItems(List<HwItem> open, String today) {
  final out = <HwGroup>[];
  for (final kind in HwGroupKind.values) {
    final items = open.where((i) => !i.done && groupOf(i, today) == kind).toList()..sort(_byDue);
    if (items.isNotEmpty) out.add(HwGroup(kind, items));
  }
  return out;
}

const _weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const _months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/// "Fri Dec 18".
String dateLabel(String due) {
  final d = _day(due);
  return '${_weekdays[d.weekday - 1]} ${_months[d.month - 1]} ${d.day}';
}

/// What the row shows for the due date: Today / Tomorrow / "Fri Dec 18" / "2d overdue" / "no date".
String dueLabel(String? due, String today) {
  final d = daysLeft(due, today);
  if (d == null) return 'no date';
  if (d < 0) return '${-d}d overdue';
  if (d == 0) return 'Today';
  if (d == 1) return 'Tomorrow';
  return dateLabel(due!);
}

bool isOverdue(HwItem i, String today) => (daysLeft(i.due, today) ?? 0) < 0;

/// 80 -> "1h 20m", 60 -> "1h", 45 -> "45m", null -> "".
String formatMinutes(int? m) {
  if (m == null || m <= 0) return '';
  final h = m ~/ 60;
  final r = m % 60;
  if (h == 0) return '${r}m';
  return r == 0 ? '${h}h' : '${h}h ${r}m';
}

/// Parses "80", "1h", "1h 20m", "1:20", "45m" into minutes; null when it is not a usable length.
int? parseMinutes(String text) {
  final t = text.trim().toLowerCase();
  if (t.isEmpty) return null;
  final plain = int.tryParse(t);
  if (plain != null) return plain > 0 && plain <= 720 ? plain : null;
  final colon = RegExp(r'^(\d+):(\d{1,2})$').firstMatch(t);
  if (colon != null) {
    final v = int.parse(colon.group(1)!) * 60 + int.parse(colon.group(2)!);
    return v > 0 && v <= 720 ? v : null;
  }
  final hm = RegExp(r'^(?:(\d+)\s*h)?\s*(?:(\d+)\s*m?)?$').firstMatch(t);
  if (hm == null || (hm.group(1) == null && hm.group(2) == null)) return null;
  final v = (int.tryParse(hm.group(1) ?? '0') ?? 0) * 60 + (int.tryParse(hm.group(2) ?? '0') ?? 0);
  return v > 0 && v <= 720 ? v : null;
}

class HwSummary {
  final int open;
  final int flagged; // due tomorrow or sooner, overdue included
  final int totalMinutes;
  final int unestimated;
  final String? nextDue; // label of the soonest due date among open items
  const HwSummary(this.open, this.flagged, this.totalMinutes, this.unestimated, this.nextDue);
}

HwSummary summarize(List<HwItem> open, String today) {
  final items = open.where((i) => !i.done).toList();
  final dated = items.where((i) => i.due != null).toList()..sort(_byDue);
  return HwSummary(
    items.length,
    flaggedCount(items, today),
    items.fold(0, (a, i) => a + (i.minutes ?? 0)),
    items.where((i) => i.minutes == null).length,
    dated.isEmpty ? null : dueLabel(dated.first.due, today),
  );
}

/// How many open items are due tomorrow or sooner (what the badge on the main screen shows).
int flaggedCount(List<HwItem> open, String today) =>
    open.where((i) => !i.done && (daysLeft(i.due, today) ?? 99) <= 1).length;

/// The same class always gets the same color.
Color subjectColor(String? subject) {
  const palette = [cAmber, cTeal, cLavender, cSage, cRose, cPlum, cStone];
  final s = (subject ?? '').trim().toLowerCase();
  if (s.isEmpty) return cStone;
  var h = 0;
  for (final c in s.codeUnits) {
    h = (h * 31 + c) & 0x7fffffff;
  }
  return palette[h % palette.length];
}

/// Classes used before, most used first (for the form's quick chips).
List<String> knownSubjects(Iterable<HwItem> items) {
  final counts = <String, int>{};
  final names = <String, String>{};
  for (final i in items) {
    final s = i.subject?.trim();
    if (s == null || s.isEmpty) continue;
    counts.update(s.toLowerCase(), (n) => n + 1, ifAbsent: () => 1);
    names.putIfAbsent(s.toLowerCase(), () => s);
  }
  final keys = counts.keys.toList()..sort((a, b) => counts[b]!.compareTo(counts[a]!));
  return [for (final k in keys) names[k]!];
}

/// A fresh id for a new item (the server wants a lowercase slug).
String newHomeworkId(DateTime now) => 'hw-${now.millisecondsSinceEpoch.toRadixString(36)}';

/// What he typed in the form. [validate] says what is wrong, or null.
class HwDraft {
  String title;
  String subject;
  String? due;
  int? minutes;
  int? split;
  String note;

  HwDraft({this.title = '', this.subject = '', this.due, this.minutes, this.split, this.note = ''});

  factory HwDraft.from(HwItem i) => HwDraft(
        title: i.title,
        subject: i.subject ?? '',
        due: i.due,
        minutes: i.minutes,
        split: i.split,
        note: i.note ?? '',
      );

  String? validate() {
    if (title.trim().isEmpty) return 'needs a title';
    if (title.trim().length > 120) return 'title is too long (120 max)';
    if (subject.trim().length > 40) return 'class name is too long (40 max)';
    if (note.trim().length > 300) return 'note is too long (300 max)';
    if (minutes != null && (minutes! < 1 || minutes! > 720)) return 'estimate must be 1 to 720 minutes';
    return null;
  }

  /// The fields for PUT /api/homework/:id. Cleared fields go out as null so the server clears them.
  Map<String, dynamic> toFields() => {
        'title': title.trim(),
        'subject': subject.trim().isEmpty ? null : subject.trim(),
        'due': due,
        'minutes': minutes,
        'split': split,
        'note': note.trim().isEmpty ? null : note.trim(),
      };
}
