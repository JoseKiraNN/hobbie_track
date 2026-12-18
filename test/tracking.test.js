import assert from 'node:assert/strict';
import test from 'node:test';
import { calendarDayIn, isCalendarDay, mondayOf, summarizeWeek } from '../dist/tracking.js';
import { buildYearMap } from '../dist/year-map.js';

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
    { id: 1, title: 'Leer', startsOn: '2027-01-06', cadence: 'daily' },
    { id: 2, title: 'Nadar', startsOn: '2027-01-08', cadence: 'weekly' },
  ];
  const checkIns = [
    { habitId: 1, periodStart: '2027-01-06', status: 'done' },
    { habitId: 1, periodStart: '2027-01-07', status: 'missed' },
    { habitId: 2, periodStart: '2027-01-04', status: 'partial' },
  ];
  const week = summarizeWeek(habits, checkIns, '2027-01-08', '2027-01-07');
  assert.deepEqual(week.total, { done: 1, partial: 1, missed: 1, unlogged: 1, due: 4, percent: 38 });
  assert.equal(week.rows[0].status, 'missed');
  assert.equal(week.rows[1].activeOnDay, false);
  assert.equal(summarizeWeek(habits, [], '2027-01-05', '2027-01-05').total.percent, null);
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
    { id: 1, title: 'Leer', startsOn: '2027-01-02', cadence: 'daily', weekStart: '2026-12-28' },
    { id: 2, title: 'Nadar', startsOn: '2026-12-31', cadence: 'daily', weekStart: '2027-01-04' },
    { id: 2, title: 'Nadar', startsOn: '2026-12-31', cadence: 'weekly', weekStart: '2026-12-28' },
  ];
  const checkIns = [
    { habitId: 2, periodStart: '2026-12-28', status: 'partial' },
    { habitId: 1, periodStart: '2027-01-02', status: 'done' },
    { habitId: 1, periodStart: '2027-01-03', status: 'missed' },
    { habitId: 2, periodStart: '2027-01-04', status: 'done' },
  ];
  const map = buildYearMap('2027-01-01', '2027-12-31', '2027-01-05', schedules, checkIns);
  const [first, second] = map.weeks;
  assert.deepEqual(map.total, { done: 2, partial: 1, missed: 1, unlogged: 3, due: 7, percent: 36 });
  assert.equal(first.weekly.state, 'partial');
  assert.equal(first.weekly.target, '2027-01-03');
  assert.equal(second.weekly.state, 'inactive');
  assert.deepEqual(first.days.map((pixel) => pixel?.state ?? null), [null, null, null, null, 'inactive', 'done', 'missed']);
  assert.equal(second.days[0].state, 'partial');
  assert.equal(second.days[1].state, 'unlogged');
  assert.equal(second.days[2].state, 'future');
});
