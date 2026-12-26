import assert from 'node:assert/strict';
import test from 'node:test';
import { allWeekdays, calendarDayIn, isCalendarDay, mondayOf, summarizeWeek } from '../dist/tracking.js';
import { buildYearMap } from '../dist/year-map.js';

const dailyPlan = { cadence: 'daily', dayMask: allWeekdays, weeklyTarget: null };
const weeklyPlan = { ...dailyPlan, cadence: 'weekly' };

test('uses the configured local day and keeps weeks intact at the year boundary', () => {
  const today = calendarDayIn('America/Bogota');
  const day = today(new Date('2027-01-01T02:00:00Z'));
  assert.equal(day, '2026-12-31');
  assert.equal(mondayOf(day), '2026-12-28');
  assert.equal(mondayOf('2027-01-03'), '2026-12-28');
  assert.equal(mondayOf('2027-01-04'), '2027-01-04');
  assert.equal(isCalendarDay('2027-02-29'), false);
});

test('counts only due periods and distinguishes missed, partial and unlogged entries', () => {
  const habits = [
    { id: 1, title: 'Leer', startsOn: '2027-01-06', ...dailyPlan },
    { id: 2, title: 'Nadar', startsOn: '2027-01-08', ...weeklyPlan },
  ];
  const checkIns = [
    { habitId: 1, periodStart: '2027-01-06', status: 'done' },
    { habitId: 1, periodStart: '2027-01-07', status: 'missed' },
    { habitId: 2, periodStart: '2027-01-04', status: 'partial' },
  ];
  const week = summarizeWeek(habits, checkIns, '2027-01-08', '2027-01-07');
  assert.deepEqual(week.total, { done: 1, partial: 1, missed: 1, unlogged: 1, pending: 0, due: 4, percent: 38 });
  assert.equal(week.rows[0].status, 'missed');
  assert.equal(week.rows[1].activeOnDay, false);
  assert.equal(summarizeWeek(habits, [], '2027-01-05', '2027-01-05').total.percent, null);
});

test('only scores unfinished weekly targets after Sunday and skips weeks with too few active days', () => {
  const habits = [
    { id: 1, title: 'Correr', startsOn: '2027-01-04', ...dailyPlan, weeklyTarget: 3 },
    { id: 2, title: 'Nadar', startsOn: '2027-01-04', ...dailyPlan, weeklyTarget: 3 },
    { id: 3, title: 'Planificar', startsOn: '2027-01-04', ...weeklyPlan },
  ];
  const checkIns = [{ habitId: 1, periodStart: '2027-01-04', status: 'done' }];
  const changes = [{ habitId: 2, startsOn: '2027-01-06', state: 'paused' }];
  const sunday = summarizeWeek(habits, checkIns, '2027-01-10', '2027-01-10', '2027-01-10', changes);
  assert.equal(sunday.total.pending, 3);
  assert.equal(sunday.total.percent, null);
  const closed = summarizeWeek(habits, checkIns, '2027-01-10', '2027-01-10', '2027-01-11', changes);
  assert.deepEqual(closed.rows.map((row) => row.weeklyState), ['missed', null, 'unlogged']);
  assert.deepEqual(closed.total, { done: 0, partial: 0, missed: 1, unlogged: 1, pending: 0, due: 2, percent: 0 });
});

test('keeps the same weekly target result in both months for a week crossing a boundary', () => {
  const schedule = { id: 1, title: 'Correr', startsOn: '2027-03-29', weekStart: '2027-03-29', ...dailyPlan, weeklyTarget: 3 };
  const days = ['2027-03-30', '2027-04-01', '2027-04-02'];
  const entries = days.map((periodStart) => ({ habitId: schedule.id, periodStart, status: 'done' }));
  const march = buildYearMap('2027-03-01', '2027-03-31', '2027-04-02', [schedule], entries);
  const april = buildYearMap('2027-04-01', '2027-04-30', '2027-04-02', [schedule], entries);
  assert.equal(march.weeks.at(-1).weekly.state, 'done');
  assert.equal(april.weeks[0].weekly.state, 'done');
  assert.equal(march.weeks.at(-1).weekly.target, '2027-03-31');
  assert.equal(april.total.done, 1);
});

test('maps every day of a leap year into the correct weekday and month columns', () => {
  const map = buildYearMap('2012-01-01', '2012-12-31', '2012-02-29', [], []);
  const days = map.weeks.flatMap((week) => week.days).filter(Boolean);
  assert.equal(days.length, 366);
  assert.equal(map.weeks.length, 54);
  assert.equal(map.weeks[0].days[6].day, '2012-01-01');
  assert.equal(map.weeks.at(-1).days[0].day, '2012-12-31');
  assert.equal(map.months.reduce((sum, month) => sum + month.span, 0), 54);
  assert.equal(days.find((pixel) => pixel.day === '2012-02-29').state, 'inactive');
  assert.equal(days.find((pixel) => pixel.day === '2012-03-01').state, 'future');
});

test('keeps weekly periods separate and uses the historical cadence in the annual score', () => {
  const schedules = [
    { id: 1, title: 'Leer', startsOn: '2027-01-02', ...dailyPlan, weekStart: '2026-12-28' },
    { id: 2, title: 'Nadar', startsOn: '2026-12-31', ...dailyPlan, weekStart: '2027-01-04' },
    { id: 2, title: 'Nadar', startsOn: '2026-12-31', ...weeklyPlan, weekStart: '2026-12-28' },
  ];
  const checkIns = [
    { habitId: 2, periodStart: '2026-12-28', status: 'partial' },
    { habitId: 1, periodStart: '2027-01-02', status: 'done' },
    { habitId: 1, periodStart: '2027-01-03', status: 'missed' },
    { habitId: 2, periodStart: '2027-01-04', status: 'done' },
  ];
  const map = buildYearMap('2027-01-01', '2027-12-31', '2027-01-05', schedules, checkIns);
  const [first, second] = map.weeks;
  assert.deepEqual(map.total, { done: 2, partial: 1, missed: 1, unlogged: 3, pending: 0, due: 7, percent: 36 });
  assert.equal(first.weekly.state, 'partial');
  assert.equal(first.weekly.target, '2027-01-03');
  assert.equal(second.weekly.state, 'inactive');
  assert.deepEqual(first.days.map((pixel) => pixel?.state ?? null), [null, null, null, null, 'inactive', 'done', 'missed']);
  assert.equal(second.days[0].state, 'partial');
  assert.equal(second.days[1].state, 'unlogged');
  assert.equal(second.days[2].state, 'future');
});
