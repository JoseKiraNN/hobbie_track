import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { appName, createApp } from './app.ts';
import { Store } from './store.ts';

const port = Number(process.env.PORT ?? '3000');
const host = process.env.APP_HOST ?? '127.0.0.1';
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT debe ser un puerto entre 1 y 65535.');

const origin = new URL(process.env.APP_ORIGIN ?? `http://127.0.0.1:${port}`);
const loopback = ['localhost', '127.0.0.1', '::1'];
if (
  origin.href !== `${origin.origin}/` ||
  (origin.protocol !== 'https:' && origin.protocol !== 'http:')
) throw new Error('APP_ORIGIN debe ser un origen HTTP(S) sin ruta ni credenciales.');
if (origin.protocol === 'http:' && (!loopback.includes(origin.hostname.replace(/^\[|\]$/g, '')) || !loopback.includes(host))) {
  throw new Error('Se requiere HTTPS para usar la aplicación fuera del equipo local.');
}

const localData = process.env.LOCALAPPDATA ?? process.env.XDG_DATA_HOME ?? resolve(homedir(), '.local', 'share');
const configuredDb = process.env.APP_DB ?? resolve(localData, 'ritmo-2027', 'ritmo.sqlite');
const filename = configuredDb === ':memory:' ? configuredDb : resolve(configuredDb);
const timeZone = process.env.APP_TIME_ZONE ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
if (filename !== ':memory:') mkdirSync(dirname(filename), { recursive: true });

const store = new Store(filename);
const adminUsername = process.env.ADMIN_USERNAME?.trim().toLowerCase();
const app = createApp(store, { origin, timeZone, adminUsername });
const server = app.listen(port, host, () => console.log(`${appName}: ${origin.origin}`));
server.on('error', (error) => {
  console.error(`No se pudo iniciar ${appName}:`, error);
  store.close();
  process.exitCode = 1;
});

process.once('SIGINT', () => server.close(() => store.close()));
process.once('SIGTERM', () => server.close(() => store.close()));
