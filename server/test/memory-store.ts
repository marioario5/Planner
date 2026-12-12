import { dayMinute } from '../src/dates';
import { SCHEMA_OK, type SchemaReport } from '../src/schema-check';
import {
  TASK_EVENTS_KEPT,
  type GymSession,
  type WatchRecord,
  type TaskEvent,
  closePauseAt,
  isKept,
  nextPause,
  normalizeTitle,
  type Commitment,
  type CommitmentWork,
  type Experiment,
  type UserNote,
  type DayInfo,
  type FrameworkLogEntry,
  type HabitNotes,
  type HabitVersion,
  type NewTask,
  type Plan,
  type Task,
  type TaskPatch,
  type TaskStore,
} from '../src/tasks';

/** In-memory TaskStore mirroring D1TaskStore's behaviour, for tests. */
export class MemoryTaskStore implements TaskStore {
  private tasks: Task[] = [];
  private seq = 0;
  private info = new Map<string, DayInfo>();
  private habits: HabitNotes[] = [];
  private habitSeq = 0;
  private commitments = new Map<string, Commitment>();
  private userNotes = new Map<string, UserNote>();
  private log: FrameworkLogEntry[] = [];
  private meta = new Map<string, string>();
  private ratings = new Map<string, number>();
  private experiments = new Map<string, Experiment>();
  /** Tests can pin the clock that stamps check-offs. */
  clock: () => number = () => Date.now();

  async list(date: string): Promise<Task[]> {
    return this.tasks
      .filter((t) => t.date === date)
      .sort((a, b) => {
        if (a.plan !== b.plan) return a.plan < b.plan ? -1 : 1;
        if ((a.start === null) !== (b.start === null)) return a.start === null ? 1 : -1;
        if (a.start !== b.start) return dayMinute(a.start ?? '00:00') - dayMinute(b.start ?? '00:00');
        return a.position - b.position;
      });
  }

  async listRange(from: string, to: string): Promise<Task[]> {
    const dates = [...new Set(this.tasks.map((t) => t.date))]
      .filter((d) => d >= from && d <= to)
      .sort();
    const days = await Promise.all(dates.map((d) => this.list(d)));
    return days.flat();
  }

  async add(date: string, plan: Plan, task: NewTask): Promise<Task> {
    const position = this.tasks.filter((t) => t.date === date && t.plan === plan).length;
    return this.insert(date, plan, task, position, false, null, null, null, null, 0);
  }

  async replaceDay(date: string, plan: Plan, tasks: NewTask[]): Promise<Task[]> {
    const mine = (await this.list(date)).filter((t) => t.plan === plan);
    const previous = new Map(mine.map((t) => [normalizeTitle(t.title), t]));
    this.tasks = this.tasks.filter((t) => !(t.date === date && t.plan === plan) || isKept(t));
    tasks.forEach((t, i) => {
      const old = previous.get(normalizeTitle(t.title));
      this.insert(date, plan, t, i, old?.done === true, old?.doneAt ?? null, old?.startedAt ?? null, old?.flaggedAt ?? null, old?.pausedAt ?? null, old?.pausedMs ?? 0);
    });
    return (await this.list(date)).filter((t) => t.plan === plan);
  }

  async update(id: string, patch: TaskPatch): Promise<Task | null> {
    const task = this.tasks.find((t) => t.id === id);
    if (!task) return null;
    if (patch.title !== undefined) task.title = patch.title;
    if (patch.tag !== undefined) task.tag = patch.tag;
    if (patch.start !== undefined) task.start = patch.start;
    if (patch.minutes !== undefined) task.minutes = patch.minutes;
    if (patch.notes !== undefined) task.notes = patch.notes;
    if (patch.siteKey !== undefined) task.siteKey = patch.siteKey;
    const pause = nextPause(task, patch, new Date(this.clock()).toISOString());
    task.pausedAt = pause.pausedAt;
    task.pausedMs = pause.pausedMs;
    if (patch.started !== undefined) {
      task.startedAt = patch.started ? (task.startedAt ?? new Date(this.clock()).toISOString()) : null;
    }
    if (patch.flagged !== undefined) {
      task.flaggedAt = patch.flagged ? (task.flaggedAt ?? new Date(this.clock()).toISOString()) : null;
    }
    if (patch.done !== undefined) {
      task.done = patch.done;
      task.doneAt = this.clock();
      task.completedAt = patch.done ? patch.restoreCompleted ?? new Date(task.doneAt).toISOString() : null;
      if (patch.done && patch.restoreStarted) task.startedAt = patch.restoreStarted;
      if (!patch.done && patch.started === undefined) task.startedAt = null; // unticking starts it over
    }
    if (patch.startedAtIso) task.startedAt = patch.startedAtIso;
    return task;
  }

