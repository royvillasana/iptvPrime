const $ = (s) => document.querySelector(s);
const results = $('#results'), q = $('#q'), groupSel = $('#group'), onlyEpg = $('#onlyEpg'), statusEl = $('#status');
let mode = 'now', timer = null, hls = null;

const fmtTime = (ms) => new Date(ms).toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' });
const fmtDay = (ms) => { const d = new Date(ms), t = new Date(); return d.toDateString() === t.toDateString() ? 'Hoy' : d.toLocaleDateString('es', { weekday: 'short', day: 'numeric' }); };
const esc = (s = '') => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const logo = (src, name) => src ? `<img class="logo" src="${esc(src)}" alt="" loading="lazy" onerror="this.outerHTML='<div class=\\'logo ph\\'>📺</div>'">` : `<div class="logo ph">📺</div>`;

async function api(path, opts) { const r = await fetch(path, opts); return r.json(); }

async function loadStatus() {
  const s = await api('/api/status');
  const parts = [];
  if (!s.config.m3uUrl) parts.push(`<span>Sin lista configurada. <a id="openCfg">Configura tus fuentes</a> para empezar.</span>`);
  else {
    parts.push(`<span>${s.channels} canales</span>`);
    parts.push(`<span>${s.linked} con guía (${s.epgChannels} canales en el EPG)</span>`);
    if (s.lastUpdate) parts.push(`<span>Actualizado ${fmtTime(Date.parse(s.lastUpdate))}</span>`);
    if (s.loading) parts.push(`<span>Cargando…</span>`);
  }
  if (s.error) parts.push(`<span class="err">Error: ${esc(s.error)}</span>`);
  statusEl.innerHTML = parts.join('');
  $('#openCfg')?.addEventListener('click', openCfg);
  $('#m3uUrl').value = s.config.m3uUrl || '';
  $('#epgUrl').value = s.config.epgUrl || '';
  if (!s.config.m3uUrl) openCfg();
  return s;
}

async function loadGroups() {
  const groups = await api('/api/groups');
  const cur = groupSel.value;
  groupSel.innerHTML = '<option value="">Todos los grupos</option>' + groups.map((g) => `<option value="${esc(g.name)}">${esc(g.name)} (${g.count})</option>`).join('');
  groupSel.value = cur;
}

function progress(p) {
  if (!p || !p.stop) return 0;
  return Math.min(100, Math.max(0, ((Date.now() - p.start) / (p.stop - p.start)) * 100));
}

function cardNow(v) {
  const n = v.now;
  return `<article class="card" data-key="${v.key}">
    ${logo(v.logo, v.name)}
    <div class="body">
      <div class="chname"><span>${esc(v.name)}</span><small>${esc(v.group)}</small></div>
      ${n ? `
        <div class="title"><span class="live">EN VIVO</span>${esc(n.title)}${n.category ? `<span class="cat">${esc(n.category)}</span>` : ''}</div>
        <div class="time">${fmtTime(n.start)} – ${fmtTime(n.stop)}</div>
        ${n.desc ? `<div class="desc">${esc(n.desc)}</div>` : ''}
        <div class="bar"><i style="width:${progress(n)}%"></i></div>
        ${v.next ? `<div class="next">Después: <b>${esc(v.next.title)}</b> · ${fmtTime(v.next.start)}</div>` : ''}`
      : v.hasEpg ? `<div class="noepg">Sin programa en este momento</div>` : `<div class="noepg">Este canal no tiene guía en el EPG</div>`}
    </div></article>`;
}

function cardLater(item) {
  const p = item.programme, c = item.channel;
  return `<article class="card" data-key="${c.key}">
    ${logo(c.logo, c.name)}
    <div class="body">
      <div class="chname"><span>${esc(c.name)}</span><small>${esc(c.group)}</small></div>
      <div class="title">${item.live ? '<span class="live">EN VIVO</span>' : ''}${esc(p.title)}${p.category ? `<span class="cat">${esc(p.category)}</span>` : ''}</div>
      <div class="time">${fmtDay(p.start)} ${fmtTime(p.start)} – ${fmtTime(p.stop)}</div>
      ${p.desc ? `<div class="desc">${esc(p.desc)}</div>` : ''}
    </div></article>`;
}

async function search() {
  const params = new URLSearchParams({ q: q.value, group: groupSel.value, mode, onlyEpg: onlyEpg.checked ? '1' : '0' });
  const data = await api('/api/guide?' + params);
  if (!data.length) {
    results.innerHTML = `<div class="empty">Nada coincide con «${esc(q.value)}»${mode === 'now' ? ' en este momento' : ''}.</div>`;
    return;
  }
  results.innerHTML = data.map(mode === 'later' ? cardLater : cardNow).join('');
}

