import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'dart:math';
import 'dart:convert';
import 'task_model.dart';
import 'printer_painter.dart';
import 'tasks_service.dart';
import 'gym_tracker.dart';
import 'net_queue.dart';
import 'verse.dart';
import 'homework_screen.dart';
import 'homework_model.dart' show flaggedCount;
import 'homework_service.dart';
import 'palette.dart';

export 'palette.dart';
import 'dart:async';

Color tagColor(TaskTag tag) {
  switch (tag) {
    case TaskTag.school:      return cAmber;
    case TaskTag.calculus3:   return cRose;
    case TaskTag.sat:         return cLavender;
    case TaskTag.pcb:         return cTeal;
    case TaskTag.creative:    return cSage;
    case TaskTag.college:     return cPlum;
    case TaskTag.other:       return cStone;
  }
}

TextStyle _px(double size, Color color,
        {double height = 1.8, double? letterSpacing, TextDecoration? decoration}) =>
    px(size, color, height: height, letterSpacing: letterSpacing, decoration: decoration);

/// A checklist line: "[ ] item", "- [ ] item" or "* [ ] item".
final _checkRe = RegExp(r'^\s*(?:[-*]\s*)?\[[ xX]?\]\s+(.*)$');

List<String> _checkItems(String body) => [
      for (final line in body.split('\n'))
        if (_checkRe.hasMatch(line)) _checkRe.firstMatch(line)!.group(1)!.trim(),
    ];

/// Plain-text block from Claude. "[ ] item" lines become tickable boxes, lines
/// starting with "- " or "* " get a bullet, everything else is plain text.
class _InfoBody extends StatelessWidget {
  final String text;
  final String section;
  final Set<String> ticks;
  final void Function(String key)? onTick;
  const _InfoBody(this.text,
      {this.section = '', this.ticks = const {}, this.onTick});

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        for (final raw in text.split('\n'))
          if (raw.trim().isNotEmpty) _line(raw),
      ],
    );
  }

  Widget _line(String raw) {
    final check = _checkRe.firstMatch(raw);
    if (check != null && onTick != null) {
      final item = check.group(1)!.trim();
      final key = '$section|$item';
      final ticked = ticks.contains(key);
      final dim = cInkLight.withValues(alpha: 0.6);
      return GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: () => onTick!(key),
        child: Padding(
          padding: const EdgeInsets.only(bottom: 8),
          child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Container(
              width: 12, height: 12,
              margin: const EdgeInsets.only(top: 1),
              decoration: BoxDecoration(
                color: ticked ? cSage : cPaper,
                border: Border.all(color: ticked ? cSage : cInk, width: 2),
              ),
              child: ticked
                  ? const Icon(Icons.check, size: 8, color: Colors.white)
                  : null,
            ),
            const SizedBox(width: 8),
            Expanded(
              child: Text(item,
                  style: _px(5, ticked ? dim : cInk,
                      height: 2,
                      decoration:
                          ticked ? TextDecoration.lineThrough : null)),
            ),
          ]),
        ),
      );
    }
    final bullet = RegExp(r'^\s*[-*] ');
    return Padding(
      padding: const EdgeInsets.only(bottom: 4),
      child: bullet.hasMatch(raw)
          ? Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text('• ', style: _px(5, cInkLight, height: 2)),
              Expanded(
                child: Text(raw.replaceFirst(bullet, ''),
                    style: _px(5, cInk, height: 2)),
              ),
            ])
          : Text(raw.trim(), style: _px(5, cInk, height: 2)),
    );
  }
}

class PlannerScreen extends StatefulWidget {
  const PlannerScreen({super.key});
  @override
  State<PlannerScreen> createState() => _PlannerScreenState();
}

