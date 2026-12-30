# Día a Bit

Una web de estética retro pixel para llevar el seguimiento de hábitos con amigos. La primera versión incluye cuentas, registro diario y semanal, un panel personal y resúmenes de grupo opcionales.

## Iniciar en local

Requiere Node.js 24 o posterior y npm. No hace falta instalar una base de datos aparte.

```powershell
npm ci
npm run dev
```

Abre <http://127.0.0.1:3000> y crea una cuenta. Para probar el flujo de grupo, crea una segunda cuenta en otro perfil o en una ventana privada. El servidor local no es accesible desde otros equipos.

```powershell
npm test
npm run build
npm start
```

`npm test` compila y ejecuta las pruebas. `npm start` sirve la compilación; detén el servidor de desarrollo antes si ambos usan el mismo puerto.

## Cómo funciona

- **Cuentas:** cada persona se registra con un nombre de usuario y una contraseña de 6 a 128 caracteres, sin correo. Se guarda un hash de la contraseña, no la contraseña original. Los hábitos y registros pertenecen a la cuenta que los creó.
- **Hábitos:** elige diario, semanal, días concretos o varias veces por semana. En «Gestionar hábitos» puedes pausar, archivar y reactivar sin perder el historial. La pausa y el archivo quitan el hábito de «Hoy» desde ese día, pero conservan cualquier registro ya guardado. «Deshacer» restaura el estado anterior de un registro o lo deja sin registrar.
- **Calendario:** las semanas van de lunes a domingo. Los cambios de frecuencia, días u objetivo se aplican el lunes siguiente. Para «3 veces por semana», cuentan tres días distintos marcados «Cumplido»; «A medias» no suma un día. Al cerrar la semana, si no se alcanzó el objetivo, se marca «No cumplido» cuando hubo registros o «Sin registro» si no los hubo. Si no hubo suficientes días activos para alcanzar el objetivo por alta, pausa o archivo, la semana no penaliza.
- **Panel:** «Hoy» muestra primero los hábitos pendientes, con sus botones de registro antes del resumen. Usa «Cambiar fecha» para revisar otro día. El porcentaje solo usa periodos evaluados: completo vale 1, a medias vale 0,5 y «no cumplido» y «sin registro» valen 0. Un hábito semanal sin marcar o un objetivo de varias veces todavía abierto queda pendiente y no baja el porcentaje. Los días futuros o no previstos tampoco cuentan.
- **Mapa:** elige el año completo o un mes, con todos tus hábitos o solo uno. «Ir a hoy» abre el mes actual sin cambiar el filtro. Los objetivos semanales tienen su propia fila; para los hábitos de varias veces, el mapa muestra también cada registro diario sin contarlo dos veces en el porcentaje. Si una semana cruza de mes o año, puede verse en ambas vistas. El mapa y la comparación de las últimas cuatro semanas son privados.
- **Metas anuales:** elige entre una meta **cuantificable** (leer 20 libros, con hitos opcionales como 5, 10 y 15), **una casilla** (viajar a Colombia) o una **lista de pasos** (graduarte: terminar exámenes, hacer la tesis e ir a la ceremonia). Guarda el total o marca y desmarca las casillas para corregir el avance. Una lista se completa cuando marcas todos sus pasos. Puedes vincular hábitos que te ayudan, pero sus registros no cambian el avance. Las metas son privadas.
- **Grupo:** cada cuenta puede crear un grupo o unirse a uno por invitación. El código solo lo muestra la cuenta que creó el grupo. Compartir está desactivado por defecto: al activarlo, se muestran al grupo el usuario, el porcentaje de la semana actual y sus totales por estado. No se comparten nombres de hábitos ni registros individuales.

## Club de lectura

- Cada grupo tiene su propio club. Sus miembros pueden proponer libros y cambiar su voto entre las propuestas abiertas de un mismo mes. Quien creó el grupo elige y cierra las lecturas. Solo hay una abierta a la vez. Las portadas son opcionales y se sirven desde la propia aplicación.
- Guarda tu avance para apuntarte a la lectura. El club ve tu estado y tu página, pero no tus hábitos ni tus metas privadas. El porcentaje del club es la media de los participantes. Al cerrar la lectura se conserva su avance y se puede seguir comentando y valorando. Los spoilers solo se muestran cuando eliges revelarlos.
- El plazo de cada libro aparece junto a las metas mensuales y anuales. Para esas metas, un libro cuenta en el mes en que se cierra si al menos un miembro lo terminó. En **Metas** puedes crear una meta privada automática que cuenta los libros del club que terminas durante el año elegido. Puedes vincularle un hábito de lectura igual que a otras metas; no se crean ni modifican registros de hábitos automáticamente.
- **Estadísticas** muestra tus libros terminados por año (2027 por defecto), las páginas registradas a lo largo del tiempo y los totales y las valoraciones del grupo. Las páginas se cuentan una vez por lector y libro; las correcciones ajustan el total. El libro más popular es el de mayor valoración media, con el número de valoraciones como desempate.

## Datos y configuración

