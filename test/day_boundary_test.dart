// The planner day starts at 04:00, not midnight.
// State table: local time -> planner day
//   2026-10-08 00:00  -> 2026-10-07
//   2026-10-08 02:30  -> 2026-10-07   (still last night's day)
//   2026-10-08 03:59  -> 2026-10-07
//   2026-10-08 04:00  -> 2026-10-08   (new day starts)
//   2026-10-08 23:59  -> 2026-10-08
//   2026-01-01 01:00  -> 2025-12-31   (crosses the year)
// (Pure function only: the receipt's date line calls plannerDay() with the real clock, which the screen cannot inject yet.)

import 'package:cozy_planner/task_model.dart';
import 'package:flutter_test/flutter_test.dart';

String ymd(DateTime d) => '${d.year}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}';

void main() {
  test('02:30 belongs to the previous planner day', () {
    expect(ymd(plannerDay(DateTime(2026, 10, 8, 2, 30))), '2026-10-07');
    expect(ymd(plannerDay(DateTime(2026, 10, 8, 0, 0))), '2026-10-07');
    expect(ymd(plannerDay(DateTime(2026, 10, 8, 3, 59))), '2026-10-07');
  });

  test('04:00 starts the new planner day', () {
    expect(ymd(plannerDay(DateTime(2026, 10, 8, 4, 0))), '2026-10-08');
    expect(ymd(plannerDay(DateTime(2026, 10, 8, 23, 59))), '2026-10-08');
  });

  test('the boundary crosses month and year edges', () {
    expect(ymd(plannerDay(DateTime(2026, 1, 1, 1, 0))), '2025-12-31');
    expect(ymd(plannerDay(DateTime(2026, 3, 1, 3, 0))), '2026-02-28');
  });
}
