# Electric_bot — Panel (Telegram Web App)

Panel web del estado eléctrico que vigila **Electric_bot**: por canal
(La Habana, Sancti Spíritus, Granma) y circuito, muestra si hay luz,
desde cuándo, el balance de las últimas 24 h y los últimos eventos.

Está pensado para abrirse **desde Telegram** como Web App (botón de
menú del bot), pero también funciona en un navegador normal. Sin
build step ni npm: todo por CDN (Tailwind CSS navegador, ECharts y
Lucide vía jsDelivr), listo para **GitHub Pages** (repo público
`Geo9415/electric-bot-panel`). Si un CDN de gráficos/iconos falla, la
página sigue mostrando estado, balance de 24 h y eventos sin gráficos.

Interfaz v2 (dashboard): en escritorio, sidebar con logo
(`assets/logo.png`, opcional: si falta, se oculta sin romper el
layout), navegación a Dashboard y a cada circuito y estado «En línea»;
en móvil (Telegram), cabecera compacta y navegación inferior fija.
Vistas simples sin router: Dashboard (KPIs, «Estado de cada circuito»
—un carril por circuito visible con su color, step y rangos
24h/48h/7d—, Mapa de Circuitos con silueta esquemática de
Cuba trazada a mano alzada desde el bbox lon/lat declarado en
`app.js` —sin assets de terceros— y tarjetas con sparkline) y Detalle
por circuito (barra segmentada de 24 h, minutos sin luz por día,
cortes en 24 h y últimos eventos).

## Archivos

| Archivo | Qué es |
|---|---|
| `index.html` | Página del panel (carga Telegram, Tailwind, ECharts y Lucide por CDN, sin build). |
| `style.css` | Variables `--tg-theme-*` de Telegram y componentes propios (sidebar, mapa, barra 24 h, tarjetas) para degradar sin CDN. |
| `app.js` | Lee `data.json` sin caché, pinta Dashboard y detalle por circuito (KPIs, ECharts, mapa, sparklines) y estados de carga/error. |
| `assets/` | `logo.png` del dueño (opcional; si no está, el `<img>` se oculta). |
| `exportar_panel.py` | Exportador (solo stdlib) que genera `data.json` desde las bases del bot. |
| `data.json` | Foto del estado, generada por el exportador. Se commitea: GitHub Pages lo sirve tal cual. |

## Cómo se genera `data.json`

En el VPS, junto a Electric_bot, hay un clon de este repo. Un cron
periódico ejecuta el exportador contra las bases del bot y publica el
resultado:

```bash
cd ~/electric-bot-panel
python3 exportar_panel.py \
  --db-dir ~/electric_bot/db \
  --config-dir ~/electric_bot/config \
  --salida data.json
git add data.json
git commit -m "Datos del panel: $(date -u +%FT%TZ)" && git push
```

`exportar_panel.py` es **solo lectura** sobre SQLite (`mode=ro`): abre
`canal_<clave>.db` de cada canal, lee la tabla `eventos` y escribe
`data.json` de forma atómica (temporal + `os.replace`), así una
lectura del panel nunca ve un JSON a medias. No importa ningún módulo
de Electric_bot.

- `--simular`: imprime el JSON por stdout sin escribir nada.
- `--bot-db`: base de usuarios/suscripciones del bot para el campo
  `suscripciones` (defecto: `<db-dir>/bot.db`; si no existe, `{}`).
- Circuitos y nombres salen de `config/*.json` (`clave`, `nombre`,
  `senales[].clave/nombre`); sin config, usa los de reserva:
  habana → A800, sierpe → C50, une → MV.
- Estado: el tipo del último evento (`CORTE` → `sin_luz`,
  `RESTABLECIMIENTO` → `con_luz`, sin eventos → `desconocido`);
  `duracion_min` = minutos desde ese evento hasta el momento de la
  exportación.
- `ultimas_24h`: solapa los intervalos `CORTE→RESTABLECIMIENTO` con
  las últimas 24 h; `null` si no hay eventos (o ningún corte: el
  tiempo previo al primer corte es desconocido y no se inventa).
- Correcciones y eventos retroactivos (horario manual/ediciones del
  canal en el bot): cada exportación reordena los eventos por
  `(momento_utc, id)` y recalcula intervalos, `ultimas_24h`,
  `serie_24h`, `dias_7`, series 7d y calendario desde `momento_utc`;
  un evento corregido o insertado con momento pasado se refleja en
  el siguiente snapshot. `ultimos_eventos[].duracion_min` se copia de
  la DB (el bot lo recalcula al corregir).
