export const cadenceLabels = { daily: 'Diario', weekly: 'Semanal' } as const;
export const statusLabels = {
  done: 'Cumplido',
  partial: 'A medias',
  missed: 'No cumplido',
} as const;

export type Cadence = keyof typeof cadenceLabels;
export type Status = keyof typeof statusLabels;

export function isCadence(value: string): value is Cadence {
  return Object.hasOwn(cadenceLabels, value);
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

export interface Habit {
  id: number;
  title: string;
  startsOn: string;
  cadence: Cadence;
}

export interface HabitSchedule extends Habit {
  weekStart: string;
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
}

export function emptyCounts(): Counts {
  return { done: 0, partial: 0, missed: 0, unlogged: 0 };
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

export function* periodStarts(cadence: Cadence, from: string, through: string) {
  if (from > through) return;
  const last = periodStart(cadence, through);
  const step = cadence === 'weekly' ? 7 : 1;
  for (let day = periodStart(cadence, from); ; day = addDays(day, step)) {
    yield day;
    if (day === last) return;
  }
}

export function summarizeWeek(habits: readonly Habit[], checkIns: readonly CheckIn[], through: string, selectedDay: string) {
  const monday = mondayOf(through);
  const statusFor = checkInLookup(checkIns);
  const total = emptyCounts();
  const rows = habits.filter((habit) => habit.startsOn <= through).map((habit) => {
    const counts = emptyCounts();
    const firstDay = habit.startsOn > monday ? habit.startsOn : monday;
    for (const day of periodStarts(habit.cadence, firstDay, through)) {
      const status = statusFor(habit.id, day) ?? 'unlogged';
      counts[status]++;
      total[status]++;
    }
    const activeOnDay = selectedDay >= habit.startsOn;
    const status = activeOnDay ? statusFor(habit.id, periodStart(habit.cadence, selectedDay)) : undefined;
    return { ...habit, activeOnDay, status, progress: progress(counts) };
  });
  return { rows, total: progress(total) };
}
