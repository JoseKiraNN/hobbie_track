import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmdirSync, unlinkSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createApp } from '../dist/app.js';
import { Store } from '../dist/store.js';

const testPassword = 'frase-solo-de-prueba';

async function startApp(t, options = {}) {
  const store = new Store(':memory:');
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = new URL(`http://127.0.0.1:${server.address().port}`);
  let now = new Date('2027-01-06T12:00:00Z');
  server.on('request', createApp(store, { origin, timeZone: 'UTC', now: () => now, ...options }));
  t.after(async () => {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    store.close();
  });
  return { origin, advanceTo: (date) => { now = new Date(`${date}T12:00:00Z`); } };
}

function browser(origin) {
  let cookie = '';
  async function request(path, init) {
    const response = await fetch(new URL(path, origin), {
      ...init,
      redirect: 'manual',
      headers: { cookie, ...init?.headers },
    });
    const setCookie = response.headers.get('set-cookie');
    if (setCookie) cookie = setCookie.split(';', 1)[0];
    return response;
  }
  return {
    get: (path) => request(path),
    post: (path, fields, from = origin.origin) => request(path, {
      method: 'POST',
      body: new URLSearchParams(fields),
      headers: { origin: from },
    }),
  };
}

async function expectStatus(response, status) {
  if (response.status !== status) {
    assert.fail(`Expected HTTP ${status}, got ${response.status}: ${await response.text()}`);
  }
  return response;
}

async function page(client, path) {
  return (await expectStatus(await client.get(path), 200)).text();
}

async function register(client, username) {
  const response = await expectStatus(await client.post('/registro', { username, password: testPassword }), 303);
  assert.equal(response.headers.get('location'), '/');
  return response.headers.get('set-cookie');
}

async function createHabit(client, title, cadence, options = []) {
  const response = await expectStatus(await client.post('/habitos', [['title', title], ['cadence', cadence], ...options]), 303);
  const match = /^\/#habito-(\d+)$/.exec(response.headers.get('location'));
  assert.ok(match);
  return match[1];
}

async function record(client, id, day, status) {
  await expectStatus(await client.post(`/habitos/${id}/registro`, { day, status }), 303);
}

test('only the configured admin account can see the account list, without credential data', async (t) => {
  const store = new Store(':memory:');
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = new URL(`http://127.0.0.1:${server.address().port}`);
  server.on('request', createApp(store, {
    origin, timeZone: 'UTC', adminUsername: 'ana',
  }));
  t.after(async () => {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    store.close();
  });

  const admin = browser(origin);
  const member = browser(origin);
  await register(admin, 'ana');
  await register(member, 'leo');

  const adminPanel = await page(admin, '/admin');
  assert.match(adminPanel, /<h1>Cuentas<\/h1>/);
  assert.match(adminPanel, /ana/);
  assert.match(adminPanel, /leo/);
  assert.match(adminPanel, /no se pueden recuperar/);
  assert.doesNotMatch(adminPanel, /password_digest|frase-solo-de-prueba/);
  await expectStatus(await member.get('/admin'), 404);
});

test('shows distinct pixel avatars and keeps the same avatar after signing in again', async (t) => {
  const { origin } = await startApp(t);
  const first = browser(origin);
  const second = browser(origin);
  await register(first, 'ana');
  await register(second, 'alma');

  async function avatarOnDashboard(client) {
    const html = await page(client, '/');
    const avatar = /<svg class="account-avatar"[^>]*>\s*<path d="(M[^"]+)"[^>]*\/>\s*<\/svg>/.exec(html);
    assert.ok(avatar, 'Expected a pixel avatar in the dashboard');
    return avatar;
  }

  const initialAvatar = await avatarOnDashboard(first);
  const otherAvatar = await avatarOnDashboard(second);
  assert.notEqual(initialAvatar[1], otherAvatar[1]);

  await expectStatus(await first.post('/salir', {}), 303);
  await expectStatus(await first.post('/entrar', { username: 'ana', password: testPassword }), 303);
  assert.equal((await avatarOnDashboard(first))[0], initialAvatar[0]);
});

