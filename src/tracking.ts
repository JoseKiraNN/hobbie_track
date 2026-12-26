export const cadenceLabels = { daily: 'Diario', weekly: 'Semanal' } as const;
export const statusLabels = {
  done: 'Cumplido',
  partial: 'A medias',
  missed: 'No cumplido',
} as const;
export const activityLabels = { active: 'Activo', paused: 'En pausa', archived: 'Archivado' } as const;
export const weekdays = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'] as const;
export const allWeekdays = (1 << weekdays.length) - 1;

export type Cadence = keyof typeof cadenceLabels;
export type Status = keyof typeof statusLabels;
export type Activity = keyof typeof activityLabels;

export function isCadence(value: string): value is Cadence {
  return Object.hasOwn(cadenceLabels, value);
}

export function isActivity(value: string): value is Activity {
  return Object.hasOwn(activityLabels, value);
}

export function isStatus(value: string): value is Status {
  return Object.hasOwn(statusLabels, value);
}

function utcDate(day: string): Date {
  return new Date(`${day}T00:00:00.000Z`);
}

export function isCalendarDay(day: string): boolean {
  if (!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(day)) return false;
  const date = utcDate(day);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === day;
}

export function calendarDayIn(timeZone: string): (now: Date) => string {
  const format = new Intl.DateTimeFormat('en', {
    timeZone,
    calendar: 'iso8601',
    numberingSystem: 'latn',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return (now) => {
    const parts = Object.fromEntries(format.formatToParts(now).map(({ type, value }) => [type, value]));
    return `${parts.year}-${parts.month}-${parts.day}`;
  };
}

export function addDays(day: string, offset: number): string {
  const date = utcDate(day);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

export function weekdayIndex(day: string): number {
  return (utcDate(day).getUTCDay() + 6) % 7;
}

export function mondayOf(day: string): string {
  return addDays(day, -weekdayIndex(day));
}

export function nextMonday(day: string): string {
  return addDays(mondayOf(day), 7);
}

const dateFormatter = new Intl.DateTimeFormat('es', {
  timeZone: 'UTC',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
});

export function dateLabel(day: string): string {
  return dateFormatter.format(utcDate(day));
}

export function periodStart(cadence: Cadence, day: string): string {
  return cadence === 'weekly' ? mondayOf(day) : day;
}

export interface HabitPlan {
  cadence: Cadence;
  dayMask: number;
  weeklyTarget: number | null;
}

export interface Habit extends HabitPlan {
  id: number;
  title: string;
  startsOn: string;
}

export interface HabitSchedule extends Habit {
  weekStart: string;
}

export interface ActivityChange {
  habitId: number;
  startsOn: string;
  state: Activity;
}

export interface CheckIn {
  habitId: number;
  periodStart: string;
  status: Status;
}

export interface Counts {
  done: number;
  partial: number;
  missed: number;
  unlogged: number;
  pending: number;
}

type TrackedState = keyof Counts;

export function emptyCounts(): Counts {
  return { done: 0, partial: 0, missed: 0, unlogged: 0, pending: 0 };
}

export function progress(counts: Counts) {
  const { done, partial, missed, unlogged } = counts;
  const due = done + partial + missed + unlogged;
  return { ...counts, due, percent: due ? Math.round((done + partial / 2) * 100 / due) : null };
}

export function checkInLookup(checkIns: readonly CheckIn[]) {
  const statuses = new Map(checkIns.map((entry) => [`${entry.habitId}:${entry.periodStart}`, entry.status]));
  return (habitId: number, day: string) => statuses.get(`${habitId}:${day}`);
}

export function activityLookup(changes: readonly ActivityChange[]) {
  const byHabit = new Map<number, ActivityChange[]>();
  for (const change of changes.toSorted((a, b) => b.startsOn.localeCompare(a.startsOn))) {
    const entries = byHabit.get(change.habitId);
    if (entries) entries.push(change);
    else byHabit.set(change.habitId, [change]);
  }
  return (habitId: number, day: string): Activity =>
    byHabit.get(habitId)?.find((entry) => entry.startsOn <= day)?.state ?? 'active';
}

export function isScheduledOn(habit: Habit, day: string): boolean {
  return day >= habit.startsOn && (habit.cadence === 'weekly' || (habit.dayMask & (1 << weekdayIndex(day))) !== 0);
}

export function habitLabel(habit: HabitPlan): string {
  if (habit.weeklyTarget !== null) return habit.weeklyTarget === 1 ? '1 vez por semana' : `${habit.weeklyTarget} veces por semana`;
  return habit.dayMask === allWeekdays ? cadenceLabels[habit.cadence] : 'Días concretos';
}

export function trackHabitWeek(
  habit: Habit, through: string, today: string,
  statusFor: ReturnType<typeof checkInLookup>, activityFor: ReturnType<typeof activityLookup>,
) {
  const monday = mondayOf(through);
  const sunday = addDays(monday, 6);
  const weeklyStatus = habit.cadence === 'weekly' ? statusFor(habit.id, monday) : undefined;
  const days: Array<{ day: string; status: Status | undefined }> = [];
  for (let day = monday < habit.startsOn ? habit.startsOn : monday; day <= through; day = addDays(day, 1)) {
    if (!isScheduledOn(habit, day)) continue;
    const status = habit.cadence === 'weekly' ? weeklyStatus : statusFor(habit.id, day);
    if (status || activityFor(habit.id, day) === 'active') days.push({ day, status });
  }

  const closed = through === sunday && today > sunday;
  let weeklyState: TrackedState | null = null;
  let completedDays = 0;
  if (habit.cadence === 'weekly' && days.length) {
    weeklyState = weeklyStatus ?? (closed ? 'unlogged' : 'pending');
  } else if (habit.weeklyTarget !== null && days.length) {
    completedDays = days.filter((entry) => entry.status === 'done').length;
    if (completedDays >= habit.weeklyTarget) weeklyState = 'done';
    else if (!closed) weeklyState = 'pending';
    else if (days.length >= habit.weeklyTarget) weeklyState = days.some((entry) => entry.status) ? 'missed' : 'unlogged';
  }
  return { days, weeklyState, completedDays };
}

export function summarizeWeek(
  habits: readonly Habit[], checkIns: readonly CheckIn[], through: string, selectedDay: string,
  today = through, changes: readonly ActivityChange[] = [],
) {
  const statusFor = checkInLookup(checkIns);
  const activityFor = activityLookup(changes);
  const total = emptyCounts();
  const rows = habits.filter((habit) => habit.startsOn <= through).map((habit) => {
    const tracked = trackHabitWeek(habit, through, today, statusFor, activityFor);
    const counts = emptyCounts();
    if (tracked.weeklyState) {
      counts[tracked.weeklyState]++;
      total[tracked.weeklyState]++;
    } else if (habit.cadence === 'daily' && habit.weeklyTarget === null) {
      for (const entry of tracked.days) {
        const state = entry.status ?? 'unlogged';
        counts[state]++;
        total[state]++;
      }
    }
    const activity = activityFor(habit.id, selectedDay);
    const scheduledOnDay = isScheduledOn(habit, selectedDay) && activity === 'active';
    const selected = tracked.days.find((entry) => entry.day === selectedDay);
    return {
      ...habit,
      activity,
      activeOnDay: selected !== undefined,
      scheduledOnDay,
      hasTrackedDays: tracked.days.length > 0,
      status: selected?.status,
      pendingOnDay: scheduledOnDay && selected?.status === undefined && tracked.weeklyState !== 'done',
      weeklyState: tracked.weeklyState,
      completedDays: tracked.completedDays,
      progress: progress(counts),
    };
  });
  return { rows, total: progress(total) };
}
