/* NadaBebas — pemutar musik tanpa iklan.
 * Sumber: Audius (musik gratis & legal, terdesentralisasi), Radio Browser (radio internet sedunia),
 * dan file audio milik sendiri (disimpan lokal di IndexedDB).
 */
'use strict';

const APP_NAME = 'NadaBebas';

/* Server pribadi di Supabase (fungsi "search"). Kunci "anon" ini memang publik dan aman ditaruh di sini;
 * kunci YouTube/Spotify yang rahasia disimpan di Supabase, bukan di aplikasi. */
const SUPABASE_URL = 'https://lxntppakpnxzsfadavos.supabase.co';
const SUPABASE_ANON = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imx4bnRwcGFrcG54enNmYWRhdm9zIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTcwODk1NjYsImV4cCI6MjExMjY2NTU2Nn0.n4mNaX59TatObjnJdoph7F1xT5n9nOjmvLnK6YiLMSI';
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];

/* ---------- server (dengan cadangan otomatis) ---------- */
const AUDIUS_FALLBACK = ['https://api.audius.co', 'https://discoveryprovider.audius.co'];
const RADIO_FALLBACK = [
  'https://de1.api.radio-browser.info',
  'https://de2.api.radio-browser.info',
  'https://fi1.api.radio-browser.info',
];

