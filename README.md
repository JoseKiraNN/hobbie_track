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
- **Hábitos:** crea un hábito diario o semanal desde cero o a partir de una plantilla editable. Cada día o semana admite un estado: cumplido, a medias o no cumplido. «Sin registro» es un estado distinto de «no cumplido». Puedes volver a una fecha anterior y corregir su estado. «Deshacer» revierte el último cambio de ese día o semana: restaura su estado anterior o lo deja sin registro.
- **Calendario:** las semanas van de lunes a domingo. El cambio de frecuencia se aplica el lunes siguiente y conserva los registros anteriores. Los hábitos cuentan a partir del día en que se crean.
- **Panel:** «Hoy» muestra primero los hábitos pendientes, con sus botones de registro antes del resumen. Usa «Cambiar fecha» para revisar otro día. Cada cuenta tiene un avatar pixelado propio que se mantiene entre sesiones. El porcentaje usa los periodos transcurridos de la semana mostrada: completo vale 1, a medias vale 0,5 y los demás estados valen 0. Las fechas futuras no cuentan. Al desplegar el progreso de un hábito, el color de su barra refleja el estado del día o de la semana seleccionada.
- **Mapa:** abre «Mapa anual» y elige el año completo o un mes, con todos tus hábitos o solo uno. «Ir a hoy» abre el mes actual y resalta la fecha sin cambiar el hábito seleccionado. Los diarios ocupan una casilla por día y los semanales una por semana. Si una semana cruza de mes o año, el mismo registro puede verse en ambas vistas sin duplicarse dentro de una. Selecciona una casilla activa para abrir su registro. El mapa y la comparación de las últimas cuatro semanas hasta el último día transcurrido de la vista son privados.
- **Grupo:** cada cuenta puede crear un grupo o unirse a uno por invitación. El código solo lo muestra la cuenta que creó el grupo. Compartir está desactivado por defecto: al activarlo, se muestran al grupo el usuario, el porcentaje de la semana actual y sus totales por estado. No se comparten nombres de hábitos ni registros individuales.

Las metas con hitos quedan fuera de esta primera versión.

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

Para usarlo desde distintos equipos se necesita hospedar una única instancia detrás de HTTPS, con almacenamiento persistente y `APP_ORIGIN` configurado con el dominio HTTPS. No se incluye un servicio de alojamiento ni recuperación de contraseña.
