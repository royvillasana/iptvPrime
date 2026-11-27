#!/bin/bash
# Diagnóstico de streams: prueba 3 canales en directo con varios User-Agent y muestra
# código HTTP, motivo del fallo de curl y cabeceras de respuesta (sin credenciales).
CFG="$HOME/Library/Application Support/com.royvillasana.guiaiptv/config.json"
M3U=$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["m3uUrl"])' "$CFG")
HOST=$(echo "$M3U" | sed -E 's#^(https?://[^/]+).*#\1#')
mask() { sed -E 's#/live/[^/]+/[^/]+/#/live/***/***/#; s#(username|password)=[^&]*#\1=***#g'; }
echo "== Conectividad con $HOST"
curl -s -o /dev/null -m 10 -w "player_api: HTTP %{http_code} en %{time_total}s\n" "$HOST/player_api.php" || echo "player_api: fallo"
curl -s -o /dev/null -m 20 -w "lista m3u:  HTTP %{http_code} en %{time_total}s (%{size_download} bytes)\n" -A "VLC/3.0.20 LibVLC/3.0.20" "$M3U"
URLS=$(curl -s -m 60 -A "VLC/3.0.20 LibVLC/3.0.20" "$M3U" | tr -d '\r' | grep "/live/" | sed -n '1p;200p;1000p')
[ -z "$URLS" ] && { echo "No encontré canales /live/ en la lista"; exit 1; }
for URL in $URLS; do
  echo; echo "== Canal: $(echo "$URL" | mask)"
  for UA in "VLC/3.0.20 LibVLC/3.0.20" "Mozilla/5.0" "TiviMate/4.7.0" "okhttp/4.9.0"; do
    OUT=$(curl -sS -o /dev/null -m 12 -N -A "$UA" -w "HTTP %{http_code} tipo=%{content_type} bytes=%{size_download} t=%{time_total}s" "$URL" 2>&1 | head -c 300)
    printf '  %-28s %s\n' "$UA" "$(echo "$OUT" | mask | tr '\n' ' ')"
  done
done
echo; echo "== Cabeceras de respuesta del primer canal (User-Agent VLC)"
curl -sS -D - -o /dev/null -m 12 -N -A "VLC/3.0.20 LibVLC/3.0.20" "$(echo "$URLS" | head -1)" 2>&1 | mask | head -15
