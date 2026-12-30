import { DatabaseSync } from 'node:sqlite';
import { BookClubStore, bookClubGoalsSchema, bookClubSchema, bookClubSocialSchema } from './book-club-store.ts';
import { integer, text, transaction } from './sqlite.ts';
import type { Row } from './sqlite.ts';
import { allWeekdays, isActivity, isCadence, isScheduledOn, isStatus, mondayOf, nextMonday, periodStart } from './tracking.ts';
import type { Activity, ActivityChange, CheckIn, Habit, HabitPlan, HabitSchedule, Status } from './tracking.ts';

export interface User {
  id: number;
  username: string;
}

export interface FriendGroup {
  id: number;
  title: string;
  inviteCode: string | null;
  sharing: boolean;
  isOwner: boolean;
}

export const maxGoalAmount = 999_999_999;
export const clubGoalUnit = 'libros';

interface GoalDetails {
  year: number;
  title: string;
}

export type GoalKind = 'numeric' | 'simple' | 'checklist';

export function isGoalKind(value: unknown): value is GoalKind {
  return value === 'numeric' || value === 'simple' || value === 'checklist';
}

export type GoalPlan = GoalDetails & (
  | { kind: 'numeric'; unit: string; target: number; milestones: readonly number[]; clubReading?: boolean }
  | { kind: 'simple' }
  | { kind: 'checklist'; steps: ReadonlyArray<{ id: number | null; title: string }> }
);

export type Goal = GoalDetails & {
  id: number;
  amount: number;
  target: number;
} & ({ kind: 'numeric'; unit: string; clubReading?: true } | { kind: 'simple' | 'checklist' });

export interface GoalStep {
  id: number;
  title: string;
  done: boolean;
}

const schema = `
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    password_digest TEXT NOT NULL
  ) STRICT;

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  ) STRICT;

  CREATE INDEX IF NOT EXISTS sessions_expiration ON sessions(expires_at);

  CREATE TABLE IF NOT EXISTS habits (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    starts_on TEXT NOT NULL
  ) STRICT;

  CREATE INDEX IF NOT EXISTS habits_owner ON habits(user_id, starts_on);

  CREATE TABLE IF NOT EXISTS habit_schedules (
    habit_id INTEGER NOT NULL REFERENCES habits(id) ON DELETE CASCADE,
    week_start TEXT NOT NULL,
    cadence TEXT NOT NULL CHECK (cadence IN ('daily', 'weekly')),
    PRIMARY KEY (habit_id, week_start)
  ) STRICT;

  CREATE TABLE IF NOT EXISTS check_ins (
    habit_id INTEGER NOT NULL REFERENCES habits(id) ON DELETE CASCADE,
    period_start TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('done', 'partial', 'missed')),
    PRIMARY KEY (habit_id, period_start)
  ) STRICT;

  CREATE TABLE IF NOT EXISTS check_in_undo (
    habit_id INTEGER NOT NULL,
    period_start TEXT NOT NULL,
    previous_status TEXT CHECK (previous_status IN ('done', 'partial', 'missed')),
    PRIMARY KEY (habit_id, period_start),
    FOREIGN KEY (habit_id, period_start) REFERENCES check_ins(habit_id, period_start) ON DELETE CASCADE
  ) STRICT;

  CREATE TABLE IF NOT EXISTS habit_activity (
    habit_id INTEGER NOT NULL REFERENCES habits(id) ON DELETE CASCADE,
    starts_on TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('active', 'paused', 'archived')),
    PRIMARY KEY (habit_id, starts_on)
  ) STRICT;

  CREATE TABLE IF NOT EXISTS goals (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    year INTEGER NOT NULL CHECK (year BETWEEN 1000 AND 9999),
    title TEXT NOT NULL,
    unit TEXT NOT NULL,
    target INTEGER NOT NULL CHECK (target BETWEEN 1 AND ${maxGoalAmount}),
    amount INTEGER NOT NULL DEFAULT 0 CHECK (amount BETWEEN 0 AND ${maxGoalAmount})
  ) STRICT;

  CREATE INDEX IF NOT EXISTS goals_owner_year ON goals(user_id, year);

  CREATE TABLE IF NOT EXISTS goal_milestones (
    goal_id INTEGER NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
    threshold INTEGER NOT NULL CHECK (threshold > 0),
    PRIMARY KEY (goal_id, threshold)
  ) STRICT;

  CREATE TABLE IF NOT EXISTS goal_habits (
    goal_id INTEGER NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
    habit_id INTEGER NOT NULL REFERENCES habits(id) ON DELETE CASCADE,
    PRIMARY KEY (goal_id, habit_id)
  ) STRICT;

  CREATE INDEX IF NOT EXISTS goal_habits_by_habit ON goal_habits(habit_id);

  CREATE TABLE IF NOT EXISTS friend_groups (
    id INTEGER PRIMARY KEY,
    owner_id INTEGER NOT NULL REFERENCES users(id),
    title TEXT NOT NULL,
    invite_code TEXT NOT NULL UNIQUE
  ) STRICT;

  CREATE TABLE IF NOT EXISTS group_members (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    group_id INTEGER NOT NULL REFERENCES friend_groups(id) ON DELETE CASCADE,
    sharing INTEGER NOT NULL DEFAULT 0 CHECK (sharing IN (0, 1))
  ) STRICT;

  CREATE INDEX IF NOT EXISTS members_by_group ON group_members(group_id, sharing);
`;