Los datos se guardan en un archivo SQLite en `%LOCALAPPDATA%\ritmo-2027\ritmo.sqlite` en Windows, o en `ritmo-2027\ritmo.sqlite` dentro de `$XDG_DATA_HOME` (por defecto, `~\.local\share`) en otros sistemas. El cambio de nombre no modifica esta ruta. Conserva ese archivo fuera del repositorio y de carpetas sincronizadas. Para hacer una copia de seguridad del archivo, detén primero el servidor.

| Variable | Uso |
| --- | --- |
| `PORT` | Puerto del proceso. Por defecto, `3000`. |
| `APP_HOST` | Interfaz de escucha. Por defecto, `127.0.0.1`. |
| `APP_ORIGIN` | Origen exacto que abrirá el navegador. Por defecto, `http://127.0.0.1:<PORT>`. Usa el mismo origen al enviar formularios y configura HTTPS fuera del equipo local. |
| `APP_TIME_ZONE` | Zona horaria IANA común al grupo, por ejemplo `Europe/Madrid`. Por defecto, la del equipo. |
| `APP_DB` | Ruta alternativa de SQLite. `:memory:` sirve para pruebas y no conserva datos. |
| `ADMIN_USERNAME` | Nombre de usuario de la cuenta que puede abrir `/admin` y ver la lista de cuentas. Sin configurar, el panel no está disponible. |

Para activar el panel local en PowerShell, configura `ADMIN_USERNAME` con una cuenta ya creada antes de iniciar la app, por ejemplo:

```powershell
$env:ADMIN_USERNAME = "tu_usuario"
npm run dev
```

El panel solo muestra nombres de usuario e identificadores; no muestra contraseñas. Las contraseñas se almacenan como hashes no reversibles.

## Publicar en Alwaysdata Free

El plan [Alwaysdata Free](https://www.alwaysdata.com/en/offers/) admite sitios Node.js de uso personal en el dominio `TU_CUENTA.alwaysdata.net`. No necesitas una base de datos externa.

1. **Prepara la versión** desde la carpeta del proyecto en PowerShell. El paquete incluye la app compilada, no tus cuentas ni registros:

   ```powershell
   npm.cmd run build
   if ($LASTEXITCODE -eq 0) {
     tar.exe -czf dia-a-bit-alwaysdata.tar.gz package.json package-lock.json dist public views
   }
   ```

2. **Sube el paquete por SFTP** a una carpeta `dia-a-bit` dentro de tu cuenta. Accede por SSH y ejecuta allí:

   ```sh
   cd "$HOME/dia-a-bit" && tar -xzf dia-a-bit-alwaysdata.tar.gz
   ```

   Si el paquete ya incluye `node_modules`, no necesitas instalar nada. Si lo generaste en el paso 1, instala las dependencias de producción desde npm público:

   ```sh
   NODEJS_VERSION=24 npm ci --omit=dev --registry=https://registry.npmjs.org/
   ```

   El archivo de bloqueo conserva las versiones y sus hashes de integridad sin fijar un registro privado, como Artifactory.

3. En **Web → Sites** crea o edita un [sitio Node.js](https://help.alwaysdata.com/en/docs/web-hosting/languages/nodejs/configuration/) para `TU_CUENTA.alwaysdata.net`. Activa **Force HTTPS** en la pestaña SSL. Pega este comando en **Command**, cambiando `TU_CUENTA` por el nombre real en ambos lugares:

   ```sh
   env NODEJS_VERSION=24 NODE_ENV=production UV_THREADPOOL_SIZE=1 APP_ORIGIN=https://TU_CUENTA.alwaysdata.net node /home/TU_CUENTA/dia-a-bit/dist/index.js --alwaysdata
   ```

   No fijes `APP_HOST` ni `PORT`: el proceso usa la IP y el puerto del sitio. `UV_THREADPOOL_SIZE=1` evita ejecutar varios cálculos de contraseña en paralelo con la RAM del plan gratuito. Puedes añadir `APP_TIME_ZONE=Europe/Madrid` después de `env` si esa es la zona del grupo.

4. **Comprueba la persistencia:** abre la URL HTTPS, crea una cuenta y registra un hábito. Reinicia el sitio desde el panel de Alwaysdata y verifica que la cuenta y el registro siguen disponibles. Después comparte el enlace y el código del grupo con tus amigos.

El archivo se guarda por defecto en `$HOME/.local/share/ritmo-2027/ritmo.sqlite`. Si usas `APP_DB`, especifica una ruta absoluta y persistente fuera de la carpeta de la app. Para mover tus datos locales, detén primero la app local y sube su archivo SQLite por SFTP a esa ruta privada **antes del primer arranque**. No lo incluyas en el paquete ni sobrescribas una base del servidor que ya tenga datos.

Para actualizar, haz primero una copia de la base de datos con el sitio detenido, reemplaza solo los archivos de la aplicación y vuelve a arrancar el sitio con la misma ruta de SQLite. Las migraciones, incluidas las del club de lectura, se aplican automáticamente al arrancar. Las metas existentes conservan su tipo, avance, hitos y hábitos vinculados.

En el alojamiento compartido, los intentos de inicio de sesión y registro a través del proxy comparten un límite de 20 cada 15 minutos. Deja `ADMIN_USERNAME` sin configurar hasta haber creado esa cuenta en el servidor o importado tu base: el código del grupo no restringe el registro de cuentas. No hay recuperación automática de contraseña.