class _PlannerScreenState extends State<PlannerScreen>
    with TickerProviderStateMixin, WidgetsBindingObserver {

  final GymTracker _gym = GymTracker(send: TasksService.putGym);
  // The music experiment: the printer's button shows YouTube mode, which the Firefox extension sets through the server.
  final GymTracker _music = GymTracker(name: 'music', send: TasksService.putMusic, fetchCurrent: TasksService.getMusicCurrent);
  Timer? _gymTimer; // once a minute: refresh the elapsed time and retry anything unsent
  Timer? _lightTimer; // every 15 seconds: the YouTube-mode light follows what the server says

  late AnimationController _lightController;
  late AnimationController _feedController;

  bool _printed   = false;
  bool _loading   = false;
  String? _error;
  String _verse   = 'Matthew 11:29';

  List<Task> _tasks = [];            // every plan's tasks for today
  String? _headline;
  List<InfoSection> _sections = [];
  String _plan = 'A';                // which plan is showing
  Set<String> _ticks = {};           // ticked checklist items, "Section|item"
  int? _rating;                      // how today felt, 1-5
  final Map<String, UntickUndo> _unticks = {}; // what a recent untick threw away, so a quick re-tick can undo it

  List<Task> get _planTasks => _tasks.where((t) => t.plan == _plan).toList();
  bool get _hasPlanB => _tasks.any((t) => t.plan == 'B');

  @override
  void initState() {
    super.initState();
    _lightController = AnimationController(
      vsync: this,
      duration: const Duration(seconds: 4),
    )..repeat();

    // Slow feed — 4 seconds, ease-out so it feels mechanical
    _feedController = AnimationController(
      vsync: this,
      duration: const Duration(milliseconds: 4000),
    );

    // Pick up the saved server address and token on launch
    WidgetsBinding.instance.addObserver(this);
    _startUp();
    _gymTimer = Timer.periodic(const Duration(minutes: 1), (_) async {
      await _gym.flush();
      await TasksService.outbox.flush();
      await _music.sync();
      if (mounted) setState(() {});
    });
    _lightTimer = Timer.periodic(const Duration(seconds: 15), (_) async {
      final changed = await _music.sync();
      if (changed && mounted) setState(() {});
    });
    _loadVerse();
    _loadTicks();
  }

  Future<void> _startUp() async {
    await _loadConnection();
    await _gym.load();
    await _music.load();
    if (mounted) setState(() {});
    await _gym.flush(); // anything recorded while offline last time
    await TasksService.outbox.flush();
    await _music.sync();
    if (mounted) setState(() {});
    await _refreshHomeworkBadge();
  }

  /// How many assignments are due tomorrow or sooner, for the badge on the assignments button. Quiet when offline.
  int _hwFlagged = 0;

  Future<void> _refreshHomeworkBadge() async {
    if (!TasksService.isConfigured) return;
    try {
      final snap = await const HomeworkService().fetch();
      if (mounted) setState(() => _hwFlagged = flaggedCount(snap.open, snap.today));
    } catch (_) {
      // offline: keep whatever the badge showed
    }
  }

  Future<void> _openAssignments() async {
    await Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => const HomeworkScreen()));
    _refreshHomeworkBadge();
  }

  Widget _assignmentsButton() => Padding(
        padding: const EdgeInsets.only(bottom: 10),
        child: GestureDetector(
          key: const Key('assignments-button'),
          behavior: HitTestBehavior.opaque,
          onTap: _openAssignments,
          child: Container(
            width: double.infinity,
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
            decoration: BoxDecoration(color: cPaper, border: Border.all(color: cInk, width: 2)),
            child: Row(mainAxisAlignment: MainAxisAlignment.center, children: [
              Text('ASSIGNMENTS', style: _px(6, cInk, letterSpacing: 0.5, height: 1.4)),
              if (_hwFlagged > 0) ...[
                const SizedBox(width: 10),
                Container(
                  key: const Key('assignments-badge'),
                  padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 4),
                  color: const Color(0xFFB5483D),
                  child: Text('$_hwFlagged DUE', style: _px(5, cPaper, height: 1.2)),
                ),
              ],
            ]),
          ),
        ),
      );

  Future<void> _loadConnection() async {
    await TasksService.load();
    if (mounted) setState(() {});
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      _gym.flush().then((_) => TasksService.outbox.flush()).then((_) => _music.sync()).then((_) {
        if (mounted) setState(() {});
      });
    }
  }

  Future<void> _toggleGym() async {
    HapticFeedback.mediumImpact();
    final done = _gym.toggle();
    setState(() {}); // the switch flips at once, before anything is sent
    await done;
    if (mounted) setState(() {});
  }

  String get _gymLabel {
    final since = _gym.since;
    final stuck = _gym.needsToken || _music.needsToken || TasksService.outbox.needsToken;
    final waiting = stuck
        ? ' · CHECK YOUR TOKEN'
        : (_gym.unsynced > 0 || _music.unsynced > 0 || TasksService.outbox.unsynced > 0 ? ' · WAITING FOR WIFI' : '');
    if (since == null) return '[ GYM: START ]$waiting';
    final mins = DateTime.now().difference(since).inMinutes;
    final clock = '${mins ~/ 60}:${(mins % 60).toString().padLeft(2, '0')}';
    return '[ AT GYM $clock · STOP ]$waiting';
  }

  Widget _gymButton() => Padding(
        padding: const EdgeInsets.only(bottom: 10),
        child: GestureDetector(
          key: const Key('gym-switch'),
          behavior: HitTestBehavior.opaque,
          onTap: _toggleGym,
          child: Container(
            width: double.infinity,
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
            decoration: BoxDecoration(
              color: _gym.atGym ? cRose : cPaper,
              border: Border.all(color: cInk, width: 2),
            ),
            child: Text(_gymLabel,
                textAlign: TextAlign.center, style: _px(6, cInk, letterSpacing: 0.5, height: 1.4)),
          ),
        ),
      );

  /// Today's verse is chosen from the planner day, so the website shows the same one (see verse.dart).
  Future<void> _loadVerse() async {
    final data = await rootBundle.loadString('assets/verses.json');
    final verses = List<String>.from(jsonDecode(data)['verses']);
    if (mounted) setState(() => _verse = verseFor(plannerDay(), verses));
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _gymTimer?.cancel();
    _lightTimer?.cancel();
    _lightController.dispose();
    _feedController.dispose();
    super.dispose();
  }

  int get _doneCount => _planTasks.where((t) => t.done).length;

  String get _progressMessage {
    final total = _planTasks.length;
    final done  = _doneCount;
    if (done == 0 || total == 0) return '';
    if (done == total) return '✦✦ YOU DID IT! ✦✦';
    if (done >= (total * 0.85).ceil()) return '✦ one more!';
    if (done >= (total * 0.7).ceil())  return '✦ almost done!';
    if (done >= (total * 0.5).ceil())  return '✦ halfway there!';
    return '';
  }

  String get _dateLabel {
    final days   = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
    final months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    final now    = plannerDay();
    return '${days[now.weekday % 7]}, ${months[now.month - 1]} ${now.day}';
  }

  Future<void> _toggleTask(Task task) async {
    HapticFeedback.lightImpact();
    final wasDone = task.done;
    final startedBefore = task.startedAt;
    final completedBefore = task.completedAt;
    final pausedBefore = task.pausedAt;
    final pausedMsBefore = task.pausedMs;

    // Ticking again within 10 seconds of an untick undoes it: the original Start press and finish time come back.
    UntickUndo? restore;
    setState(() => restore = task.toggleWithUndo(_unticks));

    // Offline or a bad token: the tick stays (shown ticked) in the phone's queue and goes up later, in order.
    final result = await TasksService.setTaskCompleted(task, task.done, restore: restore);
    if (result == SendResult.auth && mounted) {
      setState(() => _error = 'Check your token (kept, will send once it works)');
    } else if (result == SendResult.permanent && mounted) {
      // Couldn't reach the server — revert the checkbox so the UI
      // doesn't claim it's synced when it isn't.
      setState(() {
        task.done = wasDone;
        task.startedAt = startedBefore;
        task.completedAt = completedBefore;
        task.pausedAt = pausedBefore;
        task.pausedMs = pausedMsBefore;
        _error = "Couldn't sync that change";
      });
    }
  }

  /// Pressing Start records when he really began, so the planner learns how long blocks take.
  Future<void> _startTask(Task task) async {
    HapticFeedback.mediumImpact();
    setState(() => task.pressStart(DateTime.now()));
    final ok = await TasksService.setTaskStarted(task, true);
    if (!ok && mounted) {
      setState(() {
        task.startedAt = null;
        _error = "Couldn't sync that change";
      });
    }
  }

  /// PAUSE: records when, so time away from the task isn't counted.
  Future<void> _pauseTask(Task task) async {
    HapticFeedback.mediumImpact();
    setState(() => task.pressPause(DateTime.now()));
    final ok = await TasksService.setTaskPaused(task, true);
    if (!ok && mounted) {
      setState(() {
        task.pausedAt = null;
        _error = "Couldn't sync that change";
      });
    }
  }

  /// RESUME: the time since PAUSE is added to the paused total.
  Future<void> _resumeTask(Task task) async {
    HapticFeedback.mediumImpact();
    final pausedBefore = task.pausedAt;
    final msBefore = task.pausedMs;
    setState(() => task.pressResume(DateTime.now()));
    final ok = await TasksService.setTaskPaused(task, false);
    if (!ok && mounted) {
      setState(() {
        task.pausedAt = pausedBefore;
        task.pausedMs = msBefore;
        _error = "Couldn't sync that change";
      });
    }
  }

  /// The stop/reset button under the flag: forgets the Start press (an accidental Start, or a start he doesn't trust).
  Future<void> _resetStart(Task task) async {
    HapticFeedback.mediumImpact();
    final before = task.startedAt;
    final pausedBefore = task.pausedAt;
    final msBefore = task.pausedMs;
    setState(task.pressStop);
    final ok = await TasksService.setTaskStarted(task, false);
    if (!ok && mounted) {
      setState(() {
        task.startedAt = before;
        task.pausedAt = pausedBefore;
        task.pausedMs = msBefore;
        _error = "Couldn't sync that change";
      });
    }
  }

  /// Held for two seconds (see _HoldFlag): marks the task's times as unreliable, or clears the mark.
  Future<void> _toggleFlag(Task task) async {
    final flagged = !task.flagged;
    setState(() => task.flagged = flagged);
    final ok = await TasksService.setTaskFlagged(task, flagged);
    if (!ok && mounted) {
      setState(() {
        task.flagged = !flagged;
        _error = "Couldn't sync that change";
      });
    }
  }

  Future<void> _setRating(int value) async {
    HapticFeedback.selectionClick();
    final before = _rating;
    final next = before == value ? null : value; // tap the same one again to clear
    setState(() => _rating = next);
    final ok = await TasksService.setRating(next);
    if (!ok && mounted) {
      setState(() {
        _rating = before;
        _error = "Couldn't sync that change";
      });
    }
  }

  /// Swipe-delete: gone from the list at once, and deleted on the server too (queued if offline) so it does not come back on the next print.
  Future<void> _deleteTask(Task task) async {
    HapticFeedback.mediumImpact();
    setState(() => _tasks.remove(task));
    final result = await TasksService.deleteTask(task);
    if (result == SendResult.auth && mounted) {
      setState(() => _error = 'Check your token (delete kept, will send once it works)');
    }
  }

  /// Asks for the planner server address and token. Returns true if saved.
  Future<bool> _showConnectDialog() async {
    final urlCtrl   = TextEditingController(text: TasksService.baseUrl ?? '');
    final tokenCtrl = TextEditingController(text: TasksService.token ?? '');

    TextStyle label(double size, Color color) =>
        GoogleFonts.pressStart2p(fontSize: size, color: color, height: 1.8);

    InputDecoration field(String hint) => InputDecoration(
      hintText: hint,
      hintStyle: label(6, cInkLight.withValues(alpha: 0.4)),
      isDense: true,
      enabledBorder: const OutlineInputBorder(
          borderRadius: BorderRadius.zero,
          borderSide: BorderSide(color: cInkLight, width: 2)),
      focusedBorder: const OutlineInputBorder(
          borderRadius: BorderRadius.zero,
          borderSide: BorderSide(color: cInk, width: 2)),
    );

    final result = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: cPaper,
        shape: const RoundedRectangleBorder(
            side: BorderSide(color: cInk, width: 2)),
        title: Text('connect planner', style: label(8, cInk)),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text('server address', style: label(6, cInkLight)),
            const SizedBox(height: 6),
            TextField(
              controller: urlCtrl,
              keyboardType: TextInputType.url,
              autocorrect: false,
              style: label(6, cInk),
              decoration: field('your-worker.workers.dev'),
            ),
            const SizedBox(height: 14),
            Text('token', style: label(6, cInkLight)),
            const SizedBox(height: 6),
            TextField(
              controller: tokenCtrl,
              obscureText: true,
              autocorrect: false,
              enableSuggestions: false,
              style: label(6, cInk),
              decoration: field('API_TOKEN'),
            ),
          ],
        ),
        actions: [
          if (TasksService.isConfigured)
            TextButton(
              onPressed: () => Navigator.pop(ctx, 'disconnect'),
              child: Text('DISCONNECT', style: label(6, cRose)),
            ),
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: Text('CANCEL', style: label(6, cInkLight)),
          ),
          TextButton(
            onPressed: () => Navigator.pop(ctx, 'save'),
            child: Text('SAVE', style: label(6, cInk)),
          ),
        ],
      ),
    );

    final url   = urlCtrl.text;
    final token = tokenCtrl.text;
    urlCtrl.dispose();
    tokenCtrl.dispose();

    if (result == 'disconnect') {
      await TasksService.clearConfig();
      if (mounted) {
        setState(() {
          _tasks = [];
          _headline = null;
          _sections = [];
          _plan = 'A';
          _printed = false;
          _error = null;
        });
      }
      return false;
    }
    if (result == 'save' && url.trim().isNotEmpty && token.trim().isNotEmpty) {
      await TasksService.saveConfig(url, token);
      if (mounted) setState(() => _error = null);
      return true;
    }
    return false;
  }

  Future<void> _printPaper() async {
    if (!TasksService.isConfigured) {
      final saved = await _showConnectDialog();
      if (!saved || !mounted) return;
    }

    HapticFeedback.mediumImpact();
    setState(() { _loading = true; _error = null; });

    DayPlan plan;
    try {
      await TasksService.outbox.flush(); // ticks and deletes made offline go up before reading the day back
      plan = await TasksService.fetchDay();
    } on TasksException catch (e) {
      // Don't print an empty receipt for a network failure — it would read
      // as "no tasks, enjoy the free time".
      if (mounted) setState(() { _loading = false; _error = e.message; });
      return;
    }

    if (!mounted) return;
    final firstPrint = !_printed;
    // Changes still waiting to go up win over what the server last knew, so a refresh does not undo them.
    plan.tasks.removeWhere((t) => TasksService.outbox.pendingDelete(t.id));
    for (final t in plan.tasks) {
      final d = TasksService.outbox.pendingDone(t.id);
      if (d != null) t.done = d;
    }
    setState(() {
      _loading   = false;
      _tasks     = plan.tasks;
      _rating    = plan.rating;
      _headline  = plan.headline;
      _sections  = plan.sections;
      _printed   = true;
      // The first print opens the plan he is actually following: the one with more check-offs. A reprint never
      // changes the tab he chose; if his plan is gone (or on a tie with nothing ticked) fall back to A, or B if A is empty.
      int doneIn(String p) => _tasks.where((t) => t.plan == p && t.done).length;
      final doneA = doneIn('A');
      final doneB = doneIn('B');
      if (firstPrint && doneA != doneB) {
        _plan = doneB > doneA ? 'B' : 'A';
      } else if (!_tasks.any((t) => t.plan == _plan)) {
        final hasA = _tasks.any((t) => t.plan == 'A');
        _plan = hasA || !_hasPlanB ? 'A' : 'B';
      }
    });

    _feedController.reset();
    _feedController.forward();
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: cBg,
      body: Stack(children: [
        const _GridBackground(),
        const _DecoScene(),

        Column(children: [
          // ── STICKY PRINTER (pinned at top, never scrolls) ──────────────
          SafeArea(
            bottom: false,
            child: Column(children: [
              const SizedBox(height: 16),
              Text(
                '✦ daily tasks ✦',
                style: GoogleFonts.pressStart2p(
                  fontSize: 7,
                  color: const Color(0xFF4A3728).withValues(alpha: 0.55),
                  letterSpacing: 2,
                ),
              ),
              const SizedBox(height: 16),
              Center(
                child: GestureDetector(
                  // Long-press the printer to change the server or
                  // disconnect — keeps the UI free of a settings button.
                  onLongPress: _showConnectDialog,
                  // The printer's button is a status light only (pink = off, blue = browsing, green = lecture); the Firefox
                  // extension sets it through the server and it is picked up by the once-a-minute sync.
                  child: AnimatedBuilder(
                    animation: _lightController,
                    builder: (_, __) => CustomPaint(
                      size: const Size(320, 108),
                      painter: PrinterPainter(blinkPhase: _lightController.value, musicMode: _music.mode),
                    ),
                  ),
                ),
              ),
            ]),
          ),

          // ── SCROLLABLE PAPER ─────────────────────────────────────────
          Expanded(
            child: SingleChildScrollView(
              child: Center(
                child: Column(children: [
                  if (_printed)
                    AnimatedBuilder(
                      animation: _feedController,
                      builder: (_, child) {
                        final curved = Curves.easeOut
                            .transform(_feedController.value);
                        // Align to BOTTOM so the paper feeds downward —
                        // bottom of receipt shows first, rest emerges as
                        // heightFactor grows, mimicking a real printer feed.
                        return ClipRect(
                          child: Align(
                            alignment: Alignment.bottomCenter,
                            heightFactor: curved,
                            child: child,
                          ),
                        );
                      },
                      child: _buildPaper(),
                    )
                  else
                    Padding(
                      padding: const EdgeInsets.symmetric(vertical: 40),
                      child: Text(
                        TasksService.isConfigured
                            ? 'hit print to\nfetch your tasks'
                            : 'connect to your\nplanner server',
                        textAlign: TextAlign.center,
                        style: GoogleFonts.pressStart2p(
                          fontSize: 6,
                          color: const Color(0xFF4A3728).withValues(alpha: 0.4),
                          height: 2,
                        ),
                      ),
                    ),

                  const SizedBox(height: 100),
                ]),
              ),
            ),
          ),
        ]),
      ]),

      // ── FIXED BOTTOM PRINT BUTTON ────────────────────────────────────
      bottomNavigationBar: SafeArea(
        child: Container(
          color: cBg,
          padding: const EdgeInsets.fromLTRB(24, 12, 24, 16),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              if (_error != null) ...[
                Text(_error!,
                    style: GoogleFonts.pressStart2p(
                        fontSize: 5, color: cRose)),
                const SizedBox(height: 8),
              ],
              _sectionButtons(),
              _assignmentsButton(),
              _gymButton(),
              _loading
                ? Center(
                    child: Text('fetching tasks...',
                        style: GoogleFonts.pressStart2p(
                            fontSize: 6, color: cInkLight)),
                  )
                : GestureDetector(
                    onTap: _printPaper,
                    child: Container(
                      width: double.infinity,
                      padding: const EdgeInsets.symmetric(
                          horizontal: 20, vertical: 12),
                      decoration: BoxDecoration(
                        color: const Color(0xFF4A3728),
                        border: Border.all(
                            color: const Color(0xFF2e1a08), width: 2),
                      ),
                      child: Text(
                        !TasksService.isConfigured
                            ? '[ CONNECT & PRINT ]'
                            : _printed ? '[ REPRINT ]' : '[ PRINT ]',
                        textAlign: TextAlign.center,
                        style: GoogleFonts.pressStart2p(
                            fontSize: 7, color: cPaper, letterSpacing: 1),
                      ),
                    ),
                  ),
            ],
          ),
        ),
      ),
    );
  }

  // ── Paper receipt ───────────────────────────────────────────────────────

  Widget _buildPaper() {
    return SizedBox(
      width: 260,
      child: Column(children: [
        _buildPerforation(),
        Container(
          width: 260,
          decoration: const BoxDecoration(
            color: cPaper,
            border: Border(
              left:  BorderSide(color: cPaperShadow, width: 4),
              right: BorderSide(color: cPaperShadow, width: 4),
            ),
          ),
          child: Stack(children: [
            Positioned.fill(child: CustomPaint(painter: _ScanLinesPainter())),
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 20, 20, 24),
              child: Column(children: [
                // Header
                Text("Today's Tasks",
                    textAlign: TextAlign.center,
                    style: GoogleFonts.pressStart2p(
                        fontSize: 8, color: cInk,
                        letterSpacing: 1, height: 1.8)),
                const SizedBox(height: 4),
                const Text('🌿 ☕ 🌿',
                    style: TextStyle(fontSize: 14, letterSpacing: 4)),
                const SizedBox(height: 4),
                Text(_dateLabel,
                    style: GoogleFonts.pressStart2p(
                        fontSize: 6, color: cInkLight, height: 2)),
                const SizedBox(height: 14),
                _dashedDivider(color: cInkLight),
                const SizedBox(height: 14),

                // Mood
                Row(mainAxisAlignment: MainAxisAlignment.center, children: [
                  _moodPip(), const SizedBox(width: 6),
                  Text(_verse,
                      style: GoogleFonts.pressStart2p(
                          fontSize: 5, color: cInkLight, letterSpacing: 0.5)),
                  const SizedBox(width: 6), _moodPip(),
                ]),
                const SizedBox(height: 10),
                _dashedDivider(),
                const SizedBox(height: 14),

                _buildTaskSide(),
              ]),
            ),
          ]),
        ),
        _buildTear(),
        Center(
          child: Container(
            width: 234, height: 8,
            decoration: BoxDecoration(
              color: Colors.black.withValues(alpha: 0.12),
              borderRadius: BorderRadius.circular(4),
            ),
          ),
        ),
      ]),
    );
  }

  // ── Receipt ─────────────────────────────────────────────────────────────

  Widget _planChip(String p) {
    final selected = _plan == p;
    final starts = _tasks
        .where((t) => t.plan == p && t.start != null)
        .map((t) => t.start!)
        .toList()
      ..sort();
    final label = 'PLAN $p${starts.isEmpty ? '' : '\n${formatClock(starts.first)}'}';
    return Expanded(
      child: GestureDetector(
        onTap: () {
          HapticFeedback.selectionClick();
          setState(() => _plan = p);
        },
        child: Container(
          margin: EdgeInsets.only(right: p == 'A' ? 6 : 0),
          padding: const EdgeInsets.symmetric(vertical: 8),
          decoration: BoxDecoration(
            color: selected ? cInk : cPaper,
            border: Border.all(color: cInk, width: 2),
          ),
          child: Text(label,
              textAlign: TextAlign.center,
              style: _px(5, selected ? cPaper : cInk, height: 1.6)),
        ),
      ),
    );
  }

  /// The headline, the plan switcher (only when there is a Plan B), the task
  /// list for the selected plan, and progress.
  Widget _buildTaskSide() {
    final tasks = _planTasks;
    final total = tasks.length;
    final done  = _doneCount;

    return Column(children: [
      if (_headline != null) ...[
        Align(
          alignment: Alignment.centerLeft,
          child: Text(_headline!, style: _px(6, cInk, height: 2)),
        ),
        const SizedBox(height: 12),
        _dashedDivider(),
        const SizedBox(height: 12),
      ],
      if (_hasPlanB) ...[
        Row(children: [_planChip('A'), _planChip('B')]),
        const SizedBox(height: 12),
      ],
      // Tasks
      if (tasks.isEmpty)
        Padding(
          padding: const EdgeInsets.symmetric(vertical: 16),
          child: Text(
            _hasPlanB ? 'nothing in plan $_plan' : 'no tasks found!\nenjoy the free time ✦',
            textAlign: TextAlign.center,
            style: GoogleFonts.pressStart2p(
                fontSize: 6, color: cInkLight, height: 2),
          ),
        )
      else
        Column(
          children: tasks.map((t) => TaskRow(
            task: t,
            onToggle: () => _toggleTask(t),
            onStart: () => _startTask(t),
            onPause: () => _pauseTask(t),
            onResume: () => _resumeTask(t),
            onResetStart: () => _resetStart(t),
            onFlag: () => _toggleFlag(t),
            onDelete: () => _deleteTask(t),
          )).toList(),
        ),

      const SizedBox(height: 16),
      _dashedDivider(),
      Padding(
        padding: const EdgeInsets.symmetric(vertical: 8),
        child: Text('🌿 ✦ 🍂',
            textAlign: TextAlign.center,
            style: GoogleFonts.pressStart2p(
                fontSize: 8, letterSpacing: 4,
                color: cPaperShadow)),
      ),
      _dashedDivider(),
      const SizedBox(height: 14),

      // Progress
      if (tasks.isNotEmpty) ...[
        Row(mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
          Text('PROGRESS',
              style: GoogleFonts.pressStart2p(
                  fontSize: 5, color: cInkLight, letterSpacing: 0.5)),
          Text('$done / $total',
              style: GoogleFonts.pressStart2p(
                  fontSize: 5, color: cInkLight)),
        ]),
        const SizedBox(height: 6),
        Row(
          children: List.generate(total, (i) => Expanded(
            child: Container(
              height: 10,
              margin: const EdgeInsets.only(right: 3),
              decoration: BoxDecoration(
                color: i < done ? cSage : cPaperShadow,
                border: Border.all(
                  color: i < done
                      ? const Color(0xFF6a9060) : cBgDark,
                  width: 1,
                ),
              ),
            ),
          )),
        ),
        if (_progressMessage.isNotEmpty) ...[
          const SizedBox(height: 8),
          Center(child: Text(_progressMessage,
              style: GoogleFonts.pressStart2p(
                  fontSize: 5, color: cSage))),
        ],
        const SizedBox(height: 14),
        _dashedDivider(),
        const SizedBox(height: 10),
        _ratingRow(),
        const SizedBox(height: 10),
        Text('forgot to start or finish on time?\nhold the flag 2 seconds',
            textAlign: TextAlign.center,
            style: _px(5, cInkLight.withValues(alpha: 0.7), height: 1.8)),
      ],
    ]);
  }

  /// "How did today feel?": five squares, 1 (drained) to 5 (good, energy left): strain and energy, not grades or
