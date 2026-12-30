import { resolve } from 'node:path';
import cookieParser from 'cookie-parser';
import express from 'express';
import type { ErrorRequestHandler } from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import { bookClubPath, clubGoalPreset, createBookClubRouter } from './book-club-routes.ts';
import { field, formValue, idParam, problem, wholeNumber, withUser, yearPattern } from './http.ts';
import type { AppRequest, AppResponse } from './http.ts';
import { hashPassword, randomToken, tokenHash, verifyPassword } from './security.ts';
import { clubGoalUnit, isGoalKind, maxGoalAmount } from './store.ts';
import type { Goal, GoalKind, GoalPlan, GoalStep, Store, User } from './store.ts';
import {
  activityLabels, activityLookup, addDays, allWeekdays, cadenceLabels, calendarDayIn, dateLabel, habitLabel, isActivity,
  isCadence, isCalendarDay, isScheduledOn, isStatus, mondayOf, nextMonday, statusLabels, summarizeWeek, weekdays,
} from './tracking.ts';
import type { Cadence, HabitPlan } from './tracking.ts';
import { buildYearMap, pixelLabels } from './year-map.ts';

type AuthPage = 'entrar' | 'registro';
type HabitForm = { id: number | null; title: string; cadence: string; days: number[]; weeklyTarget: string };
type GoalForm = {
  id: number | null; kind: GoalKind; title: string; year: string; unit: string; target: string; milestones: string;
  newSteps: string; steps: Array<Pick<GoalStep, 'id' | 'title'>>;
  clubReading?: boolean;
};

interface AppOptions {
  origin: URL;
  timeZone: string;
  adminUsername?: string | undefined;
  behindSharedProxy?: boolean;
  now?: () => Date;
}

export const appName = 'Día a Bit';

const sessionAge = 7 * 24 * 60 * 60 * 1000;
const usernamePattern = /^[a-z0-9][a-z0-9_]{2,23}$/;
const passwordLength = { min: 6, max: 128 };
const sessionPattern = /^[A-Za-z0-9_-]{43}$/;
const invitePattern = /^[A-Za-z0-9_-]{24}$/;
const goalKinds = { numeric: 'Cuantificable', simple: 'Una casilla', checklist: 'Lista de pasos' } satisfies Record<GoalKind, string>;
const maxGoalSteps = 12;
const maxGoalStepLength = 80;
const habitModes = { ...cadenceLabels, weekdays: 'Días concretos', 'weekly-target': 'Varias veces por semana' } as const;
const habitTemplates: ReadonlyArray<{ key: string; title: string; cadence: Cadence }> = [
  { key: 'leer', title: 'Leer 10 páginas', cadence: 'daily' },
  { key: 'caminar', title: 'Caminar 20 minutos', cadence: 'daily' },
  { key: 'planificar', title: 'Planificar mi semana', cadence: 'weekly' },
];
const monthLabels = new Intl.DateTimeFormat('es', { month: 'long', timeZone: 'UTC' });
const monthOptions = Array.from({ length: 12 }, (_, index) => ({
  value: String(index + 1).padStart(2, '0'),
  label: monthLabels.format(Date.UTC(2000, index, 1)),
}));

function hasValidPasswordLength(password: string): boolean {
  return password.length >= passwordLength.min && password.length <= passwordLength.max;
}

function avatarFor(userId: number) {
  const halfWidth = 6;
  const cells = halfWidth * 9;
  // An odd multiplier spreads sequential IDs across the grid without mapping two IDs to the same pattern.
  const pattern = BigInt.asUintN(cells, BigInt(userId) * 0x9e3779b97f4a7c15n);
  let pixels = '';
  for (let i = 0; i < cells; i++) {
    if ((pattern & (1n << BigInt(i))) === 0n) continue;
    const x = i % halfWidth + 1;
    const y = Math.floor(i / halfWidth) + 2;
    pixels += `M${x} ${y}h1v1h-1z`;
    if (x < halfWidth) pixels += `M${2 * halfWidth - x} ${y}h1v1h-1z`;
  }
  return { pixels, hue: Number(pattern % 360n) };
}

function authPage(res: AppResponse, page: AuthPage, username = '', error: string | null = null, status = 200): void {
  res.status(status).render('auth', {
    title: page === 'registro' ? 'Crear cuenta' : 'Iniciar sesión',
    page,
    username,
    passwordLength,
    error,
  });
}