const store = {
  get(k, d) { try { const v = localStorage.getItem('nb.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { localStorage.setItem('nb.' + k, JSON.stringify(v)); },
};

const servers = {
  audius: store.get('audiusHosts', AUDIUS_FALLBACK),
  radio: store.get('radioHosts', RADIO_FALLBACK),
  audiusSel: store.get('audiusSel', 'auto'),
  radioSel: store.get('radioSel', 'auto'),
};
let httpsOnly = store.get('httpsOnly', true);

function ordered(list, sel) {
  return sel !== 'auto' && list.includes(sel) ? [sel, ...list.filter((h) => h !== sel)] : list;
}

async function fetchJSON(url, ms = 9000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(url, { signal: ctl.signal });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  } finally { clearTimeout(t); }
}

// Coba server satu per satu sampai ada yang berhasil.
// Server yang terakhir berhasil dicoba duluan; server yang barusan gagal dicoba paling akhir.
const badHosts = new Map(); // host → waktu gagal
async function tryHosts(kind, path, ms = 9000) {
  let list = ordered(servers[kind], servers[kind + 'Sel']);
  const good = servers[kind + 'Active'] || store.get(kind + 'Good', '');
  if (servers[kind + 'Sel'] === 'auto' && list.includes(good)) list = [good, ...list.filter((h) => h !== good)];
  const fresh = (h) => Date.now() - (badHosts.get(h) || 0) > 5 * 60000;
  list = [...list.filter(fresh), ...list.filter((h) => !fresh(h))];
  let lastErr;
  for (const host of list) {
    try {
      const data = await fetchJSON(host + path, ms);
      servers[kind + 'Active'] = host;
      store.set(kind + 'Good', host);
      badHosts.delete(host);
      return data;
    } catch (e) { lastErr = e; badHosts.set(host, Date.now()); }
  }
  throw lastErr || new Error('Semua server gagal');
}

async function refreshServerLists() {
  try {
    const d = await fetchJSON('https://api.audius.co', 6000);
    if (Array.isArray(d.data) && d.data.length) {
      servers.audius = [...new Set([...d.data, ...AUDIUS_FALLBACK])];
      store.set('audiusHosts', servers.audius);
    }
  } catch { /* pakai daftar cadangan */ }
  try {
    const d = await fetchJSON('https://all.api.radio-browser.info/json/servers', 6000);
    const hosts = [...new Set(d.map((s) => 'https://' + s.name))];
    if (hosts.length) {
      servers.radio = hosts.sort(() => Math.random() - 0.5); // sebar beban
      store.set('radioHosts', servers.radio);
    }
  } catch { /* pakai daftar cadangan */ }
}

/* ---------- model lagu ---------- */
// track = { id, kind: 'audius'|'radio'|'local', title, artist, art, src, duration, extra }
function fromAudius(t) {
  return {
    id: 'a:' + t.id,
    kind: 'audius',
    audiusId: t.id,
    title: t.title,
    artist: t.user?.name || 'Audius',
    art: t.artwork?.['480x480'] || t.artwork?.['150x150'] || '',
    duration: t.duration || 0,
    extra: t.genre || '',
  };
}
function fromRadio(s) {
  return {
    id: 'r:' + s.stationuuid,
    kind: 'radio',
    stationId: s.stationuuid,
    title: s.name.trim() || 'Radio',
    artist: [s.country, (s.tags || '').split(',').slice(0, 2).join(', ')].filter(Boolean).join(' · '),
    art: s.favicon && s.favicon.startsWith('https') ? s.favicon : '',
    src: s.url_resolved || s.url,
    duration: 0,
    extra: s.bitrate ? s.bitrate + ' kbps' : '',
  };
}
function trackSrc(t) {
  if (t.kind === 'audius') {
    const host = servers.audiusActive || ordered(servers.audius, servers.audiusSel)[0];
    return `${host}/v1/tracks/${encodeURIComponent(t.audiusId)}/stream?app_name=${APP_NAME}`;
  }
  return t.src;
}

/* ---------- penyimpanan lagu lokal (IndexedDB) ---------- */
const db = (() => {
  let p;
  const open = () => p || (p = new Promise((res, rej) => {
    const r = indexedDB.open('nadabebas', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('songs', { keyPath: 'id' });
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  }));
  const tx = async (mode, fn) => {
    const d = await open();
    return new Promise((res, rej) => {
      const t = d.transaction('songs', mode);
      const out = fn(t.objectStore('songs'));
      t.oncomplete = () => res(out.result);
      t.onerror = () => rej(t.error);
    });
  };
  return {
    all: () => tx('readonly', (s) => s.getAll()),
    put: (v) => tx('readwrite', (s) => s.put(v)),
    del: (id) => tx('readwrite', (s) => s.delete(id)),
  };
})();
const blobUrls = new Map();
const localRecs = new Map(); // id → lagu di HP / offline (dengan blob)
const clean = (t) => { const { blob, _retried, ...c } = t; return c; }; // versi ringan untuk disimpan
function localSrc(t) {
  if (!blobUrls.has(t.id)) blobUrls.set(t.id, URL.createObjectURL(t.blob));
  return blobUrls.get(t.id);
}

/* ---------- player ---------- */
const audio = $('#audio');
const player = {
  queue: [],
  index: -1,
  shuffle: store.get('shuffle', false),
  repeat: store.get('repeat', 'off'), // off | all | one
  get current() { return this.queue[this.index]; },
};

function playList(list, i) {
  player.queue = list.slice();
  player.index = i;
  start();
}

function start(seekTo = 0) {
  const t = player.current;
  if (!t) return;
  // (tetap sinkron: iPhone hanya mengizinkan play() langsung dari ketukan)
  let src;
  if (t.kind === 'local') {
    const rec = t.blob ? t : localRecs.get(t.id);
    if (!rec) { toast('Lagu ini sudah dihapus dari HP.'); return; }
    src = localSrc(rec);
  } else {
    const off = t.kind === 'audius' && offlineIds.get(t.id); // sudah offline → putar dari HP
    src = off ? localSrc(off) : trackSrc(t);
  }
  audio.src = src;
  if (seekTo > 0 && t.kind !== 'radio') audio.addEventListener('loadedmetadata', () => { audio.currentTime = seekTo; }, { once: true });
  pushHistory(t);
  store.set('lastQueue', { queue: player.queue.map(clean), index: player.index });
  audio.play().catch((e) => {
    if (e.name !== 'AbortError') toast(t.kind === 'radio' ? 'Stasiun ini tidak bisa diputar, coba yang lain.' : 'Gagal memutar lagu.');
  });
  if (t.kind === 'radio') fetch(`${servers.radioActive || servers.radio[0]}/json/url/${t.stationId}`).catch(() => {}); // hitung klik (etika API)
  renderNowPlaying();
  markPlaying();
}

function next(auto = false) {
  const n = player.queue.length;
  if (!n) return;
  if (auto && player.repeat === 'one') { audio.currentTime = 0; audio.play(); return; }
  if (player.shuffle && n > 1) {
    let j; do { j = Math.floor(Math.random() * n); } while (j === player.index);
    player.index = j;
  } else if (player.index + 1 < n) {
    player.index++;
  } else if (player.repeat === 'all' || !auto) {
    player.index = 0;
  } else { return; }
  start();
}
function prev() {
  if (audio.currentTime > 3 || player.current?.kind === 'radio') { audio.currentTime = 0; return; }
  player.index = (player.index - 1 + player.queue.length) % player.queue.length;
  start();
}
function toggle() {
  if (!player.current) return;
  if (!audio.getAttribute('src')) { start(player.resume || 0); player.resume = 0; return; } // lanjutkan sesi terakhir
  audio.paused ? audio.play() : audio.pause();
}

audio.addEventListener('ended', () => {
  if (sleep.end) { setSleep(0, true); toast('Sleep timer: musik dihentikan'); return; }
  next(true);
});
audio.addEventListener('play', updatePlayIcons);
audio.addEventListener('pause', updatePlayIcons);
audio.addEventListener('error', () => {
  const t = player.current;
  if (!t) return;
  // Audius: coba server lain sekali
  if (t.kind === 'audius' && !t._retried) {
    t._retried = true;
    const list = servers.audius;
    servers.audiusActive = list[(list.indexOf(servers.audiusActive) + 1) % list.length];
    start();
    return;
  }
  toast(t.kind === 'radio' ? 'Stasiun sedang offline.' : 'Lagu tidak tersedia, lanjut ke berikutnya.');
  if (t.kind !== 'radio' && player.queue.length > 1) setTimeout(() => next(true), 800);
});

const fmt = (s) => {
  if (!isFinite(s) || s <= 0) return '0:00';
  s = Math.floor(s);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
audio.addEventListener('timeupdate', () => {
  const d = audio.duration;
  const live = !isFinite(d);
  $('#cur').textContent = fmt(audio.currentTime);
  $('#dur').textContent = live ? 'LIVE' : fmt(d);
  const pct = live ? 100 : (audio.currentTime / d) * 100 || 0;
  $('#miniBar').style.width = pct + '%';
  if (!seeking) $('#seek').value = live ? 1000 : Math.round(pct * 10);
  $('#seek').disabled = live;
  checkSleep();
  if (!live && Date.now() - lastPosSave > 5000) { lastPosSave = Date.now(); store.set('lastPos', audio.currentTime); }
  if ('mediaSession' in navigator && !live && d) {
    try { navigator.mediaSession.setPositionState({ duration: d, position: audio.currentTime, playbackRate: 1 }); } catch {}
  }
});
let seeking = false;
let lastPosSave = 0;
$('#seek').addEventListener('input', () => { seeking = true; });
$('#seek').addEventListener('change', (e) => {
  seeking = false;
  if (isFinite(audio.duration)) audio.currentTime = (e.target.value / 1000) * audio.duration;
});

/* Kontrol di layar kunci / Control Center iPhone */
if ('mediaSession' in navigator) {
  const ms = navigator.mediaSession;
  ms.setActionHandler('play', () => (audio.getAttribute('src') ? audio.play() : toggle()));
  ms.setActionHandler('pause', () => audio.pause());
  ms.setActionHandler('previoustrack', prev);
  ms.setActionHandler('nexttrack', () => next());
  try { ms.setActionHandler('seekto', (d) => { if (isFinite(audio.duration)) audio.currentTime = d.seekTime; }); } catch {}
}

/* ---------- UI player ---------- */
const ICON_PLAY = '<svg viewBox="0 0 24 24"><path d="M7 4.5v15l13-7.5-13-7.5Z"/></svg>';
const ICON_PAUSE = '<svg viewBox="0 0 24 24"><path d="M6 4h4v16H6zM14 4h4v16h-4z"/></svg>';
const ICON_HEART = '<svg viewBox="0 0 24 24"><path d="M12 21s-7.5-4.6-9.6-9.3C.9 8.3 3 4.5 6.7 4.5c2.2 0 3.6 1.2 5.3 3 1.7-1.8 3.1-3 5.3-3 3.7 0 5.8 3.8 4.3 7.2C19.5 16.4 12 21 12 21Z"/></svg>';
const ICON_HEART_O = '<svg viewBox="0 0 24 24"><path d="M12 21s-7.5-4.6-9.6-9.3C.9 8.3 3 4.5 6.7 4.5c2.2 0 3.6 1.2 5.3 3 1.7-1.8 3.1-3 5.3-3 3.7 0 5.8 3.8 4.3 7.2C19.5 16.4 12 21 12 21Z" fill="none" stroke="currentColor" stroke-width="2"/></svg>';
const PLACEHOLDER = 'icons/icon-192.png';

function updatePlayIcons() {
  const ic = audio.paused ? ICON_PLAY : ICON_PAUSE;
  $('#miniPlay').innerHTML = ic;
  $('#playBtn').innerHTML = ic;
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = audio.paused ? 'paused' : 'playing';
}

function renderNowPlaying() {
  const t = player.current;
  if (!t) return;
  $('#mini').hidden = false;
  const art = t.art || PLACEHOLDER;
  for (const el of [$('#miniArt'), $('#fullArt')]) {
    el.src = art;
    el.onerror = () => { el.onerror = null; el.src = PLACEHOLDER; };
  }
  $('#miniTitle').textContent = $('#fullTitle').textContent = t.title;
  $('#miniArtist').textContent = $('#fullArtist').textContent = t.artist;
  $('#fullSource').textContent = { audius: 'Sumber: Audius (gratis & legal)', radio: 'Radio live · Radio Browser', local: 'Lagu dari HP kamu' }[t.kind];
  updateFavIcon();
  updateOfflineBtn();
  updatePlayIcons();
  if ('mediaSession' in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: t.title,
      artist: t.artist,
      album: APP_NAME,
      artwork: [{ src: new URL(art, location.href).href, sizes: '480x480' }],
    });
  }
  document.title = `${t.title} · ${APP_NAME}`;
}

function markPlaying() {
  const id = player.current?.id;
  $$('.item').forEach((el) => el.classList.toggle('playing', el.dataset.id === id));
}

$('#miniPlay').onclick = toggle;
$('#playBtn').onclick = toggle;
$('#miniNext').onclick = () => next();
$('#nextBtn').onclick = () => next();
$('#prevBtn').onclick = prev;
$('#miniOpen').onclick = () => { $('#full').hidden = false; };
$('#miniArt').onclick = () => { $('#full').hidden = false; };
$('#fullClose').onclick = () => { $('#full').hidden = true; };

function updateModeBtns() {
  $('#shuffleBtn').classList.toggle('on', player.shuffle);
  $('#repeatBtn').classList.toggle('on', player.repeat !== 'off');
  $('#repeatBtn').dataset.one = player.repeat === 'one' ? '1' : '';
  $('#repeatBtn').title = { off: 'Ulangi: mati', all: 'Ulangi: semua', one: 'Ulangi: satu lagu' }[player.repeat];
}
$('#shuffleBtn').onclick = () => { player.shuffle = !player.shuffle; store.set('shuffle', player.shuffle); updateModeBtns(); toast(player.shuffle ? 'Acak: aktif' : 'Acak: mati'); };
$('#repeatBtn').onclick = () => {
  player.repeat = { off: 'all', all: 'one', one: 'off' }[player.repeat];
  store.set('repeat', player.repeat); updateModeBtns();
  toast({ off: 'Ulangi: mati', all: 'Ulangi semua', one: 'Ulangi satu lagu' }[player.repeat]);
};

/* ---------- simpan offline (lagu Audius) ----------
 * Lagu disimpan di dalam aplikasi (IndexedDB), seperti fitur offline di aplikasi musik lain.
 * Setelah tersimpan, lagu ada di Koleksi → "Offline & Lagu di HP" dan bisa diputar tanpa internet. */
const offlineIds = new Map(); // id lagu Audius → catatan offline (berisi blob)
async function refreshOfflineIds() {
  const all = await db.all().catch(() => []);
  offlineIds.clear(); localRecs.clear();
  all.forEach((s) => { localRecs.set(s.id, s); if (s.srcId) offlineIds.set(s.srcId, s); });
  updateOfflineBtn();
}
async function saveOffline(t) {
  if (offlineIds.has(t.id)) return;
  const r = await fetch(trackSrc(t));
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const blob = await r.blob();
  let art = '';
  if (t.art) { try { art = await blobToDataURL(await (await fetch(t.art)).blob()); } catch {} }
  const rec = {
    id: 'o:' + t.audiusId, srcId: t.id, kind: 'local', title: t.title, artist: t.artist,
    art, duration: t.duration, blob, added: Date.now(),
  };
  await db.put(rec);
  localRecs.set(rec.id, rec);
  offlineIds.set(t.id, rec);
  if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
}
const mb = (b) => (b >= 1e9 ? (b / 1e9).toFixed(1) + ' GB' : Math.max(1, Math.round(b / 1e6)) + ' MB');
async function storageText() {
  try { const e = await navigator.storage.estimate(); return `Penyimpanan terpakai ${mb(e.usage)} dari ±${mb(e.quota)} yang tersedia.`; }
  catch { return ''; }
}
function updateOfflineBtn() {
  const t = player.current;
  const b = $('#offlineBtn');
  b.hidden = !t || t.kind !== 'audius';
  b.classList.toggle('done', !!t && offlineIds.has(t.id));
}
async function blobToDataURL(blob) {
  return new Promise((res) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => res(''); r.readAsDataURL(blob); });
}
$('#offlineBtn').onclick = async () => {
  const t = player.current;
  if (!t || t.kind !== 'audius') return;
  if (offlineIds.has(t.id)) { toast('Sudah tersimpan offline ✓'); return; }
  const b = $('#offlineBtn');
  b.disabled = true;
  toast('Menyimpan offline…');
  try {
    await saveOffline(t);
    updateOfflineBtn();
    toast('Tersimpan offline ✓ (Koleksi → Offline)');
  } catch {
    toast('Gagal menyimpan. Coba lagi saat internet stabil.');
  } finally { b.disabled = false; }
};

/* ---------- favorit ---------- */
let favs = store.get('favs', []); // simpan track tanpa blob
const isFav = (id) => favs.some((f) => f.id === id);
function updateFavIcon() {
  const t = player.current;
  const on = t && isFav(t.id);
  $('#favBtn').innerHTML = on ? ICON_HEART : ICON_HEART_O;
  $('#favBtn').classList.toggle('on', !!on);
}
$('#favBtn').onclick = () => {
  const t = player.current;
  if (!t) return;
  if (t.kind === 'local') { toast('Lagu dari HP sudah tersimpan di "Lagu di HP".'); return; }
  if (isFav(t.id)) favs = favs.filter((f) => f.id !== t.id);
  else { const { _retried, ...clean } = t; favs.unshift(clean); }
  store.set('favs', favs);
  updateFavIcon();
  if (currentView === 'library') renderLibrary();
};

/* ---------- daftar lagu ---------- */
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function renderList(el, tracks, { emptyText = 'Tidak ada hasil.', onDelete, onPick, onSave, onMoveUp } = {}) {
  if (!tracks.length) { el.innerHTML = `<p class="empty">${esc(emptyText)}</p>`; return; }
  el.innerHTML = tracks.map((t, i) => `
    <div class="item${player.current?.id === t.id ? ' playing' : ''}" data-i="${i}" data-id="${esc(t.id)}" role="button" tabindex="0">
      ${t.art ? `<img loading="lazy" src="${esc(t.art)}" alt="" onerror="this.replaceWith(Object.assign(document.createElement('div'),{className:'ph',textContent:'♪'}))">` : '<div class="ph">♪</div>'}
      <div class="meta"><div class="t">${esc(t.title)}</div><div class="s">${esc(t.artist)}</div></div>
      <span class="x">${t.kind === 'radio' ? esc(t.extra) : t.duration ? esc(fmt(t.duration)) : ''}</span>
      ${onMoveUp && i > 0 ? '<button class="up icon-btn" aria-label="Naikkan">↑</button>' : ''}
      ${onSave ? '<button class="add icon-btn" aria-label="Simpan">＋</button>' : ''}
      ${onDelete ? '<button class="del icon-btn" aria-label="Hapus">✕</button>' : ''}
    </div>`).join('');
  el.onclick = (e) => {
    const row = e.target.closest('.item');
    if (!row) return;
    const i = +row.dataset.i;
    if (e.target.closest('.del')) { onDelete(tracks[i]); return; }
    if (e.target.closest('.add')) { onSave(tracks[i]); return; }
    if (e.target.closest('.up')) { onMoveUp(tracks[i], i); return; }
    if (onPick) { onPick(tracks[i]); return; }
    playList(tracks, i);
  };
}
const loading = (el) => { el.innerHTML = '<div class="spinner"></div>'; };
const failed = (el, retry) => {
  el.innerHTML = '<p class="empty">Gagal memuat. Periksa internet atau ganti server di ⚙️.<br><br><button class="btn">Coba lagi</button></p>';
  el.querySelector('.btn').onclick = retry;
};

/* ---------- Beranda: Trending Audius ---------- */
const GENRES = ['Semua', 'Electronic', 'Hip-Hop/Rap', 'Pop', 'Lo-Fi', 'R&B/Soul', 'Rock', 'Alternative', 'Acoustic', 'Jazz', 'Ambient', 'Dance & EDM', 'House', 'Classical'];
let genre = 'Semua';
function renderGenreChips() {
  $('#genreChips').innerHTML = GENRES.map((g) => `<button class="chip${g === genre ? ' active' : ''}" data-g="${esc(g)}">${esc(g)}</button>`).join('');
  $('#genreChips').onclick = (e) => {
    const b = e.target.closest('.chip'); if (!b) return;
    genre = b.dataset.g; renderGenreChips(); loadHome();
  };
}
async function loadHome() {
  const el = $('#homeList');
  loading(el);
  try {
    const g = genre === 'Semua' ? '' : `&genre=${encodeURIComponent(genre)}`;
    const d = await tryHosts('audius', `/v1/tracks/trending?app_name=${APP_NAME}&limit=50${g}`);
    renderList(el, (d.data || []).filter((t) => t.is_streamable !== false).map(fromAudius));
  } catch { failed(el, loadHome); }
}

/* ---------- Cari (gabungan semua sumber) ----------
 * Audius + Radio selalu dicari; YouTube & Spotify ikut kalau kuncinya sudah diisi di Supabase.
 * Tiap sumber tampil sendiri-sendiri: kalau satu gagal, yang lain tetap muncul. */
async function audiusSearch(q) {
  let err;
  for (let round = 0; round < 2; round++) { // 2 putaran ke semua server
    try {
      const d = await tryHosts('audius', `/v1/tracks/search?query=${encodeURIComponent(q)}&app_name=${APP_NAME}&limit=40`, 15000);
      return (d.data || []).filter((t) => t.is_streamable !== false).map(fromAudius);
    } catch (e) { err = e; }
  }
  throw err;
}
async function radioSearch(q) {
  const d = await tryHosts('radio', `/json/stations/search?name=${encodeURIComponent(q)}&limit=30&hidebroken=true&order=clickcount&reverse=true${httpsOnly ? '&is_https=true' : ''}`, 12000);
  return d.filter((s) => !httpsOnly || (s.url_resolved || s.url || '').startsWith('https')).map(fromRadio);
}
async function searchYT(q) {
  const title = (s) => new DOMParser().parseFromString(s, 'text/html').body.textContent;
  if (serverStatus?.yt) {
    const d = await callServer('yt', q);
    return d.items.map((t) => ytItem({ v: t.id }, { title: title(t.title), artist: t.artist, art: t.art }));
  }
  const d = await fetchJSON(`https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&videoEmbeddable=true&maxResults=25&q=${encodeURIComponent(q)}&key=${encodeURIComponent(ytKey)}`, 12000);
  return (d.items || []).map((it) => ytItem({ v: it.id.videoId }, {
    title: title(it.snippet.title), artist: it.snippet.channelTitle, art: it.snippet.thumbnails?.medium?.url,
  }));
}
async function searchSP(q) {
  const d = await callServer('sp', q);
  return d.items.map((t) => Object.assign(spItem({ type: 'track', id: t.id }, { title: t.title, artist: t.artist, art: t.art }), { duration: t.duration }));
}
function openEmbedAnywhere(item) {
  show('stream');
  if (svc !== item.svc) setSvc(item.svc);
  openEmbed(item);
}
const extLinks = (q) => `<a target="_blank" rel="noopener" href="https://www.youtube.com/results?search_query=${encodeURIComponent(q)}">YouTube</a> ·
  <a target="_blank" rel="noopener" href="https://open.spotify.com/search/${encodeURIComponent(q)}">Spotify</a> ·
  <a target="_blank" rel="noopener" href="https://www.tiktok.com/search?q=${encodeURIComponent(q)}">TikTok</a>`;

// Isi satu kotak hasil; kalau gagal tampilkan tombol "Coba lagi" khusus kotak itu
function fillSection(box, run, opts, limit = 0) {
  box.innerHTML = '<div class="spinner"></div>';
  run().then((items) => {
    if (!box.isConnected) return;
    renderList(box, limit ? items.slice(0, limit) : items, { emptyText: 'Tidak ada hasil di sini.', ...opts });
  }).catch(() => {
    if (!box.isConnected) return;
    box.innerHTML = '<p class="empty small">Gagal memuat. <button class="link-btn">Coba lagi</button></p>';
    box.querySelector('button').onclick = () => fillSection(box, run, opts, limit);
  });
}

let recent = store.get('recent', []);
function renderRecent() {
  $('#recentChips').innerHTML = recent.map((q) => `<button class="chip" data-q="${esc(q)}">${esc(q)}</button>`).join('');
}
$('#recentChips').onclick = (e) => {
  const b = e.target.closest('[data-q]'); if (!b) return;
  $('#searchInput').value = b.dataset.q; $('#searchForm').requestSubmit();
};

$('#searchForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const q = $('#searchInput').value.trim();
  if (!q) return;
  $('#searchInput').blur();
  if (/^(https?:\/\/|spotify:)/i.test(q)) {
    if (!(await handleLink(q))) toast('Link ini belum didukung. Pakai link YouTube, Spotify, TikTok, atau Audius.');
    $('#searchInput').value = '';
    return;
  }
  recent = [q, ...recent.filter((x) => x.toLowerCase() !== q.toLowerCase())].slice(0, 8);
  store.set('recent', recent); renderRecent();

  const embedOpts = { onPick: openEmbedAnywhere, onSave: saveStream };
  const sections = [
    { key: 'audius', title: 'Lagu · Audius (bisa offline)', run: () => audiusSearch(q), opts: {} },
    canSearch('yt') && { key: 'yt', title: 'YouTube', run: () => searchYT(q), opts: embedOpts },
    canSearch('sp') && { key: 'sp', title: 'Spotify', run: () => searchSP(q), opts: embedOpts },
    { key: 'radio', title: 'Radio', run: () => radioSearch(q), opts: {}, limit: 10 },
  ].filter(Boolean);
  const missing = !canSearch('yt') || !canSearch('sp');
  const el = $('#searchList');
  el.innerHTML = (missing ? `<p class="hint note">Cari juga di: ${extLinks(q)}. Salin link-nya lalu tempel di sini.</p>` : '')
    + sections.map((s) => `<h3 class="sub">${esc(s.title)}</h3><div class="list" data-sec="${s.key}"></div>`).join('');
  for (const s of sections) fillSection(el.querySelector(`[data-sec="${s.key}"]`), s.run, s.opts, s.limit);
});

