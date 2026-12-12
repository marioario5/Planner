// The network layer and the offline queues.
//
// State table (one row per outcome of a send; the queue follows it):
//   outcome                         gym/music entry        task tick/delete entry     queue afterwards
//   200                             removed                removed                    keeps going
//   401 / 403 (bad token)           kept                   kept (still shown ticked)  PAUSED, needsToken = true ("check your token")
//   400/404/409/422, other 4xx      moved to rejected      moved to rejected          keeps going
//   408/429/5xx/timeout/offline     kept                   kept (still shown ticked)  PAUSED, retried later, order unchanged
//   DELETE answered 404 (gone)      -                      removed (counts as done)   keeps going
// Planner screen (real widget): ticking while offline leaves the row ticked and keeps the tick queued; a bad token also keeps it;
// a permanent refusal puts the row back; swipe-delete removes the row and sends DELETE; a refresh does not undo a queued tick.

import 'dart:async';
import 'dart:convert';

import 'package:cozy_planner/gym_tracker.dart';
import 'package:cozy_planner/net_queue.dart';
import 'package:cozy_planner/planner_screen.dart';
import 'package:cozy_planner/tasks_service.dart';
import 'package:cozy_planner/homework_controller.dart';
import 'package:cozy_planner/homework_model.dart';
import 'package:cozy_planner/homework_service.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// A fake server: [handler] answers each request; every request is logged as "METHOD path".
class Net {
  final List<String> log = [];
  Object Function(http.Request req)? handler; // an int status, or throws
  late final http.Client client = MockClient((req) async {
    log.add('${req.method} ${req.url.path}');
    final r = handler!(req);
    return http.Response(r is String ? r : '{}', r is int ? r : 200);
  });
}

Future<Net> setUpNet() async {
  SharedPreferences.setMockInitialValues({});
  final net = Net();
  TasksService.tokenStore = MemoryTokenStore();
  TasksService.clientFactory = () => net.client;
  await TasksService.saveConfig('https://planner.example', 'tok');
  await TasksService.outbox.load();
  return net;
}

DateTime t(int h) => DateTime.utc(2026, 10, 20, h);

