import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart' show debugPrint;
import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';

import 'gym_tracker.dart' show RemoteState;
import 'net_queue.dart';
import 'task_model.dart';

/// Thrown with a message that is safe to show on screen.
class TasksException implements Exception {
  final String message;
  const TasksException(this.message);
  @override
  String toString() => message;
}

/// Talks to the planner server (see /server). Claude publishes the day's list
/// there through MCP; this app reads it and writes check-offs back.
class TasksService {
  static const _urlKey = 'planner_server_url';
  static const _tokenKey = 'planner_server_token';
  static const _timeout = Duration(seconds: 15);

  static String? _baseUrl;
  static String? _token;

  /// Where the token is kept (secure storage). Tests swap in a [MemoryTokenStore].
  static TokenStore tokenStore = SecureTokenStore();
  static http.Client Function() clientFactory = http.Client.new;

  /// Task ticks and deletes waiting for the server (kept across restarts).
  static final TaskOutbox outbox = TaskOutbox(send: _sendOp);

  static String? get baseUrl => _baseUrl;
  static String? get token => _token;
  static bool get isConfigured =>
      (_baseUrl?.isNotEmpty ?? false) && (_token?.isNotEmpty ?? false);

  /// Reads the saved server address and token. Call once at startup.
  static Future<void> load() async {
    final prefs = await SharedPreferences.getInstance();
    _baseUrl = prefs.getString(_urlKey);
    // The token used to sit in plain shared_preferences: move it into secure storage once, then delete the plaintext copy.
    final legacy = prefs.getString(_tokenKey);
    try {
      if (legacy != null && legacy.isNotEmpty) {
        await tokenStore.write(legacy);
        await prefs.remove(_tokenKey);
      }
      _token = await tokenStore.read();
    } catch (e) {
      debugPrint('Token store error: $e');
      _token = legacy; // keep working; the plaintext copy stays until secure storage works
    }
    await outbox.load();
  }