const habitColumns = 'h.id, h.title, h.starts_on, s.cadence, s.day_mask, s.weekly_target';
const goalColumns = `
  id, year, title, kind, unit, club_reading,
  CASE WHEN kind = 'checklist' THEN (SELECT COUNT(*) FROM goal_steps WHERE goal_id = goals.id)
    ELSE target END AS target,
  CASE
    WHEN kind = 'checklist' THEN (SELECT COUNT(*) FROM goal_steps WHERE goal_id = goals.id AND done = 1)
    WHEN club_reading = 1 THEN (
      SELECT COUNT(*) FROM club_progress p JOIN club_books b ON b.id = p.book_id
      JOIN group_members m ON m.user_id = p.user_id AND m.group_id = b.group_id
      WHERE p.user_id = goals.user_id
        AND p.completed_on BETWEEN printf('%04d-01-01', goals.year) AND printf('%04d-12-31', goals.year)
    )
    ELSE amount
  END AS amount
`;

const scheduledHabits = `
  SELECT ${habitColumns}
  FROM habits h
  JOIN habit_schedules s ON s.habit_id = h.id AND s.week_start = (
    SELECT MAX(week_start) FROM habit_schedules WHERE habit_id = h.id AND week_start <= ?
  )
  WHERE h.user_id = ? AND h.starts_on <= ?
`;

function user(row: Row): User {
  return { id: integer(row, 'id'), username: text(row, 'username') };
}

function habit(row: Row): Habit {
  const cadence = text(row, 'cadence');
  if (!isCadence(cadence)) throw new Error('Invalid stored habit cadence');
  return {
    id: integer(row, 'id'), title: text(row, 'title'), startsOn: text(row, 'starts_on'), cadence,
    dayMask: integer(row, 'day_mask'),
    weeklyTarget: row.weekly_target === null ? null : integer(row, 'weekly_target'),
  };
}

function activity(row: Row): Activity {
  const state = text(row, 'state');
  if (!isActivity(state)) throw new Error('Invalid stored habit activity');
  return state;
}

function goal(row: Row): Goal {
  const kind = text(row, 'kind');
  if (!isGoalKind(kind)) throw new Error('Invalid stored goal kind');
  const details = {
    id: integer(row, 'id'), year: integer(row, 'year'), title: text(row, 'title'),
    target: integer(row, 'target'), amount: integer(row, 'amount'),
  };
  if (kind !== 'numeric') return { ...details, kind };
  const numeric = { ...details, kind, unit: text(row, 'unit') };
  return integer(row, 'club_reading') === 1 ? { ...numeric, clubReading: true } : numeric;
}

