import {
  activityLookup, addDays, checkInLookup, dateLabel, emptyCounts, mondayOf, progress, trackHabitWeek, weekdayIndex,
} from './tracking.ts';
import type { ActivityChange, CheckIn, Counts, HabitSchedule } from './tracking.ts';

export const pixelLabels = {
  done: 'Cumplido',
  partial: 'Avance parcial',
  missed: 'No cumplido',
  unlogged: 'Sin registro',
  pending: 'Pendiente',
  inactive: 'Sin hábito previsto',
  future: 'Futuro',
} as const;

interface Pixel {
  day: string;
  state: keyof typeof pixelLabels;
  label: string;
  target: string | null;
}

interface WeekColumn {
  days: Array<Pixel | null>;
  weekly: Pixel;
}

const monthFormatter = new Intl.DateTimeFormat('es', { month: 'short', timeZone: 'UTC' });

function pixel(day: string, period: string, future: boolean, counts?: Counts): Pixel {
  if (!counts) {
    const state = future ? 'future' : 'inactive';
    return { day, state, label: `${period}: ${pixelLabels[state]}`, target: null };
  }
  const score = progress(counts);
  const state = score.due === 0 ? 'pending'
    : score.done === score.due ? 'done'
    : score.done || score.partial ? 'partial'
      : score.missed ? 'missed' : 'unlogged';
  const pending = score.pending ? ` · ${score.pending} pendientes` : '';
  const scored = score.percent === null ? ''
    : ` · ${score.percent} % (${score.done} completos, ${score.partial} a medias, ${score.missed} no cumplidos, ${score.unlogged} sin registro)`;
  const label = `${period}: ${pixelLabels[state]}${scored}${pending}`;
  return { day, state, label, target: day };
}

function earlier(a: string, b: string): string {
  return a < b ? a : b;
}

function later(a: string, b: string): string {
  return a > b ? a : b;
}

export function buildYearMap(
  start: string,
  end: string,
  today: string,
  schedules: readonly HabitSchedule[],
  checkIns: readonly CheckIn[],
  changes: readonly ActivityChange[] = [],
) {
  const through = earlier(end, today);
  const firstWeek = mondayOf(start);
  const lastWeek = mondayOf(through);
  const daily = new Map<string, Counts>();
  const weekly = new Map<string, { counts: Counts; target: string }>();
  const total = emptyCounts();
  const statusFor = checkInLookup(checkIns);
  const activityFor = activityLookup(changes);
  const ordered = schedules.toSorted((a, b) => a.id - b.id || a.weekStart.localeCompare(b.weekStart));

  for (const [index, schedule] of ordered.entries()) {
    const next = ordered[index + 1];
    const from = later(firstWeek, later(mondayOf(schedule.startsOn), schedule.weekStart));
    const until = next?.id === schedule.id ? earlier(lastWeek, addDays(next.weekStart, -7)) : lastWeek;
    for (let monday = from; monday <= until; monday = addDays(monday, 7)) {
      const tracked = trackHabitWeek(schedule, earlier(today, addDays(monday, 6)), today, statusFor, activityFor);
      const visible = tracked.days.filter((entry) => entry.day >= start && entry.day <= end);
      if (schedule.cadence !== 'weekly') {
        for (const entry of visible) {
          const counts = daily.get(entry.day) ?? emptyCounts();
          const state = entry.status ?? 'unlogged';
          counts[state]++;
          daily.set(entry.day, counts);
          if (schedule.weeklyTarget === null) total[state]++;
        }
      }
      const last = visible.at(-1);
      if (tracked.weeklyState && last) {
        const bucket = weekly.get(monday) ?? { counts: emptyCounts(), target: last.day };
        bucket.counts[tracked.weeklyState]++;
        bucket.target = later(bucket.target, last.day);
        weekly.set(monday, bucket);
        total[tracked.weeklyState]++;
      }
    }
  }

  const weeks: WeekColumn[] = [];
  const monthColumns: Array<{ label: string; column: number }> = [];
  let weekStart = firstWeek;
  let days = Array<Pixel | null>(7).fill(null);

  for (let day = start; ; day = addDays(day, 1)) {
    const weekday = weekdayIndex(day);
    if (day.endsWith('-01')) {
      monthColumns.push({ label: monthFormatter.format(new Date(day)), column: weeks.length });
    }
    days[weekday] = pixel(day, dateLabel(day), day > today, daily.get(day));

    if (weekday === 6 || day === end) {
      const firstDay = later(start, weekStart);
      const label = `Semana del ${dateLabel(firstDay)} al ${dateLabel(day)}`;
      const referenceDay = later(firstDay, earlier(today, day));
      const bucket = weekly.get(weekStart);
      weeks.push({ days, weekly: pixel(bucket?.target ?? referenceDay, label, firstDay > today, bucket?.counts) });
      if (day === end) break;
      weekStart = addDays(day, 1);
      days = Array<Pixel | null>(7).fill(null);
    }
  }

  return {
    weeks,
    months: monthColumns.map(({ label, column }, index) => ({
      label,
      span: (monthColumns[index + 1]?.column ?? weeks.length) - column,
    })),
    total: progress(total),
  };
}