/* ---------- Radio ---------- */
const RADIO_CHIPS = [
  { label: 'Indonesia', q: 'countrycode=ID' },
  { label: 'Terpopuler', q: '' },
  { label: 'Pop', q: 'tag=pop' },
  { label: 'Jazz', q: 'tag=jazz' },
  { label: 'Lo-Fi', q: 'tag=lofi' },
  { label: 'Dangdut', q: 'tag=dangdut' },
  { label: 'K-Pop', q: 'tag=kpop' },
  { label: 'Klasik', q: 'tag=classical' },
  { label: 'Rock', q: 'tag=rock' },
  { label: 'Berita', q: 'tag=news' },
];
let radioChip = 0;
function renderRadioChips() {
  $('#radioChips').innerHTML = RADIO_CHIPS.map((c, i) => `<button class="chip${i === radioChip ? ' active' : ''}" data-i="${i}">${esc(c.label)}</button>`).join('');
  $('#radioChips').onclick = (e) => {
    const b = e.target.closest('.chip'); if (!b) return;
    radioChip = +b.dataset.i; $('#radioInput').value = ''; renderRadioChips(); loadRadio(RADIO_CHIPS[radioChip].q);
  };
}
async function loadRadio(query) {
  const el = $('#radioList');
  loading(el);
  const params = `${query}&limit=80&hidebroken=true&order=clickcount&reverse=true${httpsOnly ? '&is_https=true' : ''}`;
  try {
    const d = await tryHosts('radio', `/json/stations/search?${params}`);
    // iPhone (https) memblokir stream http biasa
    const list = d.filter((s) => !httpsOnly || (s.url_resolved || s.url || '').startsWith('https')).map(fromRadio);
    renderList(el, list, { emptyText: 'Tidak ada stasiun ditemukan.' });
  } catch { failed(el, () => loadRadio(query)); }
}
$('#radioForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const q = $('#radioInput').value.trim();
  if (!q) return;
  $('#radioInput').blur();
  radioChip = -1; renderRadioChips();
  loadRadio(`name=${encodeURIComponent(q)}`);
});