/// mood. Tap the chosen one again to clear it.
  Widget _ratingRow() {
    return Column(children: [
      Text('HOW DID TODAY FEEL?', style: _px(5, cInkLight, letterSpacing: 0.5)),
      const SizedBox(height: 8),
      Row(
        mainAxisAlignment: MainAxisAlignment.center,
        children: List.generate(5, (i) {
          final n = i + 1;
          final picked = _rating == n;
          return GestureDetector(
            behavior: HitTestBehavior.opaque,
            onTap: () => _setRating(n),
            child: Container(
              width: 26,
              height: 26,
              margin: const EdgeInsets.symmetric(horizontal: 4),
              alignment: Alignment.center,
              decoration: BoxDecoration(
                color: picked ? cInk : cPaper,
                border: Border.all(color: cInk, width: 2),
              ),
              child: Text('$n', style: _px(7, picked ? cPaper : cInk, height: 1)),
            ),
          );
        }),
      ),
      const SizedBox(height: 6),
      Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
        Text('drained', style: _px(4, cInkLight.withValues(alpha: 0.7))),
        Text('good', style: _px(4, cInkLight.withValues(alpha: 0.7))),
      ]),
    ]);
  }

  // ── Checklists inside info sections ("[ ] item" lines) ───────────────────

  String get _todayKey {
    final n = plannerDay();
    return '${n.year}-${n.month}-${n.day}';
  }

  /// Ticks live on this phone and reset each day.
  Future<void> _loadTicks() async {
    final prefs = await SharedPreferences.getInstance();
    final raw = prefs.getString('info_ticks');
    if (raw == null) return;
    try {
      final m = jsonDecode(raw) as Map<String, dynamic>;
      if (m['date'] == _todayKey) _ticks = Set<String>.from(m['keys'] as List);
    } catch (_) {
      // ignore a malformed save
    }
    if (mounted) setState(() {});
  }

  Future<void> _toggleTick(String key) async {
    HapticFeedback.selectionClick();
    setState(() {
      if (!_ticks.remove(key)) _ticks.add(key);
    });
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(
        'info_ticks', jsonEncode({'date': _todayKey, 'keys': _ticks.toList()}));
  }

  /// "2/4" for a section that has checklist items, else null.
  String? _checkProgress(InfoSection s) {
    final items = _checkItems(s.body);
    if (items.isEmpty) return null;
    final done = items.where((i) => _ticks.contains('${s.title}|$i')).length;
    return '$done/${items.length}';
  }

  /// Opens one info section (warnings, pre-start, next PCB work, ...).
  Future<void> _showSection(InfoSection section) {
    HapticFeedback.selectionClick();
    return showDialog<void>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setDialog) => AlertDialog(
          backgroundColor: cPaper,
          shape: const RoundedRectangleBorder(
              side: BorderSide(color: cInk, width: 2)),
          title: Text(section.title, style: _px(8, cInk)),
          content: SingleChildScrollView(
            child: _InfoBody(
              section.body,
              section: section.title,
              ticks: _ticks,
              onTick: (key) async {
                await _toggleTick(key);
                setDialog(() {});
              },
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(ctx),
              child: Text('CLOSE', style: _px(6, cInk)),
            ),
          ],
        ),
      ),
    );
  }

  Widget _sectionButtons() {
    if (!_printed || _sections.isEmpty) return const SizedBox.shrink();
    return Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: Wrap(
        alignment: WrapAlignment.center,
        spacing: 6,
        runSpacing: 6,
        children: [
          for (final section in _sections)
            GestureDetector(
              onTap: () => _showSection(section),
              child: Container(
                constraints: const BoxConstraints(maxWidth: 170),
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
                decoration: BoxDecoration(
                  color: cPaper,
                  border: Border.all(color: cInk, width: 2),
                ),
                child: Text(
                    '${_checkProgress(section) == null ? '' : '${_checkProgress(section)} '}'
                    '${section.title.toUpperCase()}',
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: _px(5, cInk, letterSpacing: 0.5, height: 1.4)),
              ),
            ),
        ],
      ),
    );
  }

  Widget _buildPerforation() => Container(
    width: 260, height: 14,
    decoration: BoxDecoration(
      color: cPaper,
      border: Border(
        left:  const BorderSide(color: cPaperShadow, width: 4),
        right: const BorderSide(color: cPaperShadow, width: 4),
        top:   BorderSide(color: cPaperShadow.withValues(alpha: 0.5), width: 2),
      ),
    ),
    child: Row(children: [
      const SizedBox(width: 6),
      _perfHole(), _perfDash(), _perfHole(), _perfDash(), _perfHole(),
      const SizedBox(width: 6),
    ]),
  );

  Widget _perfHole() => Container(
    width: 8, height: 8,
    decoration: BoxDecoration(
      shape: BoxShape.circle, color: cBg,
      border: Border.all(color: cPaperShadow, width: 1),
    ),
  );

  Widget _perfDash() => Expanded(
    child: Container(height: 2,
        decoration: const BoxDecoration(
            border: Border(top: BorderSide(color: cPaperShadow, width: 2)))),
  );

  Widget _buildTear() => CustomPaint(
    size: const Size(260, 14), painter: _TearPainter());

  Widget _moodPip() => Container(width: 6, height: 6, color: cSage);

  Widget _dashedDivider({Color color = cPaperShadow}) => SizedBox(
    height: 2,
    child: CustomPaint(
      size: const Size(double.infinity, 2),
      painter: _DashedLinePainter(color: color),
    ),
  );
}

