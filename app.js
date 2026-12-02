'use strict';

const RELAY = 'https://ntfy.sh';
const KEY = { auth: 'absen.auth', config: 'absen.config', records: 'absen.records' };
const ADMIN_FLAG = 'absen.admin';
const MAX_ACCURACY = 100;
const GPS_OPTIONS = { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 };

const $ = id => document.getElementById(id);
const read = (key, fallback) => JSON.parse(localStorage.getItem(key)) ?? fallback;
const write = (key, value) => localStorage.setItem(key, JSON.stringify(value));
const esc = text => String(text).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const b64 = bytes => btoa(String.fromCharCode(...bytes));
const unb64 = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));
const randomBytes = size => crypto.getRandomValues(new Uint8Array(size));
const enc = obj => b64(new TextEncoder().encode(JSON.stringify(obj)));
const dec = text => JSON.parse(new TextDecoder().decode(unb64(text)));
const topicOf = id => `${RELAY}/absengps-${id}`;
const linkOf = c => `${location.href.split('#')[0]}#c=${encodeURIComponent(enc(c))}`;
const isConfig = c => Boolean(c && c.id && c.n && c.k && [c.la, c.lo, c.r, c.e].every(Number.isFinite));
const isRecord = r => Boolean(r && r.s && r.sn && r.nim && r.nama && Number.isFinite(r.d)
  && String(r.nim).length <= 20 && String(r.nama).length <= 60);

let config = loadConfig();
let lastDistance = 0;
let pending = '';

function loadConfig() {
  const match = location.hash.match(/^#c=(.+)$/);
  try {
    const fromLink = match && dec(decodeURIComponent(match[1]));
    if (isConfig(fromLink)) return fromLink;
  } catch {
    /* link rusak: gunakan konfigurasi tersimpan */
  }
  const saved = read(KEY.config, null);
  return isConfig(saved) ? saved : null;
}

const isClosed = () => Date.now() >= config.e;

function distance(lat1, lon1, lat2, lon2) {
  const rad = deg => deg * Math.PI / 180;
  const h = Math.sin(rad(lat2 - lat1) / 2) ** 2
    + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lon2 - lon1) / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(h));
}

function getPosition(onSuccess, onError) {
  if (!navigator.geolocation) return onError({ code: 0 });
  navigator.geolocation.getCurrentPosition(onSuccess, onError, GPS_OPTIONS);
}

async function copyText(inputId, button) {
  await navigator.clipboard.writeText($(inputId).value);
  const label = button.textContent;
  button.textContent = 'Tersalin';
  setTimeout(() => { button.textContent = label; }, 1500);
}

/* ---------- Enkripsi (AES-GCM, kunci ada di link absen) ---------- */

const importKey = key => crypto.subtle.importKey('raw', unb64(key), 'AES-GCM', false, ['encrypt', 'decrypt']);

async function seal(obj, key) {
  const iv = randomBytes(12);
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await importKey(key),
    new TextEncoder().encode(JSON.stringify(obj)));
  return b64([...iv, ...new Uint8Array(data)]);
}

async function unseal(text, key) {
  const bytes = unb64(text);
  const data = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12) },
    await importKey(key), bytes.slice(12));
  return JSON.parse(new TextDecoder().decode(data));
}

/* ---------- Navigasi ---------- */

document.querySelectorAll('nav button').forEach(button => {
  button.onclick = () => {
    document.querySelectorAll('nav button').forEach(b => b.classList.toggle('active', b === button));
    $('user').hidden = button.dataset.view !== 'user';
    $('admin').hidden = button.dataset.view !== 'admin';
    if (!$('admin').hidden) renderAdmin();
  };
});

window.addEventListener('hashchange', () => {
  config = loadConfig();
  renderSession();
});

/* ---------- Menu user ---------- */

function renderSession() {
  const closed = Boolean(config) && isClosed();
  $('sessionName').textContent = config ? config.n : 'Belum ada sesi absen';
  $('sessionInfo').textContent = config
    ? `Radius ${config.r} m dari titik sesi. Ditutup pukul ${new Date(config.e)
      .toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}.`
    : 'Buka link absen dari dosen.';
  $('btnLocate').disabled = !config || closed;
  $('formAbsen').hidden = true;
  $('proof').hidden = true;
  if (closed) setStatus('Sesi absen sudah ditutup.', 'bad');
}

function setStatus(text, type = '') {
  $('status').textContent = text;
  $('status').className = `status ${type}`;
}

