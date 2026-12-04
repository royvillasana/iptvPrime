# Guía IPTV

App de escritorio para macOS (Tauri 2 + React + shadcn/ui) para ver tus canales IPTV **dentro de la app**
y buscar por **lo que se está transmitiendo ahora**, no solo por nombre de canal.

- **Inicio** (portada): un hero con los eventos deportivos de la guía, en directo y de las próximas 24 h (fútbol,
  básquet, Fórmula 1, tenis…), uno por partido aunque lo den varios canales, con escudos y marcador de ESPN cuando el
  título trae los equipos; rota solo cada 8 s y a la derecha lista lo que viene. De fondo lleva una imagen del
  partido: si está en directo, una captura real de la emisión del canal (`channel_frame`, ffmpeg, caché de 3 min);
  si no, o mientras llega, la imagen del equipo local de TheSportsDB (`sportsdb_team`, fanart o estadio, clave de
  pruebas gratuita). Las tarjetas de "Deportes hoy" llevan la imagen del equipo atenuada. Debajo, filas estilo Netflix:
  **Seguir viendo** (películas y episodios a medias, con su barra de progreso y reanudación en el mismo punto),
  **Canales más vistos** (por tiempo de visionado), **Canales favoritos**, tus listas con películas y series, y
  películas y series añadidas recientemente y por género. El historial se guarda en `history.json` junto a la
  configuración (`history_list`, `history_set`, `history_remove`); los eventos salen de `sports_events`.
- **Avisos en las tarjetas** (idea de los "callouts" de Netflix): "Empieza en 12 min", "Recién empezado",
  "Termina en 8 min" en canales, próximas emisiones y portada, y "Nuevo" en películas y series añadidas en los
  últimos 7 días (`src/lib/callouts.ts`).
- **Recordar**: campana en las próximas emisiones, en la tarjeta del canal ("Después: …") y en el hero de la
  portada. Los recordatorios se guardan en `reminders.json` (`reminders_list/set/remove`); la app comprueba cada
  30 s y 5 minutos antes manda un aviso nativo de macOS (`UNUserNotificationCenter` vía `objc2-user-notifications`;
  la primera vez el sistema pide permiso. El plugin `tauri-plugin-notification` usa la API antigua y en macOS 26 no
  muestra nada) y además un aviso dentro de la app con "Ver ahora" (macOS oculta el del sistema si la app está en
  primer plano). El aviso del sistema lleva el título del programa, el canal como subtítulo, "Empieza en N min ·
  HH:MM – HH:MM" y una imagen: un fotograma de la emisión capturado con ffmpeg en ese momento (máximo 12 s) o, si
  no se consigue, el logo del canal. La portada los muestra en "Tus recordatorios" con cuenta atrás y "En directo",
  y desaparecen al terminar el programa.
- **Parrilla**: la fila del canal que se está reproduciendo se destaca (borde y fondo verdes, "EN REPRODUCCIÓN") y
  se desplaza a la vista al abrirlo.
- **Pluto TV** (opcional, activado por defecto en ⚙︎): el catálogo gratuito y legal de Pluto TV (películas y series con
  anuncios, HLS sin DRM, según el país) se suma a las listas del proveedor en **Películas** y **Series**, con sus categorías
  ("Pluto TV - Acción"…), fichas, temporadas y episodios, y la etiqueta "Pluto TV" en el póster. Sirve para tener
  novedades cuando el proveedor deja de añadir títulos. Sesión anónima (`boot.pluto.tv`), catálogo en caché 1 h; los ids
  van con prefijo `pluto:` y la reproducción usa la URL del stitcher (`vod_url`).