function goalFormPage(res: AppResponse, form: GoalForm, error: string | null = null): void {
  res.status(error ? 400 : 200).render('goal-form', {
    title: form.id === null ? 'Nueva meta anual' : 'Editar meta anual',
    goalsSection: true, form, goalKinds, maxGoalAmount, maxGoalSteps, maxGoalStepLength,
    error,
  });
}

export function createApp(store: Store, options: AppOptions) {
  const app = express();
  const now = options.now ?? (() => new Date());
  const appDay = calendarDayIn(options.timeZone);
  const today = () => appDay(now());
  const secure = options.origin.protocol === 'https:';
  // Keep the legacy cookie name so existing sessions still work.
  const cookieName = secure ? '__Host-ritmo' : 'ritmo';
  const cookieOptions = { httpOnly: true, secure, sameSite: 'lax', path: '/' } as const;

  function sessionHash(req: AppRequest): string | null {
    const token: unknown = req.cookies[cookieName];
    return typeof token === 'string' && sessionPattern.test(token) ? tokenHash(token) : null;
  }

  function startSession(res: AppResponse, user: User): void {
    const token = randomToken();
    const created = now().getTime();
    store.createSession(user.id, tokenHash(token), created, created + sessionAge);
    res.cookie(cookieName, token, { ...cookieOptions, maxAge: sessionAge });
    res.redirect(303, '/');
  }

  function weekFor(userId: number, through: string, currentDay: string, selectedDay = through, habitId: number | null = null) {
    const habits = store.habitsThrough(userId, through);
    return summarizeWeek(
      habitId === null ? habits : habits.filter((habit) => habit.id === habitId),
      store.checkInsThrough(userId, through), through, selectedDay, currentDay,
      store.activitiesBetween(userId, mondayOf(through), through),
    );
  }

  function habitPage(res: AppResponse, userId: number, form: HabitForm, day: string, error: string | null = null): void {
    res.status(error ? 400 : 200).render('habit-form', {
      title: form.id === null ? 'Nuevo hábito' : 'Editar hábito',
      form, habitModes, weekdays,
      effectiveOn: dateLabel(nextMonday(day)),
      activity: form.id === null ? null : activityLookup(store.activitiesBetween(userId, day, day))(form.id, day),
      linkedGoals: form.id === null ? [] : store.goalsLinkedTo(userId, form.id),
      error,
    });
  }

  function saveHabit(res: AppResponse, userId: number, body: unknown, day: string, id: number | null): void {
    const title = field(body, 'title').trim();
    const cadence = field(body, 'cadence');
    const rawDays = formValue(body, 'weekdays');
    const values = Array.isArray(rawDays) ? rawDays : rawDays === undefined ? [] : [rawDays];
    const days = weekdays.map((_, index) => index).filter((index) => values.includes(String(index)));
    const weeklyTarget = field(body, 'weeklyTarget');
    const form = { id, title, cadence, days, weeklyTarget };
    if (!title || title.length > 80 || !Object.hasOwn(habitModes, cadence)) {
      habitPage(res, userId, form, day, 'Escribe un nombre de hasta 80 caracteres y elige una frecuencia.');
      return;
    }
    const plan: HabitPlan = { cadence: isCadence(cadence) ? cadence : 'daily', dayMask: allWeekdays, weeklyTarget: null };
    if (cadence === 'weekdays') {
      if (days.length === 0 || days.length !== values.length) {
        habitPage(res, userId, form, day, 'Elige al menos un día de la semana.');
        return;
      }
      plan.dayMask = days.reduce((mask, index) => mask | (1 << index), 0);
    } else if (cadence === 'weekly-target') {
      const target = wholeNumber(weeklyTarget);
      if (target === null || target < 1 || target > weekdays.length) {
        habitPage(res, userId, form, day, 'Elige entre 1 y 7 días de cumplimiento por semana.');
        return;
      }
      plan.weeklyTarget = target;
    }
    if (id === null) {
      const habitId = store.createHabit(userId, title, plan, day);
      const scheduled = isScheduledOn({ ...plan, id: habitId, title, startsOn: day }, day);
      res.redirect(303, scheduled ? `/#habito-${habitId}` : `/habitos#gestion-habito-${habitId}`);
      return;
    }
    if (!store.updateHabit(userId, id, title, plan, day)) {
      problem(res, 404, 'No encontramos ese hábito.');
      return;
    }
    res.redirect(303, `/habitos/${id}/editar`);
  }

  function showGoal(res: AppResponse, userId: number, goal: Goal, error: string | null = null): void {
    const habits = store.habitsThrough(userId, today());
    const linked = store.goalHabitIds(userId, goal.id);
    res.status(error ? 400 : 200).render('goal', {
      title: goal.title, goalsSection: true, goal, maxGoalAmount, error,
      milestones: goal.kind === 'numeric' ? store.goalMilestones(userId, goal.id) : [],
      steps: goal.kind === 'checklist' ? store.goalSteps(userId, goal.id) : [],
      related: habits.filter((habit) => linked.has(habit.id)),
      available: habits.filter((habit) => !linked.has(habit.id)),
    });
  }

  function saveGoal(res: AppResponse, userId: number, body: unknown, goal: Goal | null): void {
    const id = goal?.id ?? null;
    const requestedKind = formValue(body, 'kind');
    const kind = goal?.kind ?? (requestedKind === undefined ? 'numeric' : requestedKind);
    if (!isGoalKind(kind) || (requestedKind !== undefined && requestedKind !== kind)) {
      problem(res, 400, 'Elige un tipo de meta válido. El tipo no se puede cambiar al editar.', id === null ? '/metas/nueva' : `/metas/${id}/editar`);
      return;
    }
    const requestedClubReading = formValue(body, 'clubReading');
    const clubReading = goal ? goal.kind === 'numeric' && goal.clubReading === true : requestedClubReading === 'yes';
    if ((requestedClubReading !== undefined && (requestedClubReading !== 'yes' || !clubReading)) || (clubReading && kind !== 'numeric')) {
      problem(res, 400, 'No se puede cambiar el origen del avance de esta meta.', id === null ? '/metas/nueva' : `/metas/${id}/editar`);
      return;
    }
    if (id === null && clubReading && !store.groupFor(userId)) {
      problem(res, 404, 'Primero necesitas unirte a un grupo.', '/grupo');
      return;
    }
    const previousSteps = id !== null && kind === 'checklist' ? store.goalSteps(userId, id) : [];
    const form: GoalForm = {
      id, kind, clubReading, title: field(body, 'title').trim(), year: field(body, 'year'),
      unit: clubReading ? clubGoalUnit : field(body, 'unit').trim(),
      target: field(body, 'target'), milestones: field(body, 'milestones').trim(),
      newSteps: field(body, 'newSteps'),
      steps: previousSteps.map((step) => ({ id: step.id, title: field(body, `step-${step.id}`).trim() })),
    };
    if (clubReading && formValue(body, 'unit') !== clubGoalUnit) {
      goalFormPage(res, form, 'Una meta automática de lectura solo puede contar libros.');
      return;
    }
    if (kind === 'checklist' && id !== null && (
      field(body, 'stepIds') !== previousSteps.map((step) => step.id).join(',')
      || previousSteps.some((step) => typeof formValue(body, `step-${step.id}`) !== 'string')
    )) {
      goalFormPage(res, { ...form, steps: previousSteps }, 'No se guardaron los cambios en los pasos. Revisa la lista e inténtalo de nuevo.');
      return;
    }
    if (!form.title || form.title.length > 80 || !yearPattern.test(form.year)) {
      goalFormPage(res, form, 'Escribe un nombre de hasta 80 caracteres y un año de cuatro cifras.');
      return;
    }
    const details = { title: form.title, year: Number(form.year) };
    let plan: GoalPlan;
    if (kind === 'numeric') {
      const target = wholeNumber(form.target);
      if (!form.unit || form.unit.length > 24 || target === null || target < 1) {
        goalFormPage(res, form, 'Escribe una unidad de hasta 24 caracteres y un objetivo entero mayor que cero.');
        return;
      }
      const thresholds = form.milestones ? form.milestones.split(',').map((part) => wholeNumber(part.trim())) : [];
      if (!thresholds.every((value) => value !== null) || thresholds.some((value) => value < 1 || value >= target)
        || thresholds.length > 12 || new Set(thresholds).size !== thresholds.length) {
        goalFormPage(res, form, 'Escribe hasta 12 hitos distintos, separados por comas. Cada hito debe ser un entero menor que el objetivo y mayor que cero.');
        return;
      }
      plan = { ...details, kind, unit: form.unit, target, milestones: thresholds, clubReading };
    } else if (kind === 'simple') {
      plan = { ...details, kind };
    } else {
      const rawNewSteps = formValue(body, 'newSteps');
      const newSteps = form.newSteps.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
      const steps = [...form.steps, ...newSteps.map((title) => ({ id: null, title }))];
      const count = steps.filter((step) => step.title).length;
      if ((rawNewSteps !== undefined && typeof rawNewSteps !== 'string') || count < 1 || count > maxGoalSteps
        || steps.some((step) => step.title.length > maxGoalStepLength)) {
        goalFormPage(res, form, `Escribe entre 1 y ${maxGoalSteps} pasos, con un máximo de ${maxGoalStepLength} caracteres por paso.`);
        return;
      }
      plan = { ...details, kind, steps };
    }
    const goalId = store.saveGoal(userId, id, plan);
    if (goalId === null) {
      problem(res, 404, 'No encontramos esa meta.', '/metas');
      return;
    }
    res.redirect(303, `/metas/${goalId}`);
  }

  function withGoal(handler: (req: AppRequest, res: AppResponse, user: User, goal: Goal) => void) {
    return withUser((req, res, user) => {
      const id = idParam(req.params.id);
      const goal = id === null ? undefined : store.goalFor(user.id, id);
      if (!goal) {
        problem(res, 404, 'No encontramos esa meta.', '/metas');
        return;
      }
      handler(req, res, user, goal);
    });
  }

  app.disable('x-powered-by');
  app.set('view engine', 'ejs');
  app.set('views', resolve(import.meta.dirname, '..', 'views'));
  app.locals.appName = appName;
  app.locals.user = null;
  app.locals.adminUsername = options.adminUsername ?? null;
  app.locals.cadenceLabels = cadenceLabels;
  app.locals.statusLabels = statusLabels;
  app.locals.activityLabels = activityLabels;
  app.locals.habitLabel = habitLabel;
  app.locals.goalsSection = false;
  app.locals.bookClubSection = false;

  app.use(helmet({
    contentSecurityPolicy: { directives: { upgradeInsecureRequests: secure ? [] : null } },
    referrerPolicy: { policy: 'same-origin' },
    strictTransportSecurity: secure ? {} : false,
  }));
  app.use('/assets', express.static(resolve(import.meta.dirname, '..', 'public')));
  app.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.get('origin') !== options.origin.origin) {
      problem(res, 403, 'El formulario solo se puede enviar desde esta aplicación.');
      return;
    }
    next();
  });
  app.use('/metas', express.urlencoded({ extended: false, limit: '16kb', parameterLimit: maxGoalSteps + 4 }));
  app.use(`${bookClubPath}/libros/:id/comentarios`, express.urlencoded({ extended: false, limit: '24kb', parameterLimit: 3 }));
  app.use(express.urlencoded({ extended: false, limit: '8kb', parameterLimit: 12 }));
  app.use(cookieParser());
  app.use((req: AppRequest, res: AppResponse, next) => {
    const hash = sessionHash(req);
    res.locals.user = hash ? store.sessionUser(hash, now().getTime()) ?? null : null;
    next();
  });

  const authLimit = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 20,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    // On shared hosting, other accounts can reach the listener and supply forwarding headers.
    validate: { xForwardedForHeader: !options.behindSharedProxy },
    handler: (_req, res) => problem(res, 429, 'Demasiados intentos. Vuelve a intentarlo más tarde.', '/entrar'),
  });

  app.get('/entrar', (_req, res: AppResponse) => {
    if (res.locals.user) res.redirect(303, '/');
    else authPage(res, 'entrar');
  });

  app.get('/registro', (_req, res: AppResponse) => {
    if (res.locals.user) res.redirect(303, '/');
    else authPage(res, 'registro');
  });

  app.post('/registro', authLimit, async (req: AppRequest, res: AppResponse) => {
    if (res.locals.user) {
      res.redirect(303, '/');
      return;
    }
    const username = field(req.body, 'username').trim().toLowerCase();
    const password = field(req.body, 'password');
    if (!usernamePattern.test(username) || !hasValidPasswordLength(password)) {
      authPage(
        res, 'registro', username,
        `Revisa el nombre de usuario y usa una contraseña de ${passwordLength.min} a ${passwordLength.max} caracteres.`,
        400,
      );
      return;
    }
    const user = store.createUser(username, await hashPassword(password));
    if (!user) {
      authPage(res, 'registro', username, 'Ese nombre de usuario ya está en uso.', 409);
      return;
    }
    startSession(res, user);
  });

  app.post('/entrar', authLimit, async (req: AppRequest, res: AppResponse) => {
    if (res.locals.user) {
      res.redirect(303, '/');
      return;
    }
    const username = field(req.body, 'username').trim().toLowerCase();
    const password = field(req.body, 'password');
    if (usernamePattern.test(username) && hasValidPasswordLength(password)) {
      const account = store.findAccount(username);
      if (await verifyPassword(password, account?.passwordDigest) && account) {
        startSession(res, account);
        return;
      }
    }
    authPage(res, 'entrar', username, 'Usuario o contraseña incorrectos.', 401);
  });

  app.post('/salir', withUser((req, res) => {
    const hash = sessionHash(req);
    if (hash) store.deleteSession(hash);
    res.clearCookie(cookieName, cookieOptions);
    res.redirect(303, '/entrar');
  }));

  app.get('/', withUser((req, res, user) => {
    const currentDay = today();
    const day = req.query.fecha === undefined ? currentDay : req.query.fecha;
    if (typeof day !== 'string' || !isCalendarDay(day) || day > currentDay) {
      problem(res, 400, 'Elige una fecha válida que no sea futura.');
      return;
    }
    const weekStart = mondayOf(day);
    const weekEnd = addDays(weekStart, 6);
    const through = weekEnd < currentDay ? weekEnd : currentDay;
    const { rows, total } = weekFor(user.id, through, currentDay, day);
    const isToday = day === currentDay;
    const visible = rows.filter((habit) => isToday ? habit.scheduledOnDay : habit.hasTrackedDays);
    res.render('dashboard', {
      title: 'Mi panel',
      avatar: avatarFor(user.id),
      day,
      currentDay,
      isToday,
      selectedDate: dateLabel(day),
      weekStart: dateLabel(weekStart),
      weekEnd: dateLabel(weekEnd),
      rows: isToday ? visible.toSorted((a, b) => Number(b.pendingOnDay) - Number(a.pendingOnDay)) : visible,
      pending: visible.filter((habit) => habit.pendingOnDay).length,
      hasHabits: rows.length > 0,
      total,
      undoableHabits: store.undoableHabitsOn(user.id, day),
      habitTemplates,
    });
  }));

  app.get('/mapa', withUser((req, res, user) => {
    const currentDay = today();
    const year = req.query.anio ?? currentDay.slice(0, 4);
    if (typeof year !== 'string' || !yearPattern.test(year)) {
      problem(res, 400, 'Elige un año de cuatro cifras.', '/mapa');
      return;
    }
    const requestedMonth = req.query.mes ?? '';
    if (typeof requestedMonth !== 'string' || (requestedMonth !== '' && !/^(?:0?[1-9]|1[0-2])$/.test(requestedMonth))) {
      problem(res, 400, 'Elige un mes válido o el año completo.', '/mapa');
      return;
    }
    const month = monthOptions[Number(requestedMonth) - 1];
    const requestedHabit = req.query.habito;
    const habitId = idParam(requestedHabit);
    if (requestedHabit !== undefined && requestedHabit !== '' && habitId === null) {
      problem(res, 400, 'Elige un hábito válido.', '/mapa');
      return;
    }
    const habits = store.habitsThrough(user.id, currentDay);
    const selectedHabit = habits.find((habit) => habit.id === habitId);
    if (habitId !== null && !selectedHabit) {
      problem(res, 404, 'No encontramos ese hábito.', '/mapa');
      return;
    }

    const start = `${year}-${month?.value ?? '01'}-01`;
    const nextMonth = month && monthOptions[Number(month.value)];
    const end = nextMonth ? addDays(`${year}-${nextMonth.value}-01`, -1) : `${year}-12-31`;
    const through = end < currentDay ? end : currentDay;
    const weekEnd = addDays(mondayOf(through), 6);
    const mapThrough = weekEnd < currentDay ? weekEnd : currentDay;
    const schedules = through < start ? [] : store.schedulesBetween(user.id, start, mapThrough);
    const checkIns = through < start ? [] : store.checkInsBetween(user.id, mondayOf(start), mapThrough);
    const activities = through < start ? [] : store.activitiesBetween(user.id, mondayOf(start), mapThrough);
    const todayParams = new URLSearchParams({ anio: currentDay.slice(0, 4), mes: currentDay.slice(5, 7) });
    if (habitId !== null) todayParams.set('habito', String(habitId));
    const trend = through < start ? [] : Array.from({ length: 4 }, (_, index) => {
      const from = addDays(mondayOf(through), (index - 3) * 7);
      const to = index === 3 ? through : addDays(from, 6);
      return {
        label: `Del ${dateLabel(from)} al ${dateLabel(to)}`,
        progress: weekFor(user.id, to, currentDay, to, habitId).total,
      };
    });
    res.render('year-map', {
      title: month ? 'Mapa mensual' : 'Mapa anual',
      periodLabel: month ? `${month.label} de ${year}` : year,
      todayHref: `/mapa?${todayParams}#hoy-mapa`,
      year, month, monthOptions, habits, selectedHabit, currentDay, pixelLabels, trend,
      ...buildYearMap(start, end, currentDay,
        selectedHabit ? schedules.filter((schedule) => schedule.id === selectedHabit.id) : schedules,
        checkIns, activities),
    });
  }));

  app.get('/habitos', withUser((_req, res, user) => {
    const day = today();
    const activityFor = activityLookup(store.activitiesBetween(user.id, day, day));
    res.render('habits', {
      title: 'Gestionar hábitos',
      habits: store.habitsThrough(user.id, day).map((habit) => ({ ...habit, activity: activityFor(habit.id, day) })),
    });
  }));

  app.get('/habitos/nuevo', withUser((req, res, user) => {
    const key = req.query.plantilla;
    const template = habitTemplates.find((option) => option.key === key);
    if (key !== undefined && !template) {
      problem(res, 400, 'No encontramos esa plantilla.', '/habitos/nuevo');
      return;
    }
    habitPage(res, user.id, {
      id: null, title: template?.title ?? '', cadence: template?.cadence ?? 'daily', days: [], weeklyTarget: '',
    }, today());
  }));

  app.post('/habitos', withUser((req, res, user) => {
    saveHabit(res, user.id, req.body, today(), null);
  }));

  app.get('/habitos/:id/editar', withUser((req, res, user) => {
    const id = idParam(req.params.id);
    const currentDay = today();
    const current = id === null ? undefined : store.habitOnDay(user.id, id, currentDay);
    if (!current) {
      problem(res, 404, 'No encontramos ese hábito.');
      return;
    }
    const next = store.habitOnDay(user.id, current.id, nextMonday(currentDay));
    if (!next) throw new Error('Habit has no schedule for the following week');
    habitPage(res, user.id, {
      id: current.id, title: current.title,
      cadence: next.weeklyTarget !== null ? 'weekly-target' : next.dayMask === allWeekdays ? next.cadence : 'weekdays',
      days: next.dayMask === allWeekdays ? [] : weekdays.map((_, index) => index).filter((index) => (next.dayMask & (1 << index)) !== 0),
      weeklyTarget: next.weeklyTarget === null ? '' : String(next.weeklyTarget),
    }, currentDay);
  }));

  app.post('/habitos/:id/actividad', withUser((req, res, user) => {
    const id = idParam(req.params.id);
    const state = field(req.body, 'state');
    if (!isActivity(state)) {
      problem(res, 400, 'Elige un estado válido para el hábito.', '/habitos');
      return;
    }
    if (id === null || !store.setHabitActivity(user.id, id, today(), state)) {
      problem(res, 404, 'No encontramos ese hábito.', '/habitos');
      return;
    }
    res.redirect(303, `/habitos/${id}/editar#estado-habito`);
  }));

  app.post('/habitos/:id/editar', withUser((req, res, user) => {
    const id = idParam(req.params.id);
    const currentDay = today();
    if (id === null || !store.habitOnDay(user.id, id, currentDay)) {
      problem(res, 404, 'No encontramos ese hábito.');
      return;
    }
    saveHabit(res, user.id, req.body, currentDay, id);
  }));

  app.post('/habitos/:id/registro', withUser((req, res, user) => {
    const id = idParam(req.params.id);
    const day = field(req.body, 'day');
    const status = field(req.body, 'status');
    if (!isCalendarDay(day) || day > today() || !isStatus(status)) {
      problem(res, 400, 'Elige una fecha válida y uno de los tres estados.');
      return;
    }
    if (id === null || !store.recordCheckIn(user.id, id, day, status)) {
      problem(res, 404, 'No encontramos ese hábito para la fecha elegida.');
      return;
    }
    res.redirect(303, `/?fecha=${day}#habito-${id}`);
  }));

  app.post('/habitos/:id/registro/deshacer', withUser((req, res, user) => {
    const id = idParam(req.params.id);
    const day = field(req.body, 'day');
    const status = field(req.body, 'status');
    if (!isCalendarDay(day) || day > today() || !isStatus(status)) {
      problem(res, 400, 'Elige una fecha y un estado válidos para deshacer el registro.');
      return;
    }
    const result = id === null ? 'not-found' : store.undoCheckIn(user.id, id, day, status);
    if (result === 'not-found') {
      problem(res, 404, 'No encontramos ese hábito para la fecha elegida.');
      return;
    }
    const back = `/?fecha=${day}#habito-${id}`;
    if (result === 'unavailable') {
      problem(res, 409, 'El registro cambió o ya no se puede deshacer.', back);
      return;
    }
    res.redirect(303, back);
  }));

  app.get('/metas', withUser((req, res, user) => {
    const year = req.query.anio ?? today().slice(0, 4);
    if (typeof year !== 'string' || !yearPattern.test(year)) {
      problem(res, 400, 'Elige un año de cuatro cifras.', '/metas');
      return;
    }
    res.render('goals', { title: 'Metas anuales', goalsSection: true, year: Number(year), goals: store.goalsFor(user.id, Number(year)) });
  }));

  app.get('/metas/nueva', withUser((req, res, user) => {
    const year = req.query.anio ?? today().slice(0, 4);
    if (typeof year !== 'string' || !yearPattern.test(year)) {
      problem(res, 400, 'Elige un año de cuatro cifras.', '/metas');
      return;
    }
    const kind = req.query.tipo ?? 'numeric';
    if (!isGoalKind(kind)) {
      problem(res, 400, 'Elige un tipo de meta válido.', '/metas/nueva');
      return;
    }
    const preset = req.query.plantilla;
    const clubReading = preset === clubGoalPreset;
    if (preset !== undefined && (!clubReading || kind !== 'numeric')) {
      problem(res, 400, 'No encontramos esa plantilla de meta.', '/metas/nueva');
      return;
    }
    if (clubReading && !store.groupFor(user.id)) {
      problem(res, 404, 'Primero necesitas unirte a un grupo.', '/grupo');
      return;
    }
    goalFormPage(res, {
      id: null, kind, year, clubReading, title: clubReading ? 'Leer libros con el club' : '',
      unit: clubReading ? clubGoalUnit : '', target: clubReading ? '12' : '', milestones: '', newSteps: '', steps: [],
    });
  }));

  app.post('/metas', withUser((req, res, user) => saveGoal(res, user.id, req.body, null)));

  app.get('/metas/:id', withGoal((_req, res, user, goal) => showGoal(res, user.id, goal)));

  app.get('/metas/:id/editar', withGoal((_req, res, user, goal) => {
    goalFormPage(res, {
      id: goal.id, kind: goal.kind, year: String(goal.year), title: goal.title,
      clubReading: goal.kind === 'numeric' && goal.clubReading === true,
      unit: goal.kind === 'numeric' ? goal.unit : '', target: String(goal.target),
      milestones: goal.kind === 'numeric' ? store.goalMilestones(user.id, goal.id).join(', ') : '',
      newSteps: '', steps: goal.kind === 'checklist' ? store.goalSteps(user.id, goal.id) : [],
    });
  }));

  app.post('/metas/:id/editar', withGoal((req, res, user, goal) => saveGoal(res, user.id, req.body, goal)));

  app.post('/metas/:id/progreso', withGoal((req, res, user, goal) => {
    let saved: boolean;
    if (goal.kind === 'numeric') {
      if (goal.clubReading) {
        problem(res, 409, 'El avance de esta meta se calcula a partir de tus lecturas del club.', `/metas/${goal.id}`);
        return;
      }
      const amount = wholeNumber(field(req.body, 'amount'));
      if (amount === null) {
        showGoal(res, user.id, goal, 'El total debe ser un número entero igual a cero o mayor.');
        return;
      }
      saved = store.setGoalProgress(user.id, goal.id, amount);
    } else if (goal.kind === 'simple') {
      const done = formValue(req.body, 'done');
      const checked = Array.isArray(done) && done.length === 2 && done[0] === '0' && done[1] === '1';
      if (done !== '0' && !checked) {
        showGoal(res, user.id, goal, 'No se pudo guardar el estado de la casilla. Inténtalo de nuevo.');
        return;
      }
      saved = store.setGoalCompletion(user.id, goal.id, checked);
    } else {
      const raw = formValue(req.body, 'done');
      const checked = (Array.isArray(raw) ? raw : raw === undefined ? [] : [raw]).map(idParam);
      const stepIds = field(req.body, 'stepIds').split(',').map(idParam);
      if (!stepIds.every((id) => id !== null) || !checked.every((id) => id !== null)
        || new Set(checked).size !== checked.length || checked.some((id) => !stepIds.includes(id))) {
        showGoal(res, user.id, goal, 'No se pudieron guardar las casillas. Revisa los pasos e inténtalo de nuevo.');
        return;
      }
      saved = store.setGoalStepsProgress(user.id, goal.id, stepIds, new Set(checked));
      if (!saved) {
        problem(res, 409, 'La lista de pasos cambió. Abre de nuevo la meta antes de guardar el avance.', `/metas/${goal.id}`);
        return;
      }
    }
    if (!saved) {
      problem(res, 404, 'No encontramos esa meta.', '/metas');
      return;
    }
    res.redirect(303, `/metas/${goal.id}`);
  }));

  app.post('/metas/:id/habitos', withGoal((req, res, user, goal) => {
    const habitId = idParam(field(req.body, 'habitId'));
    if (habitId === null) {
      problem(res, 400, 'Elige un hábito para vincular.', `/metas/${goal.id}`);
      return;
    }
    if (!store.linkGoalHabit(user.id, goal.id, habitId)) {
      problem(res, 404, 'No encontramos ese hábito.', `/metas/${goal.id}`);
      return;
    }
    res.redirect(303, `/metas/${goal.id}#habitos-relacionados`);
  }));

  app.post('/metas/:id/habitos/:habitId/quitar', withGoal((req, res, user, goal) => {
    const habitId = idParam(req.params.habitId);
    if (habitId === null || !store.unlinkGoalHabit(user.id, goal.id, habitId)) {
      problem(res, 404, 'No encontramos ese hábito vinculado.', `/metas/${goal.id}`);
      return;
    }
    res.redirect(303, `/metas/${goal.id}#habitos-relacionados`);
  }));

  app.get('/grupo', withUser((_req, res, user) => {
    const group = store.groupFor(user.id);
    const currentDay = today();
    const friends = store.sharingFriends(user.id).map((friend) => ({
      username: friend.username,
      progress: weekFor(friend.id, currentDay, currentDay).total,
    }));
    res.render('group', { title: 'Mi grupo', group, friends, weekStart: dateLabel(mondayOf(currentDay)) });
  }));

  app.get('/admin', withUser((_req, res, user) => {
    if (!options.adminUsername || user.username !== options.adminUsername) {
      problem(res, 404, 'No encontramos esa página.');
      return;
    }
    res.render('admin', { title: 'Cuentas', accounts: store.listUsers() });
  }));

  app.post('/grupo/crear', withUser((req, res, user) => {
    const title = field(req.body, 'title').trim();
    if (!title || title.length > 60) {
      problem(res, 400, 'Escribe un nombre de grupo de hasta 60 caracteres.', '/grupo');
    } else if (!store.createGroup(user.id, title, randomToken(18))) {
      problem(res, 409, 'Ya perteneces a un grupo.', '/grupo');
    } else {
      res.redirect(303, '/grupo');
    }
  }));

  app.post('/grupo/unirse', withUser((req, res, user) => {
    const invite = field(req.body, 'invite').trim();
    const result = invitePattern.test(invite) ? store.joinGroup(user.id, invite) : 'invalid-invite';
    if (result === 'already-member') {
      problem(res, 409, 'Ya perteneces a un grupo.', '/grupo');
    } else if (result === 'invalid-invite') {
      problem(res, 400, 'El código de invitación no es válido.', '/grupo');
    } else {
      res.redirect(303, '/grupo');
    }
  }));

  app.post('/grupo/compartir', withUser((req, res, user) => {
    const sharing = field(req.body, 'sharing');
    if (sharing !== 'yes' && sharing !== 'no') {
      problem(res, 400, 'Elige si quieres compartir tu resumen.', '/grupo');
    } else if (!store.setSharing(user.id, sharing === 'yes')) {
      problem(res, 404, 'Primero necesitas unirte a un grupo.', '/grupo');
    } else {
      res.redirect(303, '/grupo');
    }
  }));

  app.use(bookClubPath, createBookClubRouter(store, today));

  app.use((_req, res) => problem(res, 404, 'No encontramos esa página.'));
  const onError: ErrorRequestHandler = (error: unknown, _req, res, next) => {
    if (res.headersSent) {
      next(error);
      return;
    }
    const status = typeof error === 'object' && error !== null && 'status' in error ? error.status : undefined;
    if (status === 400 || status === 413 || status === 415) {
      problem(res, status, 'El formulario no es válido o supera el tamaño permitido.');
      return;
    }
    console.error('No se pudo procesar la solicitud:', error);
    problem(res, 500, 'Ha ocurrido un error. Inténtalo de nuevo más tarde.');
  };
  app.use(onError);
  return app;
}
