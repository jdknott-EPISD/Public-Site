// Live Studio's "program" picture and sound: what actually goes out on the stream.
//
// Everything is drawn onto one 1280x720 canvas: the current scene (live camera/screen in a
// layout, a countdown, or a title card), then the background, logo, overlay, lower third,
// ticker, and QR code on top. The microphone, any screen/tab audio, and music are mixed into
// one audio track. The canvas and the mix are what get sent out, so the preview on the page is
// exactly what viewers see.
//
// The draw loop is driven by a Web Worker timer, not requestAnimationFrame: browsers pause
// animation frames in background tabs, and when someone shares another tab or window this
// page usually is in the background. Without this the stream would freeze.
//
// Every image drawn here must be same-origin (data: URLs or /images/...). A picture from
// another site would "taint" the canvas and the browser would stop the stream.

import { AmbientMusic } from './ambientMusic';
import { drawLowerThird, drawLowerThirdFrame, loadLowerThirdFonts } from './lowerThirds';
import { countdownFont } from './liveStudioLibrary';

export const WIDTH = 1280;
export const HEIGHT = 720;
const FPS = 30;

// Icons are drawn from these boxes (fractions of the frame) in the layout picker.
// Two-box layouts put the screen in the main (first) box, or the camera when cameraFirst.
export const LAYOUTS = [
  { id: 'camera', label: 'Camera only', boxes: [[0, 0, 1, 1]] },
  { id: 'screen', label: 'Screen only', boxes: [[0, 0, 1, 1]], needsScreen: true },
  { id: 'pip', label: 'Screen with camera in the corner', boxes: [[0, 0, 1, 1], [0.7, 0.66, 0.26, 0.28]], needsScreen: true },
  { id: 'pipLarge', label: 'Screen with a large camera in the corner', boxes: [[0, 0, 1, 1], [0.575, 0.556, 0.4, 0.4]], needsScreen: true },
  { id: 'side', label: 'Screen large, camera beside', boxes: [[0, 0.1, 0.66, 0.8], [0.69, 0.25, 0.31, 0.5]], needsScreen: true },
  { id: 'split', label: 'Screen and camera, same size', boxes: [[0, 0.2, 0.49, 0.6], [0.51, 0.2, 0.49, 0.6]], needsScreen: true },
  { id: 'splitTall', label: 'Screen and camera, equal halves (full height)', boxes: [[0, 0, 0.49, 1], [0.51, 0, 0.49, 1]], needsScreen: true },
  { id: 'thirds', label: 'Screen two-thirds, camera one-third', boxes: [[0.02, 0.03, 0.63, 0.94], [0.67, 0.03, 0.31, 0.94]], needsScreen: true },
  { id: 'cameraPip', label: 'Camera with screen in the corner', boxes: [[0, 0, 1, 1], [0.7, 0.66, 0.26, 0.28]], needsScreen: true, cameraFirst: true },
  { id: 'news', label: 'Camera with screen in the top corner', boxes: [[0, 0, 1, 1], [0.555, 0.044, 0.42, 0.42]], needsScreen: true, cameraFirst: true },
  { id: 'cameraSide', label: 'Camera large, screen beside', boxes: [[0, 0.1, 0.66, 0.8], [0.69, 0.25, 0.31, 0.5]], needsScreen: true, cameraFirst: true },
  { id: 'cameraThirds', label: 'Camera two-thirds, screen one-third', boxes: [[0.02, 0.03, 0.63, 0.94], [0.67, 0.03, 0.31, 0.94]], needsScreen: true, cameraFirst: true },
  // Phone large: these always show the pictures in sources (in box order), whatever the
  // screen/phone choice. Without the phone the camera takes its place; a box whose picture
  // isn't on is left out. framed: drawn with a border, floating over the big picture.
  { id: 'phoneCorner', label: 'Phone with a tiny screen in the corner', boxes: [[0, 0, 1, 1], [0.765, 0.746, 0.21, 0.21]], sources: ['phone', 'screen'], framed: [false, true], needsPhone: true },
  { id: 'phoneTop', label: 'Phone with a tiny screen at the top', boxes: [[0, 0, 1, 1], [0.765, 0.044, 0.21, 0.21]], sources: ['phone', 'screen'], framed: [false, true], needsPhone: true },
  { id: 'phoneSide', label: 'Phone large, tiny screen beside', boxes: [[0.019, 0.12, 0.76, 0.76], [0.8, 0.41, 0.18, 0.18]], sources: ['phone', 'screen'], needsPhone: true },
  { id: 'phoneStack', label: 'Phone with a tiny screen and camera', boxes: [[0, 0, 1, 1], [0.765, 0.044, 0.21, 0.21], [0.765, 0.746, 0.21, 0.21]], sources: ['phone', 'screen', 'camera'], framed: [false, true, true], needsPhone: true },
  // Only offered while a screen is shared and both the webcam and a phone camera are on
  { id: 'trio', label: 'Screen large, webcam and phone beside it', boxes: [[0, 0.12, 0.66, 0.76], [0.69, 0.14, 0.31, 0.34], [0.69, 0.52, 0.31, 0.34]], needsScreen: true, needsThree: true }
];

// Where the small box goes in a layout: { side: top|right|bottom|left, align: start|center|end, size: 0.1-0.45 }
export const placementOf = (placement, layout) => {
  const defaults = {
    side: { pos: 'right-center', size: 30 },
    cameraSide: { pos: 'right-center', size: 30 },
    pip: { pos: 'bottom-end', size: 27 },
    pipLarge: { pos: 'bottom-end', size: 40 },
    cameraPip: { pos: 'bottom-end', size: 30 },
    news: { pos: 'top-end', size: 42 }
  };
  const chosen = { ...defaults[layout], ...((placement || {})[layout] || {}) };
  const [side, align] = String(chosen.pos).split('-');
  return {
    side: ['top', 'right', 'bottom', 'left'].includes(side) ? side : 'right',
    align: ['start', 'center', 'end'].includes(align) ? align : 'center',
    size: Math.min(45, Math.max(10, Number(chosen.size) || 30)) / 100
  };
};

// A phone-large layout's pictures in box order; swap trades the two of a two-box one
export const fixedSources = (layout, swap = false) => {
  const sources = [...(layout?.sources || [])];
  return swap && sources.length === 2 ? sources.reverse() : sources;
};

// The trio layout's pictures, big box first, after turning it clockwise trioTurn times
export const trioOrder = (trioTurn) => {
  const turn = ((Math.round(Number(trioTurn) || 0) % 3) + 3) % 3;
  const base = ['screen', 'camera', 'phone'];
  return [0, 1, 2].map((i) => base[(i - turn + 3) % 3]);
};