- **Búsqueda con alias**: "psg" encuentra "Paris Saint-Germain" o "Paris SG", "atleti" → "Atlético de Madrid",
  "champions" → "Liga de Campeones", "f1" → "Fórmula 1"… (tabla `ALIASES` en `src-tauri/src/lib.rs`). En **Ahora**, si
  nada coincide en este momento, debajo aparecen los programas que coinciden en las próximas 24 h ("Ahora no, pero más
  tarde sí"). Ojo: la guía de algunos canales (DAZN España) solo trae "Programa por determinar", así que un partido puede
  aparecer únicamente en canales de otros países.
- **Netflix, Disney+ y Crunchyroll dentro de la app**: pestañas de la cabecera (con el icono oficial de cada servicio
  en `src/assets`) que muestran cada plataforma como webview hijo
  dentro de la ventana principal, debajo de la cabecera de la app (`open_platform`, función `unstable` de Tauri:
  `Window::add_child`), con el User-Agent de Safari para que sirvan su reproductor con FairPlay (comprobado: Netflix
  reproduce). La sesión y las cookies persisten entre arranques: inicias sesión una vez. No es un iframe (las
  plataformas lo prohíben), es un navegador dedicado como el de Unite o Flotato. Al cambiar de pestaña el webview se
  oculta (`platform_hide`) y sigue vivo; se recoloca al cambiar el tamaño de la ventana. Las capacidades van por
  webview (`capabilities/default.json` solo para `main`; `platforms.json` solo `platform_report` para los de las
  plataformas), así una web remota nunca puede llamar a otros comandos de la app. Desde la ficha de cualquier película o
  serie, "Netflix" / "Disney+" buscan ese título dentro de la plataforma. Un script inyectado en esas ventanas
  (`PLATFORM_SCRIPT`) lee su fila "Seguir viendo" y la manda a la app (`platform_report`, permitido solo desde esas
  ventanas por `capabilities/platforms.json`); la portada la muestra como "Seguir viendo en Netflix / Disney+" y cada
  tarjeta reanuda en la plataforma (`platforms.json` junto a la configuración). Si Netflix cambia su HTML, la fila deja
  de salir hasta ajustar los selectores del script.
- **Logos de todos los canales**: los canales que la lista trae sin `tvg-logo` (unos 5.800 de 39.700) reciben el logo
  de la base pública [iptv-org](https://github.com/iptv-org/database) por nombre normalizado (sin "|ES|", HD/FHD,
  paréntesis…; primero con país, luego sin él, luego sin el número final: "DAZN LaLiga 3" → "DAZN LaLiga") y, si no
  hay coincidencia, el logo de su cadena. La base se descarga una vez por semana a `logo_db.json` junto a la
  configuración. Las cadenas deportivas de la barra lateral usan un logo de marca fijo (`NETWORK_LOGOS`).
- Lee tu lista M3U y tu guía EPG (XMLTV, `.xml` o `.xml.gz`) directamente del proveedor.
- Búsqueda sin tildes ni mayúsculas: "futbol" encuentra "Fútbol".
- Pestaña **Parrilla**: canales a la izquierda y programas por horas a la derecha, con línea roja de "ahora",
  navegación por días y clic en un canal o programa para reproducirlo.
- Pestañas **Ahora** (lo que se emite en este momento, con descripción, progreso y lo que viene después),
  **Próximas 24 h** (en qué canal y a qué hora empieza algo) y **Canales**.
- Chips con las categorías que se emiten ahora mismo (Deportes, Noticias, Cine…) para filtrar de un clic.
- **Tipos** (barra lateral): filtra los canales en directo por deporte (fútbol, béisbol, básquet, motor…),
  por cadena deportiva (ESPN, DirecTV Sports, TNT Sports, DAZN, Movistar+…), por país y por grupo del proveedor.
  La clasificación sale del nombre del canal y del grupo (`src-tauri/src/lib.rs`, tablas `SPORTS`, `NETWORKS`, `COUNTRIES`).
- **Películas y Series** (listas Xtream): categorías, géneros, búsqueda, orden por fecha de incorporación, año de
  estreno (nuevas o antiguas primero), valoración o nombre, ficha con póster, sinopsis, reparto, dirección, temporadas y
  episodios, y títulos relacionados por reparto y género. Con una clave gratuita de TMDB (⚙︎) se añaden fotos del
  reparto, títulos por actor y películas similares.
- **Fecha de estreno**: las listas del proveedor no la traen, así que la app pide la ficha de cada título en segundo
  plano (4 a la vez), la guarda en `vod_meta.json` junto a la configuración y la fusiona en las listas. Las series toman
  la fecha del primer episodio. Mientras se completa, aparece "Fechas N/total" junto al orden.
- **Una ficha por título**: las versiones del mismo título en distintos idiomas (categorías ESPAÑA/ENGLISH del
  proveedor, mismo `tmdb_id` o mismo nombre) se juntan en una sola ficha con chips de idioma. Al reproducir, el idioma
  aparece como una pista de audio más: cambiarlo salta a la otra versión siguiendo en el mismo punto (ffmpeg arranca
  con `-ss`). En series se empareja el mismo episodio (temporada y número) de cada versión.
- **Subtítulos en español para audio en otro idioma**: si el archivo no trae subtítulos en español, la app los busca
  en OpenSubtitles.com (clave de API + cuenta, en ⚙︎; prefiere "Spanish (LA)", código `ea`) y, como respaldo, en SubDL
  (clave gratuita). Se convierten a WebVTT, se guardan en `subs/` junto a la configuración y se añaden como pista
  "Español (Latino)" al HLS; con audio en inglés se activan solos.
- **Películas MP4 sin convertir**: si el archivo es MP4 con H.264 (o HEVC `hvc1`) y audio AAC/AC3/EAC3/MP3, la app
  no lo convierte: su servidor local lo reenvía tal cual con el User-Agent del proveedor y las peticiones de rango,
  así que WebKit muestra la barra de tiempo real y el salto es instantáneo. Como máximo dos descargas simultáneas al
  proveedor (las demás esperan). Los subtítulos externos van como `<track>`. El resto (MKV, DivX…) sigue por ffmpeg.
- **Modo cine con películas y series**: el panel lateral muestra la ficha (géneros, sinopsis, dirección, reparto) y
  los títulos relacionados en lugar de la lista de canales. La tarjeta con el canal y el programa se muestra al cargar
  y al mover el ratón, y se oculta a los 3 s como los controles del vídeo.
- **Multivista (dos canales a la vez)**: el botón de dividir del reproductor pone el panel en modo "elegir" y el
  siguiente canal que abras se carga en un segundo panel, al lado del principal (también en modo cine). Solo uno de
  los dos suena: el botón de altavoz de cada panel le pasa el audio. Se pueden intercambiar y cerrar el segundo.
  Límite de dos canales porque el proveedor admite dos conexiones; cada panel tiene su propio ffmpeg y carpeta HLS
  (`guia-iptv-hls/s0` y `s1`), y abrir una película cierra el segundo panel.
- **Clasificación con escudos**: la tabla de posiciones del partido muestra el escudo de cada equipo (ESPN).
- **Menús Audio y Subtítulos** bajo la sinopsis: el de audio lista las pistas del archivo y las otras versiones
  (idiomas) del título; el de subtítulos, las pistas internas y las externas, con ajuste de desfase (±0,1 s, ±1 s)
  para subtítulos cronometrados para otra edición y "Otro subtítulo" para probar el siguiente candidato. Los
  subtítulos externos se cargan después de arrancar el vídeo (no lo retrasan) como pistas `<track>`; con audio en
  otro idioma se activa solo el español (latino externo > español interno > español externo). La pista de audio del
  idioma de la fuente se fuerza al cargar, porque AVFoundation elige por el idioma del sistema.
- **Audio y subtítulos en películas y series**: antes de reproducir, ffprobe detecta todas las pistas; ffmpeg saca cada
  audio como rendition HLS (AAC se copia, el resto se convierte) y cada subtítulo de texto como WebVTT segmentado,
  y la app escribe la lista maestra. Se eligen con los botones bajo la sinopsis (también en pantalla completa). Los
  subtítulos de imagen (PGS/DVD) no se pueden mostrar.
- Listas Xtream con películas y series mezcladas: solo se muestran los canales en directo (`/live/`).
- Reproductor integrado en un panel superior (vídeo + ahora/después) y modo pantalla completa con barra lateral de canales.
  El botón de pantalla completa nativo de WebKit va oculto (ponía el vídeo encima del panel y al salir dejaba la ventana
  a medias); Esc dentro de la pantalla completa nativa ya no cierra también el modo cine.
- Reproductor integrado: los streams HLS se reproducen directo; los `.ts` se convierten al vuelo con ffmpeg
  (vídeo sin recodificar, audio a AAC) y se sirven en local. Botones para abrir en VLC/IINA y copiar el enlace.
- La lista y la guía se vuelven a descargar cada 3 horas y con el botón ↻.
- Consume poca RAM: el backend es Rust y la interfaz corre en el WebKit del sistema (sin Chromium embebido).

## Requisitos

- Node.js 18+ y Rust (`brew install rustup && rustup toolchain install stable`).
- `ffmpeg` para reproducir streams `.ts` dentro de la app: `brew install ffmpeg`.
- Opcional: VLC o IINA como reproductores externos.

## Desarrollo

```bash
npm install
```

```bash
npm run tauri dev
```

## Probar la interfaz en un navegador (sin Tauri)

```bash
npm run dev:mock
```

Abre <http://localhost:1430>: la interfaz corre con datos simulados (`src/mock/`), útil para ajustes visuales rápidos.

## Compilar la app (.app y .dmg en `src-tauri/target/release/bundle`)

La app se firma con la identidad `Apple Development` del Mac (`bundle.macOS.signingIdentity` en `tauri.conf.json`).
Sin firma estable, cada compilación cambia la firma y macOS vuelve a pedir la contraseña del llavero para la
"WebCrypto Master Key" de WebKit al reproducir Netflix o Disney+; con firma fija basta con pulsar "Always Allow"
una vez. Si no tienes certificado, quita esa clave del `tauri.conf.json` (firma ad hoc).

```bash
npm run tauri build
```

## Configurar las fuentes

La primera vez pulsa ⚙︎ y pega la URL de tu lista M3U y la de tu EPG. Si tu proveedor te dio servidor,
usuario y contraseña (Xtream Codes), usa el bloque desplegable y se generan las dos URLs:

- Lista: `http://servidor/get.php?username=U&password=P&type=m3u_plus&output=ts`
- Guía: `http://servidor/xmltv.php?username=U&password=P`

La configuración se guarda en `~/Library/Application Support/com.royvillasana.guiaiptv/config.json`
(contiene tus credenciales; no lo compartas).

## Cómo se cruzan canal y guía

1. Por `tvg-id` de la M3U contra el `id` del canal en el XMLTV.
2. Si no cuadra, por nombre normalizado (ignora HD, FHD, 4K…).
3. Los canales sin guía se marcan como tal; el interruptor "Solo con guía" los oculta.
   Si tu EPG no cubre muchos canales, prueba una EPG pública (por ejemplo [iptv-org/epg](https://github.com/iptv-org/epg)).

## Estructura

- `src-tauri/src/lib.rs`: descarga, parseo M3U/XMLTV, cruce, búsqueda, servidor HLS local y control de ffmpeg.
- `src/App.tsx`: pantalla principal; `src/components/PlayerDialog.tsx`: reproductor; `src/components/SettingsDialog.tsx`: fuentes.
- `prototipo-web/`: la primera versión web (Node, sin Tauri). Sirve para probar con `ejemplo/` sin credenciales.
