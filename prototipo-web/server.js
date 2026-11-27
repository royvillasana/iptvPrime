// Guía IPTV: servidor local sin dependencias.
// Lee una lista M3U y una guía EPG (XMLTV, .xml o .xml.gz), las cruza y expone
// una API para buscar por canal o por el programa que se emite ahora.
const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { spawn } = require('child_process');

const PORT = Number(process.env.PORT) || 4321;
const CONFIG_PATH = path.join(__dirname, 'config.json');
const PUBLIC = path.join(__dirname, 'public');

let config = { m3uUrl: '', epgUrl: '', refreshMinutes: 180 };
try { config = { ...config, ...JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) }; } catch { /* sin config aún */ }

const state = {
  channels: [],            // canales de la M3U
  programmes: new Map(),   // epgId -> [{start, stop, title, desc, category}]
  epgNames: new Map(),     // epgId -> [nombres]
  lastUpdate: null,
  error: null,
  loading: false,
};

// ---------- descarga ----------
async function fetchText(src) {
  if (!src) return '';
  let buf;
  if (/^https?:\/\//i.test(src)) {
    const res = await fetch(src, { headers: { 'User-Agent': 'Mozilla/5.0 (GuiaIPTV)' } });
    if (!res.ok) throw new Error(`HTTP ${res.status} al descargar ${src}`);
    buf = Buffer.from(await res.arrayBuffer());
  } else {
    buf = fs.readFileSync(src.replace(/^file:\/\//, ''));
  }
  if (buf.length > 2 && buf[0] === 0x1f && buf[1] === 0x8b) buf = zlib.gunzipSync(buf);
  return buf.toString('utf8');
}

// ---------- M3U ----------
function parseM3U(text) {
  const out = [];
  let cur = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('#EXTINF')) {
      const attrs = {};
      for (const m of line.matchAll(/([\w-]+)="([^"]*)"/g)) attrs[m[1].toLowerCase()] = m[2];
      const q = line.lastIndexOf('",');
      const name = q >= 0 ? line.slice(q + 2).trim() : line.slice(line.indexOf(',') + 1).trim();
      cur = {
        id: attrs['tvg-id'] || '',
        tvgName: attrs['tvg-name'] || '',
        logo: attrs['tvg-logo'] || '',
        group: attrs['group-title'] || 'Sin grupo',
        name: name || attrs['tvg-name'] || 'Canal',
      };
    } else if (line && !line.startsWith('#') && cur) {
      cur.url = line;
      cur.key = out.length;
      out.push(cur);
      cur = null;
    }
  }
  return out;
}