- Campos v2 (añadidos; todos los de v1 quedan intactos):
  `cortes_24h` (nº de `CORTE` en las últimas 24 h), `serie_24h`
  (24 valores cronológicos: minutos sin luz por hora; su suma coincide
  con `ultimas_24h.sin_luz_min`), `dias_7` (7 buckets de 24 h hacia
  atrás `{inicio, sin_luz_min, con_luz_min}`), `ultimos_eventos` hasta
  10, y a nivel global `series_7d` (336 puntos cada 30 min durante 7
  días `{t, en_servicio, con_apagon, desconocido}`; el estado de cada
  circuito en t es su último evento ≤ t y la suma por punto es el nº
  de circuitos). El gráfico principal dibuja un carril por circuito
  **visible** con su color estable (`CIRCUIT_COLORS` en `app.js`:
  A800 azul, C50 violeta —única señal de Sierpe; su rótulo visible es
  «La Sierpe-Sancti Spíritus» vía `nombre_visible`—, P314+P319 rosa
  (vigilancia combinada de La Habana),
  MV ámbar, paleta de reserva cíclica por hash
  de la clave para claves futuras), función escalón (`step: "end"`):
  línea tenue cerca de la base de su carril con luz, banda intensa de
  color a todo el ancho del carril durante el apagón y
  hueco (`null`) en desconocido; ya no usa la serie global agregada
  (que queda en el JSON por compatibilidad). Los sparklines de las
  tarjetas usan el color del circuito (área más intensa en apagón
  actual) sobre `serie_24h`.
- Fusión de señales (genérica, solo si la config la pide): si
  `config/<canal>.json` trae `"unificar": true` y `"nombre_unificado"`,
  todas sus señales se exportan como UN solo circuito (clave de la
  primera señal, nombre unificado). Su estado e intervalos salen del
  flujo **último-evento-manda** (eventos ordenados por
  `(momento_utc, id)`; manda el tipo del evento más reciente, igual
  que en el bot: un `RESTABLECIMIENTO` de una señal cierra un corte
  abierto por otra). `ultimos_eventos` mezcla las señales (tope 10)
  y cada evento lleva `"circuito"` con su clave de origen; la serie
  global cuenta el fusionado como 1 circuito. En la config actual
  Sierpe NO fusiona: vigila solo C50, exportado como circuito normal.
- Vigilancias combinadas: `config/<canal>.json` puede traer
  `vigilancias` (p. ej. `{"clave": "P314+P319", "nombre": "P314 + P319",
  "circuitos": ["P314", "P319"]}`). Cada vigilancia se exporta como **un
  circuito más** con su propia clave (`P314+P319`), usando los eventos
  combinados que el bot guarda en `eventos` bajo esa clave. Su
  `nombre_visible` sale del `nombre` de la vigilancia (`NOMBRES_VISIBLE`
  incluye `P314+P319` → «P314 + P319»). Las suscripciones del bot a
  `canal/<clave_vigilancia>` resuelven a ese circuito, y solo aparece
  en el filtro de quien la tenga suscrita: es una señal virtual solo
  para suscritos y el dueño no la ve salvo suscripción explícita (no
  entra en su lista automática de circuitos señal). La vigilancia de
  La Habana no tiene pin propio en el mapa (misma zona que A800).
- Campos v3 (aditivos y retrocompatibles: los anteriores quedan
  intactos y el frontend degrada si faltan): por circuito,
  `promedio_apagon_min_24h` y `promedio_apagon_min_7d` (media entera
  de la duración de los intervalos **cerrados** que terminan dentro de
  las últimas 24 h / 7 d; `null` si no hay ninguno) y `calendario_28d`
  (matriz 7×6 Lun..Dom × bloques 00–04…20–24 en hora Cuba UTC−4 con
  % de tiempo sin luz de las últimas 4 semanas, 0–100 entero o `null`;
  el denominador es el tiempo observado de la celda: el anterior al
  primer evento del circuito no cuenta; sin observación en la celda,
  `null`).
- `nombre_visible` (retrocompatible: se añade por circuito sin tocar
  ningún campo anterior): nombre visible uniforme que el panel muestra
  como título en tarjetas, navegación lateral e inferior, pines del
  mapa, carriles y leyenda de los gráficos y cabecera del detalle.
  Mapa exacto por clave de circuito: `A800` →
  «A800-La Habana», `C50` → «La Sierpe-Sancti Spíritus» (C50 es la
  única señal actual de Sierpe) y `MV` → «Montes Verdes-Granma». Toda clave futura fuera del mapa conserva tal
  cual su nombre de config (el campo `nombre`). El frontend usa
  `nombre_visible` y degrada a `nombre` si un JSON anterior no lo trae;
  la `clave` sigue siendo interna (ids, colores, suscripciones) y nunca
  se muestra sola como título. En los pines, la línea de provincia solo
  aparece si el nombre visible no la duplica ya.
- Campos añadidos (retrocompatibles: los v1/v2 anteriores quedan
  intactos): por circuito, `serie_7d` (336 puntos `{t, estado}` cada
  30 min en la misma ventana que la global; estado
  `con_luz`/`sin_luz`/`desconocido`, con eventos sintéticos de
  último-evento-manda si hay fusión);
  y a nivel global, `suscripciones`
  (`{"<sha256_hex(str(user_id))>": ["habana/A800", "sierpe/C50"]}`,
  claves ya resueltas como `canal/clave_principal`; el rol `owner`
  queda suscrito automáticamente a todos los circuitos señal, pero a
  las vigilancias combinadas solo con suscripción explícita en el bot).
  Sin `bot.db`, `{}`.
