import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart' show debugPrint;
import 'package:http/http.dart' as http;

import 'homework_model.dart';
import 'tasks_service.dart';

/// What the assignments screen needs from the server. Every call returns the whole fresh list, or throws [TasksException]
/// with a message that is safe to show. Tests swap in a fake.
abstract class HomeworkApi {
  Future<HwSnapshot> fetch();
  Future<HwSnapshot> save(String id, Map<String, dynamic> fields);
  Future<HwSnapshot> delete(String id);
  Future<HwSnapshot> saveNote(String text);
}

/// The real thing: /api/homework on the planner server, with the address and token this phone already has.
class HomeworkService implements HomeworkApi {
  const HomeworkService();

  static const _timeout = Duration(seconds: 15);

  Map<String, String> get _headers => {
        'Authorization': 'Bearer ${TasksService.token}',
        'Content-Type': 'application/json',
      };

  Future<HwSnapshot> _send(String method, String path, [Map<String, dynamic>? body]) async {
    if (!TasksService.isConfigured) throw const TasksException('not connected (long-press the printer to connect)');
    try {
      final uri = Uri.parse('${TasksService.baseUrl}$path');
      final req = http.Request(method, uri)..headers.addAll(_headers);
      if (body != null) req.body = jsonEncode(body);
      final res = await http.Response.fromStream(await req.send().timeout(_timeout)).timeout(_timeout);
      if (res.statusCode == 401) throw const TasksException('wrong token');
      if (res.statusCode == 400) {
        final msg = (jsonDecode(res.body) as Map)['error'];
        throw TasksException(msg is String ? msg : 'the server refused that');
      }
      if (res.statusCode != 200) throw TasksException('server error (${res.statusCode})');
      return HwSnapshot.fromJson(jsonDecode(res.body) as Map<String, dynamic>);
    } on TasksException {
      rethrow;
    } catch (e) {
      debugPrint('Assignments error: $e');
      throw const TasksException("can't reach the server");
    }
  }

  @override
  Future<HwSnapshot> fetch() => _send('GET', '/api/homework');

  @override
  Future<HwSnapshot> save(String id, Map<String, dynamic> fields) =>
      _send('PUT', '/api/homework/${Uri.encodeComponent(id)}', fields);

  @override
  Future<HwSnapshot> delete(String id) => _send('DELETE', '/api/homework/${Uri.encodeComponent(id)}');

  @override
  Future<HwSnapshot> saveNote(String text) => _send('PUT', '/api/homework-note', {'text': text});
}
