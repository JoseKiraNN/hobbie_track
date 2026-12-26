import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { appName, createApp } from './app.ts';
import { Store } from './store.ts';

const alwaysdata = process.argv[2] === '--alwaysdata';
const env = process.env;
const port = Number(env.PORT ?? (alwaysdata ? 0 : 3000));
const host = alwaysdata ? env.IP || env.HOST : env.APP_HOST ?? '127.0.0.1';
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT debe ser un puerto entre 1 y 65535.');
if (!host) throw new Error(alwaysdata ? 'Falta la dirección IP o HOST que asigna Alwaysdata.' : 'APP_HOST no puede estar vacío.');

if (alwaysdata && !env.APP_ORIGIN) throw new Error('Configura APP_ORIGIN con la dirección HTTPS del sitio en Alwaysdata.');
const origin = new URL(env.APP_ORIGIN ?? `http://127.0.0.1:${port}`);
const loopback = ['localhost', '127.0.0.1', '::1'];
if (
  origin.href !== `${origin.origin}/` ||
  (origin.protocol !== 'https:' && origin.protocol !== 'http:')
) throw new Error('APP_ORIGIN debe ser un origen HTTP(S) sin ruta ni credenciales.');
if (origin.protocol === 'http:' && (alwaysdata || !loopback.includes(origin.hostname.replace(/^\[|\]$/g, '')) || !loopback.includes(host))) {
  throw new Error('Se requiere HTTPS para usar la aplicación fuera del equipo local.');
}

const homeData = resolve(homedir(), '.local', 'share');
const localData = alwaysdata ? homeData : env.LOCALAPPDATA ?? env.XDG_DATA_HOME ?? homeData;
const configuredDb = env.APP_DB ?? resolve(localData, 'ritmo-2027', 'ritmo.sqlite');
const filename = configuredDb === ':memory:' ? configuredDb : resolve(configuredDb);
if (alwaysdata) {
  if (!isAbsolute(configuredDb)) throw new Error('APP_DB debe ser una ruta absoluta a un archivo persistente en Alwaysdata.');
  const fromApp = relative(resolve(import.meta.dirname, '..'), filename);
  if (!isAbsolute(fromApp) && fromApp !== '..' && !fromApp.startsWith(`..${sep}`)) {
    throw new Error('APP_DB debe estar fuera de la carpeta de la aplicación en Alwaysdata.');
  }
  if (process.platform !== 'win32') process.umask(0o077);
}
const timeZone = env.APP_TIME_ZONE ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
if (filename !== ':memory:') mkdirSync(dirname(filename), { recursive: true });

const store = new Store(filename);
const adminUsername = env.ADMIN_USERNAME?.trim().toLowerCase();
const app = createApp(store, { origin, timeZone, adminUsername, behindSharedProxy: alwaysdata });
const server = app.listen(port, host, () => console.log(`${appName}: ${origin.origin}`));
server.on('error', (error) => {
  console.error(`No se pudo iniciar ${appName}:`, error);
  store.close();
  process.exitCode = 1;
});

process.once('SIGINT', () => server.close(() => store.close()));
process.once('SIGTERM', () => server.close(() => store.close()));