// ── Task Row ────────────────────────────────────────────────────────────────
/// One line of the receipt: checkbox, title, Start/Finish, tag, and the flag with the stop button under it.
class TaskRow extends StatefulWidget {
  final Task task;
  final VoidCallback onToggle;
  final VoidCallback onStart;
  final VoidCallback onPause;
  final VoidCallback onResume;
  final VoidCallback onResetStart;
  final VoidCallback onFlag;
  final VoidCallback onDelete;
  const TaskRow({
    super.key,
    required this.task,
    required this.onToggle,
    required this.onStart,
    required this.onPause,
    required this.onResume,
    required this.onResetStart,
    required this.onFlag,
    required this.onDelete,
  });

  @override
  State<TaskRow> createState() => _TaskRowState();
}

class _TaskRowState extends State<TaskRow> with SingleTickerProviderStateMixin {
  bool _showNotes = false;

  /// Pulses the row yellow while it is flagged.
  late final AnimationController _pulse = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 1100),
  );

  @override
  void initState() {
    super.initState();
    if (widget.task.flagged) _pulse.repeat(reverse: true);
  }

  @override
  void didUpdateWidget(covariant TaskRow old) {
    super.didUpdateWidget(old);
    if (widget.task.flagged && !_pulse.isAnimating) {
      _pulse.repeat(reverse: true);
    } else if (!widget.task.flagged && _pulse.isAnimating) {
      _pulse.stop();
      _pulse.value = 0;
    }
  }

  @override
  void dispose() {
    _pulse.dispose();
    super.dispose();
  }

  /// Start / Finish under the title: Start records when he really began; Finish ticks it off.
  Widget _startFinish(Task task) {
    if (task.phase == TaskPhase.done) {
      final label = task.startedLabel;
      if (label == null) return const SizedBox.shrink();
      return Padding(
        padding: const EdgeInsets.only(top: 3),
        child: Text('started $label',
            style: _px(5, cInkLight.withValues(alpha: 0.6), height: 1.6)),
      );
    }
    final started = task.canFinish;
    final paused = task.canResume;
    final color = tagColor(task.tag);
    return Padding(
      padding: EdgeInsets.zero,
      // A Wrap, not a Row: on a narrow phone the timer text drops to its own line instead of running under the stop button.
      child: Wrap(crossAxisAlignment: WrapCrossAlignment.center, children: [
        GestureDetector(
          behavior: HitTestBehavior.opaque,
          onTap: started ? widget.onToggle : widget.onStart,
          // The padding around the visible button is part of the tap area (about 36 px tall), so it is easy to hit.
          child: Padding(
            padding: const EdgeInsets.fromLTRB(0, 6, 8, 6),
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 7),
              decoration: BoxDecoration(
                color: started ? color : cPaper,
                border: Border.all(color: color, width: 2),
              ),
              child: Text(started ? 'FINISH' : 'START',
                  style: _px(5, started ? Colors.white : color, height: 1.2, letterSpacing: 0.5)),
            ),
          ),
        ),
        if (started) ...[
          GestureDetector(
            behavior: HitTestBehavior.opaque,
            onTap: paused ? widget.onResume : widget.onPause,
            child: Padding(
              padding: const EdgeInsets.fromLTRB(0, 6, 8, 6),
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 7),
                decoration: BoxDecoration(
                  color: cPaper,
                  border: Border.all(color: color, width: 2),
                ),
                child: Text(paused ? 'RESUME' : 'PAUSE',
                    style: _px(5, color, height: 1.2, letterSpacing: 0.5)),
              ),
            ),
          ),
          Padding(
            padding: const EdgeInsets.only(right: 8),
            child: Text(paused ? 'paused ${task.pausedLabel}' : 'since ${task.startedLabel}',
                style: _px(5, cInkLight, height: 1.2)),
          ),
        ],
      ]),
    );
  }

  @override
  Widget build(BuildContext context) {
    final task = widget.task;
    final dim = cInkLight.withValues(alpha: 0.6);
    final timeLabel = task.timeLabel;
    final hasNotes = task.notes != null;

    return Dismissible(
      key: ValueKey(task.id),
      direction: DismissDirection.endToStart,
      onDismissed: (_) => widget.onDelete(),
      background: Container(
        color: cRose.withValues(alpha: 0.3),
        alignment: Alignment.centerRight,
        padding: const EdgeInsets.only(right: 12),
        child: Text('✕',
            style: GoogleFonts.pressStart2p(fontSize: 8, color: cRose)),
      ),
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: widget.onToggle,
        child: AnimatedBuilder(
          animation: _pulse,
          builder: (context, child) => Container(
            color: task.flagged
                ? cFlag.withValues(alpha: 0.12 + 0.28 * _pulse.value)
                : Colors.transparent,
            child: child,
          ),
          child: Padding(
          padding: const EdgeInsets.symmetric(vertical: 5),
          child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Container(
              width: 12, height: 12,
              margin: const EdgeInsets.only(top: 1),
              decoration: BoxDecoration(
                color: task.done ? cSage : cPaper,
                border: Border.all(
                    color: task.done ? cSage : cInk, width: 2),
              ),
              child: task.done
                  ? const Icon(Icons.check, size: 8, color: Colors.white)
                  : null,
            ),
            const SizedBox(width: 10),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  if (timeLabel != null)
                    Padding(
                      padding: const EdgeInsets.only(bottom: 3),
                      child: Text(timeLabel,
                        style: GoogleFonts.pressStart2p(
                          fontSize: 5,
                          color: task.done ? dim : tagColor(task.tag),
                          letterSpacing: 0.5,
                        ),
                      ),
                    ),
                  Text(task.label,
                    style: GoogleFonts.pressStart2p(
                      fontSize: 6,
                      color: task.done ? dim : cInk,
                      height: 1.9,
                      decoration: task.done
                          ? TextDecoration.lineThrough : TextDecoration.none,
                      decorationColor: dim,
                    ),
                  ),
                  if (task.flagged)
                    Padding(
                      padding: const EdgeInsets.only(top: 3),
                      child: Text('FLAGGED: times ignored',
                          style: _px(5, const Color(0xFF8A6A00), height: 1.6)),
                    ),
                  _startFinish(task),
                  if (hasNotes)
                    GestureDetector(
                      behavior: HitTestBehavior.opaque,
                      onTap: () => setState(() => _showNotes = !_showNotes),
                      child: Padding(
                        // generous invisible padding: a near miss here used to fall through and untick the task
                        padding: const EdgeInsets.fromLTRB(0, 7, 40, 7),
                        child: Text(_showNotes ? '- hide how' : '+ how to start',
                          style: GoogleFonts.pressStart2p(
                              fontSize: 5, color: cInkLight, height: 1.6),
                        ),
                      ),
                    ),
                  if (hasNotes && _showNotes)
                    Container(
                      width: double.infinity,
                      margin: const EdgeInsets.only(top: 2, bottom: 2),
                      padding: const EdgeInsets.only(left: 6),
                      decoration: BoxDecoration(
                        border: Border(
                          left: BorderSide(color: tagColor(task.tag), width: 2),
                        ),
                      ),
                      child: Text(task.notes!,
                        style: GoogleFonts.pressStart2p(
                            fontSize: 5, color: cInkLight, height: 2),
                      ),
                    ),
                ],
              ),
            ),
            const SizedBox(width: 6),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 2),
              decoration: BoxDecoration(
                  border: Border.all(color: tagColor(task.tag), width: 1)),
              child: Text(task.tag.label.toUpperCase(),
                style: GoogleFonts.pressStart2p(
                    fontSize: 5, color: tagColor(task.tag), letterSpacing: 0.5),
              ),
            ),
            const SizedBox(width: 2),
            // The flag, and right under it (only while a started task is still running) a stop button that resets the start.
            Column(mainAxisSize: MainAxisSize.min, children: [
              _HoldFlag(flagged: task.flagged, onHeld: widget.onFlag),
              if (task.canStop)
                GestureDetector(
                  behavior: HitTestBehavior.opaque,
                  onTap: widget.onResetStart,
                  child: Container(
                    width: 40,
                    height: 40,
                    alignment: Alignment.center,
                    child: Container(
                      width: 22,
                      height: 22,
                      decoration: BoxDecoration(
                        color: cPaper,
                        border: Border.all(color: cInk, width: 2),
                      ),
                      child: const Icon(Icons.stop, size: 12, color: cInk),
                    ),
                  ),
                ),
            ]),
          ]),
        ),
        ),
      ),
    );
  }
}

