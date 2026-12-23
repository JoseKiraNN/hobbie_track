import { resolve } from 'node:path';
import cookieParser from 'cookie-parser';
import express from 'express';
import type { ErrorRequestHandler, Request, Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import { hashPassword, randomToken, tokenHash, verifyPassword } from './security.ts';
import type { Store, User } from './store.ts';
import {
  addDays, cadenceLabels, calendarDayIn, dateLabel, isCadence, isCalendarDay,
  isStatus, mondayOf, nextMonday, statusLabels, summarizeWeek,
} from './tracking.ts';
import type { Cadence } from './tracking.ts';
import { buildYearMap, pixelLabels } from './year-map.ts';

type AppRequest = Request<Request['params'], unknown, unknown>;
type AppResponse = Response<unknown, { user: User | null }>;
type AuthPage = 'entrar' | 'registro';

interface AppOptions {
  origin: URL;
  timeZone: string;
  adminUsername?: string | undefined;
  now?: () => Date;
}

export const appName = 'Día a Bit';

const sessionAge = 7 * 24 * 60 * 60 * 1000;
const usernamePattern = /^[a-z0-9][a-z0-9_]{2,23}$/;
const passwordLength = { min: 6, max: 128 };
const sessionPattern = /^[A-Za-z0-9_-]{43}$/;
const invitePattern = /^[A-Za-z0-9_-]{24}$/;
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

function field(body: unknown, name: string): string {
  if (!body || typeof body !== 'object' || !Object.hasOwn(body, name)) return '';
  const value = (body as Record<string, unknown>)[name];
  return typeof value === 'string' ? value : '';
}

function idParam(value: unknown): number | null {
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) ? id : null;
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

function withUser(handler: (req: AppRequest, res: AppResponse, user: User) => void) {
  return (req: AppRequest, res: AppResponse): void => {
    const user = res.locals.user;
    if (!user) {
      res.redirect(303, '/entrar');
      return;
    }
    handler(req, res, user);
  };
}

function problem(res: Response, status: number, message: string, back = '/'): void {
  res.status(status).render('error', { title: 'No se pudo completar', message, back });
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

function habitPage(
  res: AppResponse,
  form: { id: number | null; title: string; cadence: string },
  today: string,
  error: string | null = null,
): void {
  res.status(error ? 400 : 200).render('habit-form', {
    title: form.id === null ? 'Nuevo hábito' : 'Editar hábito',
    form,
    effectiveOn: dateLabel(nextMonday(today)),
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

  function weekFor(userId: number, through: string, selectedDay = through, habitId: number | null = null) {
    const habits = store.habitsThrough(userId, through);
    return summarizeWeek(
      habitId === null ? habits : habits.filter((habit) => habit.id === habitId),
      store.checkInsThrough(userId, through), through, selectedDay,
    );
  }

  function saveHabit(res: AppResponse, userId: number, body: unknown, day: string, id: number | null): void {
    const title = field(body, 'title').trim();
    const cadence = field(body, 'cadence');
    if (!title || title.length > 80 || !isCadence(cadence)) {
      habitPage(res, { id, title, cadence }, day, 'Escribe un nombre de hasta 80 caracteres y elige una frecuencia.');
      return;
    }
    if (id === null) {
      id = store.createHabit(userId, title, cadence, day);
    } else if (!store.updateHabit(userId, id, title, cadence, day)) {
      problem(res, 404, 'No encontramos ese hábito.');
      return;
    }
    res.redirect(303, `/#habito-${id}`);
  }

  app.disable('x-powered-by');
  app.set('view engine', 'ejs');
  app.set('views', resolve(import.meta.dirname, '..', 'views'));
  app.locals.appName = appName;
  app.locals.user = null;
  app.locals.adminUsername = options.adminUsername ?? null;
  app.locals.cadenceLabels = cadenceLabels;
  app.locals.statusLabels = statusLabels;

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
    const { rows, total } = weekFor(user.id, through, day);
    const isToday = day === currentDay;
    res.render('dashboard', {
      title: 'Mi panel',
      avatar: avatarFor(user.id),
      day,
      currentDay,
      isToday,
      selectedDate: dateLabel(day),
      weekStart: dateLabel(weekStart),
      weekEnd: dateLabel(weekEnd),
      rows: isToday ? rows.toSorted((a, b) => Number(a.status !== undefined) - Number(b.status !== undefined)) : rows,
      pending: rows.filter((habit) => habit.activeOnDay && habit.status === undefined).length,
      total,
      undoableHabits: store.undoableHabitsOn(user.id, day),
      habitTemplates,
    });
  }));

  app.get('/mapa', withUser((req, res, user) => {
    const currentDay = today();
    const year = req.query.anio ?? currentDay.slice(0, 4);
    if (typeof year !== 'string' || !/^[1-9]\d{3}$/.test(year)) {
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
    const schedules = through < start ? [] : store.schedulesBetween(user.id, start, through);
    const checkIns = through < start ? [] : store.checkInsBetween(user.id, mondayOf(start), through);
    const todayParams = new URLSearchParams({ anio: currentDay.slice(0, 4), mes: currentDay.slice(5, 7) });
    if (habitId !== null) todayParams.set('habito', String(habitId));
    const trend = through < start ? [] : Array.from({ length: 4 }, (_, index) => {
      const from = addDays(mondayOf(through), (index - 3) * 7);
      const to = index === 3 ? through : addDays(from, 6);
      return {
        label: `Del ${dateLabel(from)} al ${dateLabel(to)}`,
        progress: weekFor(user.id, to, to, habitId).total,
      };
    });
    res.render('year-map', {
      title: month ? 'Mapa mensual' : 'Mapa anual',
      periodLabel: month ? `${month.label} de ${year}` : year,
      todayHref: `/mapa?${todayParams}#hoy-mapa`,
      year, month, monthOptions, habits, selectedHabit, currentDay, pixelLabels, trend,
      ...buildYearMap(start, end, currentDay,
        selectedHabit ? schedules.filter((schedule) => schedule.id === selectedHabit.id) : schedules,
        checkIns),
    });
  }));

  app.get('/habitos/nuevo', withUser((req, res) => {
    const key = req.query.plantilla;
    const template = habitTemplates.find((option) => option.key === key);
    if (key !== undefined && !template) {
      problem(res, 400, 'No encontramos esa plantilla.', '/habitos/nuevo');
      return;
    }
    habitPage(res, { id: null, title: template?.title ?? '', cadence: template?.cadence ?? 'daily' }, today());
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
    habitPage(res, { id: current.id, title: current.title, cadence: next.cadence }, currentDay);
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

  app.get('/grupo', withUser((_req, res, user) => {
    const group = store.groupFor(user.id);
    const currentDay = today();
    const friends = store.sharingFriends(user.id).map((friend) => ({
      username: friend.username,
      progress: weekFor(friend.id, currentDay).total,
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