  static Future<void> saveConfig(String url, String token) async {
    var cleaned = url.trim();
    if (cleaned.isNotEmpty && !cleaned.contains('://')) cleaned = 'https://$cleaned';
    cleaned = cleaned.replaceAll(RegExp(r'/+$'), '');

    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_urlKey, cleaned);
    await tokenStore.write(token.trim());
    await prefs.remove(_tokenKey);
    _baseUrl = cleaned;
    _token = token.trim();
  }

  static Future<void> clearConfig() async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.remove(_urlKey);
    await prefs.remove(_tokenKey);
    await tokenStore.delete();
    _baseUrl = null;
    _token = null;
  }

  static Map<String, String> get _headers => {
        'Authorization': 'Bearer $_token',
        'Content-Type': 'application/json',
      };

  static String _today() {
    final now = plannerDay();
    final m = now.month.toString().padLeft(2, '0');
    final d = now.day.toString().padLeft(2, '0');
    return '${now.year}-$m-$d';
  }

  /// One request on a fresh client, with the timeout. (The client can be swapped in tests.)
  static Future<http.Response> _call(Future<http.Response> Function(http.Client c) run) async {
    final client = clientFactory();
    try {
      return await run(client).timeout(_timeout);
    } finally {
      client.close();
    }
  }

  static TaskTag _tagFromName(String? name) {
    return TaskTag.values.firstWhere(
      (tag) => tag.name == name,
      orElse: () => TaskTag.school,
    );
  }

  static TasksException _statusError(http.Response res) {
    if (res.statusCode == 401) return const TasksException('wrong token');
    return TasksException('server error (${res.statusCode})');
  }

  /// Today's plan: tasks (timed ones in clock order, untimed last, including
  /// ones already checked off) plus the headline and info sections Claude wrote.
  /// Throws [TasksException] if the server can't be reached.
  static Future<DayPlan> fetchDay() async {
    if (!isConfigured) throw const TasksException('not connected');

    try {
      final res = await _call((c) => c.get(Uri.parse('$_baseUrl/api/tasks?date=${_today()}'), headers: _headers));
      if (res.statusCode != 200) throw _statusError(res);

      final body = jsonDecode(res.body) as Map<String, dynamic>;
      final tasks = (body['tasks'] as List)
          .cast<Map<String, dynamic>>()
          .map((t) => Task(
                id: t['id'] as String,
                label: t['title'] as String,
                done: t['done'] as bool,
                tag: _tagFromName(t['tag'] as String?),
                plan: (t['plan'] as String?) == 'B' ? 'B' : 'A', // absent on an older server
                start: t['start'] as String?,
                minutes: t['minutes'] as int?,
                notes: t['notes'] as String?,
                // Both absent on a server that predates the Start button and flag.
                startedAt: DateTime.tryParse((t['started'] as String?) ?? '')?.toLocal(),
                completedAt: DateTime.tryParse((t['completed'] as String?) ?? '')?.toLocal(),
                pausedAt: DateTime.tryParse((t['paused'] as String?) ?? '')?.toLocal(),
                pausedMs: (t['paused_ms'] as int?) ?? 0,
                flagged: (t['flagged'] as bool?) ?? false,
              ))
          .toList();
      // `sections` is absent on a server that predates info sections.
      final sections = ((body['sections'] as List?) ?? const [])
          .cast<Map<String, dynamic>>()
          .map((s) => InfoSection(
                title: s['title'] as String,
                body: s['body'] as String,
              ))
          .toList();
      return DayPlan(
        tasks: tasks,
        headline: body['headline'] as String?,
        sections: sections,
        rating: body['rating'] as int?,
      );
    } on TasksException {
      rethrow;
    } on FormatException {
      throw const TasksException('bad server address');
    } catch (e) {
      debugPrint('Tasks fetch error: $e');
      throw const TasksException("can't reach server");
    }
  }

  /// Sends one queued task change. DELETE of a task that is already gone counts as done.
  static Future<SendResult> _sendOp(TaskOp op) async {
    if (!isConfigured) return SendResult.auth;
    final client = clientFactory();
    try {
      final uri = Uri.parse('$_baseUrl/api/tasks/${Uri.encodeComponent(op.taskId)}');
      final res = await (op.method == 'DELETE'
              ? client.delete(uri, headers: _headers)
              : client.patch(uri, headers: _headers, body: jsonEncode(op.body)))
          .timeout(_timeout);
      if (op.method == 'DELETE' && res.statusCode == 404) return SendResult.ok;
      return classifyStatus(res.statusCode);
    } catch (e) {
      debugPrint('Task update error: $e');
      return SendResult.retry;
    } finally {
      client.close();
    }
  }

  static Future<bool> _patchTask(Task task, Map<String, dynamic> body) async =>
      (await _sendOp(TaskOp(task.id, 'PATCH', body))) == SendResult.ok;

  /// Deletes a task on the server; queued (kept and retried) when offline.
  static Future<SendResult> deleteTask(Task task) => outbox.submit(TaskOp(task.id, 'DELETE'));

  /// Unticking also clears the Start press, so the task starts over.
  /// With [restore] (ticking again right after an accidental untick) the server puts the old Start press and
  /// finish time back instead of stamping "now".
  static Future<SendResult> setTaskCompleted(Task task, bool completed, {UntickUndo? restore}) => outbox.submit(TaskOp(task.id, 'PATCH', {
        'done': completed,
        if (!completed) 'started': false,
        if (completed && restore?.startedAt != null) 'restoreStarted': restore!.startedAt!.toUtc().toIso8601String(),
        if (completed && restore?.completedAt != null) 'restoreCompleted': restore!.completedAt!.toUtc().toIso8601String(),
        if (completed && restore != null) 'restorePausedMs': restore.pausedMs,
      }));

  /// Records (or clears) the moment he pressed Start. The server keeps the first press.
  static Future<bool> setTaskStarted(Task task, bool started) =>
      _patchTask(task, {'started': started});

  /// Pauses (or resumes) a started task. Time paused is not counted in how long the block took.
  static Future<bool> setTaskPaused(Task task, bool paused) =>
      _patchTask(task, {'paused': paused});

  /// Flags (or unflags) a task whose start or finish time is wrong.
  static Future<bool> setTaskFlagged(Task task, bool flagged) =>
      _patchTask(task, {'flagged': flagged});

  /// Sends one gym session (the server keeps it by [id], so sending twice is harmless).
  static Future<SendResult> putGym(String id, DateTime started, DateTime? ended, [String? mode]) => _putSession('gym', id, {
        'started': started.toUtc().toIso8601String(),
        'ended': ended?.toUtc().toIso8601String(),
      });

  /// Sends one YouTube-mode stretch (the music experiment). Same rules as [putGym]: safe to repeat.
  static Future<SendResult> putMusic(String id, DateTime started, DateTime? ended, [String? mode]) => _putSession('music', id, {
        'started': started.toUtc().toIso8601String(),
        'ended': ended?.toUtc().toIso8601String(),
        'mode': mode ?? 'browsing',
      });

  static Future<SendResult> _putSession(String kind, String id, Map<String, dynamic> body) async {
    if (!isConfigured) return SendResult.auth;
    final client = clientFactory();
    try {
      final res = await client
          .put(Uri.parse('$_baseUrl/api/$kind/${Uri.encodeComponent(id)}'), headers: _headers, body: jsonEncode(body))
          .timeout(_timeout);
      return classifyStatus(res.statusCode);
    } catch (e) {
      debugPrint('$kind send error: $e');
      return SendResult.retry;
    } finally {
      client.close();
    }
  }

  /// What YouTube mode is on right now, according to the server (it may have been changed from the website).
  static Future<RemoteState> getMusicCurrent() async {
    if (!isConfigured) return const RemoteState(reachable: false);
    try {
      final res = await _call((c) => c.get(Uri.parse('$_baseUrl/api/music/current'), headers: _headers));
      if (res.statusCode != 200) return const RemoteState(reachable: false);
      final current = (jsonDecode(res.body) as Map<String, dynamic>)['current'] as Map<String, dynamic>?;
      if (current == null) return const RemoteState(reachable: true);
      return RemoteState(
        reachable: true,
        id: current['id'] as String,
        started: DateTime.tryParse(current['started'] as String? ?? '')?.toLocal(),
        mode: current['mode'] as String?,
      );
    } catch (e) {
      debugPrint('Music state error: $e');
      return const RemoteState(reachable: false);
    }
  }

  /// How today felt, 1 to 5; null clears it.
  static Future<bool> setRating(int? rating) async {
    if (!isConfigured) return false;

    try {
      final res = await _call((c) => c.put(
            Uri.parse('$_baseUrl/api/rating'),
            headers: _headers,
            body: jsonEncode({'date': _today(), 'rating': rating}),
          ));
      return res.statusCode == 200;
    } catch (e) {
      debugPrint('Rating error: $e');
      return false;
    }
  }
}
