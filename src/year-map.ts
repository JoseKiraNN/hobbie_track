import {
  addDays, checkInLookup, dateLabel, emptyCounts, mondayOf, periodStarts, progress, weekdayIndex,
} from './tracking.ts';
import type { CheckIn, Counts, HabitSchedule } from './tracking.ts';

export const pixelLabels = {
  done: 'Cumplido',
  partial: 'Avance parcial',
  missed: 'No cumplido',
  unlogged: 'Sin registro',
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
  const state = score.done === score.due ? 'done'
    : score.done || score.partial ? 'partial'
      : score.missed ? 'missed' : 'unlogged';
  const label = `${period}: ${pixelLabels[state]} · ${score.percent} % `
    + `(${score.done} completos, ${score.partial} a medias, ${score.missed} no cumplidos, ${score.unlogged} sin registro)`;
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
) {
  const through = earlier(end, today);
  const daily = new Map<string, Counts>();
  const weekly = new Map<string, Counts>();
  const total = emptyCounts();
  const statusFor = checkInLookup(checkIns);
  const ordered = schedules.toSorted((a, b) => a.id - b.id || a.weekStart.localeCompare(b.weekStart));

  for (const [index, schedule] of ordered.entries()) {
    const next = ordered[index + 1];
    const from = later(start, later(schedule.startsOn, schedule.weekStart));
    const until = next?.id === schedule.id ? earlier(through, addDays(next.weekStart, -1)) : through;
    const buckets = schedule.cadence === 'weekly' ? weekly : daily;
    for (const day of periodStarts(schedule.cadence, from, until)) {
      let counts = buckets.get(day);
      if (!counts) {
        counts = emptyCounts();
        buckets.set(day, counts);
      }
      const status = statusFor(schedule.id, day) ?? 'unlogged';
      counts[status]++;
      total[status]++;
    }
  }

  const weeks: WeekColumn[] = [];
  const monthColumns: Array<{ label: string; column: number }> = [];
  let weekStart = mondayOf(start);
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
      weeks.push({ days, weekly: pixel(referenceDay, label, firstDay > today, weekly.get(weekStart)) });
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