/* ---------- Koleksi ---------- */
let libTab = 'fav';
$$('[data-lib]').forEach((b) => b.onclick = () => {
  libTab = b.dataset.lib;
  $$('[data-lib]').forEach((x) => x.classList.toggle('active', x === b));
  renderLibrary();
});
async function renderLibrary() {
  const el = $('#libList');
  el.onclick = null;
  $('#localTools').hidden = libTab !== 'local';
  if (libTab === 'pl') return openPl ? renderPlDetail() : renderPlaylists();
  if (libTab === 'hist') {
    renderList(el, playHistory, { emptyText: 'Belum ada lagu yang diputar.' });
    if (playHistory.length) {
      const b = document.createElement('button');
      b.className = 'link-btn'; b.textContent = 'Hapus riwayat';
      b.onclick = () => { playHistory = []; store.set('playHistory', playHistory); renderLibrary(); };
      el.append(b);
    }
    return;
  }
  if (libTab === 'fav') {
    renderList(el, favs, {
      emptyText: 'Belum ada favorit. Buka pemutar lalu tekan ♡.',
      onDelete: (t) => { favs = favs.filter((f) => f.id !== t.id); store.set('favs', favs); updateFavIcon(); renderLibrary(); },
    });
  } else if (libTab === 'queue') {
    renderList(el, player.queue, { emptyText: 'Antrean kosong.' });
  } else {
    loading(el);
    storageText().then((t) => { $('#storageInfo').textContent = t; });
    const songs = (await db.all().catch(() => [])).sort((a, b) => b.added - a.added);
    renderList(el, songs, {
      emptyText: 'Belum ada lagu. Tekan "Tambah lagu dari HP" lalu pilih dari aplikasi File.',
      onDelete: async (t) => {
        if (!confirm(`Hapus "${t.title}" dari aplikasi?`)) return;
        await db.del(t.id);
        if (blobUrls.has(t.id)) { URL.revokeObjectURL(blobUrls.get(t.id)); blobUrls.delete(t.id); }
        await refreshOfflineIds();
        renderLibrary();
      },
    });
  }
}
$('#fileInput').addEventListener('change', async (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  if (!files.length) return;
  toast(`Menyimpan ${files.length} lagu…`);
  for (const f of files) {
    const name = f.name.replace(/\.[^.]+$/, '');
    const [artist, title] = name.includes(' - ') ? name.split(' - ', 2) : ['Lagu saya', name];
    const dur = await new Promise((res) => {
      const a = new Audio(); const u = URL.createObjectURL(f);
      a.preload = 'metadata'; a.src = u;
      a.onloadedmetadata = () => { res(a.duration); URL.revokeObjectURL(u); };
      a.onerror = () => { res(0); URL.revokeObjectURL(u); };
    });
    const rec = { id: 'l:' + Date.now() + Math.random().toString(36).slice(2, 7), kind: 'local', title: title.trim(), artist: artist.trim(), art: '', duration: dur, blob: f, added: Date.now() };
    await db.put(rec);
    localRecs.set(rec.id, rec);
  }
  if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
  toast('Lagu tersimpan ✓');
  renderLibrary();
});