/// A flag in the corner of a task. It has to be held for two seconds (a ring fills while you hold), so a
/// stray tap can't set it. Flagged tasks pulse yellow; holding again clears the flag.
class _HoldFlag extends StatefulWidget {
  final bool flagged;
  final VoidCallback onHeld;
  const _HoldFlag({required this.flagged, required this.onHeld});

  @override
  State<_HoldFlag> createState() => _HoldFlagState();
}

class _HoldFlagState extends State<_HoldFlag> with SingleTickerProviderStateMixin {
  late final AnimationController _hold = AnimationController(
    vsync: this,
    duration: const Duration(seconds: 2),
  )..addStatusListener((status) {
      if (status == AnimationStatus.completed) {
        HapticFeedback.heavyImpact();
        widget.onHeld();
        _hold.reset();
      }
    });

  @override
  void dispose() {
    _hold.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTapDown: (_) {
        HapticFeedback.selectionClick();
        _hold.forward(from: 0);
      },
      onTapUp: (_) => _hold.reset(),
      onTapCancel: () => _hold.reset(),
      child: SizedBox(
        width: 40,
        height: 40,
        child: Stack(alignment: Alignment.center, children: [
          AnimatedBuilder(
            animation: _hold,
            builder: (context, _) => SizedBox(
              width: 20,
              height: 20,
              child: CircularProgressIndicator(
                value: _hold.value,
                strokeWidth: 2,
                color: cFlag,
                backgroundColor: Colors.transparent,
              ),
            ),
          ),
          Icon(Icons.flag, size: 13, color: widget.flagged ? const Color(0xFFD9A400) : cInkLight.withValues(alpha: 0.45)),
        ]),
      ),
    );
  }
}