// Where the boxes of a built-in layout go, in canvas pixels. Used to draw the stream and to
// preview a layout before it is set, so the two always match.
//   camera, screen: one full-frame box ({ slot: 'camera' } or { slot: 'screen' })
//   two-box layouts: { slot: 'first' } (the main slot) and { slot: 'second' }; framed = floating
//   trio: three boxes, big, top right, bottom right (slot 0, 1, 2)
// bottom: space taken by the ticker
export const layoutGeometry = (layout, placement, bottom = 0) => {
  const pad = 24;
  // Phone-large layouts: boxes as listed (slot = box number)
  const fixed = LAYOUTS.find((l) => l.id === layout && l.sources);
  if (fixed) {
    return fixed.boxes.map(([x, y, w, h], i) => ({ slot: i, x: x * WIDTH, y: y * HEIGHT, w: w * WIDTH, h: h * HEIGHT, framed: !!fixed.framed?.[i] }));
  }
  if (layout === 'camera' || layout === 'screen') return [{ slot: layout, x: 0, y: 0, w: WIDTH, h: HEIGHT }];
  if (layout === 'trio') {
    const sw = Math.round(WIDTH * 0.3);
    const sh = Math.round(sw * 9 / 16);
    const bigW = WIDTH - sw - pad * 3;
    const bigH = Math.min(HEIGHT - bottom - pad * 2, Math.round(bigW * 9 / 16));
    const bigY = (HEIGHT - bottom - bigH) / 2;
    const sideX = pad * 2 + bigW;
    const stackY = (HEIGHT - bottom - (sh * 2 + pad)) / 2;
    return [
      { slot: 0, x: pad, y: bigY, w: bigW, h: bigH },
      { slot: 1, x: sideX, y: stackY, w: sw, h: sh },
      { slot: 2, x: sideX, y: stackY + sh + pad, w: sw, h: sh }
    ];
  }
  const box = (slot, x, y, w, h, framed = false) => ({ slot, x, y, w, h, framed });
  if (['pip', 'pipLarge', 'cameraPip', 'news'].includes(layout)) {
    // Full frame, plus a framed small box floating at the chosen spot (above the ticker)
    const { side, align, size } = placementOf(placement, layout);
    const w = Math.round(WIDTH * size);
    const h = Math.round(w * 9 / 16);
    const m = 32;
    const usableH = HEIGHT - bottom;
    const along = (start, length, b) => (align === 'start' ? start + m : align === 'end' ? start + length - b - m : start + (length - b) / 2);
    let x;
    let y;
    if (side === 'top' || side === 'bottom') {
      x = along(0, WIDTH, w);
      y = side === 'top' ? m : usableH - h - m;
    } else {
      x = side === 'left' ? m : WIDTH - w - m;
      y = along(0, usableH, h);
    }
    return [box('first', 0, 0, WIDTH, HEIGHT), box('second', x, y, w, h, true)];
  }
  if (layout === 'side' || layout === 'cameraSide') {
    // The small box sits beside the big one; making it bigger makes the big one smaller
    const { side, align, size } = placementOf(placement, layout);
    const sw = Math.round(WIDTH * size);
    const sh = Math.round(sw * 9 / 16);
    const along = (start, length, b) => (align === 'start' ? start : align === 'end' ? start + length - b : start + (length - b) / 2);
    if (side === 'left' || side === 'right') {
      const bigW = WIDTH - sw - pad * 3;
      const bigH = Math.min(HEIGHT - pad * 2, Math.round(bigW * 9 / 16));
      const bigX = side === 'right' ? pad : pad * 2 + sw;
      const bigY = (HEIGHT - bigH) / 2;
      return [box('first', bigX, bigY, bigW, bigH), box('second', side === 'right' ? pad * 2 + bigW : pad, along(bigY, bigH, sh), sw, sh)];
    }
    const bigH = HEIGHT - sh - pad * 3;
    const bigW = Math.min(WIDTH - pad * 2, Math.round(bigH * 16 / 9));
    const bigX = (WIDTH - bigW) / 2;
    const bigY = side === 'bottom' ? pad : pad * 2 + sh;
    return [box('first', bigX, bigY, bigW, bigH), box('second', along(bigX, bigW, sw), side === 'bottom' ? pad * 2 + bigH : pad, sw, sh)];
  }
  if (layout === 'splitTall') {
    // Two equal halves, full height
    const w = (WIDTH - pad * 3) / 2;
    const h = HEIGHT - bottom - pad * 2;
    return [box('first', pad, pad, w, h), box('second', pad * 2 + w, pad, w, h)];
  }
  if (layout === 'thirds' || layout === 'cameraThirds') {
    // Full height: the main box two-thirds of the width, the other one-third
    const h = HEIGHT - bottom - pad * 2;
    const big = Math.round((WIDTH - pad * 3) * 2 / 3);
    return [box('first', pad, pad, big, h), box('second', pad * 2 + big, pad, WIDTH - pad * 3 - big, h)];
  }
  if (layout === 'split') {
    const w = (WIDTH - pad * 3) / 2;
    const h = Math.round(w * 9 / 16);
    const y = (HEIGHT - h) / 2;
    return [box('first', pad, y, w, h), box('second', pad * 2 + w, y, w, h)];
  }
  return [];
};

const NAVY = '#10295e';
const NAVY_DEEP = '#0b1d44';
const RED = '#e6252e';
const FONT = 'Inter, system-ui, -apple-system, "Segoe UI", sans-serif';

export const loadImage = (src) => new Promise((resolve) => {
  if (!src) { resolve(null); return; }
  const img = new Image();
  img.onload = () => resolve(img);
  img.onerror = () => resolve(null);
  img.src = src;
});

const makeTicker = (onTick) => {
  const source = 'let id=null;onmessage=(e)=>{clearInterval(id);if(e.data>0)id=setInterval(()=>postMessage(0),e.data)}';
  const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
  const worker = new Worker(url);
  worker.onmessage = onTick;
  worker.postMessage(Math.round(1000 / FPS));
  return () => {
    worker.postMessage(0);
    worker.terminate();
    URL.revokeObjectURL(url);
  };
};

const makeMedia = (host, tag) => {
  const el = document.createElement(tag);
  if (tag === 'video') {
    el.muted = true;
    el.playsInline = true;
    el.autoplay = true;
  }
  // Kept in the page (but invisible) so the browser keeps decoding frames
  el.style.cssText = 'position:fixed;left:0;top:0;width:2px;height:2px;opacity:0;pointer-events:none;';
  host.appendChild(el);
  return el;
};

const clampNum = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const hasFrame = (video) => video.srcObject && video.readyState >= 2 && video.videoWidth > 0;