$('btnLocate').onclick = () => {
  if (isClosed()) return renderSession();
  setStatus('Mencari lokasi...');
  $('formAbsen').hidden = true;
  getPosition(({ coords }) => {
    lastDistance = distance(coords.latitude, coords.longitude, config.la, config.lo);
    const dist = Math.round(lastDistance);
    const acc = Math.round(coords.accuracy);
    if (lastDistance > config.r) {
      setStatus(`Di luar radius. Jarak Anda ${dist} m, maksimal ${config.r} m.`, 'bad');
    } else if (coords.accuracy > MAX_ACCURACY) {
      setStatus(`Akurasi GPS rendah (±${acc} m). Coba lagi di area terbuka.`, 'bad');
    } else {
      setStatus(`Lokasi sesuai. Jarak ${dist} m, akurasi ±${acc} m.`, 'ok');
      $('formAbsen').hidden = false;
    }
  }, error => setStatus(
    error.code === 1
      ? 'Izin lokasi ditolak. Aktifkan izin lokasi di browser.'
      : 'Gagal mengambil lokasi. Pastikan GPS aktif dan halaman dibuka lewat HTTPS.',
    'bad'
  ));
};

async function deliver() {
  $('btnRetry').hidden = true;
  $('proofTitle').textContent = 'Mengirim absen...';
  $('proofNote').textContent = '';
  try {
    const response = await fetch(topicOf(config.id), { method: 'POST', body: pending });
    if (!response.ok) throw new Error(response.status);
    $('proofTitle').textContent = 'Absen terkirim ke dosen';
    $('proofNote').textContent = 'Kode bukti di bawah hanya cadangan jika diminta.';
  } catch {
    $('proofTitle').textContent = 'Absen tersimpan, belum terkirim';
    $('proofNote').textContent = 'Periksa koneksi lalu kirim ulang, atau kirim kode bukti ini ke dosen.';
    $('btnRetry').hidden = false;
  }
}

$('formAbsen').onsubmit = async event => {
  event.preventDefault();
  if (isClosed()) return renderSession();
  const records = read(KEY.records, []);
  const nim = $('nim').value.trim();
  if (records.some(r => r.s === config.id && r.nim === nim)) {
    return setStatus('NIM ini sudah absen pada sesi ini.', 'bad');
  }
  const record = {
    s: config.id,
    sn: config.n,
    nim,
    nama: $('nama').value.trim(),
    w: new Date().toISOString(),
    d: Math.round(lastDistance),
  };
  write(KEY.records, [...records, record]);
  pending = await seal(record, config.k);
  $('proofCode').value = pending;
  $('formAbsen').reset();
  $('formAbsen').hidden = true;
  $('proof').hidden = false;
  setStatus('Absen berhasil dicatat.', 'ok');
  await deliver();
};

$('btnRetry').onclick = deliver;
$('btnCopyProof').onclick = event => copyText('proofCode', event.target);

/* ---------- Menu admin ---------- */

let stream = null;
let streamFor = '';

async function hashPassword(password, salt) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(salt + password));
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

function stopListening() {
  if (stream) stream.close();
  stream = null;
  streamFor = '';
}

function listen(cfg) {
  if (streamFor === cfg.id) return;
  stopListening();
  streamFor = cfg.id;
  stream = new EventSource(`${topicOf(cfg.id)}/sse?since=all`);
  stream.onopen = () => { $('live').textContent = 'Realtime terhubung.'; };
  stream.onerror = () => { $('live').textContent = 'Menghubungkan ulang ke realtime...'; };
  stream.onmessage = async ({ data }) => {
    const message = JSON.parse(data);
    if (message.event === 'message') await addRecord(message.message, message.time * 1000);
  };
}

async function addRecord(text, timeMs) {
  const cfg = read(KEY.config, null);
  if (!isConfig(cfg)) return false;
  try {
    const record = await unseal(text.trim(), cfg.k);
    const time = timeMs ?? Date.parse(record.w);
    if (!isRecord(record) || record.s !== cfg.id || record.d > cfg.r || !(time <= cfg.e)) return false;
    const records = read(KEY.records, []);
    if (records.some(r => r.s === record.s && r.nim === record.nim)) return false;
    write(KEY.records, [...records, { ...record, w: new Date(time).toISOString() }]);
    renderRecords();
    return true;
  } catch {
    return false;
  }
}

function tick() {
  const cfg = read(KEY.config, null);
  if (!isConfig(cfg) || $('panel').hidden) return;
  const left = Math.max(0, Math.round((cfg.e - Date.now()) / 1000));
  $('timer').textContent = left
    ? `Sisa waktu ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`
    : 'Sesi sudah ditutup.';
}

