import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmdirSync, unlinkSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createApp } from '../dist/app.js';
import { Store } from '../dist/store.js';

const testPassword = 'frase-solo-de-prueba';

async function startApp(t) {
  const store = new Store(':memory:');
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = new URL(`http://127.0.0.1:${server.address().port}`);
  let now = new Date('2027-01-06T12:00:00Z');
  server.on('request', createApp(store, { origin, timeZone: 'UTC', now: () => now }));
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

async function createHabit(client, title, cadence) {
  const response = await expectStatus(await client.post('/habitos', { title, cadence }), 303);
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
  await expectStatus(await owner.post(`/habitos/${habit}/registro`, { day: '2027-01-06', status: 'done' }), 404);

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

test('keeps check-ins after closing and reopening the database', () => {
  const folder = mkdtempSync(join(tmpdir(), 'ritmo-test-'));
  const file = join(folder, 'test.sqlite');
  try {
    const first = new Store(file);
    let userId;
    let habitId;
    try {
      userId = first.createUser('ana', 'unused-in-storage-test').id;
      habitId = first.createHabit(userId, 'Leer', 'daily', '2027-01-06');
      assert.equal(first.recordCheckIn(userId, habitId, '2027-01-06', 'partial'), true);
    } finally {
      first.close();
    }
    const reopened = new Store(file);
    try {
      assert.deepEqual(reopened.checkInsThrough(userId, '2027-01-06'), [
        { habitId, periodStart: '2027-01-06', status: 'partial' },
      ]);
    } finally {
      reopened.close();
    }
  } finally {
    unlinkSync(file);
    rmdirSync(folder);
  }
});