function checkIn(row: Row): CheckIn {
  const status = text(row, 'status');
  if (!isStatus(status)) throw new Error('Invalid stored check-in status');
  return { habitId: integer(row, 'habit_id'), periodStart: text(row, 'period_start'), status };
}

export class Store {
  readonly #db: DatabaseSync;
  readonly bookClub: BookClubStore;

  constructor(filename: string) {
    this.#db = new DatabaseSync(filename, { enableForeignKeyConstraints: true, timeout: 3000 });
    this.bookClub = new BookClubStore(this.#db);
    try {
      this.#db.exec('PRAGMA journal_mode = WAL');
      this.#transaction(() => {
        this.#db.exec(schema);
        const version = this.#db.prepare('PRAGMA user_version').get();
        if (!version) throw new Error('Missing database version');
        const current = integer(version, 'user_version');
        if (current === 0) {
          this.#db.exec(`
            ALTER TABLE habit_schedules ADD COLUMN day_mask INTEGER NOT NULL DEFAULT ${allWeekdays}
              CHECK (day_mask BETWEEN 1 AND ${allWeekdays});
            ALTER TABLE habit_schedules ADD COLUMN weekly_target INTEGER
              CHECK (weekly_target IS NULL OR (cadence = 'daily' AND day_mask = ${allWeekdays} AND weekly_target BETWEEN 1 AND 7));
            PRAGMA user_version = 1;
          `);
        }
        if (current < 2) {
          this.#db.exec(`
            ALTER TABLE goals ADD COLUMN kind TEXT NOT NULL DEFAULT 'numeric'
              CHECK (kind IN ('numeric', 'simple', 'checklist'));
            CREATE TABLE goal_steps (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              goal_id INTEGER NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
              title TEXT NOT NULL,
              done INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0, 1))
            ) STRICT;
            CREATE INDEX goal_steps_goal ON goal_steps(goal_id);
            PRAGMA user_version = 2;
          `);
        }
        if (current < 3) {
          this.#db.exec(`${bookClubSchema} PRAGMA user_version = 3;`);
        }
        if (current < 4) {
          this.#db.exec(`${bookClubSocialSchema} PRAGMA user_version = 4;`);
        }
        if (current < 5) {
          this.#db.exec(`
            ${bookClubGoalsSchema}
            ALTER TABLE goals ADD COLUMN club_reading INTEGER NOT NULL DEFAULT 0 CHECK (
              club_reading IN (0, 1) AND (club_reading = 0 OR (kind = 'numeric' AND unit = '${clubGoalUnit}'))
            );
            PRAGMA user_version = 5;
          `);
        }
      });
    } catch (error) {
      this.#db.close();
      throw error;
    }
  }

  close(): void {
    this.#db.close();
  }

  #transaction<T>(write: () => T): T {
    return transaction(this.#db, write);
  }

  createUser(username: string, passwordDigest: string): User | undefined {
    const row = this.#db.prepare(`
      INSERT INTO users (username, password_digest) VALUES (?, ?)
      ON CONFLICT (username) DO NOTHING RETURNING id, username
    `).get(username, passwordDigest);
    return row && user(row);
  }

  findAccount(username: string): (User & { passwordDigest: string }) | undefined {
    const row = this.#db.prepare('SELECT id, username, password_digest FROM users WHERE username = ?').get(username);
    return row && { ...user(row), passwordDigest: text(row, 'password_digest') };
  }

  listUsers(): User[] {
    return this.#db.prepare('SELECT id, username FROM users ORDER BY id').all().map(user);
  }

  createSession(userId: number, hash: string, now: number, expiresAt: number): void {
    this.#transaction(() => {
      this.#db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now);
      this.#db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').run(hash, userId, expiresAt);
    });
  }

  sessionUser(hash: string, now: number): User | undefined {
    const row = this.#db.prepare(`
      SELECT u.id, u.username FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ? AND s.expires_at > ?
    `).get(hash, now);
    return row && user(row);
  }

  deleteSession(hash: string): void {
    this.#db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hash);
  }

  createHabit(userId: number, title: string, plan: HabitPlan, today: string): number {
    return this.#transaction(() => {
      const row = this.#db.prepare('INSERT INTO habits (user_id, title, starts_on) VALUES (?, ?, ?) RETURNING id')
        .get(userId, title, today);
      if (!row) throw new Error('Habit insert did not return an id');
      const id = integer(row, 'id');
      this.#setSchedule(id, mondayOf(today), plan);
      return id;
    });
  }

  habitsThrough(userId: number, day: string): Habit[] {
    return this.#db.prepare(`${scheduledHabits} ORDER BY h.id`).all(mondayOf(day), userId, day).map(habit);
  }

  schedulesBetween(userId: number, from: string, through: string): HabitSchedule[] {
    const firstWeek = mondayOf(from);
    return this.#db.prepare(`
      SELECT ${habitColumns}, s.week_start
      FROM habits h JOIN habit_schedules s ON s.habit_id = h.id
      WHERE h.user_id = ? AND h.starts_on <= ? AND s.week_start <= ?
        AND (s.week_start >= ? OR s.week_start = (
          SELECT MAX(week_start) FROM habit_schedules WHERE habit_id = h.id AND week_start < ?
        ))
    `).all(userId, through, mondayOf(through), firstWeek, firstWeek)
      .map((row) => ({ ...habit(row), weekStart: text(row, 'week_start') }));
  }

  habitOnDay(userId: number, habitId: number, day: string): Habit | undefined {
    const row = this.#db.prepare(`${scheduledHabits} AND h.id = ?`).get(mondayOf(day), userId, day, habitId);
    return row && habit(row);
  }

  updateHabit(userId: number, habitId: number, title: string, plan: HabitPlan, today: string): boolean {
    return this.#transaction(() => {
      const current = this.habitOnDay(userId, habitId, today);
      if (!current) return false;
      this.#db.prepare('UPDATE habits SET title = ? WHERE id = ? AND user_id = ?').run(title, habitId, userId);
      const effective = nextMonday(today);
      if (plan.cadence === current.cadence && plan.dayMask === current.dayMask && plan.weeklyTarget === current.weeklyTarget) {
        this.#db.prepare('DELETE FROM habit_schedules WHERE habit_id = ? AND week_start = ?').run(habitId, effective);
      } else {
        this.#setSchedule(habitId, effective, plan);
      }
      return true;
    });
  }

  #setSchedule(habitId: number, effective: string, plan: HabitPlan): void {
    this.#db.prepare(`
      INSERT INTO habit_schedules (habit_id, week_start, cadence, day_mask, weekly_target) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (habit_id, week_start) DO UPDATE SET cadence = excluded.cadence,
        day_mask = excluded.day_mask, weekly_target = excluded.weekly_target
    `).run(habitId, effective, plan.cadence, plan.dayMask, plan.weeklyTarget);
  }

  activitiesBetween(userId: number, from: string, through: string): ActivityChange[] {
    return this.#db.prepare(`
      SELECT a.habit_id, a.starts_on, a.state FROM habit_activity a JOIN habits h ON h.id = a.habit_id
      WHERE h.user_id = ? AND a.starts_on <= ?
        AND (a.starts_on >= ? OR a.starts_on = (
          SELECT MAX(starts_on) FROM habit_activity WHERE habit_id = a.habit_id AND starts_on < ?
        ))
    `).all(userId, through, from, from).map((row) => ({
      habitId: integer(row, 'habit_id'), startsOn: text(row, 'starts_on'), state: activity(row),
    }));
  }

  #activityAt(habitId: number, day: string): Activity {
    const row = this.#db.prepare(`
      SELECT state FROM habit_activity WHERE habit_id = ? AND starts_on <= ? ORDER BY starts_on DESC LIMIT 1
    `).get(habitId, day);
    return row ? activity(row) : 'active';
  }

  setHabitActivity(userId: number, habitId: number, day: string, state: Activity): boolean {
    return this.#transaction(() => {
      if (!this.habitOnDay(userId, habitId, day)) return false;
      if (this.#activityAt(habitId, day) !== state) {
        this.#db.prepare(`
          INSERT INTO habit_activity (habit_id, starts_on, state) VALUES (?, ?, ?)
          ON CONFLICT (habit_id, starts_on) DO UPDATE SET state = excluded.state
        `).run(habitId, day, state);
      }
      return true;
    });
  }

  recordCheckIn(userId: number, habitId: number, day: string, status: Status): boolean {
    return this.#transaction(() => {
      const current = this.habitOnDay(userId, habitId, day);
      if (!current || !isScheduledOn(current, day)) return false;
      const period = periodStart(current.cadence, day);
      const entry = this.#db.prepare('SELECT status FROM check_ins WHERE habit_id = ? AND period_start = ?')
        .get(habitId, period);
      if (!entry && this.#activityAt(habitId, day) !== 'active') return false;
      const previous = entry ? text(entry, 'status') : null;
      if (previous === status) return true;
      this.#db.prepare(`
        INSERT INTO check_ins (habit_id, period_start, status) VALUES (?, ?, ?)
        ON CONFLICT (habit_id, period_start) DO UPDATE SET status = excluded.status
      `).run(habitId, period, status);
      this.#db.prepare(`
        INSERT INTO check_in_undo (habit_id, period_start, previous_status) VALUES (?, ?, ?)
        ON CONFLICT (habit_id, period_start) DO UPDATE SET previous_status = excluded.previous_status
      `).run(habitId, period, previous);
      return true;
    });
  }

  undoableHabitsOn(userId: number, day: string): Set<number> {
    const monday = mondayOf(day);
    const rows = this.#db.prepare(`
      SELECT h.id FROM (${scheduledHabits}) h
      JOIN check_in_undo u ON u.habit_id = h.id
        AND u.period_start = CASE h.cadence WHEN 'weekly' THEN ? ELSE ? END
    `).all(monday, userId, day, monday, day);
    return new Set(rows.map((row) => integer(row, 'id')));
  }

  undoCheckIn(userId: number, habitId: number, day: string, expected: Status): 'undone' | 'not-found' | 'unavailable' {
    return this.#transaction(() => {
      const current = this.habitOnDay(userId, habitId, day);
      if (!current) return 'not-found';
      const period = periodStart(current.cadence, day);
      const entry = this.#db.prepare(`
        SELECT c.status, u.previous_status FROM check_ins c
        JOIN check_in_undo u USING (habit_id, period_start)
        WHERE c.habit_id = ? AND c.period_start = ?
      `).get(habitId, period);
      if (!entry || text(entry, 'status') !== expected) return 'unavailable';
      if (entry.previous_status === null) {
        this.#db.prepare('DELETE FROM check_ins WHERE habit_id = ? AND period_start = ?').run(habitId, period);
      } else {
        this.#db.prepare('UPDATE check_ins SET status = ? WHERE habit_id = ? AND period_start = ?')
          .run(text(entry, 'previous_status'), habitId, period);
        this.#db.prepare('DELETE FROM check_in_undo WHERE habit_id = ? AND period_start = ?').run(habitId, period);
      }
      return 'undone';
    });
  }

  checkInsThrough(userId: number, day: string): CheckIn[] {
    return this.checkInsBetween(userId, mondayOf(day), day);
  }

  checkInsBetween(userId: number, from: string, through: string): CheckIn[] {
    return this.#db.prepare(`
      SELECT c.habit_id, c.period_start, c.status FROM check_ins c JOIN habits h ON h.id = c.habit_id
      WHERE h.user_id = ? AND c.period_start BETWEEN ? AND ?
    `).all(userId, from, through).map(checkIn);
  }

  goalsFor(userId: number, year: number): Goal[] {
    return this.#db.prepare(`SELECT ${goalColumns} FROM goals WHERE user_id = ? AND year = ? ORDER BY id`)
      .all(userId, year).map(goal);
  }

  goalFor(userId: number, id: number): Goal | undefined {
    const row = this.#db.prepare(`SELECT ${goalColumns} FROM goals WHERE user_id = ? AND id = ?`).get(userId, id);
    return row && goal(row);
  }

  saveGoal(userId: number, id: number | null, plan: GoalPlan): number | null {
    return this.#transaction(() => {
      const { year, title, kind } = plan;
      const unit = kind === 'numeric' ? plan.unit : '';
      const target = kind === 'numeric' ? plan.target : 1;
      const clubReading = Number(kind === 'numeric' && plan.clubReading === true);
      if (id === null && clubReading && !this.groupFor(userId)) return null;
      const row = id === null
        ? this.#db.prepare(`
            INSERT INTO goals (user_id, year, title, unit, target, kind, club_reading) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id
          `).get(userId, year, title, unit, target, kind, clubReading)
        : this.#db.prepare(`
            UPDATE goals SET year = ?, title = ?, unit = ?, target = ?
            WHERE user_id = ? AND id = ? AND kind = ? AND club_reading = ? RETURNING id
          `).get(year, title, unit, target, userId, id, kind, clubReading);
      if (!row) {
        if (id === null) throw new Error('Goal insert did not return an id');
        return null;
      }
      const goalId = integer(row, 'id');
      if (plan.kind === 'numeric') {
        if (id !== null) this.#db.prepare('DELETE FROM goal_milestones WHERE goal_id = ?').run(goalId);
        const insert = this.#db.prepare('INSERT INTO goal_milestones (goal_id, threshold) VALUES (?, ?)');
        for (const threshold of plan.milestones) insert.run(goalId, threshold);
      } else if (plan.kind === 'checklist') {
        const insert = this.#db.prepare('INSERT INTO goal_steps (goal_id, title) VALUES (?, ?)');
        const rename = this.#db.prepare('UPDATE goal_steps SET title = ? WHERE goal_id = ? AND id = ?');
        const remove = this.#db.prepare('DELETE FROM goal_steps WHERE goal_id = ? AND id = ?');
        for (const step of plan.steps) {
          if (step.id === null) {
            insert.run(goalId, step.title);
          } else {
            const result = step.title ? rename.run(step.title, goalId, step.id) : remove.run(goalId, step.id);
            if (result.changes === 0) throw new Error('Goal step no longer belongs to the goal');
          }
        }
      }
      return goalId;
    });
  }

  goalMilestones(userId: number, id: number): number[] {
    return this.#db.prepare(`
      SELECT m.threshold FROM goal_milestones m JOIN goals g ON g.id = m.goal_id
      WHERE g.user_id = ? AND g.id = ? ORDER BY m.threshold
    `).all(userId, id).map((row) => integer(row, 'threshold'));
  }

  setGoalProgress(userId: number, id: number, amount: number): boolean {
    return this.#db.prepare("UPDATE goals SET amount = ? WHERE user_id = ? AND id = ? AND kind = 'numeric' AND club_reading = 0")
      .run(amount, userId, id).changes !== 0;
  }

  setGoalCompletion(userId: number, id: number, done: boolean): boolean {
    return this.#db.prepare("UPDATE goals SET amount = ? WHERE user_id = ? AND id = ? AND kind = 'simple'")
      .run(Number(done), userId, id).changes !== 0;
  }

  goalSteps(userId: number, id: number): GoalStep[] {
    return this.#db.prepare(`
      SELECT s.id, s.title, s.done FROM goal_steps s JOIN goals g ON g.id = s.goal_id
      WHERE g.user_id = ? AND g.id = ? ORDER BY s.id
    `).all(userId, id).map((row) => ({
      id: integer(row, 'id'), title: text(row, 'title'), done: integer(row, 'done') === 1,
    }));
  }

  setGoalStepsProgress(userId: number, id: number, stepIds: readonly number[], checked: ReadonlySet<number>): boolean {
    return this.#transaction(() => {
      const steps = this.goalSteps(userId, id);
      if (steps.length === 0 || steps.length !== stepIds.length || steps.some((step, index) => step.id !== stepIds[index])) {
        return false;
      }
      const update = this.#db.prepare('UPDATE goal_steps SET done = ? WHERE goal_id = ? AND id = ?');
      for (const step of steps) update.run(Number(checked.has(step.id)), id, step.id);
      return true;
    });
  }

  goalHabitIds(userId: number, id: number): Set<number> {
    return new Set(this.#db.prepare(`
      SELECT l.habit_id FROM goal_habits l JOIN goals g ON g.id = l.goal_id WHERE g.user_id = ? AND g.id = ?
    `).all(userId, id).map((row) => integer(row, 'habit_id')));
  }

  goalsLinkedTo(userId: number, habitId: number): Array<Pick<Goal, 'id' | 'year' | 'title'>> {
    return this.#db.prepare(`
      SELECT g.id, g.year, g.title FROM goals g JOIN goal_habits l ON l.goal_id = g.id
      WHERE g.user_id = ? AND l.habit_id = ? ORDER BY g.year DESC, g.id
    `).all(userId, habitId).map((row) => ({ id: integer(row, 'id'), year: integer(row, 'year'), title: text(row, 'title') }));
  }

  linkGoalHabit(userId: number, id: number, habitId: number): boolean {
    return this.#db.prepare(`
      INSERT INTO goal_habits (goal_id, habit_id)
      SELECT g.id, h.id FROM goals g JOIN habits h ON h.user_id = g.user_id
      WHERE g.user_id = ? AND g.id = ? AND h.id = ?
      ON CONFLICT (goal_id, habit_id) DO UPDATE SET habit_id = excluded.habit_id
    `).run(userId, id, habitId).changes !== 0;
  }

  unlinkGoalHabit(userId: number, id: number, habitId: number): boolean {
    return this.#db.prepare(`
      DELETE FROM goal_habits WHERE goal_id = ? AND habit_id = ?
        AND EXISTS (SELECT 1 FROM goals WHERE id = goal_id AND user_id = ?)
    `).run(id, habitId, userId).changes !== 0;
  }

  groupFor(userId: number): FriendGroup | undefined {
    const row = this.#db.prepare(`
      SELECT g.id, g.title, m.sharing, g.owner_id = m.user_id AS is_owner,
        CASE WHEN g.owner_id = m.user_id THEN g.invite_code END AS invite_code
      FROM friend_groups g JOIN group_members m ON m.group_id = g.id WHERE m.user_id = ?
    `).get(userId);
    return row && {
      id: integer(row, 'id'),
      title: text(row, 'title'),
      inviteCode: row.invite_code === null ? null : text(row, 'invite_code'),
      sharing: integer(row, 'sharing') === 1,
      isOwner: integer(row, 'is_owner') === 1,
    };
  }

  createGroup(userId: number, title: string, invite: string): boolean {
    return this.#transaction(() => {
      if (this.groupFor(userId)) return false;
      const row = this.#db.prepare('INSERT INTO friend_groups (owner_id, title, invite_code) VALUES (?, ?, ?) RETURNING id')
        .get(userId, title, invite);
      if (!row) throw new Error('Group insert did not return an id');
      this.#db.prepare('INSERT INTO group_members (user_id, group_id) VALUES (?, ?)').run(userId, integer(row, 'id'));
      return true;
    });
  }

  joinGroup(userId: number, invite: string): 'joined' | 'already-member' | 'invalid-invite' {
    return this.#transaction(() => {
      if (this.groupFor(userId)) return 'already-member';
      const result = this.#db.prepare(`
        INSERT INTO group_members (user_id, group_id) SELECT ?, id FROM friend_groups WHERE invite_code = ?
      `).run(userId, invite);
      return result.changes === 0 ? 'invalid-invite' : 'joined';
    });
  }

  setSharing(userId: number, sharing: boolean): boolean {
    return this.#db.prepare('UPDATE group_members SET sharing = ? WHERE user_id = ?')
      .run(sharing ? 1 : 0, userId).changes !== 0;
  }

  sharingFriends(userId: number): User[] {
    return this.#db.prepare(`
      SELECT u.id, u.username FROM group_members m JOIN users u ON u.id = m.user_id
      JOIN group_members viewer ON viewer.group_id = m.group_id
      WHERE viewer.user_id = ? AND m.user_id <> viewer.user_id AND m.sharing = 1
      ORDER BY u.username
    `).all(userId).map(user);
  }
}