// Draw a picture into the box: 'cover' fills it (cropping), 'contain' shows all of it
// mirror: flip left-to-right (like looking in a mirror)
// zoom > 1 draws only the middle of the picture (a phone camera that can't zoom itself)
const drawFit = (ctx, src, sw, sh, x, y, w, h, fit, mirror = false, zoom = 1) => {
  const cw = sw / zoom;
  const ch = sh / zoom;
  const scale = fit === 'cover' ? Math.max(w / cw, h / ch) : Math.min(w / cw, h / ch);
  const dw = cw * scale;
  const dh = ch * scale;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  if (mirror) {
    ctx.translate(x * 2 + w, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(src, (sw - cw) / 2, (sh - ch) / 2, cw, ch, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
  ctx.restore();
};

const roundedRect = (ctx, x, y, w, h, r) => {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
};

// Text that shrinks to fit a width
const fitFont = (ctx, text, weight, size, maxWidth) => {
  let s = size;
  ctx.font = `${weight} ${s}px ${FONT}`;
  while (s > 14 && ctx.measureText(text).width > maxWidth) {
    s -= 2;
    ctx.font = `${weight} ${s}px ${FONT}`;
  }
  return s;
};

// Whether a #rrggbb color is dark (so its glow should be light)
const isDark = (hex) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return false;
  const n = parseInt(m[1], 16);
  const lum = (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  return lum < 0.5;
};

export const formatCountdown = (ms) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = String(Math.floor((s % 3600) / 60)).padStart(h ? 2 : 1, '0');
  const sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${m}:${sec}` : `${m}:${sec}`;
};

// An animated GIF overlay. Frames are decoded one at a time with the browser's ImageDecoder and
// moved on from the draw loop (which keeps running in a background tab, unlike setTimeout).
// Without ImageDecoder, the first frame is shown still.
class GifOverlay {
  constructor(url) {
    this.frame = null;
    this.index = 0;
    this.nextAt = 0;
    this.pending = false;
    this.closed = false;
    this.load(url);
  }

  async load(url) {
    try {
      const data = await (await fetch(url)).arrayBuffer();
      if (this.closed) return;
      const { ImageDecoder } = window;
      if (typeof ImageDecoder === 'undefined') {
        this.frame = await createImageBitmap(new Blob([data], { type: 'image/gif' }));
        return;
      }
      const decoder = new ImageDecoder({ data, type: 'image/gif' });
      await decoder.tracks.ready;
      await decoder.completed;
      if (this.closed) { decoder.close(); return; }
      this.decoder = decoder;
      this.count = Math.max(1, decoder.tracks.selectedTrack?.frameCount || 1);
      this.tick(performance.now());
    } catch (error) {
      console.error('GIF overlay failed:', error);
    }
  }

  // Called every draw: start decoding the next frame once the current one has had its time
  tick(now) {
    if (!this.decoder || this.pending || this.closed || now < this.nextAt) return;
    this.pending = true;
    this.decoder.decode({ frameIndex: this.index }).then(({ image }) => {
      this.pending = false;
      if (this.closed) { image.close(); return; }
      const old = this.frame;
      this.frame = image;
      old?.close?.();
      // GIF frame times are in microseconds; very short ones play at 10 per second, like browsers do
      const ms = (image.duration || 0) / 1000;
      this.nextAt = performance.now() + (ms >= 20 ? ms : 100);
      this.index = (this.index + 1) % this.count;
    }).catch(() => { this.pending = false; this.index = 0; });
  }

  close() {
    this.closed = true;
    this.decoder?.close();
    this.frame?.close?.();
    this.frame = null;
  }
}

export class StudioMixer {
  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.width = WIDTH;
    this.canvas.height = HEIGHT;
    this.ctx = this.canvas.getContext('2d');
    this.host = document.createElement('div');
    document.body.appendChild(this.host);
    this.cameraVideo = makeMedia(this.host, 'video');
    this.screenVideo = makeMedia(this.host, 'video');
    // A phone camera (utils/phoneCamera.js): can fill the screen's box instead of the screen
    this.phoneVideo = makeMedia(this.host, 'video');
    this.phoneZoom = 1;
    this.musicEl = makeMedia(this.host, 'audio');
    // Video clips (intros, outros): full screen with their own sound, into the stream only
    this.clipEl = makeMedia(this.host, 'video');
    this.clipEl.muted = false;
    this.clipPlaying = false;
    // Moving background: loops silently behind everything
    this.bgVideo = makeMedia(this.host, 'video');
    this.bgVideo.loop = true;
    this.bgVideoUrl = '';
    this.churchLogo = null;
    loadImage('/images/logo.png').then((img) => { this.churchLogo = img; });

    // What to show. Set with set({...}) from the page.
    this.state = {
      scene: { kind: 'live' },   // { kind: 'live' | 'countdown' | 'card' | 'media', text, endsAt }
      layout: 'camera',
      swap: false,              // trade the camera and screen boxes in two-box layouts
      mirrorCamera: false,      // flip the camera left-to-right
      tickerSpeed: 110,         // pixels per second
      chatShown: null,          // { author, text, platform }: a chat message shown on screen
      cameraRadius: 12,         // corner rounding for the camera box (pixels)
      screenRadius: 12,         // corner rounding for the screen box (pixels)
      cameraShape: 'rect',      // camera box: 'rect' | 'square' | 'circle'
      customLayout: null,       // a custom layout's boxes ({ boxes }), when one is chosen
      placement: {},            // per layout: { pos: 'right-center', size: 30 } (Style window)
      background: null,         // Image
      logo: null,               // Image (top-left corner)
      overlay: null,            // Image (full frame, usually a transparent PNG)
      second: 'screen',         // what fills the screen's box: 'screen' or 'phone' (falls back to whichever is on)
      cameraSource: 'webcam',   // what fills the camera's box while a screen is shared: 'webcam' or 'phone'
      trioTurn: 0,              // trio layout: how many times the three pictures were turned clockwise
      lowerThird: null,         // { title, subtitle, style, frame } (see lowerThirds.js)
      ticker: null,             // { text, startedAt }
      qr: null                  // { image, label }
    };

    this.audio = new AudioContext();
    this.audioOut = this.audio.createMediaStreamDestination();
    this.micGain = this.audio.createGain();
    this.micGain.connect(this.audioOut);
    // Microphone volume (1 = as it comes in, up to 20 = twenty times louder), before the mute.
    // A limiter after it keeps the loudest moments just under full scale, so turning it up
    // makes quiet speech louder instead of crackling.
    this.micBoost = this.audio.createGain();
    this.micLimiter = this.audio.createDynamicsCompressor();
    this.micLimiter.threshold.value = -3;
    this.micLimiter.knee.value = 0;
    this.micLimiter.ratio.value = 20;
    this.micLimiter.attack.value = 0.002;
    this.micLimiter.release.value = 0.15;
    this.micBoost.connect(this.micLimiter);
    this.micLimiter.connect(this.micGain);
    this.micAnalyser = this.audio.createAnalyser();
    this.micAnalyser.fftSize = 512;
    this.micGain.connect(this.micAnalyser);
    this.screenGain = this.audio.createGain();
    this.screenGain.connect(this.audioOut);
    this.musicGain = this.audio.createGain();
    this.musicGain.gain.value = 0.5;
    this.musicGain.connect(this.audioOut);
    this.musicSource = this.audio.createMediaElementSource(this.musicEl);
    this.musicSource.connect(this.musicGain);
    this.phoneGain = this.audio.createGain();
    this.phoneGain.connect(this.audioOut);
    // The phone's meter listens before the mute, so it shows the phone hears you even while muted
    this.phoneAnalyser = this.audio.createAnalyser();
    this.phoneAnalyser.fftSize = 512;
    this.phoneSource = null;
    this.clipGain = this.audio.createGain();
    this.clipGain.connect(this.audioOut);
    this.clipSource = this.audio.createMediaElementSource(this.clipEl);
    this.clipSource.connect(this.clipGain);
    this.micSource = null;
    this.screenSource = null;
    this.levelBuffer = new Uint8Array(this.micAnalyser.fftSize);

    loadLowerThirdFonts();
    this.output = this.canvas.captureStream(FPS);
    this.stopTicker = makeTicker(() => this.draw());
    this.draw();
  }

  get videoTrack() { return this.output.getVideoTracks()[0]; }
  get audioTrack() { return this.audioOut.stream.getAudioTracks()[0]; }

  // Browsers start audio suspended until the person clicks something
  resumeAudio() {
    if (this.audio.state === 'suspended') this.audio.resume().catch(() => {});
  }

  set(changes) { this.state = { ...this.state, ...changes }; }

  setCamera(stream) {
    this.cameraVideo.srcObject = stream;
    if (stream) this.cameraVideo.play().catch(() => {});
  }

  setScreen(stream) {
    this.screenVideo.srcObject = stream;
    if (stream) this.screenVideo.play().catch(() => {});
    if (this.screenSource) {
      this.screenSource.disconnect();
      this.screenSource = null;
    }
    if (stream && stream.getAudioTracks().length > 0) {
      this.screenSource = this.audio.createMediaStreamSource(new MediaStream(stream.getAudioTracks()));
      this.screenSource.connect(this.screenGain);
    }
  }

  // The phone's picture, and its microphone if the phone sends one
  setPhone(stream) {
    if (this.phoneVideo.srcObject !== stream) {
      this.phoneVideo.srcObject = stream;
      if (stream) this.phoneVideo.play().catch(() => {});
    }
    if (this.phoneSource) {
      this.phoneSource.disconnect();
      this.phoneSource = null;
    }
    if (stream && stream.getAudioTracks().length > 0) {
      this.phoneSource = this.audio.createMediaStreamSource(new MediaStream(stream.getAudioTracks()));
      this.phoneSource.connect(this.phoneGain);
      this.phoneSource.connect(this.phoneAnalyser);
    }
  }

  // Zoom the phone's picture here, when the phone asks for it and can't zoom its camera (1 to 5)
  setPhoneZoom(zoom) { this.phoneZoom = Math.min(5, Math.max(1, Number(zoom) || 1)); }

  // Muting the phone in the studio (separate from the computer's microphone)
  setPhoneMuted(muted) { this.phoneGain.gain.value = muted ? 0 : 1; }

  // Phone microphone loudness from 0 to 1 (0 when the phone isn't sending sound)
  phoneLevel() {
    if (!this.phoneSource) return 0;
    this.phoneAnalyser.getByteTimeDomainData(this.levelBuffer);
    let peak = 0;
    for (const v of this.levelBuffer) peak = Math.max(peak, Math.abs(v - 128));
    return Math.min(1, peak / 100);
  }

  setMic(stream) {
    if (this.micSource) {
      this.micSource.disconnect();
      this.micSource = null;
    }
    if (stream && stream.getAudioTracks().length > 0) {
      this.micSource = this.audio.createMediaStreamSource(stream);
      this.micSource.connect(this.micBoost);
    }
  }

  setMicMuted(muted) { this.micGain.gain.value = muted ? 0 : 1; }

  setMicVolume(v) { this.micBoost.gain.value = v; }

  // Music goes into the stream only (it isn't played out loud in the room)
  playMusic(url, { loop = true } = {}) {
    this.resumeAudio();
    this.ambient?.stop();
    this.musicEl.src = url;
    this.musicEl.loop = loop;
    return this.musicEl.play();
  }
  pauseMusic() { this.musicEl.pause(); }

  // Soft instrumental music made in the browser (utils/ambientMusic.js), on the same volume
  playAmbient(styleId) {
    this.resumeAudio();
    this.musicEl.pause();
    if (!this.ambient) this.ambient = new AmbientMusic(this.audio, this.musicGain);
    this.ambient.start(styleId);
  }
  stopAmbient() { this.ambient?.stop(); }

  // Also play the music out of this computer's speakers or headphones, to hear it
  setMusicMonitor(on) {
    if (on === !!this.musicMonitored) return;
    this.musicMonitored = on;
    if (on) this.musicGain.connect(this.audio.destination);
    else this.musicGain.disconnect(this.audio.destination);
  }

  // Play a clip full screen; resolves when it ends (or is stopped)
  playClip(url) {
    this.resumeAudio();
    this.stopClip();
    this.clipEl.src = url;
    this.clipEl.currentTime = 0;
    this.clipPlaying = true;
    return new Promise((resolve, reject) => {
      const finish = () => { this.clipPlaying = false; this.clipEl.onended = null; resolve(); };
      this.clipEl.onended = finish;
      this.clipFinish = finish;
      this.clipEl.play().catch((error) => { this.clipPlaying = false; reject(error); });
    });
  }

  stopClip() {
    if (!this.clipPlaying) return;
    this.clipEl.pause();
    this.clipFinish?.();
  }

  // 0 to 1, for the progress bar
  clipProgress() {
    const d = this.clipEl.duration;
    return this.clipPlaying && d ? Math.min(1, this.clipEl.currentTime / d) : 0;
  }
  setMusicVolume(v) { this.musicGain.gain.value = v; }

  // Microphone loudness from 0 to 1, for the level meter
  micLevel() {
    this.micAnalyser.getByteTimeDomainData(this.levelBuffer);
    let peak = 0;
    for (const v of this.levelBuffer) peak = Math.max(peak, Math.abs(v - 128));
    return Math.min(1, peak / 100);
  }

  // ---------- Drawing ----------

  // A blob: URL of an animated GIF to use as the overlay (instead of the still picture), or null
  setOverlayGif(url) {
    if ((url || '') === (this.gifUrl || '')) return;
    this.gifUrl = url || '';
    this.gif?.close();
    this.gif = url ? new GifOverlay(url) : null;
  }

  // A blob: URL of a looping video to use as the background, or null for the picture one
  setBackgroundVideo(url) {
    if ((url || '') === this.bgVideoUrl) return;
    this.bgVideoUrl = url || '';
    if (url) {
      this.bgVideo.src = url;
      this.bgVideo.play().catch(() => {});
    } else {
      this.bgVideo.pause();
      this.bgVideo.removeAttribute('src');
      this.bgVideo.load();
    }
  }

  drawBackground() {
    const { ctx } = this;
    const bg = this.state.background;
    const v = this.bgVideo;
    if (this.bgVideoUrl && v.readyState >= 2 && v.videoWidth > 0) {
      if (v.paused) v.play().catch(() => {});
      drawFit(ctx, v, v.videoWidth, v.videoHeight, 0, 0, WIDTH, HEIGHT, 'cover');
    } else if (bg) {
      drawFit(ctx, bg, bg.naturalWidth, bg.naturalHeight, 0, 0, WIDTH, HEIGHT, 'cover');
    } else {
      const g = ctx.createLinearGradient(0, 0, WIDTH, HEIGHT);
      g.addColorStop(0, NAVY);
      g.addColorStop(1, NAVY_DEEP);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, WIDTH, HEIGHT);
    }
  }

  // The outline of a box: a circle, or a rectangle with rounded corners
  boxPath(x, y, w, h, shape, radius) {
    const { ctx } = this;
    if (shape === 'circle') {
      ctx.beginPath();
      ctx.arc(x + w / 2, y + h / 2, Math.min(w, h) / 2, 0, Math.PI * 2);
      ctx.closePath();
    } else {
      roundedRect(ctx, x, y, w, h, Math.max(0, Math.min(radius, Math.min(w, h) / 2)));
    }
  }

  drawVideoBox(video, x, y, w, h, fit, radius = 0, shape = 'rect') {
    const { ctx } = this;
    ctx.save();
    if (radius || shape === 'circle') {
      this.boxPath(x, y, w, h, shape, radius);
      ctx.clip();
    }
    if (hasFrame(video)) {
      // A picture fitted inside its box (a shared screen) gets a black frame filling the box,
      // so side-by-side boxes look the same size even when the picture's shape differs
      if (fit === 'contain' && (w < WIDTH || h < HEIGHT)) {
        ctx.fillStyle = '#000';
        ctx.fillRect(x, y, w, h);
      }
      drawFit(ctx, video, video.videoWidth, video.videoHeight, x, y, w, h, fit, video === this.cameraVideo && !!this.state.mirrorCamera,
        video === this.phoneVideo ? this.phoneZoom : 1);
    } else {
      ctx.fillStyle = 'rgba(255,255,255,0.08)';
      ctx.fillRect(x, y, w, h);
      if (this.churchLogo && h > 60) {
        const s = Math.min(w, h) * 0.4;
        ctx.globalAlpha = 0.85;
        ctx.drawImage(this.churchLogo, x + (w - s) / 2, y + (h - s) / 2, s, s);
        ctx.globalAlpha = 1;
      }
    }
    ctx.restore();
  }

  drawFramedVideo(video, x, y, w, h, fit, radius = 14, shape = 'rect') {
    const { ctx } = this;
    this.drawVideoBox(video, x, y, w, h, fit, radius, shape);
    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    ctx.lineWidth = 3;
    this.boxPath(x, y, w, h, shape, radius);
    ctx.stroke();
  }

  // bottom: space taken by the ticker, so corner boxes sit above it
  drawLive(bottom = 0) {
    const webcam = this.cameraVideo;
    const phone = this.phoneVideo;
    const sharedScreen = this.screenVideo;
    // While a screen is shared, the phone can stand in for the webcam (the screen stays)
    const phoneAsCamera = this.state.cameraSource === 'phone' && hasFrame(phone) && hasFrame(sharedScreen);
    const cam = phoneAsCamera ? phone : webcam;
    // The screen's box shows the shared screen or the phone camera (whichever is chosen, or on)
    const preferred = phoneAsCamera || this.state.second !== 'phone' ? sharedScreen : phone;
    const other = preferred === phone ? sharedScreen : phone;
    const screen = hasFrame(preferred) || phoneAsCamera || !hasFrame(other) ? preferred : other;
    const screenOn = hasFrame(screen);
    const threeOn = hasFrame(sharedScreen) && hasFrame(phone) && hasFrame(webcam);
    if (this.state.customLayout) {
      this.drawCustomLayout(this.state.customLayout.boxes);
      return;
    }
    const chosen = LAYOUTS.find((l) => l.id === this.state.layout);
    if (chosen?.sources) {
      this.drawFixedLayout(chosen);
      return;
    }
    // The three-picture layout needs all three; without them, side by side if there's a second
    // picture, otherwise just the camera (never an empty box). An unknown layout (a custom one
    // that was deleted) is camera only.
    const layout = !chosen ? 'camera' : chosen.needsThree && !threeOn ? (screenOn ? 'side' : 'camera') : chosen?.needsScreen && !screenOn ? 'camera' : this.state.layout;
    this.slots = []; // where each source is drawn, for drag-to-swap on the preview

    // Two-box layouts have a main slot and a second slot. Normally the screen is in the main
    // slot (the camera for cameraFirst layouts); "swap" trades them.
    const cameraFirst = !!LAYOUTS.find((l) => l.id === layout)?.cameraFirst !== !!this.state.swap;
    const first = cameraFirst ? cam : screen;
    const second = cameraFirst ? screen : cam;
    // A sideways phone fills its box like the camera; an upright one is shown whole
    const fitOf = (video) => (video === webcam || (video === cam && layout !== 'trio') || (video === phone && phone.videoWidth > phone.videoHeight * 1.2) ? 'cover' : 'contain');
    // Box style (Style button): corner rounding for the camera box and the screen box
    // (set separately), and the camera box's shape
    const radiusOf = (value) => (Number.isFinite(Number(value)) ? Number(value) : 12);
    const cameraRadius = radiusOf(this.state.cameraRadius);
    const screenRadius = radiusOf(this.state.screenRadius);
    const place = (video, x, y, w, h, framed = false) => {
      if (video === cam && !hasFrame(cam) && framed) return; // no camera: leave the corner empty
      const full = w >= WIDTH && h >= HEIGHT;
      const shape = video === cam && !full ? (this.state.cameraShape || 'rect') : 'rect';
      if (shape === 'square' || shape === 'circle') {
        // A square (or circle) in the middle of the box
        const side = Math.min(w, h);
        x += (w - side) / 2;
        y += (h - side) / 2;
        w = side;
        h = side;
      }
      const radius = full ? 0 : video === cam ? cameraRadius : screenRadius;
      if (framed) this.drawFramedVideo(video, x, y, w, h, fitOf(video), radius, shape);
      else this.drawVideoBox(video, x, y, w, h, fitOf(video), radius, shape);
      this.slots.push({ source: video === cam ? 'camera' : 'screen', x, y, w, h });
    };

    if (layout === 'trio') {
      // One large box with two stacked beside it. Starts as screen large, webcam top, phone
      // bottom; each turn moves every picture one place clockwise (large -> top -> bottom -> large).
      const radius = (v) => (Number.isFinite(Number(v)) ? Number(v) : 12);
      const order = trioOrder(this.state.trioTurn).map((name) => ({ screen: sharedScreen, camera: webcam, phone }[name]));
      const boxes = layoutGeometry('trio', this.state.placement, bottom);
      const nameOf = (v) => (v === sharedScreen ? 'screen' : v === webcam ? 'camera' : 'phone');
      order.forEach((video, i) => {
        const { x, y, w, h } = boxes[i];
        const fit = video === sharedScreen || (video === phone && phone.videoWidth < phone.videoHeight) ? 'contain' : 'cover';
        this.drawVideoBox(video, x, y, w, h, fit, radius(video === sharedScreen ? this.state.screenRadius : this.state.cameraRadius));
        this.slots.push({ source: nameOf(video), x, y, w, h });
      });
      return;
    }

    if (layout === 'camera') {
      if (hasFrame(cam)) this.drawVideoBox(cam, 0, 0, WIDTH, HEIGHT, 'cover');
      else this.drawCenteredLogo(0.32);
    } else if (layout === 'screen') {
      this.drawVideoBox(screen, 0, 0, WIDTH, HEIGHT, fitOf(screen) === 'cover' && screen === phone ? 'cover' : 'contain');
    } else {
      // Two boxes: the main slot (first) and the second slot, placed by layoutGeometry
      layoutGeometry(layout, this.state.placement, bottom).forEach((b) => {
        place(b.slot === 'first' ? first : second, b.x, b.y, b.w, b.h, b.framed);
      });
    }
  }

  // A phone-large layout (LAYOUTS with sources). Without the phone, the camera takes its place
  // (and isn't shown twice); a box whose picture isn't on is left out.
  drawFixedLayout(layout) {
    const videos = { camera: this.cameraVideo, screen: this.screenVideo, phone: this.phoneVideo };
    const phoneOn = hasFrame(this.phoneVideo);
    const radiusOf = (value) => (Number.isFinite(Number(value)) ? Number(value) : 12);
    const showing = (source) => hasFrame(videos[source === 'phone' && !phoneOn ? 'camera' : source]);
    // Swapped, the big box shows the screen; with no screen shared, swap waits (never an empty big box)
    let sources = fixedSources(layout, this.state.swap);
    if (this.state.swap && !showing(sources[0])) sources = fixedSources(layout);
    const used = new Set();
    this.slots = [];
    layoutGeometry(layout.id).forEach((g, i) => {
      const source = sources[i] === 'phone' && !phoneOn ? 'camera' : sources[i];
      const video = videos[source];
      if (used.has(source) || !hasFrame(video)) return;
      used.add(source);
      const full = g.w >= WIDTH - 1 && g.h >= HEIGHT - 1;
      // A shared screen and an upright phone are shown whole; a sideways phone and the camera fill their box
      const fit = source === 'screen' || (source === 'phone' && video.videoWidth < video.videoHeight * 1.2) ? 'contain' : 'cover';
      const radius = full ? 0 : radiusOf(source === 'screen' ? this.state.screenRadius : this.state.cameraRadius);
      if (g.framed) this.drawFramedVideo(video, g.x, g.y, g.w, g.h, fit, radius);
      else this.drawVideoBox(video, g.x, g.y, g.w, g.h, fit, radius);
      this.slots.push({ source, x: g.x, y: g.y, w: g.w, h: g.h });
    });
    if (!used.size) this.drawCenteredLogo(0.32);
  }

  // A custom layout: each box (fractions of the frame) shows its source, in order (last on top).
  // A box whose source isn't on (no phone, no shared screen) is left out.
  drawCustomLayout(boxes) {
    this.slots = [];
    const sources = { camera: this.cameraVideo, screen: this.screenVideo, phone: this.phoneVideo };
    const radiusOf = (value) => (Number.isFinite(Number(value)) ? Number(value) : 12);
    let drew = false;
    (boxes || []).forEach((b) => {
      const video = sources[b.source];
      if (!hasFrame(video)) return;
      let x = b.x * WIDTH;
      let y = b.y * HEIGHT;
      let w = b.w * WIDTH;
      let h = b.h * HEIGHT;
      const shape = ['square', 'circle'].includes(b.shape) ? b.shape : 'rect';
      if (shape !== 'rect') {
        const side = Math.min(w, h);
        x += (w - side) / 2;
        y += (h - side) / 2;
        w = side;
        h = side;
      }
      const full = w >= WIDTH - 1 && h >= HEIGHT - 1;
      // The camera fills its box; a shared screen is shown whole; an upright phone is shown whole
      const fit = b.source === 'camera' || (b.source === 'phone' && video.videoWidth > video.videoHeight * 1.2) ? 'cover' : 'contain';
      const radius = full ? 0 : radiusOf(b.source === 'camera' ? this.state.cameraRadius : this.state.screenRadius);
      this.drawVideoBox(video, x, y, w, h, fit, radius, shape);
      this.slots.push({ source: b.source, x, y, w, h });
      drew = true;
    });
    if (!drew) this.drawCenteredLogo(0.32);
  }

  // Which drawn box (camera or screen) is at this point of the frame (canvas pixels), if any.
  // The last box drawn is on top (e.g. the picture-in-picture corner).
  slotAt(x, y) {
    const hits = (this.slots || []).filter((s) => x >= s.x && x <= s.x + s.w && y >= s.y && y <= s.y + s.h);
    return hits[hits.length - 1] || null;
  }

  drawCenteredLogo(size, yShift = 0) {
    const logo = this.state.logo || this.churchLogo;
    if (!logo) return;
    const { ctx } = this;
    const h = HEIGHT * size;
    const w = h * (logo.naturalWidth / logo.naturalHeight);
    ctx.drawImage(logo, (WIDTH - w) / 2, (HEIGHT - h) / 2 + yShift, w, h);
  }

  // textColor: the words; numberColor: the countdown's big numbers (defaults to textColor);
  // numberSize: how big the countdown numbers are (1 = normal, 0.5 to 2.5); numberFont: an id
  // from COUNTDOWN_FONTS. Logo, numbers and words are stacked and centred; big numbers shrink
  // the logo to make room. numberPos ({ x, y }, fractions of the frame): the numbers' centre when
  // they were dragged somewhere on the preview; the logo and words then stay as on a title card.
  // this.countdownBox: where the numbers were drawn (canvas pixels), for the preview's handles.
  drawCard(text, big, textColor = '#ffffff', numberColor = '', numberSize = 1, numberFontId = '', numberPos = null) {
    const { ctx } = this;
    this.countdownBox = null;
    const placed = !!big && numberPos && Number.isFinite(Number(numberPos.x)) && Number.isFinite(Number(numberPos.y));
    if (placed) {
      this.drawCard(text, '', textColor);
      const { family, weight, size } = this.countdownFont(big, numberSize, numberFontId);
      ctx.save();
      ctx.font = `${weight} ${size}px ${family}`;
      // Kept inside the picture, however far it was dragged
      const w = ctx.measureText(big).width;
      const cx = clampNum(Number(numberPos.x) * WIDTH, w / 2 + 16, WIDTH - w / 2 - 16);
      const cy = clampNum(Number(numberPos.y) * HEIGHT, size / 2 + 8, HEIGHT - size / 2 - 8);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = numberColor || textColor;
      ctx.shadowColor = isDark(numberColor || textColor) ? 'rgba(255,255,255,0.55)' : 'rgba(0,0,0,0.45)';
      ctx.shadowBlur = 12;
      ctx.fillText(big, cx, cy);
      ctx.restore();
      this.countdownBox = { x: cx - w / 2, y: cy - size / 2, w, h: size };
      return;
    }
    const lines = (text || '').split('\n').map((l) => l.trim()).filter(Boolean);
    const hasBig = !!big;
    // A scene can leave the logo out (its Logo box unticked); its words then sit in the middle
    const logoOff = !!this.state.scene?.logoOff;
    ctx.textAlign = 'center';
    // A soft glow that contrasts with the text: dark behind light text, light behind dark text
    const glowFor = (color) => (isDark(color) ? 'rgba(255,255,255,0.55)' : 'rgba(0,0,0,0.45)');
    if (!hasBig) {
      if (!logoOff) this.drawCenteredLogo(0.3, -HEIGHT * 0.1);
    } else {
      const { family, weight, size: numberFont } = this.countdownFont(big, numberSize, numberFontId);
      const face = { weight };
      const lineHeights = lines.map((_, i) => (i === 0 ? 46 : 32) * 1.45);
      const wordsH = lines.length ? lineHeights.reduce((a, b) => a + b, 0) + 12 : 0;
      // The logo gets what's left (at most its normal size); too small and it's left out
      const logoMax = HEIGHT * 0.22;
      const logoH = Math.min(logoMax, HEIGHT - 50 - numberFont - wordsH - 30);
      const showLogo = !logoOff && logoH >= 50 && (this.state.logo || this.churchLogo);
      const total = (showLogo ? logoH + 30 : 0) + numberFont + wordsH;
      let y = Math.max(20, (HEIGHT - total) / 2);
      if (showLogo) {
        this.drawCenteredLogo(logoH / HEIGHT, y + logoH / 2 - HEIGHT / 2);
        y += logoH + 30;
      }
      ctx.fillStyle = numberColor || textColor;
      ctx.shadowColor = glowFor(numberColor || textColor);
      ctx.shadowBlur = 12;
      ctx.textBaseline = 'middle';
      ctx.font = `${face.weight} ${numberFont}px ${family}`;
      ctx.fillText(big, WIDTH / 2, y + numberFont / 2);
      const numberW = ctx.measureText(big).width;
      this.countdownBox = { x: (WIDTH - numberW) / 2, y, w: numberW, h: numberFont };
      y += numberFont + 12;
      ctx.fillStyle = textColor;
      ctx.shadowColor = glowFor(textColor);
      lines.forEach((line, i) => {
        fitFont(ctx, line, i === 0 ? 600 : 400, i === 0 ? 46 : 32, WIDTH - 160);
        ctx.fillText(line, WIDTH / 2, y + lineHeights[i] / 2);
        y += lineHeights[i];
      });
      ctx.shadowBlur = 0;
      ctx.textBaseline = 'alphabetic';
      return;
    }
    ctx.fillStyle = textColor;
    ctx.shadowColor = glowFor(textColor);
    ctx.shadowBlur = 12;
    ctx.textBaseline = 'middle';
    let y = HEIGHT * 0.62;
    if (logoOff) {
      const linesH = lines.reduce((t, _, i) => t + (i === 0 ? 46 : 32) * 1.45, 0);
      y = (HEIGHT - linesH) / 2 + (46 * 1.45) / 2;
    }
    lines.forEach((line, i) => {
      const size = fitFont(ctx, line, i === 0 ? 600 : 400, i === 0 ? 46 : 32, WIDTH - 160);
      ctx.fillText(line, WIDTH / 2, y);
      y += size * 1.45;
    });
    ctx.shadowBlur = 0;
    ctx.textBaseline = 'alphabetic';
  }

  // The countdown numbers' font and size (px), shrunk if needed to fit the frame's width.
  // A canvas only uses a web font once it has loaded: ask for it, and use the usual font until then.
  countdownFont(big, numberSize, numberFontId) {
    const { ctx } = this;
    const face = countdownFont(numberFontId);
    const family = `"${face.family}", ${FONT}`;
    if (face.id && document.fonts?.load && !document.fonts.check(`${face.weight} 40px "${face.family}"`)) {
      document.fonts.load(`${face.weight} 40px "${face.family}"`).catch(() => {});
    }
    let size = Math.round(150 * clampNum(Number(numberSize) || 1, 0.3, 3));
    ctx.font = `${face.weight} ${size}px ${family}`;
    while (size > 20 && ctx.measureText(big).width > WIDTH - 80) {
      size -= 4;
      ctx.font = `${face.weight} ${size}px ${family}`;
    }
    return { family, weight: face.weight, size };
  }

  drawLogoBug() {
    const logo = this.state.logo;
    if (!logo || this.state.scene.kind !== 'live') return;
    const h = 96;
    const w = Math.min(260, h * (logo.naturalWidth / logo.naturalHeight));
    drawFit(this.ctx, logo, logo.naturalWidth, logo.naturalHeight, 28, 24, w, h, 'contain');
  }

  // Returns the height used (0 if none), so chat can sit above it
  drawLowerThird(bottom) {
    return drawLowerThird(this.ctx, this.state.lowerThird, bottom);
  }

  // Returns the height used, so the lower third sits above it
  tickerHeight() { return this.state.ticker?.text ? 52 : 0; }

  drawTickerBar() {
    const t = this.state.ticker;
    if (!t?.text) return 0;
    const { ctx } = this;
    const h = this.tickerHeight();
    const y = HEIGHT - h;
    ctx.fillStyle = 'rgba(11, 29, 68, 0.92)';
    ctx.fillRect(0, y, WIDTH, h);
    ctx.fillStyle = RED;
    ctx.fillRect(0, y, WIDTH, 3);
    ctx.font = `500 26px ${FONT}`;
    ctx.fillStyle = '#ffffff';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    const text = `${t.text.trim()}     •     `;
    const textW = ctx.measureText(text).width;
    // Move a little each frame at the chosen speed (pixels per second), so changing the speed
    // doesn't make the text jump; a new message starts from the right edge
    const now = performance.now();
    if (this.tickerKey !== t.startedAt) {
      this.tickerKey = t.startedAt;
      this.tickerOffset = 0;
      this.tickerLast = now;
    }
    const speed = Number(this.state.tickerSpeed) || 110;
    this.tickerOffset = (this.tickerOffset + ((now - this.tickerLast) / 1000) * speed) % textW;
    this.tickerLast = now;
    const offset = this.tickerOffset;
    for (let x = WIDTH - offset - textW * Math.ceil(WIDTH / textW); x < WIDTH; x += textW) {
      if (x + textW > 0) ctx.fillText(text, x, y + h / 2 + 2);
    }
    ctx.textBaseline = 'alphabetic';
    return h;
  }

  // A viewer's chat message, above the lower third (or where it would be)
  drawChat(bottom) {
    const m = this.state.chatShown;
    if (!m?.text) return;
    const { ctx } = this;
    const x = 48;
    const maxW = 760;
    const label = m.platform === 'facebook' ? 'Facebook' : m.platform === 'youtube' ? 'YouTube' : '';
    ctx.textBaseline = 'alphabetic';
    // Wrap the message onto up to 3 lines
    ctx.font = `400 26px ${FONT}`;
    const words = String(m.text).split(/\s+/);
    const lines = [];
    let line = '';
    for (const w of words) {
      const test = line ? `${line} ${w}` : w;
      if (ctx.measureText(test).width > maxW - 48 && line) { lines.push(line); line = w; } else line = test;
      if (lines.length === 3) break;
    }
    if (line && lines.length < 3) lines.push(line);
    if (lines.length === 3 && words.join(' ').length > lines.join(' ').length) lines[2] = `${lines[2].replace(/\s+\S*$/, '')}…`;
    const textW = Math.max(...lines.map((l) => ctx.measureText(l).width));
    ctx.font = `700 22px ${FONT}`;
    const nameW = ctx.measureText(m.author || '').width + (label ? ctx.measureText(label).width + 44 : 0);
    const w = Math.min(maxW, Math.max(textW, nameW) + 48);
    const h = 58 + lines.length * 34;
    const y = bottom - h;
    ctx.fillStyle = 'rgba(255,255,255,0.96)';
    roundedRect(ctx, x, y, w, h, 14);
    ctx.fill();
    ctx.textAlign = 'left';
    let nx = x + 24;
    if (label) {
      ctx.font = `700 15px ${FONT}`;
      const lw = ctx.measureText(label).width + 16;
      ctx.fillStyle = m.platform === 'facebook' ? '#1877f2' : '#e00';
      roundedRect(ctx, nx, y + 18, lw, 24, 6);
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.fillText(label, nx + 8, y + 35);
      nx += lw + 10;
    }
    ctx.font = `700 22px ${FONT}`;
    ctx.fillStyle = NAVY;
    ctx.fillText(m.author || '', nx, y + 38, x + w - nx - 16);
    ctx.font = `400 26px ${FONT}`;
    ctx.fillStyle = '#18202d';
    lines.forEach((l, i) => ctx.fillText(l, x + 24, y + 76 + i * 34));
  }

  drawQr() {
    const qr = this.state.qr;
    if (!qr?.image) return;
    const { ctx } = this;
    const size = 170;
    const pad = 14;
    const labelH = qr.label ? 40 : 0;
    const w = size + pad * 2;
    const h = size + pad * 2 + labelH;
    const x = WIDTH - w - 32;
    const y = 28;
    ctx.fillStyle = '#ffffff';
    roundedRect(ctx, x, y, w, h, 14);
    ctx.fill();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(qr.image, x + pad, y + pad, size, size);
    ctx.imageSmoothingEnabled = true;
    if (qr.label) {
      ctx.fillStyle = NAVY;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      fitFont(ctx, qr.label, 600, 20, w - 16);
      ctx.fillText(qr.label, x + w / 2, y + size + pad + labelH / 2 + 2);
      ctx.textBaseline = 'alphabetic';
    }
  }

  draw() {
    const { ctx } = this;
    const { scene, overlay } = this.state;
    this.slots = [];

    // A playing clip takes over the whole picture
    if (this.clipPlaying) {
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, WIDTH, HEIGHT);
      if (hasFrame(this.clipEl) || this.clipEl.readyState >= 2) {
        drawFit(ctx, this.clipEl, this.clipEl.videoWidth || WIDTH, this.clipEl.videoHeight || HEIGHT, 0, 0, WIDTH, HEIGHT, 'contain');
      }
      return;
    }

    this.drawBackground();

    if (scene.kind === 'countdown') {
      const left = (scene.endsAt || 0) - Date.now();
      this.drawCard(scene.text, left > 0 ? formatCountdown(left) : '0:00', scene.textColor || '#ffffff', scene.numberColor || '', scene.numberSize || 1, scene.numberFont || '', scene.numberPos || null);
    } else if (scene.kind === 'card') {
      this.drawCard(scene.text, '', scene.textColor || '#ffffff');
    } else if (scene.kind === 'media') {
      // Just the background while the video loads (the playing clip takes over above)
    } else {
      this.drawLive(this.tickerHeight());
    }

    if (this.gif?.frame) {
      this.gif.tick(performance.now());
      ctx.drawImage(this.gif.frame, 0, 0, WIDTH, HEIGHT);
    } else if (overlay) {
      this.gif?.tick(performance.now());
      ctx.drawImage(overlay, 0, 0, WIDTH, HEIGHT);
    }
    drawLowerThirdFrame(ctx, this.state.lowerThird);
    this.drawLogoBug();
    const tickerH = this.drawTickerBar();
    const lowerH = this.drawLowerThird(HEIGHT - tickerH - 32);
    this.drawChat(HEIGHT - tickerH - 32 - (lowerH ? lowerH + 16 : 0));
    this.drawQr();
  }

  destroy() {
    this.stopTicker();
    this.musicEl.pause();
    this.ambient?.destroy();
    this.clipEl.pause();
    this.bgVideo.pause();
    this.gif?.close();
    this.output.getTracks().forEach((t) => t.stop());
    this.audioOut.stream.getTracks().forEach((t) => t.stop());
    this.audio.close().catch(() => {});
    this.host.remove();
    this.canvas.remove();
  }
}

// Where the stream draws a countdown's numbers (fractions of the frame), for moving them from a
// device that isn't drawing the stream. Runs the mixer's own drawCard on a spare canvas.
export const countdownNumbersBox = (scene, text) => {
  const canvas = document.createElement('canvas');
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const mixer = Object.assign(Object.create(StudioMixer.prototype), {
    ctx: canvas.getContext('2d'), state: { scene, logo: null }, churchLogo: true, drawCenteredLogo: () => {}
  });
  mixer.drawCard(scene.text, text, '#ffffff', '', scene.numberSize || 1, scene.numberFont || '', scene.numberPos || null);
  const b = mixer.countdownBox;
  return { x: b.x / WIDTH, y: b.y / HEIGHT, w: b.w / WIDTH, h: b.h / HEIGHT };
};