// ── Painters & helpers ───────────────────────────────────────────────────────
class _GridBackground extends StatefulWidget {
  const _GridBackground();
  @override
  State<_GridBackground> createState() => _GridBackgroundState();
}

class _GridBackgroundState extends State<_GridBackground> {
  final Random _rng = Random();

  double _ox = 0, _oy = 0, _angle = 12;
  double _vx = 0, _vy = 0, _va = 0;
  double _tvx = 0, _tvy = 0, _tva = 0;
  int _frameCount = 0;
  bool _running = true;

  static const double _maxSpeed = 0.25;
  static const double _maxAngleSpeed = 0.003;
  static const double _accel = 0.002;
  static const int _changeInterval = 350;

  @override
  void initState() {
    super.initState();
    _loop();
  }

  Future<void> _loop() async {
    while (_running) {
      await Future.delayed(const Duration(milliseconds: 32)); // ~30fps
      if (!mounted || !_running) break;
      setState(() {
        _frameCount++;
        if (_frameCount % _changeInterval == 0) {
          _tvx = (_rng.nextDouble() - 0.5) * 2 * _maxSpeed;
          _tvy = (_rng.nextDouble() - 0.5) * 2 * _maxSpeed;
          _tva = (_rng.nextDouble() - 0.5) * 2 * _maxAngleSpeed;
        }
        _vx += (_tvx - _vx) * _accel;
        _vy += (_tvy - _vy) * _accel;
        _va += (_tva - _va) * _accel;
        _ox += _vx;
        _oy += _vy;
        _angle = (_angle + _va).clamp(8.0, 16.0);
      });
    }
  }

