import 'package:flutter/foundation.dart';

import 'homework_model.dart';
import 'homework_service.dart';
import 'task_model.dart' show plannerDay;

enum HwLoad { loading, error, ready }

/// Holds what the assignments screen shows and every change to it. The screen only draws this and forwards taps.
///
/// Ticking is optimistic (the row moves at once and snaps back, with a message, if the server says no). Adding, editing, deleting
/// and the note wait for the server and report back, so a form can stay open with what he typed when something fails.
class HomeworkController extends ChangeNotifier {
  HomeworkController(this.api, {DateTime Function()? clock}) : _clock = clock ?? DateTime.now;

  final HomeworkApi api;
  final DateTime Function() _clock;

  HwLoad state = HwLoad.loading;
  String? error; // why the first load failed (state == error)
  String? message; // a short notice shown over the list (a refresh or tick that failed)
  HwSnapshot? data;
  final Set<String> _busy = {};

  String get today => data?.today ?? ymd(plannerDay(_clock()));
  List<HwItem> get open => data?.open ?? const [];
  List<HwItem> get done => data?.recentlyDone ?? const [];
  String get note => data?.note ?? '';
  int get flagged => flaggedCount(open, today);

  void clearMessage() {
    if (message == null) return;
    message = null;
    notifyListeners();
  }

  Future<void> load() async {
    if (data == null) {
      state = HwLoad.loading;
      notifyListeners();
    }
    try {
      data = await api.fetch();
      state = HwLoad.ready;
      error = null;
      message = null;
    } catch (e) {
      if (data == null) {
        state = HwLoad.error;
        error = '$e';
      } else {
        message = "couldn't refresh: $e";
      }
    }
    notifyListeners();
  }

  /// Ticks an open item or unticks a done one.
  Future<void> toggle(String id) async {
    final before = data;
    if (before == null || _busy.contains(id)) return;
    HwItem? item;
    for (final i in [...before.open, ...before.recentlyDone]) {
      if (i.id == id) item = i;
    }
    if (item == null) return;
    final nowDone = !item.done;
    _busy.add(id);
    message = null;
    final moved = item.copyWith(done: nowDone, doneAt: nowDone ? _clock() : null, clearDoneAt: !nowDone);
    data = before.copyWith(
      open: nowDone ? [for (final i in before.open) if (i.id != id) i] : [...before.open, moved],
      recentlyDone: nowDone ? [moved, ...before.recentlyDone] : [for (final i in before.recentlyDone) if (i.id != id) i],
    );
    notifyListeners();
    try {
      data = await api.save(id, {'done': nowDone});
    } catch (e) {
      data = before;
      message = "couldn't ${nowDone ? 'tick' : 'untick'} that: $e";
    } finally {
      _busy.remove(id);
    }
    notifyListeners();
  }

  /// Creates ([id] null) or updates one. Returns null on success, otherwise what went wrong (nothing was changed).
  /// [clientId] is the id a new item is created under; the form makes it once so a retry after a timeout updates the same item instead of adding a second.
  Future<String?> save(String? id, HwDraft draft, {String? clientId}) async {
    final problem = draft.validate();
    if (problem != null) return problem;
    try {
      data = await api.save(id ?? clientId ?? newHomeworkId(_clock()), draft.toFields());
      state = HwLoad.ready;
      message = null;
      notifyListeners();
      return null;
    } catch (e) {
      return "couldn't save: $e";
    }
  }

  /// Deletes one. Returns null on success, otherwise what went wrong (the item stays).
  Future<String?> remove(String id) async {
    try {
      data = await api.delete(id);
      notifyListeners();
      return null;
    } catch (e) {
      message = "couldn't delete that: $e";
      notifyListeners();
      return '$e';
    }
  }

  Future<String?> saveNote(String text) async {
    if (text.trim() == note.trim()) return null;
    try {
      data = await api.saveNote(text);
      notifyListeners();
      return null;
    } catch (e) {
      message = "couldn't save the note: $e";
      notifyListeners();
      return '$e';
    }
  }
}