const debounce = (fn, ms) => (...a) => { clearTimeout(timer); timer = setTimeout(() => fn(...a), ms); };
q.addEventListener('input', debounce(search, 200));
groupSel.addEventListener('change', search);
onlyEpg.addEventListener('change', search);
document.querySelectorAll('.mode').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('.mode').forEach((x) => x.classList.toggle('active', x === b));
  mode = b.dataset.mode; search();
}));
$('#refresh').addEventListener('click', async () => { statusEl.textContent = 'Descargando lista y guía…'; await api('/api/refresh', { method: 'POST' }); await loadStatus(); await loadGroups(); search(); });

// ---- configuración ----
function openCfg() { $('#cfg').showModal(); }
$('#settings').addEventListener('click', openCfg);
$('#cfgCancel').addEventListener('click', () => $('#cfg').close());
$('#xtBuild').addEventListener('click', () => {
  const host = $('#xtHost').value.trim().replace(/\/$/, ''), u = encodeURIComponent($('#xtUser').value.trim()), p = encodeURIComponent($('#xtPass').value);
  if (!host || !u) return;
  $('#m3uUrl').value = `${host}/get.php?username=${u}&password=${p}&type=m3u_plus&output=ts`;
  $('#epgUrl').value = `${host}/xmltv.php?username=${u}&password=${p}`;
});
$('#cfg').addEventListener('close', async (e) => {
  if ($('#cfg').returnValue !== 'ok') return;
  statusEl.textContent = 'Descargando lista y guía… (la guía puede tardar un poco)';
  const r = await api('/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ m3uUrl: $('#m3uUrl').value, epgUrl: $('#epgUrl').value }) });
  await loadStatus(); await loadGroups(); search();
  if (r.error) alert('No se pudo cargar: ' + r.error);
});

// ---- detalle y reproductor ----
results.addEventListener('click', (e) => { const c = e.target.closest('.card'); if (c) openDetail(Number(c.dataset.key)); });
$('#detailClose').addEventListener('click', () => $('#detail').close());
$('#detail').addEventListener('close', () => { if (hls) { hls.destroy(); hls = null; } $('#detailBody').innerHTML = ''; });

async function openDetail(key) {
  const d = await api('/api/channel?key=' + key);
  const now = Date.now();
  $('#detailBody').innerHTML = `
    <h2 style="margin:0 24px 4px 0">${esc(d.name)} <small style="color:var(--muted);font-weight:400">${esc(d.group)}</small></h2>
    ${d.now ? `<div class="title"><span class="live">EN VIVO</span>${esc(d.now.title)}</div><div class="time">${fmtTime(d.now.start)} – ${fmtTime(d.now.stop)}${d.now.category ? ' · ' + esc(d.now.category) : ''}</div><p class="msg">${esc(d.now.desc || '')}</p>` : ''}
    <video id="video" controls playsinline></video>
    <div class="playerbtns">
      <button class="btn" data-open="VLC">Abrir en VLC</button>
      <button class="btn" data-open="IINA">Abrir en IINA</button>
      <button class="btn" id="copyUrl">Copiar enlace del stream</button>
      <span class="msg" id="playMsg"></span>
    </div>
    <div class="sched">${d.schedule.map((p) => `<div class="row ${p.start <= now && now < p.stop ? 'on' : ''}"><span>${fmtDay(p.start)} ${fmtTime(p.start)}</span><span>${esc(p.title)}${p.desc ? `<div class="d">${esc(p.desc)}</div>` : ''}</span></div>`).join('') || '<div class="msg">Sin programación para este canal.</div>'}</div>`;
  $('#detail').showModal();
  document.querySelectorAll('[data-open]').forEach((b) => b.addEventListener('click', async () => {
    const r = await api('/api/open', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: d.url, app: b.dataset.open }) });
    $('#playMsg').textContent = r.ok ? `Abriendo en ${r.player}…` : r.error;
  }));
  $('#copyUrl').addEventListener('click', async () => { await navigator.clipboard.writeText(d.url); $('#playMsg').textContent = 'Enlace copiado'; });
  playInBrowser(d.url);
}

function playInBrowser(url) {
  const video = $('#video'), msg = $('#playMsg');
  const isHls = /\.m3u8(\?|$)/i.test(url) || /output=(m3u8|hls)/i.test(url);
  if (isHls && window.Hls && Hls.isSupported()) {
    hls = new Hls(); hls.loadSource(url); hls.attachMedia(video);
    hls.on(Hls.Events.ERROR, (_, data) => { if (data.fatal) msg.textContent = 'El navegador no pudo reproducir este stream; usa VLC o IINA.'; });
  } else {
    video.src = url;
    video.addEventListener('error', () => { msg.textContent = 'Este formato (.ts) no se reproduce en el navegador; usa VLC o IINA.'; }, { once: true });
  }
  video.play().catch(() => {});
}

// refresco de la vista cada minuto para que cambien los programas al terminar
setInterval(() => { if (!$('#detail').open) search(); }, 60000);

(async () => { await loadStatus(); await loadGroups(); search(); })();