  @override
  void dispose() {
    _running = false;
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Positioned.fill(
        child: RepaintBoundary(
          child: CustomPaint(
            painter: _GridPainter(ox: _ox, oy: _oy, angle: _angle),
          ),
        ),
      );
}
class _GridPainter extends CustomPainter {
  final double ox, oy, angle;
  const _GridPainter({required this.ox, required this.oy, required this.angle});

  @override
  void paint(Canvas canvas, Size size) {
    final paint = Paint()
      ..color = Colors.black.withValues(alpha: 0.055)
      ..strokeWidth = 1;
    canvas.save();
    final cx = size.width / 2;
    final cy = size.height / 2;
    canvas.translate(cx + ox, cy + oy);
    canvas.rotate(angle * pi / 180);
    canvas.translate(-cx * 2, -cy * 2);
    for (double x = 0; x < size.width * 4; x += 32) {
      canvas.drawLine(Offset(x, 0), Offset(x, size.height * 4), paint);
    }
    for (double y = 0; y < size.height * 4; y += 32) {
      canvas.drawLine(Offset(0, y), Offset(size.width * 4, y), paint);
    }
    canvas.restore();
  }

  @override
  bool shouldRepaint(_GridPainter old) =>
      old.ox != ox || old.oy != oy || old.angle != angle;
}

class _ScanLinesPainter extends CustomPainter {
  @override
  void paint(Canvas canvas, Size size) {
    final p = Paint()..color = Colors.black.withValues(alpha: 0.018);
    for (double y = 7; y < size.height; y += 8) {
      canvas.drawRect(Rect.fromLTWH(0, y, size.width, 1), p);
    }
  }
  @override bool shouldRepaint(_) => false;
}

class _TearPainter extends CustomPainter {
  @override
  void paint(Canvas canvas, Size size) {
    final path = Path();
    const segs = 25;
    final segW = size.width / segs;
    path.moveTo(0, 0);
    for (int i = 0; i <= segs; i++) {
      path.lineTo(i * segW, i.isEven ? size.height : 0);
    }
    path.lineTo(size.width, 0);
    path.close();
    canvas.drawPath(path, Paint()..color = cPaper);
    canvas.drawRect(Rect.fromLTWH(0, 0, 4, size.height),
        Paint()..color = cPaperShadow);
    canvas.drawRect(Rect.fromLTWH(size.width - 4, 0, 4, size.height),
        Paint()..color = cPaperShadow);
  }
  @override bool shouldRepaint(_) => false;
}

class _DashedLinePainter extends CustomPainter {
  final Color color;
  const _DashedLinePainter({required this.color});
  @override
  void paint(Canvas canvas, Size size) {
    final p = Paint()..color = color..strokeWidth = 2;
    double x = 0;
    while (x < size.width) {
      canvas.drawLine(Offset(x, 1), Offset(x + 6, 1), p);
      x += 10;
    }
  }
  @override bool shouldRepaint(_DashedLinePainter o) => o.color != color;
}

class _DecoScene extends StatelessWidget {
  const _DecoScene();
  @override
  Widget build(BuildContext context) {
    final decos = [
      const _D('☕', 0.02, 0.38, -14, 1.1),  const _D('🌵', 0.05, 0.65, 8,   0.95),
      const _D('🕯️', 0.78, 0.30, 12,  1.0),  const _D('🍪', 0.82, 0.60, -9,  1.05),
      const _D('📓', 0.06, 0.82, -18, 0.9),  const _D('🌿', 0.80, 0.80, 22,  1.1),
      const _D('⭐', 0.88, 0.12, -5,  0.8),  const _D('🍵', 0.01, 0.14, 10,  0.85),
    ];
    return Positioned.fill(
      child: IgnorePointer(
        child: Stack(
          children: decos.map((d) => Positioned(
            left: MediaQuery.of(context).size.width * d.l,
            top:  MediaQuery.of(context).size.height * d.t,
            child: Transform.rotate(
              angle: d.r * pi / 180,
              child: Transform.scale(scale: d.s,
                child: Text(d.e, style: TextStyle(fontSize: 22 * d.s,
                    shadows: const [Shadow(offset: Offset(1,2),
                        blurRadius: 2, color: Color(0x30000000))]))),
            ),
          )).toList(),
        ),
      ),
    );
  }
}

class _D {
  final String e; final double l, t, r, s;
  const _D(this.e, this.l, this.t, this.r, this.s);
}