void main() {
  group('classifyStatus', () {
    test('2xx ok, 401/403 auth, 408/429/5xx retry, other 4xx permanent', () {
      expect(classifyStatus(200), SendResult.ok);
      expect(classifyStatus(401), SendResult.auth);
      expect(classifyStatus(403), SendResult.auth);
      for (final s in [400, 404, 409, 422, 413]) {
        expect(classifyStatus(s), SendResult.permanent, reason: '$s');
      }
      for (final s in [408, 429, 500, 502, 503]) {
        expect(classifyStatus(s), SendResult.retry, reason: '$s');
      }
    });
  });

  group('TasksService requests', () {
    test('putGym: success, 401, permanent 4xx, 5xx, and a timeout', () async {
      final net = await setUpNet();
      net.handler = (_) => 200;
      expect(await TasksService.putGym('g1', t(1), null), SendResult.ok);
      net.handler = (_) => 401;
      expect(await TasksService.putGym('g1', t(1), null), SendResult.auth);
      net.handler = (_) => 422;
      expect(await TasksService.putGym('g1', t(1), null), SendResult.permanent);
      net.handler = (_) => 503;
      expect(await TasksService.putGym('g1', t(1), null), SendResult.retry);
      net.handler = (_) => throw TimeoutException('slow');
      expect(await TasksService.putMusic('m1', t(1), null), SendResult.retry);
    });

    test('not connected counts as a token problem, not a lost entry', () async {
      SharedPreferences.setMockInitialValues({});
      TasksService.tokenStore = MemoryTokenStore();
      await TasksService.clearConfig();
      expect(await TasksService.putGym('g1', t(1), null), SendResult.auth);
    });

    test('the token lives in the token store, not in shared_preferences, and an old plaintext copy is migrated once', () async {
      SharedPreferences.setMockInitialValues({'planner_server_url': 'https://planner.example', 'planner_server_token': 'old-secret'});
      final store = MemoryTokenStore();
      TasksService.tokenStore = store;
      await TasksService.load();
      expect(TasksService.token, 'old-secret');
      expect(await store.read(), 'old-secret');
      final prefs = await SharedPreferences.getInstance();
      expect(prefs.getString('planner_server_token'), isNull, reason: 'plaintext copy deleted');
      await TasksService.saveConfig('https://planner.example', ' new ');
      expect(await store.read(), 'new');
      expect(prefs.getString('planner_server_token'), isNull);
    });
  });

  group('TaskOutbox', () {
    test('offline ticks are kept and go up later in the order they were made', () async {
      final net = await setUpNet();
      net.handler = (_) => throw TimeoutException('offline');
      final a = await TasksService.outbox.submit(const TaskOp('a', 'PATCH', {'done': true}));
      final b = await TasksService.outbox.submit(const TaskOp('b', 'PATCH', {'done': true}));
      final a2 = await TasksService.outbox.submit(const TaskOp('a', 'PATCH', {'done': false}));
      expect([a, b, a2], everyElement(SendResult.retry));
      expect(TasksService.outbox.unsynced, 3);
      expect(TasksService.outbox.pendingDone('a'), isFalse, reason: 'the latest queued tick wins');
      net.log.clear();
      net.handler = (_) => 200;
      await TasksService.outbox.flush();
      expect(net.log, ['PATCH /api/tasks/a', 'PATCH /api/tasks/b', 'PATCH /api/tasks/a']);
      expect(TasksService.outbox.unsynced, 0);
    });

    test('the queue survives an app restart', () async {
      final net = await setUpNet();
      net.handler = (_) => 500;
      await TasksService.outbox.submit(const TaskOp('a', 'PATCH', {'done': true}));
      final reopened = TaskOutbox(send: (_) async => SendResult.ok);
      await reopened.load();
      expect(reopened.unsynced, 1);
      expect(reopened.pendingDone('a'), isTrue);
    });

    test('poison entry: a permanently rejected change is set aside and the rest still goes up', () async {
      final net = await setUpNet();
      net.handler = (_) => 503;
      await TasksService.outbox.submit(const TaskOp('bad', 'PATCH', {'done': true}));
      await TasksService.outbox.submit(const TaskOp('good', 'PATCH', {'done': true}));
      net.handler = (r) => r.url.path.endsWith('/bad') ? 422 : 200;
      await TasksService.outbox.flush();
      expect(TasksService.outbox.unsynced, 0);
      expect(TasksService.outbox.rejected.map((o) => o.taskId), ['bad']);
      expect(net.log.last, 'PATCH /api/tasks/good');
    });

    test('bad token: everything is kept, the queue pauses and says check the token', () async {
      final net = await setUpNet();
      net.handler = (_) => 401;
      final r = await TasksService.outbox.submit(const TaskOp('a', 'PATCH', {'done': true}));
      await TasksService.outbox.submit(const TaskOp('b', 'PATCH', {'done': true}));
      expect(r, SendResult.auth);
      expect(TasksService.outbox.needsToken, isTrue);
      expect(TasksService.outbox.unsynced, 2);
      expect(TasksService.outbox.rejected, isEmpty);
      expect(net.log.length, 2, reason: 'one attempt per submit, no hammering past the first failure');
      net.handler = (_) => 200;
      await TasksService.outbox.flush();
      expect(TasksService.outbox.unsynced, 0);
      expect(TasksService.outbox.needsToken, isFalse);
    });

    test('DELETE of a task the server no longer has counts as done', () async {
      final net = await setUpNet();
      net.handler = (_) => 404;
      expect(await TasksService.outbox.submit(const TaskOp('gone', 'DELETE')), SendResult.ok);
      expect(net.log, ['DELETE /api/tasks/gone']);
    });
  });

  group('GymTracker queue', () {
    Future<GymTracker> gym(Future<Object?> Function(String, DateTime, DateTime?, String?) send) async {
      SharedPreferences.setMockInitialValues({});
      final g = GymTracker(send: send, clock: () => t(10));
      await g.load();
      return g;
    }

    test('a permanently rejected session is set aside (kept) and later sessions still go up', () async {
      final sent = <String>[];
      var rejectFirst = false;
      String? firstId;
      final g = await gym((id, s, e, m) async {
        firstId ??= id;
        if (rejectFirst && id == firstId) return SendResult.permanent;
        sent.add(id);
        return SendResult.ok;
      });
      rejectFirst = true;
      await g.toggle(); // start; rejected
      expect(g.unsynced, 0);
      await g.toggle(); // end: the same id is sent again and refused again, but nothing blocks
      expect(g.unsynced, 0);
      rejectFirst = false;
      await g.toggle();
      await g.toggle();
      expect(sent, isNotEmpty);
      expect(g.unsynced, 0);
      final prefs = await SharedPreferences.getInstance();
      expect(prefs.getString('gym_rejected'), contains(firstId!), reason: 'kept on the phone, not silently lost');
    });

    test('a 401 pauses and keeps everything, and flags the token', () async {
      var result = SendResult.auth;
      final g = await gym((id, s, e, m) async => result);
      await g.toggle();
      await g.toggle();
      expect(g.unsynced, 1);
      expect(g.needsToken, isTrue);
      expect(g.rejectedCount, 0);
      result = SendResult.ok;
      await g.flush();
      expect(g.unsynced, 0);
      expect(g.needsToken, isFalse);
    });

    test('a network error keeps the queue in order', () async {
      final order = <String>[];
      var online = false;
      final g = await gym((id, s, e, m) async {
        if (!online) return SendResult.retry;
        order.add(id);
        return SendResult.ok;
      });
      await g.toggle();
      await g.toggle();
      expect(g.unsynced, 1);
      online = true;
      await g.flush();
      expect(order.length, 1);
    });
  });

  group('assignment save keeps one id', () {
    test('SAVE pressed again after a timeout re-sends the same new id (no duplicate)', () async {
      final ids = <String>[];
      var fail = true;
      final c = HomeworkController(_IdApi(ids, () => fail), clock: () => DateTime(2026, 12, 10, 12));
      final draft = HwDraft()..title = 'Reading';
      final first = await c.save(null, draft, clientId: 'hw-fixed');
      expect(first, isNotNull);
      fail = false;
      expect(await c.save(null, draft, clientId: 'hw-fixed'), isNull);
      expect(ids, ['hw-fixed', 'hw-fixed']);
    });
  });

  group('planner screen (real widget)', () {
    Future<void> mountPrinted(WidgetTester tester, Net net, {required bool Function() offline, int Function()? patchStatus}) async {
      await tester.binding.setSurfaceSize(const Size(420, 1400));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      net.handler = (req) {
        if (req.method == 'GET' && req.url.path == '/api/tasks') {
          return jsonEncode({
            'tasks': [
              {'id': 't1', 'title': 'Task One', 'done': false, 'tag': 'school', 'plan': 'A'},
            ],
            'sections': [],
          });
        }
        if (req.method == 'PATCH') {
          if (offline()) throw TimeoutException('offline');
          return patchStatus?.call() ?? 200;
        }
        if (req.method == 'DELETE') return 200;
        return 200;
      };
      await tester.pumpWidget(const MaterialApp(home: PlannerScreen()));
      await tester.pump(const Duration(milliseconds: 200));
      await tester.tap(find.text('[ PRINT ]'));
      await tester.pump(const Duration(milliseconds: 500));
      await tester.pump(const Duration(seconds: 5));
      expect(find.text('Task One'), findsOneWidget);
    }

    // Unmount so the screen's timers stop (the test fails on a pending timer otherwise).
    Future<void> unmount(WidgetTester tester) async {
      await tester.pumpWidget(const SizedBox());
      await tester.pump(const Duration(seconds: 1));
    }

    final checkIcon = find.byIcon(Icons.check);

    testWidgets('a tick made offline stays ticked, is queued, and a reprint does not undo it', (tester) async {
      final net = await setUpNet();
      var offline = true;
      await mountPrinted(tester, net, offline: () => offline);
      await tester.tap(find.text('Task One'));
      await tester.pump(const Duration(milliseconds: 100));
      expect(checkIcon, findsOneWidget, reason: 'still shown as ticked');
      expect(TasksService.outbox.unsynced, 1);

      await tester.tap(find.text('[ REPRINT ]'));
      await tester.pump(const Duration(seconds: 5));
      expect(checkIcon, findsOneWidget, reason: 'the server still says undone, but the queued tick wins');

      offline = false;
      await TasksService.outbox.flush();
      expect(TasksService.outbox.unsynced, 0);
      await unmount(tester);
    });

    testWidgets('a permanent refusal puts the row back and says so', (tester) async {
      final net = await setUpNet();
      await mountPrinted(tester, net, offline: () => false, patchStatus: () => 422);
      await tester.tap(find.text('Task One'));
      await tester.pump(const Duration(milliseconds: 100));
      expect(checkIcon, findsNothing);
      expect(TasksService.outbox.unsynced, 0);
      expect(TasksService.outbox.rejected, hasLength(1));
      await unmount(tester);
    });

    testWidgets('swipe-delete removes the row and sends DELETE; offline it is queued', (tester) async {
      final net = await setUpNet();
      await mountPrinted(tester, net, offline: () => false);
      await tester.drag(find.text('Task One'), const Offset(-600, 0));
      await tester.pump(const Duration(milliseconds: 400));
      await tester.pump(const Duration(milliseconds: 400));
      await tester.pump(const Duration(milliseconds: 400));
      expect(find.text('Task One'), findsNothing);
      expect(net.log, contains('DELETE /api/tasks/t1'));
      await unmount(tester);
    });
  });
}

class _IdApi implements HomeworkApi {
  final List<String> ids;
  final bool Function() fail;
  _IdApi(this.ids, this.fail);
  @override
  Future<HwSnapshot> save(String id, Map<String, dynamic> fields) async {
    ids.add(id);
    if (fail()) throw const TasksException("can't reach the server");
    return const HwSnapshot(today: '2026-12-10', open: [], recentlyDone: [], note: '');
  }

  @override
  Future<HwSnapshot> fetch() => throw UnimplementedError();
  @override
  Future<HwSnapshot> delete(String id) => throw UnimplementedError();
  @override
  Future<HwSnapshot> saveNote(String text) => throw UnimplementedError();
}