- El frontend, abierto desde Telegram, calcula el mismo sha256 de su
  user_id y, si tiene entrada, muestra **solo** sus circuitos (KPIs,
  navegación, tarjetas, mapa e historial en carriles por circuito
  con la `serie_7d` de los visibles); sin identidad muestra todo con una nota al pie, y
  sin suscripciones muestra el estado vacío. Es un filtro de
  **presentación**: `data.json` sigue siendo público y completo
  (incluye `suscripciones` hasheadas, nunca user_id en claro).

### Contrato de datos

```json
{
  "generado_en": "<ISO8601 UTC>",
  "fuente": "Electric_bot · VPS",
  "canales": [
    {"clave": "habana", "nombre": "La Habana", "circuitos": [
      {"clave": "A800", "nombre": "Circuito A800",
       "nombre_visible": "A800-La Habana",
       "estado": "sin_luz",
       "desde": "<ISO8601 UTC>",
       "duracion_min": 123,
       "ultimas_24h": {"con_luz_min": 1100, "sin_luz_min": 340},
       "ultimos_eventos": [
         {"tipo": "CORTE", "momento": "<ISO8601 UTC>",
          "duracion_min": null, "origen": "canal"}
       ],
       "cortes_24h": 2,
       "serie_24h": [0, 0, "… (24 valores)"],
       "dias_7": [
         {"inicio": "<ISO8601 UTC>", "sin_luz_min": 600, "con_luz_min": 840}
       ],
       "serie_7d": [
         {"t": "<ISO8601 UTC>", "estado": "con_luz"}
       ],
       "promedio_apagon_min_24h": 345,
       "promedio_apagon_min_7d": 412,
       "calendario_28d": [
         [12, 0, "… (7 filas Lun..Dom × 6 bloques; entero 0–100 o null)"]
       ]}
    ]}
  ],
  "series_7d": [
    {"t": "<ISO8601 UTC>", "en_servicio": 2, "con_apagon": 2, "desconocido": 0}
  ],
  "suscripciones": {
    "<64 hex = sha256(str(user_id))>": ["habana/A800", "sierpe/C50"]
  }
}
```

## Actualización automática en el VPS (cron + git)

El flujo completo, con un clon SSH (clave del servidor) o token:

```bash
# Una sola vez: clonar el panel en el VPS y activar Pages en GitHub
# (Settings → Pages → rama main, raíz). El repo es público.
git clone git@github.com:Geo9415/electric-bot-panel.git ~/electric-bot-panel

# Cron cada 10 minutos (crontab -e), sin solapes gracias a flock:
*/10 * * * * flock -n /tmp/panel.lock sh -c 'cd ~/electric-bot-panel && python3 exportar_panel.py --db-dir ~/electric_bot/db --config-dir ~/electric_bot/config --salida data.json && git add data.json && git commit -m "Datos del panel" && git push --quiet'
```

Notas de seguridad:

- **Ningún secreto va al repo.** La clave SSH (o el token) vive solo
  en el VPS, fuera del repo: clave ed25519 en `~/.ssh` del usuario
  `geo` (preferido), o credencial HTTPS en `~/.git-credentials`
  con permisos `600`. Nunca se escribe en scripts versionados ni en
  el `crontab` si se comparte.
- Si no hubo cambios en el minuto del cron (mismo minuto de
  generación), `git commit` no falla el flujo de forma visible;
  el `&&` simplemente no publica nada nuevo ese ciclo.
- GitHub Pages puede tardar ~1 min en reflejar el push nuevo; el
  panel pide `data.json` con `cache: "no-store"` y `?t=<timestamp>`,
  así que en cuanto Pages sirva la versión nueva, se ve.

## Abrirlo desde Telegram (botón de menú)

1. Habla con **@BotFather** → `/mybots` → elige el bot de
   Electric_bot → **Bot Settings** → **Menu Button** →
   *Configure menu button*.
2. Pega la URL pública del panel:
   `https://geo9415.github.io/electric-bot-panel/`
   (y un texto opcional, p. ej. «⚡ Estado eléctrico»).
3. Desde el chat con el bot, el botón de menú abre la Web App.
   El dueño puede además fijar el enlace donde prefiera.

Fuera de Telegram, la misma URL se abre en el navegador: el panel
detecta que no hay `Telegram.WebApp` y usa los colores de reserva
de `style.css`.

## Desarrollo local

```bash
python3 exportar_panel.py --simular   # ver el JSON sin escribir
python3 -m http.server 8000           # abrir http://localhost:8000
```

Para probar contra unas bases concretas (p. ej. una copia):

```bash
python3 exportar_panel.py --db-dir /ruta/db --config-dir /ruta/config
```