function renderAdmin() {
  const hasAuth = Boolean(read(KEY.auth, null));
  const loggedIn = hasAuth && sessionStorage.getItem(ADMIN_FLAG) === '1';
  $('authTitle').textContent = hasAuth ? 'Login admin' : 'Buat password admin';
  $('pass2Label').hidden = hasAuth;
  $('pass2').required = !hasAuth;
  $('formAuth').hidden = loggedIn;
  $('panel').hidden = !loggedIn;
  if (!loggedIn) return;

  const saved = read(KEY.config, null);
  $('linkCard').hidden = !isConfig(saved);
  if (isConfig(saved)) {
    $('cfgName').value = saved.n;
    $('cfgLat').value = saved.la;
    $('cfgLng').value = saved.lo;
    $('cfgRadius').value = saved.r;
    $('link').value = linkOf(saved);
    listen(saved);
  }
  tick();
  renderRecords();
}

$('formAuth').onsubmit = async event => {
  event.preventDefault();
  const auth = read(KEY.auth, null);
  const password = $('pass').value;
  if (!auth) {
    if (password.length < 6) return ($('authMsg').textContent = 'Password minimal 6 karakter.');
    if (password !== $('pass2').value) return ($('authMsg').textContent = 'Konfirmasi password tidak sama.');
    const salt = crypto.randomUUID();
    write(KEY.auth, { salt, hash: await hashPassword(password, salt) });
  } else if (await hashPassword(password, auth.salt) !== auth.hash) {
    return ($('authMsg').textContent = 'Password salah.');
  }
  sessionStorage.setItem(ADMIN_FLAG, '1');
  $('authMsg').textContent = '';
  event.target.reset();
  renderAdmin();
};

$('btnLogout').onclick = () => {
  stopListening();
  sessionStorage.removeItem(ADMIN_FLAG);
  renderAdmin();
};

$('btnHere').onclick = () => getPosition(({ coords }) => {
  $('cfgLat').value = coords.latitude.toFixed(6);
  $('cfgLng').value = coords.longitude.toFixed(6);
}, () => ($('adminMsg').textContent = 'Gagal mengambil lokasi. Isi koordinat secara manual.'));

$('formConfig').onsubmit = event => {
  event.preventDefault();
  const minutes = Math.min(60, Math.max(5, Number($('cfgMinutes').value)));
  const next = {
    id: [...randomBytes(10)].map(b => b.toString(16).padStart(2, '0')).join(''),
    n: $('cfgName').value.trim(),
    la: Number($('cfgLat').value),
    lo: Number($('cfgLng').value),
    r: Number($('cfgRadius').value),
    e: Date.now() + minutes * 60000,
    k: b64(randomBytes(32)),
  };
  write(KEY.config, next);
  history.replaceState(null, '', location.pathname + location.search);
  config = next;
  renderSession();
  renderAdmin();
};

$('btnCopyLink').onclick = event => copyText('link', event.target);

/* ---------- Rekap ---------- */

function renderRecords() {
  const records = read(KEY.records, []).sort((a, b) => b.w.localeCompare(a.w));
  $('count').textContent = records.length;
  $('rows').innerHTML = records.map(r => `<tr>
    <td>${esc(new Date(r.w).toLocaleString('id-ID'))}</td>
    <td>${esc(r.sn)}</td><td>${esc(r.nim)}</td><td>${esc(r.nama)}</td><td>${esc(r.d)} m</td>
  </tr>`).join('');
}

$('btnImport').onclick = async () => {
  let added = 0;
  for (const line of $('importText').value.split('\n').filter(text => text.trim())) {
    if (await addRecord(line)) added++;
  }
  $('importText').value = '';
  $('adminMsg').textContent = `${added} data ditambahkan.`;
};

$('btnCsv').onclick = () => {
  const cell = value => {
    const text = String(value);
    return `"${(/^[=+\-@]/.test(text) ? `'${text}` : text).replaceAll('"', '""')}"`;
  };
  const rows = read(KEY.records, []).map(r => [r.w, r.sn, r.nim, r.nama, r.d].map(cell).join(','));
  const csv = ['Waktu,Sesi,NIM,Nama,Jarak (m)', ...rows].join('\n');
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  link.download = 'rekap-absen.csv';
  link.click();
  URL.revokeObjectURL(link.href);
};

$('btnClear').onclick = () => {
  if (!confirm('Hapus semua data absen di perangkat ini?')) return;
  write(KEY.records, []);
  renderRecords();
};

setInterval(tick, 1000);
renderSession();
