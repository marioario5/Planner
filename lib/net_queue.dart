import 'dart:convert';

import 'package:flutter/foundation.dart' show debugPrint;
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// What happened to one request. Decides what a queue does next.
///  ok        the server has it: drop the entry.
///  permanent the server will never accept this entry (400/404/409/422, other 4xx): move it to the rejected list and carry on.
///  auth      wrong or missing token (401/403): pause the queue, keep everything, tell him to check the token.
///  retry     no connection, timeout, 408, 429, 5xx: pause the queue, keep everything, try again later.
enum SendResult { ok, permanent, auth, retry }

SendResult classifyStatus(int status) {
  if (status >= 200 && status < 300) return SendResult.ok;
  if (status == 401 || status == 403) return SendResult.auth;
  if (status == 408 || status == 429) return SendResult.retry;
  if (status >= 400 && status < 500) return SendResult.permanent;
  return SendResult.retry;
}

/// Accepts the old bool-returning senders too (true = ok, false = retry).
SendResult asSendResult(Object? raw) {
  if (raw is SendResult) return raw;
  return raw == true ? SendResult.ok : SendResult.retry;
}

/// One change to a task that has not reached the server yet.
class TaskOp {
  final String taskId;
  final String method; // PATCH or DELETE
  final Map<String, dynamic>? body;
  const TaskOp(this.taskId, this.method, [this.body]);

  Map<String, dynamic> toJson() => {'id': taskId, 'method': method, 'body': body};
  static TaskOp fromJson(Map<String, dynamic> j) =>
      TaskOp(j['id'] as String, j['method'] as String, (j['body'] as Map?)?.cast<String, dynamic>());

  /// The tick this op sets, or null if it is not a tick.
  bool? get doneValue => method == 'PATCH' ? (body?['done'] as bool?) : null;
}

/// A durable, ordered queue of task changes (ticks and deletes). Kept on the phone until the server confirms each one, so a tick made
/// offline stays ticked and goes up later in the order it was made. A change the server will never accept is moved to [rejected]
/// (kept, never silently lost) so the rest continues; a bad token or no connection pauses the queue and keeps everything.
class TaskOutbox {
  static const _queueKey = 'task_outbox';
  static const _rejectedKey = 'task_outbox_rejected';

  final Future<SendResult> Function(TaskOp op) send;
  TaskOutbox({required this.send});

  final List<TaskOp> _queue = [];
  final List<TaskOp> _rejected = [];
  bool _flushing = false;

  /// Why the queue last stopped (auth or retry), or null if it is running clear.
  SendResult? paused;

  int get unsynced => _queue.length;
  List<TaskOp> get rejected => List.unmodifiable(_rejected);
  bool get needsToken => paused == SendResult.auth;

  /// What the queue says a task's tick should be, if a tick for it is waiting (so a refresh does not undo it).
  bool? pendingDone(String taskId) {
    bool? v;
    for (final op in _queue) {
      if (op.taskId == taskId && op.method == 'PATCH' && op.doneValue != null) v = op.doneValue;
    }
    return v;
  }

  bool pendingDelete(String taskId) => _queue.any((o) => o.taskId == taskId && o.method == 'DELETE');

  Future<void> load() async {
    final prefs = await SharedPreferences.getInstance();
    List<TaskOp> read(String key) {
      final raw = prefs.getString(key);
      if (raw == null) return [];
      return [for (final e in (jsonDecode(raw) as List).cast<Map<String, dynamic>>()) TaskOp.fromJson(e)];
    }

    _queue
      ..clear()
      ..addAll(read(_queueKey));
    _rejected
      ..clear()
      ..addAll(read(_rejectedKey));
  }

  Future<void> _save() async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_queueKey, jsonEncode([for (final o in _queue) o.toJson()]));
    await prefs.setString(_rejectedKey, jsonEncode([for (final o in _rejected) o.toJson()]));
  }

  /// Records [op] on the phone, then tries to send everything waiting. Returns the result for this op:
  /// ok (sent), permanent (rejected), or auth/retry (still queued, will go up later).
  Future<SendResult> submit(TaskOp op) async {
    _queue.add(op);
    await _save();
    await flush();
    if (_queue.contains(op)) return paused ?? SendResult.retry;
    return _rejected.contains(op) ? SendResult.permanent : SendResult.ok;
  }

  Future<void> flush() async {
    if (_flushing || _queue.isEmpty) return;
    _flushing = true;
    try {
      paused = null;
      while (_queue.isNotEmpty) {
        final op = _queue.first;
        SendResult r;
        try {
          r = await send(op);
        } catch (_) {
          r = SendResult.retry;
        }
        if (r == SendResult.ok) {
          _queue.remove(op);
        } else if (r == SendResult.permanent) {
          debugPrint('Task change rejected by the server and set aside: ${op.method} ${op.taskId} ${jsonEncode(op.body)}');
          _queue.remove(op);
          _rejected.add(op);
        } else {
          paused = r;
          break;
        }
      }
      await _save();
    } finally {
      _flushing = false;
    }
  }
}

/// Where the server token lives. The real one is the platform's secure storage; tests use [MemoryTokenStore].
abstract class TokenStore {
  Future<String?> read();
  Future<void> write(String token);
  Future<void> delete();
}

class MemoryTokenStore implements TokenStore {
  String? value;
  MemoryTokenStore([this.value]);
  @override
  Future<String?> read() async => value;
  @override
  Future<void> write(String token) async => value = token;
  @override
  Future<void> delete() async => value = null;
}

class SecureTokenStore implements TokenStore {
  static const _key = 'planner_server_token';
  final _s = const FlutterSecureStorage();
  @override
  Future<String?> read() => _s.read(key: _key);
  @override
  Future<void> write(String token) => _s.write(key: _key, value: token);
  @override
  Future<void> delete() => _s.delete(key: _key);
}
