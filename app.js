'use strict';

const KEY = { auth: 'absen.auth', config: 'absen.config', records: 'absen.records' };
const ADMIN_FLAG = 'absen.admin';
const MAX_ACCURACY = 100;
const GPS_OPTIONS = { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 };

const $ = id => document.getElementById(id);
const read = (key, fallback) => JSON.parse(localStorage.getItem(key)) ?? fallback;
const write = (key, value) => localStorage.setItem(key, JSON.stringify(value));
const esc = text => String(text).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const enc = obj => btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(obj))));
const dec = str => JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(str), c => c.charCodeAt(0))));
const isConfig = c => Boolean(c && c.id && c.n && [c.la, c.lo, c.r].every(Number.isFinite));
const isRecord = r => Boolean(r && r.s && r.sn && r.nim && r.nama && r.w);
const linkOf = c => `${location.href.split('#')[0]}#c=${encodeURIComponent(enc(c))}`;

let config = loadConfig();
let lastDistance = 0;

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
  $('sessionName').textContent = config ? config.n : 'Belum ada sesi absen';
  $('sessionInfo').textContent = config
    ? `Absen hanya bisa dilakukan dalam radius ${config.r} m dari titik sesi.`
    : 'Buka link absen dari dosen.';
  $('btnLocate').disabled = !config;
  $('formAbsen').hidden = true;
  $('proof').hidden = true;
}

function setStatus(text, type = '') {
  $('status').textContent = text;
  $('status').className = `status ${type}`;
}

$('btnLocate').onclick = () => {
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

$('formAbsen').onsubmit = event => {
  event.preventDefault();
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
  $('proofCode').value = enc(record);
  $('formAbsen').reset();
  $('formAbsen').hidden = true;
  $('proof').hidden = false;
  setStatus('Absen berhasil dikirim.', 'ok');
};

$('btnCopyProof').onclick = event => copyText('proofCode', event.target);

/* ---------- Menu admin ---------- */

async function hashPassword(password, salt) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(salt + password));
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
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
  if (isConfig(saved)) {
    $('cfgName').value = saved.n;
    $('cfgLat').value = saved.la;
    $('cfgLng').value = saved.lo;
    $('cfgRadius').value = saved.r;
    $('link').value = linkOf(saved);
  }
  $('linkCard').hidden = !isConfig(saved);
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
  sessionStorage.removeItem(ADMIN_FLAG);
  renderAdmin();
};

$('btnHere').onclick = () => getPosition(({ coords }) => {
  $('cfgLat').value = coords.latitude.toFixed(6);
  $('cfgLng').value = coords.longitude.toFixed(6);
}, () => ($('adminMsg').textContent = 'Gagal mengambil lokasi. Isi koordinat secara manual.'));

$('formConfig').onsubmit = event => {
  event.preventDefault();
  const next = {
    id: Date.now().toString(36),
    n: $('cfgName').value.trim(),
    la: Number($('cfgLat').value),
    lo: Number($('cfgLng').value),
    r: Number($('cfgRadius').value),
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

$('btnImport').onclick = () => {
  const records = read(KEY.records, []);
  let added = 0;
  $('importText').value.split('\n').map(line => line.trim()).filter(Boolean).forEach(line => {
    try {
      const record = dec(line);
      if (isRecord(record) && !records.some(r => r.s === record.s && r.nim === record.nim)) {
        records.push(record);
        added++;
      }
    } catch {
      /* baris bukan kode bukti yang valid: lewati */
    }
  });
  write(KEY.records, records);
  $('importText').value = '';
  $('adminMsg').textContent = `${added} data ditambahkan.`;
  renderRecords();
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

renderSession();