// ---------- XMLTV ----------
function decode(s) {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, '&')
    .trim();
}
function parseTime(s = '') {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})?(\d{2})?(\d{2})?\s*([+-]\d{4})?/.exec(s);
  if (!m) return NaN;
  const [, Y, Mo, D, h = '00', mi = '00', se = '00', tz = '+0000'] = m;
  const off = (parseInt(tz.slice(1, 3), 10) * 60 + parseInt(tz.slice(3), 10)) * (tz[0] === '-' ? -1 : 1);
  return Date.UTC(+Y, +Mo - 1, +D, +h, +mi, +se) - off * 60000;
}
function tag(block, name) {
  const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`).exec(block);
  return m ? decode(m[1]) : '';
}
function tags(block, name) {
  return [...block.matchAll(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'g'))].map((x) => decode(x[1]));
}
function parseXMLTV(text) {
  const names = new Map();
  for (const m of text.matchAll(/<channel\s+([^>]*)>([\s\S]*?)<\/channel>/g)) {
    const id = /id="([^"]*)"/.exec(m[1]);
    if (id) names.set(id[1], tags(m[2], 'display-name'));
  }
  const progs = new Map();
  for (const m of text.matchAll(/<programme\s+([^>]*)>([\s\S]*?)<\/programme>/g)) {
    const a = {};
    for (const x of m[1].matchAll(/([\w-]+)="([^"]*)"/g)) a[x[1]] = x[2];
    const p = {
      start: parseTime(a.start),
      stop: parseTime(a.stop),
      title: tag(m[2], 'title'),
      subtitle: tag(m[2], 'sub-title'),
      desc: tag(m[2], 'desc'),
      category: tags(m[2], 'category').join(', '),
      icon: (/<icon[^>]*src="([^"]*)"/.exec(m[2]) || [])[1] || '',
    };
    if (!Number.isFinite(p.start)) continue;
    if (!progs.has(a.channel)) progs.set(a.channel, []);
    progs.get(a.channel).push(p);
  }
  for (const list of progs.values()) list.sort((x, y) => x.start - y.start);
  return { names, progs };
}

// ---------- cruce canal <-> EPG ----------
function norm(s = '') {
  return s.toLowerCase()
    .replace(/\b(hd|fhd|uhd|4k|sd|hevc|h265|h\.265|raw|vip)\b/g, '')
    .replace(/[^a-z0-9]/g, '');
}
function linkEPG() {
  const byName = new Map();
  for (const [id, dns] of state.epgNames) {
    byName.set(norm(id), id);
    for (const d of dns) if (!byName.has(norm(d))) byName.set(norm(d), id);
  }
  let linked = 0;
  for (const ch of state.channels) {
    ch.epgId = (ch.id && state.programmes.has(ch.id)) ? ch.id
      : (byName.get(norm(ch.tvgName)) || byName.get(norm(ch.name)) || null);
    if (ch.epgId && state.programmes.has(ch.epgId)) linked++;
  }
  return linked;
}
function nowAndNext(epgId, t) {
  const list = epgId ? state.programmes.get(epgId) : null;
  if (!list) return { now: null, next: null };
  let now = null, next = null;
  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    if (p.start <= t && t < (p.stop || list[i + 1]?.start || Infinity)) { now = p; next = list[i + 1] || null; break; }
    if (p.start > t) { next = p; break; }
  }
  return { now, next };
}

// ---------- recarga ----------
async function reload() {
  if (state.loading) return;
  state.loading = true; state.error = null;
  try {
    if (config.m3uUrl) state.channels = parseM3U(await fetchText(config.m3uUrl));
    if (config.epgUrl) {
      const { names, progs } = parseXMLTV(await fetchText(config.epgUrl));
      state.epgNames = names; state.programmes = progs;
    }
    state.linked = linkEPG();
    state.lastUpdate = new Date().toISOString();
    console.log(`[${state.lastUpdate}] ${state.channels.length} canales, ${state.programmes.size} canales con EPG, ${state.linked} enlazados`);
  } catch (e) {
    state.error = e.message;
    console.error('Error al recargar:', e.message);
  } finally {
    state.loading = false;
  }
}

// ---------- API ----------
function json(res, code, body) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}
function readBody(req) {
  return new Promise((resolve) => {
    let d = ''; req.on('data', (c) => (d += c)); req.on('end', () => { try { resolve(JSON.parse(d || '{}')); } catch { resolve({}); } });
  });
}
// búsqueda sin distinguir mayúsculas ni tildes ("futbol" encuentra "Fútbol")
const fold = (s = '') => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
function matches(q, ...fields) {
  return fields.some((f) => f && fold(f).includes(q));
}
function channelView(ch, t) {
  const { now, next } = nowAndNext(ch.epgId, t);
  return { key: ch.key, name: ch.name, group: ch.group, logo: ch.logo, url: ch.url, hasEpg: !!(ch.epgId && state.programmes.has(ch.epgId)), now, next };
}

async function handleApi(req, res, url) {
  const t = Date.now();
  if (url.pathname === '/api/status') {
    return json(res, 200, {
      config: { m3uUrl: config.m3uUrl, epgUrl: config.epgUrl, refreshMinutes: config.refreshMinutes },
      channels: state.channels.length, epgChannels: state.programmes.size, linked: state.linked || 0,
      lastUpdate: state.lastUpdate, error: state.error, loading: state.loading, platform: process.platform,
    });
  }
  if (url.pathname === '/api/config' && req.method === 'POST') {
    const body = await readBody(req);
    config = { ...config, m3uUrl: String(body.m3uUrl || '').trim(), epgUrl: String(body.epgUrl || '').trim() };
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2));
    await reload();
    return json(res, 200, { ok: !state.error, error: state.error });
  }
  if (url.pathname === '/api/refresh' && req.method === 'POST') {
    await reload();
    return json(res, 200, { ok: !state.error, error: state.error });
  }
  if (url.pathname === '/api/groups') {
    const counts = {};
    for (const ch of state.channels) counts[ch.group] = (counts[ch.group] || 0) + 1;
    return json(res, 200, Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count })));
  }
  if (url.pathname === '/api/guide') {
    // q: texto; group: grupo; mode: now | channel | later ; onlyEpg: 1
    const q = fold((url.searchParams.get('q') || '').trim());
    const group = url.searchParams.get('group') || '';
    const mode = url.searchParams.get('mode') || 'now';
    const onlyEpg = url.searchParams.get('onlyEpg') === '1';
    const limit = Number(url.searchParams.get('limit')) || 300;
    const out = [];
    if (mode === 'later') {
      // programas que empiezan en las próximas 24 h y coinciden con q
      const horizon = t + 24 * 3600 * 1000;
      for (const ch of state.channels) {
        if (group && ch.group !== group) continue;
        const list = ch.epgId ? state.programmes.get(ch.epgId) : null;
        if (!list) continue;
        for (const p of list) {
          if (p.stop <= t || p.start > horizon) continue;
          if (q && !matches(q, p.title, p.subtitle, p.desc, p.category)) continue;
          out.push({ channel: { key: ch.key, name: ch.name, group: ch.group, logo: ch.logo, url: ch.url }, programme: p, live: p.start <= t });
        }
      }
      out.sort((a, b) => a.programme.start - b.programme.start);
      return json(res, 200, out.slice(0, limit));
    }
    for (const ch of state.channels) {
      if (group && ch.group !== group) continue;
      const v = channelView(ch, t);
      if (onlyEpg && !v.hasEpg) continue;
      if (q) {
        const hit = mode === 'channel'
          ? matches(q, ch.name, ch.tvgName, ch.group)
          : matches(q, v.now?.title, v.now?.subtitle, v.now?.desc, v.now?.category) || matches(q, ch.name);
        if (!hit) continue;
      }
      out.push(v);
      if (out.length >= limit) break;
    }
    return json(res, 200, out);
  }
  if (url.pathname === '/api/channel' ) {
    const key = Number(url.searchParams.get('key'));
    const ch = state.channels[key];
    if (!ch) return json(res, 404, { error: 'Canal no encontrado' });
    const list = (ch.epgId && state.programmes.get(ch.epgId)) || [];
    const day = list.filter((p) => p.stop > t - 3600 * 1000 && p.start < t + 24 * 3600 * 1000);
    return json(res, 200, { ...channelView(ch, t), schedule: day });
  }
  if (url.pathname === '/api/open' && req.method === 'POST') {
    // abre el stream en un reproductor del sistema (VLC / IINA) en macOS
    const { url: streamUrl, app } = await readBody(req);
    if (!/^https?:\/\//i.test(streamUrl || '')) return json(res, 400, { error: 'URL inválida' });
    const player = ['VLC', 'IINA', 'QuickTime Player'].includes(app) ? app : 'VLC';
    if (process.platform !== 'darwin') return json(res, 400, { error: 'Solo disponible en macOS' });
    const child = spawn('open', ['-a', player, streamUrl], { stdio: 'ignore', detached: true });
    child.on('error', () => {});
    child.unref();
    return json(res, 200, { ok: true, player });
  }
  json(res, 404, { error: 'Ruta no encontrada' });
}

// ---------- estáticos ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };
function serveStatic(res, p) {
  const file = path.join(PUBLIC, p === '/' ? 'index.html' : p);
  if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404); return res.end('No encontrado');
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  try {
    if (url.pathname.startsWith('/api/')) await handleApi(req, res, url);
    else serveStatic(res, url.pathname);
  } catch (e) {
    json(res, 500, { error: e.message });
  }
}).listen(PORT, () => {
  console.log(`Guía IPTV en http://localhost:${PORT}`);
  reload();
  setInterval(reload, Math.max(15, config.refreshMinutes) * 60 * 1000);
});
