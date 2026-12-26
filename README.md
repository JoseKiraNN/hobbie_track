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
- **Metas anuales:** crea un objetivo con año, cantidad y unidad, por ejemplo, leer 20 libros. Pon hitos opcionales como 5, 10 y 15, que se marcan al llegar al total indicado. El avance se introduce y se corrige a mano. Puedes vincular hábitos que te ayudan, pero sus registros no suman a la meta. Los hitos y el avance de las metas son privados.
- **Grupo:** cada cuenta puede crear un grupo o unirse a uno por invitación. El código solo lo muestra la cuenta que creó el grupo. Compartir está desactivado por defecto: al activarlo, se muestran al grupo el usuario, el porcentaje de la semana actual y sus totales por estado. No se comparten nombres de hábitos ni registros individuales.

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
