// 360-degree video viewer: equirectangular video on the inside of a sphere, drag / swipe to look around,
// wheel / pinch to zoom. Video comes as fMP4 segments (init.mp4 + seg_*.m4s, each far below GitHub's 100 MB limit):
// Safari plays the HLS playlist natively, other browsers get the segments through Media Source Extensions.
import * as THREE from 'three';

const $ = (s) => document.querySelector(s);
const LANG = new URLSearchParams(location.search).get('lang')
  || ((navigator.language || '').startsWith('zh') ? 'zh' : 'en');
const T = {
  en: { drag: 'Drag to look around · scroll / pinch to zoom', play: 'Play', pause: 'Pause', loading: 'Loading…',
        front: 'Look ahead', tierHi: 'Sharper (6K)', tierLo: 'Standard (4K)' },
  zh: { drag: '拖动画面向四周看 · 滚轮 / 双指缩放', play: '播放', pause: '暂停', loading: '加载中…',
        front: '看向前方', tierHi: '更清晰 (6K)', tierLo: '标准 (4K)' },
};
const t = (k) => T[LANG][k] || T.en[k];

export async function start() {
  const cat = await (await fetch('videos/catalog.json', { cache: 'no-cache' })).json();
  // list only the videos that are already encoded (catalog may name ones still rendering)
  const ok = await Promise.all(cat.videos.map((v) => fetch(`videos/${v.id}/lo/segments.json`, { method: 'HEAD' })
    .then((r) => r.ok).catch(() => false)));
  cat.videos = cat.videos.filter((_, i) => ok[i]);
  const canvas = $('#v360');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(80, 1, 0.1, 100);
  const video = document.createElement('video');
  video.crossOrigin = 'anonymous';
  video.playsInline = true;
  video.muted = true;
  video.loop = true;
  video.setAttribute('webkit-playsinline', '');
  const tex = new THREE.VideoTexture(video);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  const geo = new THREE.SphereGeometry(10, 96, 64);
  geo.scale(-1, 1, 1);                       // view from inside
  const sphere = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ map: tex }));
  // equirect centre (u = 0.5) = rig forward; three's sphere puts u = 0.5 at -X... rotate so forward is -Z
  sphere.rotation.y = -Math.PI / 2;
  scene.add(sphere);

  // look state: yaw / pitch in radians, fov in degrees
  const look = { yaw: 0, pitch: -0.18, fov: 80 };
  const setView = () => {
    look.pitch = Math.max(-1.45, Math.min(1.45, look.pitch));
    look.fov = Math.max(35, Math.min(100, look.fov));
    camera.fov = look.fov;
    camera.updateProjectionMatrix();
    const d = new THREE.Vector3(Math.sin(look.yaw) * Math.cos(look.pitch), Math.sin(look.pitch),
      -Math.cos(look.yaw) * Math.cos(look.pitch));
    camera.lookAt(d);
  };
  const resize = () => {
    const r = canvas.getBoundingClientRect();
    renderer.setSize(r.width, r.height, false);
    camera.aspect = r.width / Math.max(1, r.height);
    setView();
  };
  window.addEventListener('resize', resize);

  // pointer drag + pinch
  const pts = new Map();
  let pinch0 = 0, fov0 = 80;
  canvas.addEventListener('pointerdown', (e) => { canvas.setPointerCapture(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]);
    if (pts.size === 2) { const [a, b] = [...pts.values()]; pinch0 = Math.hypot(a[0] - b[0], a[1] - b[1]); fov0 = look.fov; } });
  canvas.addEventListener('pointermove', (e) => {
    if (!pts.has(e.pointerId)) return;
    const [x0, y0] = pts.get(e.pointerId);
    pts.set(e.pointerId, [e.clientX, e.clientY]);
    if (pts.size === 1) {
      const k = (look.fov / 80) * 0.0045;
      look.yaw -= (e.clientX - x0) * k;
      look.pitch += (e.clientY - y0) * k;
    } else if (pts.size === 2) {
      const [a, b] = [...pts.values()];
      look.fov = fov0 * pinch0 / Math.max(1, Math.hypot(a[0] - b[0], a[1] - b[1]));
    }
    setView();
  });
  const up = (e) => pts.delete(e.pointerId);
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', up);
  canvas.addEventListener('wheel', (e) => { e.preventDefault(); look.fov += e.deltaY * 0.03; setView(); }, { passive: false });

  // segment loading
  let mse = null;
  // catalog.tiers = { lo: mime, hi: mime }: offer the sharper tier only where this browser decodes its codec
  const canType = (m) => !!m && ((window.MediaSource && MediaSource.isTypeSupported(m)) || video.canPlayType(m) === 'probably');
  const hiOK = !!(cat.tiers && cat.tiers.hi) && canType(cat.tiers.hi) && !/iPhone|Android/i.test(navigator.userAgent);
  let tier = 'lo';
  async function load(item) {
    $('#v360-status').textContent = t('loading');
    const base = `videos/${item.id}/${tier}`;
    if (mse) { try { video.removeAttribute('src'); video.load(); } catch (_) {} mse = null; }
    if (video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = `${base}/index.m3u8`;
    } else {
      const man = await (await fetch(`${base}/segments.json`)).json();
      const ms = new MediaSource();
      mse = ms;
      video.src = URL.createObjectURL(ms);
      await new Promise((r) => ms.addEventListener('sourceopen', r, { once: true }));
      const sb = ms.addSourceBuffer(man.mime);
      const append = (buf) => new Promise((r) => { sb.addEventListener('updateend', r, { once: true }); sb.appendBuffer(buf); });
      await append(await (await fetch(`${base}/${man.init}`)).arrayBuffer());
      (async () => {
        for (const s of man.segments) {
          if (mse !== ms) return;
          await append(await (await fetch(`${base}/${s}`)).arrayBuffer());
        }
        if (mse === ms && ms.readyState === 'open') ms.endOfStream();
      })();
    }
    look.yaw = 0; look.pitch = -0.18; setView();
    try { await video.play(); } catch (_) {}
    $('#v360-status').textContent = '';
    $('#v360-title').textContent = item[LANG] || item.en;
    $('#v360-sub').textContent = item[LANG + '_sub'] || item.en_sub || '';
  }

  // UI
  const list = $('#v360-list');
  cat.videos.forEach((item, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = item[LANG + '_short'] || item[LANG] || item.en;
    b.addEventListener('click', () => { list.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', 'false'));
      b.setAttribute('aria-pressed', 'true'); cur = item; load(item); });
    list.appendChild(b);
  });
  // ?v=<id> opens that video first (shareable link); unknown ids fall back to the first one
  const want = new URLSearchParams(location.search).get('v');
  const i0 = Math.max(0, cat.videos.findIndex((x) => x.id === want));
  let cur = cat.videos[i0];
  list.querySelectorAll('button')[i0].setAttribute('aria-pressed', 'true');
  $('#v360-hint').textContent = t('drag');
  const pb = $('#v360-play');
  const sync = () => { pb.textContent = video.paused ? t('play') : t('pause'); };
  pb.addEventListener('click', () => { video.paused ? video.play() : video.pause(); });
  video.addEventListener('play', sync);
  video.addEventListener('pause', sync);
  $('#v360-front').textContent = t('front');
  $('#v360-front').addEventListener('click', () => { look.yaw = 0; look.pitch = -0.18; look.fov = 80; setView(); });
  const tb = $('#v360-tier');
  if (hiOK) {
    tb.textContent = t('tierHi');
    tb.addEventListener('click', () => { tier = tier === 'lo' ? 'hi' : 'lo'; tb.textContent = tier === 'lo' ? t('tierHi') : t('tierLo');
      const tm = video.currentTime; load(cur).then(() => { video.currentTime = tm; }); });
  } else {
    tb.hidden = true;
  }
  const bar = $('#v360-bar');
  video.addEventListener('timeupdate', () => { if (video.duration) bar.value = String(video.currentTime / video.duration * 1000); });
  bar.addEventListener('input', () => { if (video.duration) video.currentTime = Number(bar.value) / 1000 * video.duration; });

  resize();
  load(cur);
  renderer.setAnimationLoop(() => renderer.render(scene, camera));
}