/* ---------- YouTube & Spotify (player resmi / embed) ----------
 * Diputar lewat player resmi mereka (iframe), bukan diambil suaranya.
 * Batasan: iklan YouTube bisa muncul, Spotify hanya 30 detik kalau tidak login Premium,
 * dan iOS menghentikan embed saat layar dikunci.
 */
let svc = 'yt';
let ytKey = store.get('ytKey', '');
let streamSaved = store.get('streamSaved', []);
let embedItem = null;

function parseYouTube(text) {
  let u;
  try { u = new URL(text.trim()); } catch { return null; }
  const host = u.hostname.replace(/^(www|m|music)\./, '');
  let v = null;
  if (host === 'youtu.be') v = u.pathname.slice(1).split('/')[0];
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    v = u.searchParams.get('v');
    const m = u.pathname.match(/^\/(shorts|live|embed)\/([\w-]{11})/);
    if (m) v = m[2];
  } else return null;
  const list = u.searchParams.get('list');
  if (v && !/^[\w-]{11}$/.test(v)) v = null;
  if (!v && !list) return null;
  return { v, list };
}
function parseSpotify(text) {
  const t = text.trim();
  let m = t.match(/^spotify:(track|album|playlist|artist|episode|show):([A-Za-z0-9]+)$/);
  if (!m) {
    try {
      const u = new URL(t);
      if (u.hostname !== 'open.spotify.com') return null;
      m = u.pathname.match(/^\/(?:intl-[a-z-]+\/)?(?:embed\/)?(track|album|playlist|artist|episode|show)\/([A-Za-z0-9]+)/i);
    } catch { return null; }
  }
  return m ? { type: m[1].toLowerCase(), id: m[2] } : null;
}

function parseTikTok(text) {
  let u;
  try { u = new URL(text.trim()); } catch { return null; }
  if (!/(^|\.)tiktok\.com$/.test(u.hostname)) return null;
  const m = u.pathname.match(/\/(?:video|v|embed\/v2|player\/v1)\/(\d{8,})/);
  if (m) return { id: m[1], url: u.href };
  if (/^(vm|vt)\.tiktok\.com$/.test(u.hostname) || u.pathname.startsWith('/t/')) return { short: u.href };
  return null;
}
function ttItem(id, url, meta = {}) {
  return {
    id: 'tt:' + id,
    svc: 'tt',
    title: meta.title || 'Video TikTok',
    artist: meta.artist || 'TikTok',
    art: meta.art || '',
    url: url || `https://www.tiktok.com/@/video/${id}`,
    embed: `https://www.tiktok.com/player/v1/${id}?music_info=1&description=1&autoplay=1&rel=0`,
  };
}

