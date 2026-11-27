# Guía IPTV

App local para ver **qué se está transmitiendo ahora** en tus canales IPTV y buscar por programa, no solo por canal.
Lee tu lista M3U y tu guía EPG (XMLTV) directamente del proveedor, las cruza y las mantiene actualizadas.

## Requisitos

- Node.js 18 o superior (en tu Mac hay v24).
- La URL de tu lista M3U y la URL de tu guía EPG. Son las mismas que usas en IPTV Extreme / cualquier otra app.
- Opcional: VLC o IINA para reproducir los canales en formato `.ts` (el navegador solo reproduce `.m3u8`).

## Arrancar

```bash
npm start
```

Abre <http://localhost:4321>. La primera vez pulsa ⚙︎ y pega tus URLs. Si tu proveedor te dio
servidor + usuario + contraseña (Xtream Codes), despliega el bloque de la configuración y
la app genera las dos URLs por ti:

- Lista: `http://servidor/get.php?username=U&password=P&type=m3u_plus&output=ts`
- Guía: `http://servidor/xmltv.php?username=U&password=P`

Las URLs se guardan en `config.json` (no lo compartas: lleva tus credenciales).

## Qué puedes hacer

- **Ahora**: escribe "fútbol", "noticias", "Simpson", "película" y ves solo los canales que lo están emitiendo
  en este momento, con descripción, barra de progreso y lo que viene después.
- **Próximas 24 h**: busca un programa y te dice en qué canal y a qué hora empieza.
- **Por canal**: la búsqueda clásica por nombre de canal o grupo.
- Filtro por grupo, y "Solo con guía" para esconder canales que el EPG no cubre.
- Clic en un canal: programación del día, reproductor en el navegador (HLS) y botones
  "Abrir en VLC" / "Abrir en IINA" / "Copiar enlace".
- La lista y la guía se vuelven a descargar cada 3 horas (`refreshMinutes` en `config.json`) y con el botón ↻.

## Cómo se cruzan canal y guía

1. Por `tvg-id` de la M3U contra el `id` del canal en el XMLTV.
2. Si no hay `tvg-id`, por nombre normalizado (se ignoran sufijos como HD, FHD, 4K).
3. Los canales que no cuadran aparecen con el aviso "Este canal no tiene guía en el EPG".
   Para arreglarlos, pide a tu proveedor una EPG que cubra esos canales o usa una EPG pública
   (por ejemplo las de [iptv-org/epg](https://github.com/iptv-org/epg)) cuyos ids coincidan.

## Ejemplo incluido

`ejemplo/` tiene una lista y una guía de prueba; `config.json` apunta a ellas para que veas la app
funcionando sin credenciales. Cámbialas por las tuyas desde ⚙︎.