  async remove(id: string): Promise<boolean> {
    const before = this.tasks.length;
    this.tasks = this.tasks.filter((t) => t.id !== id);
    return this.tasks.length < before;
  }

  async get(id: string): Promise<Task | null> {
    return this.tasks.find((t) => t.id === id) ?? null;
  }

  async setCompletedAt(id: string, atMs: number): Promise<void> {
    const task = this.tasks.find((t) => t.id === id);
    if (task?.done) task.completedAt = new Date(atMs).toISOString();
  }

  schema: SchemaReport = SCHEMA_OK;
  events: TaskEvent[] = [];

  async schemaReport(): Promise<SchemaReport> {
    return this.schema;
  }

  private eventSeq = 0;

  async logEvent(e: Omit<TaskEvent, 'id' | 'at'>): Promise<void> {
    this.events.unshift({ ...e, id: ++this.eventSeq, at: new Date(this.clock()).toISOString() });
    this.events = this.events.slice(0, TASK_EVENTS_KEPT);
  }

  async listEvents(limit: number): Promise<TaskEvent[]> {
    return this.events.slice(0, limit);
  }

  music: GymSession[] = [];
  musicExperiments: Experiment[] = [];

  async saveMusic(s: GymSession): Promise<void> {
    const cur = this.music.find((g) => g.id === s.id);
    if (cur) {
      cur.startedAt = s.startedAt;
      cur.endedAt = s.endedAt ?? cur.endedAt;
      cur.mode = s.mode ?? cur.mode;
    } else this.music.push({ ...s, mode: s.mode ?? 'browsing' });
  }

  async listMusic(fromIso: string): Promise<GymSession[]> {
    return this.music.filter((g) => g.startedAt >= fromIso).sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  }

  watches: WatchRecord[] = [];

  async saveWatch(w: WatchRecord): Promise<void> {
    const cur = this.watches.find((x) => x.id === w.id);
    if (cur) Object.assign(cur, { ...w, startedAt: cur.startedAt });
    else this.watches.push({ ...w });
  }

  async listWatch(fromIso: string): Promise<WatchRecord[]> {
    return this.watches.filter((w) => w.startedAt >= fromIso).sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  }

  async listMusicExperiments(): Promise<Experiment[]> {
    return [...this.musicExperiments].sort((a, b) => (a.startedOn < b.startedOn ? 1 : a.startedOn > b.startedOn ? -1 : a.id.localeCompare(b.id)));
  }

  async saveMusicExperiment(e: Experiment): Promise<void> {
    const i = this.musicExperiments.findIndex((x) => x.id === e.id);
    if (i >= 0) this.musicExperiments[i] = { ...e };
    else this.musicExperiments.push({ ...e });
  }

  async deleteMusicExperiment(id: string): Promise<boolean> {
    const n = this.musicExperiments.length;
    this.musicExperiments = this.musicExperiments.filter((x) => x.id !== id);
    return this.musicExperiments.length < n;
  }

  gym: GymSession[] = [];

  async saveGym(s: GymSession): Promise<void> {
    const cur = this.gym.find((g) => g.id === s.id);
    if (cur) {
      cur.startedAt = s.startedAt;
      cur.endedAt = s.endedAt ?? cur.endedAt;
    } else this.gym.push({ ...s });
  }

  async listGym(fromIso: string): Promise<GymSession[]> {
    return this.gym.filter((g) => g.startedAt >= fromIso).sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  }

  async setDoneFromSite(id: string, done: boolean, atMs: number): Promise<void> {
    const task = this.tasks.find((t) => t.id === id);
    if (!task) return;
    task.done = done;
    task.doneAt = atMs;
    task.completedAt = done ? new Date(atMs).toISOString() : null;
    if (done) {
      const closed = closePauseAt(task, new Date(atMs).toISOString());
      task.pausedAt = closed.pausedAt;
      task.pausedMs = closed.pausedMs;
    }
    if (!done) {
      task.startedAt = null;
      task.pausedAt = null;
      task.pausedMs = 0;
    }
  }

  async listUserNotes(): Promise<UserNote[]> {
    return [...this.userNotes.values()].sort((a, b) =>
      a.kind === b.kind ? (a.notedOn === b.notedOn ? (a.id < b.id ? -1 : 1) : a.notedOn < b.notedOn ? -1 : 1) : a.kind < b.kind ? -1 : 1,
    );
  }