function ytItem({ v, list }, meta = {}) {
  const base = 'https://www.youtube-nocookie.com/embed/';
  const q = 'autoplay=1&playsinline=1&rel=0';
  const embed = v ? `${base}${v}?${q}${list ? '&list=' + encodeURIComponent(list) : ''}` : `${base}videoseries?list=${encodeURIComponent(list)}&${q}`;
  return {
    id: 'yt:' + (v || 'list:' + list),
    svc: 'yt',
    title: meta.title || (v ? 'Video YouTube' : 'Playlist YouTube'),
    artist: meta.artist || 'YouTube',
    art: meta.art || (v ? `https://i.ytimg.com/vi/${v}/mqdefault.jpg` : ''),
    url: v ? `https://www.youtube.com/watch?v=${v}${list ? '&list=' + list : ''}` : `https://www.youtube.com/playlist?list=${list}`,
    embed,
  };
}
function spItem({ type, id }, meta = {}) {
  const label = { track: 'Lagu', album: 'Album', playlist: 'Playlist', artist: 'Artis', episode: 'Episode', show: 'Podcast' }[type];
  return {
    id: `sp:${type}:${id}`,
    svc: 'sp',
    spType: type,
    title: meta.title || `${label} Spotify`,
    artist: meta.artist || `Spotify · ${label}`,
    art: meta.art || '',
    url: `https://open.spotify.com/${type}/${id}`,
    embed: `https://open.spotify.com/embed/${type}/${id}?utm_source=generator`,
  };
}

// Ambil judul & gambar lewat oEmbed resmi (tanpa key)
async function enrich(item) {
  try {
    const ep = {
      yt: 'https://www.youtube.com/oembed?format=json&url=',
      sp: 'https://open.spotify.com/oembed?url=',
      tt: 'https://www.tiktok.com/oembed?url=',
    }[item.svc];
    const d = await fetchJSON(ep + encodeURIComponent(item.url), 7000);
    if (d.title) item.title = d.title;
    if (d.author_name) item.artist = d.author_name;
    if (!item.art && d.thumbnail_url) item.art = d.thumbnail_url;
  } catch { /* biarkan judul default */ }
  return item;
}

function openEmbed(item) {
  embedItem = item;
  audio.pause(); // hanya satu yang bunyi
  const f = document.createElement('iframe');
  f.src = item.embed;
  f.allow = 'autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture';
  f.allowFullscreen = true;
  f.referrerPolicy = 'strict-origin-when-cross-origin';
  f.title = item.title;
  if (item.svc === 'yt' || item.svc === 'tt') f.className = item.svc;
  else f.height = item.spType === 'track' || item.spType === 'episode' ? 152 : 352;
  $('#embedBox').replaceChildren(f);
  $('#embedTitle').textContent = item.title;
  $('#embedOpen').href = item.url;
  $('#embedSave').hidden = streamSaved.some((s) => s.id === item.id);
  $('#embedWrap').hidden = false;
  window.scrollTo(0, 0);
}
function closeEmbed() {
  if (!embedItem) return;
  embedItem = null;
  $('#embedBox').replaceChildren(); // menghapus iframe = menghentikan suara
  $('#embedWrap').hidden = true;
}
audio.addEventListener('play', closeEmbed);
$('#embedClose').onclick = closeEmbed;
$('#embedSave').onclick = () => { if (embedItem) saveStream(embedItem); };

function saveStream(item) {
  if (streamSaved.some((s) => s.id === item.id)) { toast('Sudah tersimpan'); return; }
  streamSaved.unshift({ ...item });
  store.set('streamSaved', streamSaved);
  if (embedItem?.id === item.id) $('#embedSave').hidden = true;
  toast('Tersimpan ✓');
  renderStreamSaved();
}
function renderStreamSaved() {
  const list = streamSaved.filter((s) => s.svc === svc);
  renderList($('#streamSaved'), list, {
    emptyText: `Belum ada. Tempel link ${{ yt: 'YouTube', sp: 'Spotify', tt: 'TikTok' }[svc]} lalu tekan "＋ Simpan".`,
    onPick: openEmbed,
    onDelete: (t) => { streamSaved = streamSaved.filter((s) => s.id !== t.id); store.set('streamSaved', streamSaved); renderStreamSaved(); },
  });
}

/* --- server pencarian (Supabase) --- */
let serverStatus = null;
async function callServer(svcName, q = '') {
  const r = await fetch(`${SUPABASE_URL}/functions/v1/search?svc=${svcName}&q=${encodeURIComponent(q)}`, {
    headers: { Authorization: 'Bearer ' + SUPABASE_ANON, apikey: SUPABASE_ANON },
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'Server error ' + r.status);
  return d;
}
async function loadServerStatus() {
  try { serverStatus = await callServer('status'); } catch { serverStatus = { yt: false, sp: false }; }
  if (currentView === 'stream') setSvc(svc, true);
}
const canSearch = (s) => (s === 'yt' ? !!(serverStatus?.yt || ytKey) : !!serverStatus?.sp);

function setSvc(s, keepInput = false) {
  svc = s;
  $$('[data-svc]').forEach((b) => b.classList.toggle('active', b.dataset.svc === s));
  const inp = $('#streamInput');
  if (!keepInput) { inp.value = ''; $('#streamResults').innerHTML = ''; }
  const search = canSearch(s);
  if (s === 'yt') {
    inp.placeholder = search ? 'Cari lagu di YouTube atau tempel link…' : 'Tempel link YouTube di sini…';
    $('#streamHint').textContent = search
      ? 'Iklan bisa muncul (dari YouTube). Suara berhenti saat layar dikunci.'
      : 'Di aplikasi YouTube: Bagikan → Salin link, lalu tekan Tempel. (Cari langsung aktif setelah YT_API_KEY diisi di Supabase.)';
  } else if (s === 'tt') {
    inp.placeholder = 'Tempel link TikTok di sini…';
    $('#streamHint').textContent = 'Di TikTok: Bagikan → Salin tautan, lalu tekan Tempel. Mau suara TikTok bisa didengar offline? '
      + 'Simpan videonya ke HP (atau potong dulu), lalu masukkan di Koleksi → Offline & Lagu di HP.';
  } else {
    inp.placeholder = search ? 'Cari lagu di Spotify atau tempel link…' : 'Tempel link Spotify di sini…';
    $('#streamHint').textContent = (search ? '' : 'Di Spotify: ⋯ → Bagikan → Salin link, lalu tekan Tempel. ')
      + 'Tanpa login Premium hanya 30 detik. Tekan "Buka app" untuk memutar penuh di aplikasi Spotify.';
  }
  renderStreamSaved();
}
$$('[data-svc]').forEach((b) => b.onclick = () => setSvc(b.dataset.svc));

/* --- satu pintu untuk semua link: YouTube, Spotify, Audius --- */
async function handleLink(text) {
  const yt = parseYouTube(text);
  const sp = parseSpotify(text);
  if (yt || sp) {
    if (currentView !== 'stream') show('stream');
    const want = yt ? 'yt' : 'sp';
    if (svc !== want) setSvc(want);
    const item = yt ? ytItem(yt) : spItem(sp);
    openEmbed(item);
    await enrich(item);
    if (embedItem?.id === item.id) $('#embedTitle').textContent = item.title;
    return true;
  }
  const tt = parseTikTok(text);
  if (tt) {
    if (currentView !== 'stream') show('stream');
    if (svc !== 'tt') setSvc('tt');
    let id = tt.id, url = tt.url;
    if (!id) {
      try { const d = await callServer('resolve', tt.short); id = d.id; url = d.url; }
      catch { toast('Link TikTok tidak bisa dibuka. Coba salin ulang.'); return true; }
    }
    const item = ttItem(id, url);
    openEmbed(item);
    await enrich(item);
    if (embedItem?.id === item.id) $('#embedTitle').textContent = item.title;
    return true;
  }
  if (/^https?:\/\/(www\.)?audius\.co\//i.test(text)) {
    try {
      const d = await tryHosts('audius', `/v1/resolve?url=${encodeURIComponent(text)}&app_name=${APP_NAME}`);
      if (!d.data?.id || !d.data?.title) throw new Error('bukan lagu');
      playList([fromAudius(d.data)], 0);
      $('#full').hidden = false;
      toast('Tekan ⬇ untuk simpan offline');
    } catch { toast('Link Audius tidak bisa dibuka (harus link lagu).'); }
    return true;
  }
  return false;
}

$('#pasteBtn').onclick = async () => {
  let text = '';
  try { text = (await navigator.clipboard.readText()).trim(); } catch { /* ditolak */ }
  if (!text) { $('#streamInput').focus(); toast('Tahan kolom di atas lalu pilih "Tempel".'); return; }
  $('#streamInput').value = text;
  $('#streamForm').requestSubmit();
};

$('#streamForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = $('#streamInput').value.trim();
  if (!text) return;
  $('#streamInput').blur();
  if (/^(https?:\/\/|spotify:)/i.test(text)) {
    if (await handleLink(text)) $('#streamInput').value = '';
    else toast('Link ini belum didukung. Pakai link YouTube, Spotify, TikTok, atau Audius.');
    return;
  }
  const el = $('#streamResults');
  const name = { yt: 'YouTube', sp: 'Spotify', tt: 'TikTok' }[svc];
  // Selalu ada hasil: kalau sumber ini belum bisa dicari (atau gagal), tampilkan hasil Audius.
  const fallback = (why) => {
    el.innerHTML = `<p class="hint note">${esc(why)} Buka ${extLinks(text)}, salin link-nya, lalu tekan Tempel.</p>
      <h3 class="sub">Lagu · Audius (bisa offline)</h3><div class="list" data-sec="aud"></div>`;
    fillSection(el.querySelector('[data-sec="aud"]'), () => audiusSearch(text), {});
  };
  if (svc === 'tt') return fallback('TikTok tidak menyediakan pencarian untuk aplikasi lain.');
  if (!canSearch(svc)) return fallback(`Cari langsung di ${name} belum aktif (kunci belum diisi di Supabase), jadi ini hasil dari Audius.`);
  loading(el);
  try {
    const items = svc === 'sp' ? await searchSP(text) : await searchYT(text);
    renderList(el, items, { emptyText: `Tidak ada hasil untuk "${text}".`, onPick: openEmbed, onSave: saveStream });
  } catch (err) {
    fallback(`Pencarian ${name} gagal (${err.message}), jadi ini hasil dari Audius.`);
  }
});

