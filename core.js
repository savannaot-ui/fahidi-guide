/* أدوات مشتركة بين تطبيق المتعلم وصفحة المدربين: التخزين، الصوت، التسجيل جملة بجملة، تنزيل التسجيلات. */
const pad = n => String(n).padStart(2, '0');
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const wait = ms => new Promise(r => setTimeout(r, ms));
const store = {
  get(k, d) { try { const v = localStorage.getItem('fahidi:' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('fahidi:' + k, JSON.stringify(v)); } catch {} }
};

/* الصور: في GitHub الملفات في الجذر (01.jpg)، وفي نسخة Claude داخل مجلد images */
const hasImg = i => IMAGE_FILES.includes(i + 1);
const imgTag = (i, alt, cls) => `<img class="${cls || ''}" src="${pad(i + 1)}.jpg" alt="${esc(alt)}" onerror="if(!this.dataset.f){this.dataset.f=1;this.src='images/${pad(i + 1)}.jpg'}">`;

/* ---------- IndexedDB ---------- */
let dbp = null;
function db() {
  if (!dbp) dbp = new Promise((res, rej) => {
    try { const r = indexedDB.open('fahidi-guide', 1); r.onupgradeneeded = () => r.result.createObjectStore('media'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); } catch (e) { rej(e); }
  });
  return dbp;
}
async function idb(mode, fn) {
  try { const d = await db(); return await new Promise((res, rej) => { const t = d.transaction('media', mode); const q = fn(t.objectStore('media')); t.oncomplete = () => res(q && q.result); t.onerror = () => rej(t.error); }); } catch { return null; }
}
const getMedia = k => idb('readonly', s => s.get(k));
const putMedia = (k, v) => idb('readwrite', s => s.put(v, k));
const delMedia = k => idb('readwrite', s => s.delete(k));
const allKeys = () => idb('readonly', s => s.getAllKeys()).then(k => k || []);

/* اسم تسجيل الجملة: المحطة 3 الجملة 5 = a03-05.wav */
const sentKey = (i, k) => `s-${pad(i + 1)}-${pad(k + 1)}`;
const sentFile = (i, k) => `a${pad(i + 1)}-${pad(k + 1)}.wav`;

/* ---------- النطق والتشغيل ---------- */
const player = new Audio();
let token = 0, voice = null, pending = null;
function pickVoice() {
  const vs = speechSynthesis.getVoices().filter(v => /^ar/i.test(v.lang));
  voice = vs.find(v => /SA/i.test(v.lang)) || vs.find(v => /AE/i.test(v.lang)) || vs[0] || null;
}
if ('speechSynthesis' in window) { pickVoice(); speechSynthesis.onvoiceschanged = pickVoice; }

function speak(text, rate) {
  return new Promise(res => {
    if (!('speechSynthesis' in window)) return res();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = voice ? voice.lang : 'ar-SA'; if (voice) u.voice = voice;
    u.rate = rate || 0.85; u.onend = res; u.onerror = res;
    speechSynthesis.speak(u);
  });
}
/* يرجع true إذا اشتغل الملف حتى النهاية، false إذا لم يوجد */
function playUrl(url, rate) {
  return new Promise(res => {
    pending = res;
    player.onended = () => { pending = null; res(true); };
    player.onerror = () => { pending = null; res(false); };
    player.src = url; player.playbackRate = rate || 1;
    player.play().catch(() => { pending = null; res(false); });
  });
}
function stopAll() {
  token++;
  try { speechSynthesis.cancel(); } catch {}
  player.pause();
  if (pending) { const p = pending; pending = null; p(true); }
}
const missing = new Set();
const blobUrls = {};
/* تشغيل جملة: تسجيل الجهاز ← ملف التسجيل في الموقع ← الصوت الآلي */
async function saySentence(i, k, rate) {
  const key = sentKey(i, k);
  const b = await getMedia(key);
  if (b) { blobUrls[key] = blobUrls[key] || URL.createObjectURL(b); if (await playUrl(blobUrls[key], rate > 0.9 ? 1 : 0.95)) return 'mine'; }
  const f = sentFile(i, k);
  if (!missing.has(f)) { if (await playUrl(f, rate > 0.9 ? 1 : 0.95)) return 'file'; missing.add(f); }
  await speak(STOPS[i].sentences[k], rate);
  return 'tts';
}

/* ---------- التسجيل (WAV يعمل في الآيفون والأندرويد والكمبيوتر) ---------- */
let actx = null;
async function startRecording(onLevel) {
  actx = actx || new (window.AudioContext || window.webkitAudioContext)();
  const resumed = actx.resume();
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  await resumed; if (actx.state !== 'running') await actx.resume();
  const src = actx.createMediaStreamSource(stream);
  const proc = actx.createScriptProcessor(4096, 1, 1);
  const bufs = [];
  proc.onaudioprocess = e => {
    const d = e.inputBuffer.getChannelData(0); bufs.push(new Float32Array(d));
    if (onLevel) { let m = 0; for (let j = 0; j < d.length; j += 16) m = Math.max(m, Math.abs(d[j])); onLevel(m); }
  };
  src.connect(proc); proc.connect(actx.destination);
  const rate = actx.sampleRate, t0 = Date.now();
  return {
    started: t0,
    stop() {
      try { proc.disconnect(); src.disconnect(); } catch {}
      stream.getTracks().forEach(t => t.stop());
      return { blob: toWav(bufs, rate, 22050), secs: (Date.now() - t0) / 1000 };
    }
  };
}
function toWav(bufs, inRate, outRate) {
  let n = 0; for (const b of bufs) n += b.length;
  const all = new Float32Array(n); let o = 0; for (const b of bufs) { all.set(b, o); o += b.length; }
  const ratio = inRate / outRate, len = Math.floor(n / ratio), pcm = new Int16Array(len);
  for (let j = 0; j < len; j++) {
    const a = Math.floor(j * ratio), z = Math.min(n, Math.floor((j + 1) * ratio)); let s = 0;
    for (let q = a; q < z; q++) s += all[q];
    const v = Math.max(-1, Math.min(1, s / Math.max(1, z - a))); pcm[j] = v < 0 ? v * 0x8000 : v * 0x7fff;
  }
  const buf = new ArrayBuffer(44 + pcm.length * 2), dv = new DataView(buf);
  const w = (p, s) => { for (let j = 0; j < s.length; j++) dv.setUint8(p + j, s.charCodeAt(j)); };
  w(0, 'RIFF'); dv.setUint32(4, 36 + pcm.length * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true); dv.setUint32(24, outRate, true);
  dv.setUint32(28, outRate * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true); w(36, 'data'); dv.setUint32(40, pcm.length * 2, true);
  new Int16Array(buf, 44).set(pcm);
  return new Blob([buf], { type: 'audio/wav' });
}

/* ---------- تنزيل التسجيلات في ملف zip واحد ---------- */
function loadZip() {
  if (window.JSZip) return Promise.resolve();
  return new Promise((res, rej) => { const s = document.createElement('script'); s.src = 'jszip.min.js'; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
}
async function downloadRecordings(onlyStop) {
  const keys = (await allKeys()).filter(k => /^s-\d\d-\d\d$/.test(k) && (onlyStop == null || k.startsWith('s-' + pad(onlyStop + 1) + '-')));
  if (!keys.length) return 0;
  await loadZip();
  const zip = new JSZip();
  for (const k of keys) zip.file('a' + k.slice(2) + '.wav', await getMedia(k));
  const blob = await zip.generateAsync({ type: 'blob' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = onlyStop == null ? 'tasjilat-kol-almahattat.zip' : `tasjilat-almahatta-${pad(onlyStop + 1)}.zip`;
  document.body.appendChild(a); a.click(); a.remove();
  return keys.length;
}