  async saveUserNote(n: UserNote): Promise<void> {
    this.userNotes.set(n.id, { ...n });
  }

  async deleteUserNote(id: string): Promise<boolean> {
    return this.userNotes.delete(id);
  }

  async listCommitments(): Promise<Commitment[]> {
    const key = (c: Commitment) => c.due ?? '9999-99-99';
    return [...this.commitments.values()].sort((a, b) => (key(a) === key(b) ? (a.id < b.id ? -1 : 1) : key(a) < key(b) ? -1 : 1));
  }

  async saveCommitment(c: Commitment): Promise<void> {
    this.commitments.set(c.id, { ...c });
  }

  async commitmentWork(): Promise<CommitmentWork[]> {
    return this.tasks
      .filter((t) => t.commitmentId !== null)
      .map((t) => ({ commitmentId: t.commitmentId!, date: t.date, minutes: t.minutes, done: t.done }));
  }

  async addFrameworkLog(entry: FrameworkLogEntry): Promise<void> {
    this.log.unshift(entry);
  }

  async listFrameworkLog(limit: number): Promise<FrameworkLogEntry[]> {
    return this.log.slice(0, limit);
  }

  async getMeta(key: string): Promise<string | null> {
    return this.meta.get(key) ?? null;
  }

  async casMeta(key: string, expected: string | null, value: string): Promise<boolean> {
    if ((this.meta.get(key) ?? null) !== expected) return false;
    this.meta.set(key, value);
    return true;
  }

  async setMeta(key: string, value: string): Promise<void> {
    this.meta.set(key, value);
  }

  async saveHabitNotes(text: string): Promise<HabitNotes> {
    const saved = { version: ++this.habitSeq, text, updatedAt: new Date(this.clock()).toISOString() };
    this.habits = [saved, ...this.habits].slice(0, 10);
    return saved;
  }

  async getHabitNotes(version?: number): Promise<HabitNotes | null> {
    return (version === undefined ? this.habits[0] : this.habits.find((h) => h.version === version)) ?? null;
  }

  async listHabitVersions(): Promise<HabitVersion[]> {
    return this.habits.map((h) => ({ version: h.version, updatedAt: h.updatedAt, chars: h.text.length }));
  }

  async getRating(date: string): Promise<number | null> {
    return this.ratings.get(date) ?? null;
  }

  async setRating(date: string, rating: number | null): Promise<void> {
    if (rating === null) this.ratings.delete(date);
    else this.ratings.set(date, rating);
  }

  async listRatings(from: string, to: string): Promise<Map<string, number>> {
    return new Map([...this.ratings].filter(([d]) => d >= from && d <= to));
  }

  async listExperiments(): Promise<Experiment[]> {
    return [...this.experiments.values()].sort((a, b) =>
      a.startedOn === b.startedOn ? (a.id < b.id ? -1 : 1) : a.startedOn < b.startedOn ? 1 : -1,
    );
  }

  async saveExperiment(e: Experiment): Promise<void> {
    this.experiments.set(e.id, { ...e });
  }

  async deleteExperiment(id: string): Promise<boolean> {
    return this.experiments.delete(id);
  }

  async getDayInfo(date: string): Promise<DayInfo> {
    return this.info.get(date) ?? { headline: null, sections: [] };
  }

  async setDayInfo(date: string, info: DayInfo): Promise<void> {
    if (info.headline === null && info.sections.length === 0) this.info.delete(date);
    else this.info.set(date, info);
  }

  private insert(
    date: string,
    plan: Plan,
    task: NewTask,
    position: number,
    done: boolean,
    doneAt: number | null,
    startedAt: string | null,
    flaggedAt: string | null,
    pausedAt: string | null,
    pausedMs: number,
  ): Task {
    const row: Task = {
      id: `t${++this.seq}`,
      date,
      plan,
      commitmentId: task.commitment,
      title: task.title,
      tag: task.tag,
      start: task.start,
      minutes: task.minutes,
      notes: task.notes,
      siteKey: task.siteKey,
      done,
      doneAt,
      position,
      createdAt: new Date().toISOString(),
      completedAt: done ? new Date(doneAt ?? this.clock()).toISOString() : null,
      startedAt,
      pausedAt,
      pausedMs,
      flaggedAt,
    };
    this.tasks.push(row);
    return row;
  }
}