/* ---------- Playlist sendiri ----------
 * Campur lagu Audius, offline, lagu di HP (mis. suara TikTok), dan radio. Disimpan di HP ini. */
let playlists = store.get('playlists', []); // [{ id, name, items: [track] }]
let openPl = null;
const savePl = () => store.set('playlists', playlists);
function newPlaylist(name) {
  const p = { id: 'p' + Date.now().toString(36), name, items: [] };
  playlists.unshift(p); savePl();
  return p;
}
function addToPlaylist(p, t) {
  if (p.items.some((x) => x.id === t.id)) { toast(`Sudah ada di "${p.name}"`); return; }
  p.items.push(clean(t)); savePl();
  toast(`Ditambahkan ke "${p.name}" ✓`);
}
function askName(def = '') {
  const n = prompt('Nama playlist:', def);
  return n && n.trim() ? n.trim().slice(0, 60) : null;
}
function plOfflineCount(p) {
  return p.items.filter((t) => t.kind === 'local' || offlineIds.has(t.id)).length;
}
function renderPlaylists() {
  const el = $('#libList');
  el.innerHTML = `<button class="btn small" data-new>+ Playlist baru</button>
    ${playlists.length ? playlists.map((p, i) => `
      <div class="item" data-i="${i}" role="button" tabindex="0">
        <div class="ph">≡</div>
        <div class="meta"><div class="t">${esc(p.name)}</div><div class="s">${p.items.length} lagu · ${plOfflineCount(p)} offline</div></div>
      </div>`).join('') : '<p class="empty">Belum ada playlist. Buat satu, lalu putar lagu dan tekan "＋ Playlist" di pemutar.</p>'}`;
  el.onclick = (e) => {
    if (e.target.closest('[data-new]')) { const n = askName(); if (n) { openPl = newPlaylist(n).id; renderLibrary(); } return; }
    const row = e.target.closest('.item'); if (!row) return;
    openPl = playlists[+row.dataset.i].id; renderLibrary();
  };
}
async function downloadPlaylist(p) {
  const todo = p.items.filter((t) => t.kind === 'audius' && !offlineIds.has(t.id));
  if (!todo.length) { toast('Semua lagu playlist ini sudah offline ✓'); return; }
  let ok = 0, fail = 0;
  for (const t of todo) {
    toast(`Menyimpan offline ${ok + fail + 1}/${todo.length}…`);
    try { await saveOffline(t); ok++; } catch { fail++; }
    if (openPl === p.id && libTab === 'pl' && currentView === 'library') $('#plOff').textContent = `${plOfflineCount(p)} offline`;
  }
  updateOfflineBtn();
  toast(fail ? `${ok} lagu tersimpan, ${fail} gagal (coba lagi nanti)` : `${ok} lagu tersimpan offline ✓`);
  if (openPl === p.id && libTab === 'pl') renderLibrary();
}
function renderPlDetail() {
  const p = playlists.find((x) => x.id === openPl);
  if (!p) { openPl = null; return renderPlaylists(); }
  const el = $('#libList');
  const radios = p.items.filter((t) => t.kind === 'radio').length;
  el.innerHTML = `
    <div class="pl-head">
      <button class="link-btn" data-a="back">‹ Semua playlist</button>
      <h2>${esc(p.name)}</h2>
      <p class="hint">${p.items.length} lagu · <span id="plOff">${plOfflineCount(p)} offline</span>${radios ? ` · ${radios} radio (butuh internet)` : ''}</p>
      <p class="hint" id="plStorage"></p>
      <div class="pl-actions">
        <button class="btn small" data-a="play">▶ Putar</button>
        <button class="btn small ghost" data-a="shuf">Acak</button>
        <button class="btn small ghost" data-a="off">⬇ Simpan offline</button>
        <button class="btn small ghost" data-a="ren">Ganti nama</button>
        <button class="btn small ghost" data-a="del">Hapus</button>
      </div>
    </div>
    <div class="list" id="plTracks"></div>`;
  storageText().then((t) => { const n = $('#plStorage'); if (n) n.textContent = t; });
  renderList($('#plTracks'), p.items, {
    emptyText: 'Playlist kosong. Putar lagu lalu tekan "＋ Playlist" di pemutar.',
    onDelete: (t) => { p.items = p.items.filter((x) => x.id !== t.id); savePl(); renderPlDetail(); },
    onMoveUp: (t, i) => { [p.items[i - 1], p.items[i]] = [p.items[i], p.items[i - 1]]; savePl(); renderPlDetail(); },
  });
  el.querySelector('.pl-head').onclick = (e) => {
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (a === 'back') { openPl = null; renderLibrary(); }
    else if (a === 'play' && p.items.length) playList(p.items, 0);
    else if (a === 'shuf' && p.items.length) {
      player.shuffle = true; store.set('shuffle', true); updateModeBtns();
      playList(p.items, Math.floor(Math.random() * p.items.length));
    } else if (a === 'off') downloadPlaylist(p);
    else if (a === 'ren') { const n = askName(p.name); if (n) { p.name = n; savePl(); renderPlDetail(); } }
    else if (a === 'del' && confirm(`Hapus playlist "${p.name}"? (lagu offline tetap tersimpan)`)) {
      playlists = playlists.filter((x) => x.id !== p.id); savePl(); openPl = null; renderLibrary();
    }
  };
}
$('#addPlBtn').onclick = () => {
  if (!player.current) return;
  $('#plPickList').innerHTML = playlists.length
    ? playlists.map((p, i) => `<button class="row-btn" data-i="${i}">${esc(p.name)} <span>${p.items.length} lagu</span></button>`).join('')
    : '<p class="hint">Belum ada playlist.</p>';
  $('#plPicker').showModal();
};
$('#plPickList').onclick = (e) => {
  const b = e.target.closest('[data-i]'); if (!b) return;
  addToPlaylist(playlists[+b.dataset.i], player.current);
  $('#plPicker').close();
};
$('#plPickNew').onclick = () => {
  const n = askName(); if (!n) return;
  addToPlaylist(newPlaylist(n), player.current);
  $('#plPicker').close();
};
$('#plPickClose').onclick = () => $('#plPicker').close();