test('offers editable templates before the first habit and puts pending check-ins first on Hoy', async (t) => {
  const { origin } = await startApp(t);
  const client = browser(origin);
  await register(client, 'ana');

  assert.match(await page(client, '/'), /href="\/habitos\/nuevo\?plantilla=planificar"/);
  const draft = await page(client, '/habitos/nuevo?plantilla=planificar');
  assert.match(draft, /<input id="habit-title"[^>]*value="Planificar mi semana"/);
  assert.match(draft, /<option value="weekly" selected>Semanal<\/option>/);
  assert.doesNotMatch(await page(client, '/'), /id="habito-\d+"/);

  const logged = await createHabit(client, 'Leer', 'daily');
  const pending = await createHabit(client, 'Nadar', 'weekly');
  await record(client, logged, '2027-01-06', 'done');
  const dashboard = await page(client, '/');
  assert.match(dashboard, /<h2 id="habits-title">Hoy<\/h2>/);
  assert.match(dashboard, /1 hábito pendiente/);
  assert.match(dashboard, new RegExp(`id="habito-${pending}".*id="habito-${logged}".*aria-labelledby="weekly-title"`, 's'));
  assert.doesNotMatch(dashboard, /href="\/habitos\/nuevo\?plantilla=/);
});

test('undoes a check-in once, restoring the prior weekly status or removing a first entry', async (t) => {
  const { origin, advanceTo } = await startApp(t);
  const client = browser(origin);
  await register(client, 'ana');
  const weekly = await createHabit(client, 'Nadar', 'weekly');
  await record(client, weekly, '2027-01-06', 'partial');
  advanceTo('2027-01-08');
  await record(client, weekly, '2027-01-07', 'done');
  await record(client, weekly, '2027-01-08', 'done');

  assert.match(await page(client, '/'), new RegExp(`formaction="/habitos/${weekly}/registro/deshacer"`));
  const undoWeek = `/habitos/${weekly}/registro/deshacer`;
  await expectStatus(await client.post(undoWeek, { day: '2027-01-07', status: 'partial' }), 409);
  await expectStatus(await client.post(undoWeek, { day: '2027-01-07', status: 'done' }), 303);
  assert.match(await page(client, '/?fecha=2027-01-06'), /Estado de la semana: <strong>A medias<\/strong>/);
  await expectStatus(await client.post(undoWeek, { day: '2027-01-08', status: 'partial' }), 409);

  const daily = await createHabit(client, 'Leer', 'daily');
  await record(client, daily, '2027-01-08', 'done');
  await expectStatus(await client.post(`/habitos/${daily}/registro/deshacer`, { day: '2027-01-08', status: 'done' }), 303);
  assert.match(await page(client, '/'), /Estado del día: <strong>Sin registro<\/strong>/);
});

test('records daily and weekly habits and preserves past weeks when the cadence changes', async (t) => {
  const { origin, advanceTo } = await startApp(t);
  const client = browser(origin);
  await register(client, 'ana');
  const daily = await createHabit(client, 'Leer', 'daily');
  const weekly = await createHabit(client, 'Nadar', 'weekly');
  await record(client, daily, '2027-01-06', 'done');
  await record(client, weekly, '2027-01-06', 'done');
  await expectStatus(await client.post(`/habitos/${daily}/registro`, { day: '2027-01-05', status: 'done' }), 404);
  await expectStatus(await client.post(`/habitos/${daily}/registro`, { day: '2027-01-07', status: 'done' }), 400);

  advanceTo('2027-01-08');
  await record(client, daily, '2027-01-07', 'missed');
  await record(client, weekly, '2027-01-07', 'partial');
  await expectStatus(await client.post(`/habitos/${weekly}/editar`, { title: 'Natación', cadence: 'daily' }), 303);
  const past = await page(client, '/?fecha=2027-01-06');
  assert.match(past, /<progress value="38" max="100" aria-label="Progreso total de la semana"/);
  assert.match(past, /Estado de la semana: <strong>A medias<\/strong>/);
  assert.match(past, /Natación/);

  advanceTo('2027-01-12');
  await record(client, weekly, '2027-01-11', 'missed');
  await record(client, weekly, '2027-01-12', 'done');
  assert.match(await page(client, '/?fecha=2027-01-11'), /Estado del día: <strong>No cumplido<\/strong>/);
  assert.match(await page(client, '/?fecha=2027-01-12'), /Estado del día: <strong>Cumplido<\/strong>/);
  assert.match(await page(client, '/?fecha=2027-01-06'), /Estado de la semana: <strong>A medias<\/strong>/);
});

test('keeps check-ins and their scores when changing fixed days, pausing or archiving a habit', async (t) => {
  const { origin, advanceTo } = await startApp(t);
  const client = browser(origin);
  await register(client, 'ana');
  await expectStatus(await client.post('/habitos', { title: 'Yoga', cadence: 'weekdays' }), 400);
  const habit = await createHabit(client, 'Yoga', 'weekdays', [['weekdays', '2'], ['weekdays', '4']]);
  const activity = `/habitos/${habit}/actividad`;
  await record(client, habit, '2027-01-06', 'done');

  advanceTo('2027-01-07');
  assert.doesNotMatch(await page(client, '/'), /<h3>Yoga<\/h3>/);
  await expectStatus(await client.post(`/habitos/${habit}/registro`, { day: '2027-01-07', status: 'done' }), 404);
  await expectStatus(await client.post(activity, { state: 'paused' }), 303);
  assert.match(await page(client, `/habitos/${habit}/editar`), /Estado: En pausa/);

  advanceTo('2027-01-08');
  await expectStatus(await client.post(`/habitos/${habit}/registro`, { day: '2027-01-08', status: 'done' }), 404);
  assert.match(await page(client, '/?fecha=2027-01-06'), /Estado del día: <strong>Cumplido<\/strong>/);
  advanceTo('2027-01-09');
  await expectStatus(await client.post(activity, { state: 'active' }), 303);
  const edit = await expectStatus(await client.post(`/habitos/${habit}/editar`, { title: 'Yoga', cadence: 'daily' }), 303);
  assert.equal(edit.headers.get('location'), `/habitos/${habit}/editar`);

  advanceTo('2027-01-11');
  await record(client, habit, '2027-01-11', 'partial');
  await expectStatus(await client.post(activity, { state: 'archived' }), 303);
  assert.doesNotMatch(await page(client, '/'), /<h3>Yoga<\/h3>/);
  assert.match(await page(client, '/habitos'), /Archivados<\/h2>[\s\S]*<h3>Yoga<\/h3>/);

  advanceTo('2027-01-12');
  const history = await page(client, `/mapa?anio=2027&mes=01&habito=${habit}`);
  assert.match(history, /data-state="inactive" title="7 de enero de 2027: Sin hábito previsto"/);
  assert.match(history, /data-state="inactive" title="8 de enero de 2027: Sin hábito previsto"/);
  assert.match(history, /data-state="inactive" title="12 de enero de 2027: Sin hábito previsto"/);
  assert.match(history, /<progress value="75" max="100" aria-label="Progreso mensual"/);
  await expectStatus(await client.post(activity, { state: 'active' }), 303);
  assert.match(await page(client, '/'), /<h3>Yoga<\/h3>/);
  const offDay = await expectStatus(await client.post('/habitos', { title: 'Paseo', cadence: 'weekdays', weekdays: '6' }), 303);
  assert.match(offDay.headers.get('location'), /^\/habitos#gestion-habito-\d+$/);
});

test('counts distinct completed days toward a weekly target without scoring a week still in progress', async (t) => {
  const { origin, advanceTo } = await startApp(t);
  const client = browser(origin);
  advanceTo('2027-01-04');
  await register(client, 'ana');
  await expectStatus(await client.post('/habitos', { title: 'Correr', cadence: 'weekly-target', weeklyTarget: '8' }), 400);
  const run = await createHabit(client, 'Correr', 'weekly-target', [['weeklyTarget', '3']]);
  const read = await createHabit(client, 'Leer', 'weekdays', [['weekdays', '0']]);
  await createHabit(client, 'Planificar', 'weekly');
  await record(client, read, '2027-01-04', 'done');
  await record(client, run, '2027-01-04', 'done');

  advanceTo('2027-01-06');
  await record(client, run, '2027-01-05', 'partial');
  await record(client, run, '2027-01-06', 'done');
  await record(client, run, '2027-01-06', 'done');
  const pending = await page(client, '/');
  assert.match(pending, /<strong>2 de 3<\/strong> días cumplidos esta semana\s*· Pendiente/);
  assert.match(pending, /Estado de la semana: <strong>Pendiente<\/strong>/);
  assert.match(pending, /<progress value="100" max="100" aria-label="Progreso total de la semana"/);
  assert.match(await page(client, `/mapa?habito=${run}`), /data-state="pending" href=/);

  advanceTo('2027-01-07');
  await record(client, run, '2027-01-07', 'done');
  assert.match(await page(client, '/'), /<strong>3 de 3<\/strong> días cumplidos esta semana\s*· Cumplido/);
  const map = await page(client, `/mapa?habito=${run}`);
  assert.match(map, /<progress value="100" max="100" aria-label="Progreso anual"/);
  assert.match(map, /<li><strong>1<\/strong> completos/);
  assert.doesNotMatch(map, /<li><strong>3<\/strong> completos/);
});

test('uses the selected check-in to style the habit meter without changing the weekly score', async (t) => {
  const { origin, advanceTo } = await startApp(t);
  const client = browser(origin);
  await register(client, 'ana');
  const daily = await createHabit(client, 'Leer', 'daily');
  advanceTo('2027-01-09');

  const entries = [
    ['2027-01-06', 'done'],
    ['2027-01-07', 'partial'],
    ['2027-01-08', 'missed'],
  ];
  for (const [day, status] of entries) await record(client, daily, day, status);

  for (const [day, status] of [...entries, ['2027-01-09', 'unlogged']]) {
    const dashboard = await page(client, `/?fecha=${day}`);
    assert.equal(dashboard.match(/data-check-in=/g)?.length, 1);
    assert.match(dashboard, new RegExp(`data-check-in="${status}".*?<progress value="38" max="100" aria-label="Progreso semanal: Leer"`, 's'));
  }
});

test('renders the whole year, filters habits, and links weekly pixels to a date in the chosen year', async (t) => {
  const { origin, advanceTo } = await startApp(t);
  const client = browser(origin);
  await expectStatus(await client.get('/mapa'), 303);
  advanceTo('2026-12-27');
  await register(client, 'ana');
  const weekly = await createHabit(client, 'Nadar', 'weekly');
  const daily = await createHabit(client, 'Leer', 'daily');

  advanceTo('2027-01-02');
  await record(client, weekly, '2026-12-31', 'partial');
  await record(client, daily, '2027-01-01', 'done');
  await record(client, daily, '2027-01-02', 'partial');

  const map = await page(client, '/mapa');
  assert.match(map, /<progress value="67" max="100" aria-label="Progreso anual"/);
  assert.match(map, /data-state="done" href="\/\?fecha=2027-01-01"/);
  assert.match(map, /data-state="future" title="31 de diciembre de 2027: Futuro"/);
  const filtered = await page(client, `/mapa?anio=2027&habito=${weekly}`);
  assert.match(filtered, /<h2 id="map-title">Nadar<\/h2>/);
  assert.match(filtered, /<progress value="50" max="100" aria-label="Progreso anual"/);
  assert.match(filtered, new RegExp(`data-state="partial" href="/\\?fecha=2027-01-02#habito-${weekly}"`));
  assert.doesNotMatch(filtered, /data-state="done" href=/);
  assert.match(await page(client, '/mapa?anio=2028'), /No hay periodos por registrar/);
  await expectStatus(await client.get('/mapa?anio=20270'), 400);
});

test('jumps to today in the monthly map without losing the habit filter', async (t) => {
  const { origin, advanceTo } = await startApp(t);
  const client = browser(origin);
  advanceTo('2028-02-24');
  await register(client, 'ana');
  const daily = await createHabit(client, 'Leer', 'daily');
  advanceTo('2028-02-29');
  await record(client, daily, '2028-02-29', 'done');

  const annual = await page(client, `/mapa?anio=2027&habito=${daily}`);
  assert.match(annual, new RegExp(`href="/mapa\\?anio=2028&amp;mes=02&amp;habito=${daily}#hoy-mapa">Ir a hoy`));
  const monthly = await page(client, `/mapa?anio=2028&mes=02&habito=${daily}`);
  assert.match(monthly, /Mapa mensual <span class="map-year">febrero de 2028<\/span>/);
  assert.match(monthly, /<h2 id="map-title">Leer<\/h2>/);
  assert.equal(monthly.match(/class="map-day-number"/g)?.length, 29);
  assert.match(monthly, new RegExp(`href="/\\?fecha=2028-02-29#habito-${daily}"[^>]+id="hoy-mapa" aria-current="date"`));
  assert.match(monthly, /<progress value="17" max="100" aria-label="Progreso mensual"/);
  assert.match(await page(client, '/mapa?anio=2028&mes=03'), /Aún no hay semanas transcurridas/);
  await expectStatus(await client.get('/mapa?anio=2028&mes=13'), 400);
});

test('compares four weeks for the selected habit using its historical frequency and elapsed days', async (t) => {
  const { origin, advanceTo } = await startApp(t);
  const client = browser(origin);
  advanceTo('2026-12-29');
  await register(client, 'ana');
  const selected = await createHabit(client, 'Leer', 'weekly');
  await createHabit(client, 'Caminar', 'daily');
  await record(client, selected, '2026-12-29', 'done');
  await expectStatus(await client.post(`/habitos/${selected}/editar`, { title: 'Leer', cadence: 'daily' }), 303);

  advanceTo('2027-01-06');
  await expectStatus(await client.post('/entrar', { username: 'ana', password: testPassword }), 303);
  await record(client, selected, '2027-01-04', 'done');
  await record(client, selected, '2027-01-05', 'partial');
  const monthly = await page(client, `/mapa?anio=2027&mes=01&habito=${selected}`);
  assert.equal(monthly.match(/<h3>Del /g)?.length, 4);
  assert.equal(monthly.match(/Sin periodos por registrar\./g)?.length, 2);
  assert.match(monthly, /<progress value="100" max="100" aria-label="Progreso del 28 de diciembre de 2026 al 3 de enero de 2027"/);
  assert.match(monthly, /<progress value="50" max="100" aria-label="Progreso del 4 de enero de 2027 al 6 de enero de 2027"/);
});

test('only shares opt-in summaries inside the invited group and never shows private habit details', async (t) => {
  const { origin } = await startApp(t);
  const owner = browser(origin);
  const friend = browser(origin);
  const outsider = browser(origin);
  await register(owner, 'ana');
  await register(friend, 'leo');
  await register(outsider, 'sol');
  const habit = await createHabit(friend, 'Lectura personal', 'daily');
  await record(friend, habit, '2027-01-06', 'partial');
  await expectStatus(await owner.post('/grupo/crear', { title: 'El club' }), 303);
  const invitation = /<code id="codigo-invitacion">([^<]+)<\/code>/.exec(await page(owner, '/grupo'))?.[1];
  assert.ok(invitation);
  await expectStatus(await friend.post('/grupo/unirse', { invite: invitation }), 303);

  const friendView = await page(friend, '/grupo');
  assert.doesNotMatch(friendView, /codigo-invitacion/);
  assert.match(friendView, /Estado: <strong>Privado<\/strong>/);
  assert.doesNotMatch(await page(owner, '/grupo'), /<h3>leo<\/h3>/);
  await expectStatus(await owner.get(`/habitos/${habit}/editar`), 404);
  await expectStatus(await owner.post(`/habitos/${habit}/editar`, { title: 'Otro', cadence: 'daily' }), 404);
  await expectStatus(await owner.post(`/habitos/${habit}/actividad`, { state: 'archived' }), 404);
  await expectStatus(await owner.post(`/habitos/${habit}/registro`, { day: '2027-01-06', status: 'done' }), 404);
  await expectStatus(await owner.post(`/habitos/${habit}/registro/deshacer`, { day: '2027-01-06', status: 'partial' }), 404);

  await expectStatus(await friend.post('/grupo/compartir', { sharing: 'yes' }), 303);
  const shared = await page(owner, '/grupo');
  assert.match(shared, /<progress value="50" max="100" aria-label="Progreso semanal de leo"/);
  assert.doesNotMatch(shared, /Lectura personal/);
  assert.doesNotMatch(await page(owner, '/'), /Lectura personal/);
  assert.doesNotMatch(await page(owner, '/mapa'), /Lectura personal/);
  await expectStatus(await owner.get(`/mapa?habito=${habit}`), 404);
  assert.doesNotMatch(await page(outsider, '/grupo'), /<h3>leo<\/h3>/);

  await expectStatus(await friend.post('/grupo/compartir', { sharing: 'no' }), 303);
  assert.doesNotMatch(await page(owner, '/grupo'), /<h3>leo<\/h3>/);
});

test('tracks annual milestones separately from owned, optionally linked habits', async (t) => {
  const { origin } = await startApp(t);
  const owner = browser(origin);
  const other = browser(origin);
  await register(owner, 'ana');
  await register(other, 'leo');
  const reading = await createHabit(owner, 'Leer cada día', 'daily');
  const library = await createHabit(owner, 'Visitar la biblioteca', 'weekly');
  const foreign = await createHabit(other, 'Hábito ajeno', 'daily');
  const input = { year: '2028', title: 'Leer 20 libros', unit: 'libros', target: '20', milestones: '15, 5, 10' };
  await expectStatus(await owner.post('/metas', { ...input, milestones: '5, 20' }), 400);
  const created = await expectStatus(await owner.post('/metas', input), 303);
  const goal = created.headers.get('location');
  assert.match(goal, /^\/metas\/\d+$/);
  assert.doesNotMatch(await page(owner, '/metas'), /Leer 20 libros/);
  assert.match(await page(owner, '/metas?anio=2028'), /Leer 20 libros/);
  await expectStatus(await owner.post(`${goal}/habitos`, { habitId: foreign }), 404);
  await expectStatus(await other.get(goal), 404);
  await expectStatus(await other.post(`${goal}/progreso`, { amount: '20' }), 404);
  await expectStatus(await other.post(`${goal}/habitos`, { habitId: foreign }), 404);
  await expectStatus(await owner.post(`${goal}/habitos`, { habitId: reading }), 303);
  await expectStatus(await owner.post(`${goal}/habitos`, { habitId: library }), 303);
  await record(owner, reading, '2027-01-06', 'done');
  await record(owner, library, '2027-01-06', 'done');
  assert.match(await page(owner, goal), /<strong>0 de 20 libros<\/strong>/);
  assert.match(await page(owner, `/habitos/${reading}/editar`), /Metas relacionadas[\s\S]*Leer 20 libros/);

  await expectStatus(await owner.post(`${goal}/progreso`, { amount: '-1' }), 400);
  await expectStatus(await owner.post(`${goal}/progreso`, { amount: '7' }), 303);
  const seven = await page(owner, goal);
  assert.match(seven, /<progress value="7" max="20" aria-label="Progreso de Leer 20 libros"/);
  assert.match(seven, /data-reached="true">\s*<strong>5 libros<\/strong>[\s\S]*data-reached="false">\s*<strong>10 libros<\/strong>/);
  await expectStatus(await owner.post(`${goal}/editar`, { ...input, milestones: '5, 12, 15' }), 303);
  assert.match(await page(owner, goal), /<strong>7 de 20 libros<\/strong>[\s\S]*<strong>12 libros<\/strong>[\s\S]*Leer cada día/);
  await expectStatus(await owner.post(`${goal}/progreso`, { amount: '3' }), 303);
  assert.doesNotMatch(await page(owner, goal), /data-reached="true"/);
  await expectStatus(await owner.post(`${goal}/habitos/${reading}/quitar`, {}), 303);
  assert.doesNotMatch(await page(owner, `/habitos/${reading}/editar`), /Metas relacionadas/);
  assert.match(await page(owner, goal), /Visitar la biblioteca/);
});

test('marks and unmarks an annual goal with one checkbox and preserves completion when edited', async (t) => {
  const { origin } = await startApp(t);
  const client = browser(origin);
  await register(client, 'ana');
  const form = await page(client, '/metas/nueva?anio=2027&tipo=simple');
  assert.match(form, /name="kind" value="simple"/);
  assert.doesNotMatch(form, /name="target"|name="unit"|name="milestones"/);

  const input = { year: '2027', title: 'Viajar a Colombia' };
  const created = await expectStatus(await client.post('/metas', { ...input, kind: 'simple' }), 303);
  const goal = created.headers.get('location');
  assert.match(await page(client, goal), /<strong>Pendiente<\/strong>[\s\S]*type="checkbox" name="done"/);
  await expectStatus(await client.post(`${goal}/progreso`, [['done', '0'], ['done', '1']]), 303);
  assert.match(await page(client, '/metas'), /Viajar a Colombia[\s\S]*<strong>Meta alcanzada<\/strong>/);

  await expectStatus(await client.post(`${goal}/editar`, { ...input, kind: 'numeric' }), 400);
  await expectStatus(await client.post(`${goal}/editar`, { ...input, title: 'Visitar Colombia' }), 303);
  await expectStatus(await client.post(`${goal}/progreso`, { amount: '0' }), 400);
  assert.match(await page(client, goal), /Visitar Colombia[\s\S]*type="checkbox" name="done" value="1" checked/);
  await expectStatus(await client.post(`${goal}/progreso`, { done: '0' }), 303);
  assert.match(await page(client, '/metas'), /Visitar Colombia[\s\S]*<strong>Pendiente<\/strong>/);
});

test('completes checklist goals only after every step is checked and preserves checked steps when edited', async (t) => {
  const { origin } = await startApp(t);
  const owner = browser(origin);
  const other = browser(origin);
  await register(owner, 'ana');
  await register(other, 'leo');

  const input = { year: '2027', title: 'Graduarme' };
  const created = await expectStatus(await owner.post('/metas', {
    ...input, kind: 'checklist', newSteps: 'Terminar exámenes\r\nHacer la tesis\r\n\r\nIr a la ceremonia',
  }), 303);
  const goal = created.headers.get('location');
  const initial = await page(owner, goal);
  assert.match(initial, /<strong>0 de 3 pasos<\/strong>/);
  const stepIds = /name="stepIds" value="(\d+(?:,\d+){2})"/.exec(initial)?.[1];
  assert.ok(stepIds);
  const [exams, thesis, ceremony] = stepIds.split(',');
  const checked = (...ids) => [['stepIds', stepIds], ...ids.map((id) => ['done', id])];

  await expectStatus(await other.get(goal), 404);
  await expectStatus(await other.post(`${goal}/progreso`, checked(exams)), 404);
  await expectStatus(await owner.post(`${goal}/progreso`, checked('999999')), 400);
  await expectStatus(await owner.post(`${goal}/progreso`, checked(exams)), 303);
  const partial = await page(owner, '/metas');
  assert.match(partial, /Graduarme[\s\S]*<strong>1 de 3 pasos<\/strong>/);
  assert.doesNotMatch(partial, /Meta alcanzada/);

  await expectStatus(await owner.post(`${goal}/progreso`, checked(exams, thesis, ceremony)), 303);
  assert.match(await page(owner, goal), /<strong>3 de 3 pasos<\/strong> · Meta alcanzada/);
  await expectStatus(await owner.post(`${goal}/progreso`, checked(exams)), 303);
  await expectStatus(await owner.post(`${goal}/editar`, {
    ...input, stepIds, [`step-${exams}`]: 'Presentar exámenes', [`step-${thesis}`]: 'Hacer la tesis',
    [`step-${ceremony}`]: '', newSteps: 'Recoger el diploma',
  }), 303);
  await expectStatus(await owner.post(`${goal}/progreso`, checked(thesis)), 409);
  const edited = await page(owner, goal);
  assert.match(edited, /<strong>1 de 3 pasos<\/strong>/);
  assert.match(edited, new RegExp(`value="${exams}" checked>\\s*<span>Presentar exámenes</span>`));
  assert.match(edited, /Recoger el diploma/);
  assert.doesNotMatch(edited, /Ir a la ceremonia|Meta alcanzada/);
});

test('validates checklist steps and accepts edits at the full step and title limits', async (t) => {
  const { origin } = await startApp(t);
  const client = browser(origin);
  await register(client, 'ana');
  const input = { year: '2027', title: '一'.repeat(80), kind: 'checklist' };
  const steps = Array.from({ length: 12 }, (_, index) => `${'日'.repeat(78)}${String(index).padStart(2, '0')}`);
  for (const newSteps of [' \r\n ', '日'.repeat(81), [...steps, 'Otro paso'].join('\r\n')]) {
    const invalid = await expectStatus(await client.post('/metas', { ...input, newSteps }), 400);
    assert.match(await invalid.text(), /Escribe entre 1 y 12 pasos/);
  }
  const created = await expectStatus(await client.post('/metas', { ...input, newSteps: steps.join('\r\n') }), 303);
  const goal = created.headers.get('location');
  const edit = await page(client, `${goal}/editar`);
  const stepIds = /name="stepIds" value="([\d,]+)"/.exec(edit)?.[1];
  assert.ok(stepIds);
  const ids = stepIds.split(',');
  assert.equal(ids.length, steps.length);

  const draft = { title: input.title, year: input.year, stepIds, newSteps: '' };
  await expectStatus(await client.post(`${goal}/editar`, {
    ...draft, ...Object.fromEntries(ids.map((id) => [`step-${id}`, ''])),
  }), 400);
  await expectStatus(await client.post(`${goal}/editar`, {
    ...draft, ...Object.fromEntries(ids.map((id, index) => [`step-${id}`, steps[index]])),
  }), 303);
  assert.match(await page(client, goal), /<strong>0 de 12 pasos<\/strong>/);
});

test('rejects shorter passwords and accepts six-character passwords at registration and login', async (t) => {
  const { origin } = await startApp(t);
  const client = browser(origin);
  const credentials = { username: 'ana', password: 'a7!L2z' };

  const rejected = await expectStatus(await client.post('/registro', { ...credentials, password: 'a7!L2' }), 400);
  const form = await rejected.text();
  assert.match(form, /<input id="password"[^>]*\bminlength="6"/);
  assert.match(form, /contraseña de 6 a 128 caracteres/);
  await expectStatus(await client.post('/registro', credentials), 303);

  const returningClient = browser(origin);
  await expectStatus(await returningClient.post('/entrar', credentials), 303);
  assert.match(await page(returningClient, '/'), /Hola, ana/);
});

test('blocks foreign-origin writes and invalidates the session on logout', async (t) => {
  const { origin } = await startApp(t);
  const client = browser(origin);
  assert.equal((await expectStatus(await client.get('/grupo'), 303)).headers.get('location'), '/entrar');
  const sessionCookie = await register(client, 'ana');
  assert.match(sessionCookie, /; HttpOnly; SameSite=Lax/);
  await expectStatus(await client.post('/habitos', { title: 'No se guarda', cadence: 'daily' }, 'https://example.test'), 403);
  assert.doesNotMatch(await page(client, '/'), /No se guarda/);
  await expectStatus(await client.post('/salir', {}), 303);
  await expectStatus(await fetch(new URL('/grupo', origin), {
    headers: { cookie: sessionCookie.split(';', 1)[0] },
    redirect: 'manual',
  }), 303);
  await expectStatus(await client.post('/entrar', { username: 'ana', password: 'contraseña-incorrecta' }), 401);
  await expectStatus(await client.post('/entrar', { username: 'ANA', password: testPassword }), 303);
  assert.match(await page(client, '/'), /Hola, ana/);
});

test('Alwaysdata startup rejects missing network settings, HTTP and temporary or in-app databases', () => {
  const entry = fileURLToPath(new URL('../dist/index.js', import.meta.url));
  const env = { ...process.env, IP: '127.0.0.1', HOST: '', PORT: '3000', APP_ORIGIN: 'https://demo.example.test', APP_DB: tmpdir() };
  const cases = [
    [{ IP: '' }, /Falta la dirección IP o HOST/],
    [{ PORT: '' }, /PORT debe ser un puerto/],
    [{ APP_ORIGIN: '' }, /Configura APP_ORIGIN/],
    [{ APP_ORIGIN: 'http://127.0.0.1:3000' }, /Se requiere HTTPS/],
    [{ APP_DB: ':memory:' }, /APP_DB debe ser una ruta absoluta/],
    [{ APP_DB: fileURLToPath(new URL('../public', import.meta.url)) }, /APP_DB debe estar fuera de la carpeta/],
  ];
  for (const [overrides, message] of cases) {
    const result = spawnSync(process.execPath, [entry, '--alwaysdata'], {
      env: { ...env, ...overrides }, encoding: 'utf8', timeout: 5000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.match(result.stderr, message);
  }
});

test('uses secure cookies behind the shared HTTPS proxy without using forwarded IPs for the login limit', async (t) => {
  const publicOrigin = new URL('https://demo.example.test');
  const { origin } = await startApp(t, { origin: publicOrigin, behindSharedProxy: true });
  const errors = t.mock.method(console, 'error', () => {});
  const send = (path, ip, fields) => fetch(new URL(path, origin), {
    method: 'POST',
    redirect: 'manual',
    headers: { origin: publicOrigin.origin, 'x-forwarded-for': ip, 'x-forwarded-proto': 'https' },
    body: new URLSearchParams(fields),
  });

  const registration = await expectStatus(await send('/registro', '192.0.2.10', { username: 'ana', password: testPassword }), 303);
  assert.match(registration.headers.get('set-cookie'), /^__Host-ritmo=.*; HttpOnly; Secure; SameSite=Lax$/);

  const retry = await expectStatus(await send('/entrar', '192.0.2.20', { username: 'ana' }), 401);
  assert.match(retry.headers.get('ratelimit'), /; r=18;/);
  assert.deepEqual(errors.mock.calls.map(({ arguments: args }) => args), []);
});

test('migrates pre-existing schedules and persists goals and habit activity across restarts', () => {
  const folder = mkdtempSync(join(tmpdir(), 'ritmo-test-'));
  const file = join(folder, 'test.sqlite');
  try {
    const legacy = new DatabaseSync(file);
    try {
      legacy.exec(`
        CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE, password_digest TEXT NOT NULL) STRICT;
        CREATE TABLE habits (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), title TEXT NOT NULL, starts_on TEXT NOT NULL) STRICT;
        CREATE TABLE habit_schedules (
          habit_id INTEGER NOT NULL REFERENCES habits(id), week_start TEXT NOT NULL,
          cadence TEXT NOT NULL CHECK (cadence IN ('daily', 'weekly')), PRIMARY KEY (habit_id, week_start)
        ) STRICT;
        CREATE TABLE check_ins (
          habit_id INTEGER NOT NULL REFERENCES habits(id), period_start TEXT NOT NULL,
          status TEXT NOT NULL, PRIMARY KEY (habit_id, period_start)
        ) STRICT;
        INSERT INTO users VALUES (1, 'ana', 'unused-in-storage-test');
        INSERT INTO habits VALUES (2, 1, 'Leer', '2027-01-06');
        INSERT INTO habit_schedules VALUES (2, '2027-01-04', 'daily'), (2, '2027-01-11', 'weekly');
        INSERT INTO check_ins VALUES (2, '2027-01-06', 'partial');
      `);
    } finally {
      legacy.close();
    }
    const migrated = new Store(file);
    let goalId;
    try {
      assert.equal(migrated.setHabitActivity(1, 2, '2027-01-08', 'archived'), true);
      goalId = migrated.saveGoal(1, null, { kind: 'numeric', year: 2027, title: 'Leer libros', unit: 'libros', target: 20, milestones: [5, 10] });
      assert.equal(migrated.linkGoalHabit(1, goalId, 2), true);
      assert.equal(migrated.setGoalProgress(1, goalId, 5), true);
    } finally {
      migrated.close();
    }
    const reopened = new Store(file);
    try {
      assert.deepEqual(reopened.checkInsThrough(1, '2027-01-06'), [
        { habitId: 2, periodStart: '2027-01-06', status: 'partial' },
      ]);
      assert.equal(reopened.habitOnDay(1, 2, '2027-01-08').dayMask, 127);
      assert.equal(reopened.habitOnDay(1, 2, '2027-01-11').cadence, 'weekly');
      assert.equal(reopened.habitOnDay(1, 2, '2027-01-11').weeklyTarget, null);
      assert.deepEqual(reopened.activitiesBetween(1, '2027-01-11', '2027-01-11'), [
        { habitId: 2, startsOn: '2027-01-08', state: 'archived' },
      ]);
      assert.equal(reopened.goalFor(1, goalId).amount, 5);
      assert.deepEqual(reopened.goalMilestones(1, goalId), [5, 10]);
      assert.deepEqual(reopened.goalHabitIds(1, goalId), new Set([2]));
    } finally {
      reopened.close();
    }
  } finally {
    unlinkSync(file);
    rmdirSync(folder);
  }
});

test('migrates existing version-1 goals and keeps new goal states across a restart', () => {
  const folder = mkdtempSync(join(tmpdir(), 'ritmo-goals-'));
  const file = join(folder, 'test.sqlite');
  try {
    const legacy = new DatabaseSync(file);
    try {
      legacy.exec(`
        CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE, password_digest TEXT NOT NULL) STRICT;
        CREATE TABLE habits (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), title TEXT NOT NULL, starts_on TEXT NOT NULL) STRICT;
        CREATE TABLE goals (
          id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), year INTEGER NOT NULL,
          title TEXT NOT NULL, unit TEXT NOT NULL, target INTEGER NOT NULL, amount INTEGER NOT NULL DEFAULT 0
        ) STRICT;
        CREATE TABLE goal_milestones (
          goal_id INTEGER NOT NULL REFERENCES goals(id), threshold INTEGER NOT NULL, PRIMARY KEY (goal_id, threshold)
        ) STRICT;
        CREATE TABLE goal_habits (
          goal_id INTEGER NOT NULL REFERENCES goals(id), habit_id INTEGER NOT NULL REFERENCES habits(id), PRIMARY KEY (goal_id, habit_id)
        ) STRICT;
        INSERT INTO users VALUES (1, 'ana', 'unused-in-storage-test');
        INSERT INTO habits VALUES (2, 1, 'Leer', '2027-01-06');
        INSERT INTO goals VALUES (9, 1, 2027, 'Leer libros', 'libros', 20, 7);
        INSERT INTO goal_milestones VALUES (9, 5), (9, 10);
        INSERT INTO goal_habits VALUES (9, 2);
        PRAGMA user_version = 1;
      `);
    } finally {
      legacy.close();
    }

    const migrated = new Store(file);
    let tripId;
    let checklistId;
    try {
      tripId = migrated.saveGoal(1, null, { kind: 'simple', year: 2027, title: 'Viajar a Colombia' });
      assert.equal(migrated.setGoalCompletion(1, tripId, true), true);
      checklistId = migrated.saveGoal(1, null, {
        kind: 'checklist', year: 2027, title: 'Graduarme',
        steps: [{ id: null, title: 'Terminar exámenes' }, { id: null, title: 'Hacer la tesis' }],
      });
      const ids = migrated.goalSteps(1, checklistId).map((step) => step.id);
      assert.equal(migrated.setGoalStepsProgress(1, checklistId, ids, new Set([ids[0]])), true);
    } finally {
      migrated.close();
    }

    const reopened = new Store(file);
    try {
      assert.deepEqual(reopened.goalFor(1, 9), {
        id: 9, year: 2027, title: 'Leer libros', kind: 'numeric', unit: 'libros', target: 20, amount: 7,
      });
      assert.deepEqual(reopened.goalMilestones(1, 9), [5, 10]);
      assert.deepEqual(reopened.goalHabitIds(1, 9), new Set([2]));
      assert.equal(reopened.goalFor(1, tripId).amount, 1);
      assert.equal(reopened.goalFor(1, checklistId).amount, 1);
      assert.deepEqual(reopened.goalSteps(1, checklistId).map(({ title, done }) => ({ title, done })), [
        { title: 'Terminar exámenes', done: true }, { title: 'Hacer la tesis', done: false },
      ]);
    } finally {
      reopened.close();
    }
  } finally {
    unlinkSync(file);
    rmdirSync(folder);
  }
});