/* ---------- Sleep timer ----------
 * Dicek setiap kali posisi lagu berubah (tetap jalan saat layar terkunci), plus timer cadangan. */
const sleep = { at: 0, end: false, t: 0 };
function setSleep(min, silent = false) {
  clearTimeout(sleep.t);
  sleep.at = 0; sleep.end = false;
  if (min === 'end') sleep.end = true;
  else if (min > 0) { sleep.at = Date.now() + min * 60000; sleep.t = setTimeout(checkSleep, min * 60000 + 500); }
  updateSleepBtn();
  if (!silent) toast(min === 'end' ? 'Berhenti saat lagu ini selesai' : min > 0 ? `Musik berhenti dalam ${min} menit` : 'Sleep timer dimatikan');
}
function checkSleep() {
  if (sleep.at && Date.now() >= sleep.at) {
    sleep.at = 0; audio.pause(); updateSleepBtn();
    toast('Sleep timer: musik dihentikan');
  } else if (sleep.at) updateSleepBtn();
}
function updateSleepBtn() {
  const b = $('#sleepBtn');
  const on = sleep.at || sleep.end;
  b.classList.toggle('on', !!on);
  b.textContent = sleep.end ? 'Timer: akhir lagu' : sleep.at ? `Timer: ${Math.max(1, Math.ceil((sleep.at - Date.now()) / 60000))} mnt` : 'Sleep timer';
}
$('#sleepBtn').onclick = () => $('#sleepDlg').showModal();
$('#sleepClose').onclick = () => $('#sleepDlg').close();
$('#sleepList').onclick = (e) => {
  const b = e.target.closest('[data-min]'); if (!b) return;
  const v = b.dataset.min;
  setSleep(v === 'end' ? 'end' : +v);
  $('#sleepDlg').close();
};

/* ---------- Riwayat & lanjutkan terakhir ---------- */
let playHistory = store.get('playHistory', []);
function pushHistory(t) {
  playHistory = [clean(t), ...playHistory.filter((h) => h.id !== t.id)].slice(0, 60);
  store.set('playHistory', playHistory);
}
function restoreLast() {
  const q = store.get('lastQueue', null);
  if (!q?.queue?.length) return;
  player.queue = q.queue;
  player.index = Math.min(Math.max(0, q.index), q.queue.length - 1);
  player.resume = store.get('lastPos', 0);
  renderNowPlaying();
  const p = player.resume;
  if (p > 0 && player.current.kind !== 'radio') { $('#cur').textContent = fmt(p); }
}

/* ---------- navigasi tab ---------- */
let currentView = 'home';
const TITLES = { home: 'Beranda', search: 'Cari', radio: 'Radio', stream: 'YT · Spotify · TikTok', library: 'Koleksi' };
const loaded = {};
function show(view) {
  currentView = view;
  $$('.tab').forEach((t) => t.classList.toggle('active', t.dataset.view === view));
  $$('.view').forEach((v) => v.classList.toggle('active', v.id === 'view-' + view));
  $('#pageTitle').textContent = TITLES[view];
  window.scrollTo(0, 0);
  if (view === 'home' && !loaded.home) { loaded.home = 1; loadHome(); }
  if (view === 'radio' && !loaded.radio) { loaded.radio = 1; loadRadio(RADIO_CHIPS[0].q); }
  if (view === 'search') setTimeout(() => $('#searchInput').focus(), 50);
  if (view === 'library') renderLibrary();
  if (view === 'stream' && !loaded.stream) { loaded.stream = 1; setSvc(svc); }
}
$$('.tab').forEach((t) => t.onclick = () => show(t.dataset.view));

/* ---------- pengaturan server ---------- */
function fillSelect(sel, list, cur) {
  sel.innerHTML = ['auto', ...list].map((h) => `<option value="${esc(h)}"${h === cur ? ' selected' : ''}>${h === 'auto' ? 'Otomatis (disarankan)' : esc(h.replace('https://', ''))}</option>`).join('');
}
$('#settingsBtn').onclick = () => {
  fillSelect($('#audiusHost'), servers.audius, servers.audiusSel);
  fillSelect($('#radioHost'), servers.radio, servers.radioSel);
  $('#httpsOnly').checked = httpsOnly;
  $('#ytKey').value = ytKey;
  $('#settings').showModal();
};
$('#settings').addEventListener('close', () => {
  servers.audiusSel = $('#audiusHost').value; store.set('audiusSel', servers.audiusSel);
  servers.radioSel = $('#radioHost').value; store.set('radioSel', servers.radioSel);
  servers.audiusActive = servers.radioActive = undefined;
  const h = $('#httpsOnly').checked;
  if (h !== httpsOnly) { httpsOnly = h; store.set('httpsOnly', h); loaded.radio = 0; }
  const k = $('#ytKey').value.trim();
  if (k !== ytKey) { ytKey = k; store.set('ytKey', k); if (currentView === 'stream' && svc === 'yt') setSvc('yt'); }
  toast('Pengaturan disimpan');
  if (currentView === 'home') loadHome();
  if (currentView === 'radio') { loaded.radio = 1; loadRadio(radioChip >= 0 ? RADIO_CHIPS[radioChip].q : `name=${encodeURIComponent($('#radioInput').value.trim())}`); }
});

/* ---------- toast ---------- */
let toastT;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg; el.hidden = false;
  clearTimeout(toastT); toastT = setTimeout(() => { el.hidden = true; }, 2200);
}

/* ---------- mulai ---------- */
renderGenreChips();
renderRadioChips();
renderRecent();
restoreLast();
updateModeBtns();
updatePlayIcons();
show('home');
refreshServerLists();
loadServerStatus();
refreshOfflineIds();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
