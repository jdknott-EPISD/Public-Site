// Live Studio's saved library, shared by every admin:
//   liveStudio/library        scenes, lower thirds, ticker messages, QR codes
//   liveStudioAssets/{id}     uploaded logos, overlays, and backgrounds
//
// Pictures are kept as data: URLs in Firestore instead of in Storage. The stream canvas can
// only use same-origin pictures (see utils/liveMixer.js), and data: URLs always are. So they
// are resized before saving to stay under Firestore's 1 MB document limit.
import { useCallback, useEffect, useState } from 'react';
import { collection, deleteDoc, doc, onSnapshot, runTransaction, setDoc } from 'firebase/firestore';
import { deleteObject, ref as storageRef, uploadBytesResumable } from 'firebase/storage';
import { auth, db, storage, CHURCH_NAME, CHURCH_NAME_ES, FUNCTIONS_BASE_URL } from '../firebase/config';

export const newId = () => Math.random().toString(36).slice(2, 10);

export const DEFAULT_LIBRARY = {
  scenes: [
    { id: 'countdown', name: 'Countdown', kind: 'countdown', minutes: 5, text: 'Service starts soon\nEl servicio comienza pronto' },
    { id: 'welcome', name: 'Welcome', kind: 'card', text: `Welcome · Bienvenidos\n${CHURCH_NAME}` },
    { id: 'live', name: 'Live', kind: 'live' },
    { id: 'thanks', name: 'Thank you', kind: 'card', text: 'Thank you for joining us\nGracias por acompañarnos · See you next week' }
  ],
  lowerThirds: [],
  tickers: [
    { id: 'welcome', text: `Welcome to ${CHURCH_NAME} · Bienvenidos a ${CHURCH_NAME_ES}` }
  ],
  qrCodes: [],
  layouts: [], // custom layouts: { id: 'custom-…', name, boxes: [{ source: camera|screen|phone, x, y, w, h, shape }] } (fractions of the frame; last box on top)
  stream: { title: '', privacy: 'public', description: '' } // YouTube broadcast details (automatic setup)
};

const LIBRARY_KEYS = ['scenes', 'lowerThirds', 'tickers', 'qrCodes', 'layouts', 'stream'];
export const isCustomLayout = (id) => String(id || '').startsWith('custom-');
const validFor = (key, value) => (key === 'stream' ? !!value && typeof value === 'object' && !Array.isArray(value) : Array.isArray(value));
const MAX_DATA_URL = 950_000;

const libraryRef = () => doc(db, 'liveStudio', 'library');

// Read the latest list on each retry so edits from other devices survive.
export const saveRemoteCaption = (list, original, item) =>
  runTransaction(db, async tx => {
    const ref = libraryRef();
    const snapshot = await tx.get(ref);
    const items = snapshot.data()?.[list] ?? DEFAULT_LIBRARY[list];
    const existing = items.find(entry => entry.id === item.id);
    if (original.id ? !existing || Object.keys({ ...original, ...existing }).some(
      key => original[key] !== existing[key]) : !!existing) {
      throw new Error('caption-conflict');
    }
    const next = existing
      ? items.map(entry => entry.id === item.id ? { ...entry, ...item } : entry)
      : [...items, item];
    tx.set(ref, { [list]: next, updatedAt: new Date().toISOString() }, { merge: true });
  });

// Add a custom layout made on the Studio Remote (up to 20, as the rules allow), or save one
// edited there (its id is already in the list)
export const saveRemoteLayout = (layout, editing = false) =>
  runTransaction(db, async tx => {
    const ref = libraryRef();
    const layouts = (await tx.get(ref)).data()?.layouts ?? [];
    const exists = layouts.some(l => l.id === layout.id);
    if (editing && !exists) throw new Error('layout-gone');
    if (!exists && layouts.length >= 20) throw new Error('layout-limit');
    const next = exists ? layouts.map(l => (l.id === layout.id ? { ...l, ...layout } : l)) : [...layouts, layout];
    tx.set(ref, { layouts: next, updatedAt: new Date().toISOString() }, { merge: true });
  });

// Delete a custom layout, unless it's the one on screen (the stream would jump to the camera)
export const deleteRemoteLayout = (id) =>
  runTransaction(db, async tx => {
    const ref = libraryRef();
    const layouts = (await tx.get(ref)).data()?.layouts ?? [];
    if ((await tx.get(controlRef())).data()?.layout === id) throw new Error('layout-on-screen');
    tx.set(ref, { layouts: layouts.filter(l => l.id !== id), updatedAt: new Date().toISOString() }, { merge: true });
  });

// ---------- Scenes, changed from the Studio Remote ----------
// Each change is a function of the latest scenes, run in a transaction, so edits from other
// devices survive. The Studio Remote's practice studio runs the same functions on its own copy.
// They throw an Error whose message is a code; sceneProblem() has the words for it.

export const changeRemoteScenes = (change) =>
  runTransaction(db, async tx => {
    const library = (await tx.get(libraryRef())).data();
    const control = (await tx.get(controlRef())).data() || {};
    const scenes = change(library?.scenes ?? DEFAULT_LIBRARY.scenes, control);
    tx.set(libraryRef(), { scenes, updatedAt: new Date().toISOString() }, { merge: true });
  });

const sameValue = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
// The remote needs a Live scene to go back to the camera
const keepLive = (before, after) => {
  if (before.some((s) => s.kind === 'live') && !after.some((s) => s.kind === 'live')) throw new Error('last-live');
  return after;
};

// Add a scene, or save an edited one (original: how it was when the form opened)
export const putScene = (original, item) => (scenes) => {
  const existing = scenes.find((s) => s.id === item.id);
  if (!original.id) {
    if (scenes.length >= 30) throw new Error('scene-limit');
    return [...scenes, item];
  }
  if (!existing) throw new Error('scene-gone');
  if (Object.keys({ ...original, ...existing }).some((k) => !sameValue(original[k], existing[k]))) throw new Error('scene-conflict');
  return keepLive(scenes, scenes.map((s) => (s.id === item.id ? { ...s, ...item } : s)));
};

export const dropScene = (id) => (scenes, control) => {
  if (control.sceneId === id) throw new Error('scene-on-screen');
  return keepLive(scenes, scenes.filter((s) => s.id !== id));
};

// Put a scene where another one is in the list
export const moveScene = (id, overId) => (scenes) => {
  const from = scenes.findIndex((s) => s.id === id);
  const to = scenes.findIndex((s) => s.id === overId);
  if (from < 0 || to < 0) throw new Error('scene-gone');
  const next = scenes.filter((s) => s.id !== id);
  next.splice(to, 0, scenes[from]);
  return next;
};

export const patchScene = (id, changes) => (scenes) => {
  if (!scenes.some((s) => s.id === id)) throw new Error('scene-gone');
  return scenes.map((s) => (s.id === id ? { ...s, ...changes } : s));
};

export const sceneProblem = (error) => ({
  'scene-limit': 'There are 30 scenes already. Delete one first.',
  'scene-gone': 'That scene was deleted on another device.',
  'scene-conflict': 'Another device changed this scene. Cancel and open it again to see the latest version.',
  'scene-on-screen': 'That scene is on screen now. Switch to another one first, then delete it.',
  'last-live': 'The studio needs a Live scene to show the camera. Keep at least one.'
}[error?.message] || 'Could not save. Check your connection and try again.');

export const useStudioLibrary = (includeAssets = true) => {
  const [library, setLibrary] = useState(null);
  const [assets, setAssets] = useState(null);

  useEffect(() => onSnapshot(libraryRef(), (snap) => {
    const data = snap.data() || {};
    setLibrary(Object.fromEntries(LIBRARY_KEYS.map((k) => [k, validFor(k, data[k]) ? data[k] : DEFAULT_LIBRARY[k]])));
  }, (error) => {
    console.error('Error loading the studio library:', error);
    setLibrary(DEFAULT_LIBRARY);
  }), []);

  useEffect(() => includeAssets ? onSnapshot(collection(db, 'liveStudioAssets'), (snap) => {
    setAssets(snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || '')));
  }, (error) => {
    console.error('Error loading studio graphics:', error);
    setAssets([]);
  }) : undefined, [includeAssets]);

  // Replace one list (e.g. lowerThirds), or the stream details, in the shared library
  const saveList = useCallback(async (key, list) => {
    setLibrary((prev) => ({ ...prev, [key]: list }));
    await setDoc(libraryRef(), { [key]: list, updatedAt: new Date().toISOString() }, { merge: true });
  }, []);

  return { library, assets, saveList };
};

// Shrink a picture until it fits in a Firestore document. Backgrounds become JPEG; logos and
// overlays stay PNG so their transparent parts stay transparent.
export const imageFileToDataUrl = (file, kind) => new Promise((resolve, reject) => {
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => {
    URL.revokeObjectURL(url);
    const maxW = kind === 'logo' ? 600 : 1280;
    const maxH = kind === 'logo' ? 600 : 720;
    let scale = Math.min(1, maxW / img.naturalWidth, maxH / img.naturalHeight);
    const type = kind === 'background' ? 'image/jpeg' : 'image/png';
    for (let attempt = 0; attempt < 8; attempt++) {
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL(type, 0.85);
      if (dataUrl.length <= MAX_DATA_URL) { resolve(dataUrl); return; }
      scale *= 0.8;
    }
    reject(new Error('That picture is too large. Try a smaller one.'));
  };
  img.onerror = () => {
    URL.revokeObjectURL(url);
    reject(new Error('That file is not a picture the browser can read.'));
  };
  img.src = url;
});

export const addAsset = async (kind, file) => {
  const dataUrl = await imageFileToDataUrl(file, kind);
  await setDoc(doc(db, 'liveStudioAssets', newId()), {
    kind,
    name: (file.name || 'Picture').slice(0, 80),
    dataUrl,
    createdAt: new Date().toISOString()
  });
};

export const removeAsset = (id) => deleteDoc(doc(db, 'liveStudioAssets', id));

// Why a graphic can't be deleted yet ('' when it can)
export const graphicInUse = (asset, control, scenes) => {
  if (control?.[asset.kind] === asset.id) return `“${asset.name}” is on screen now. Hide it first, then delete it.`;
  const scene = asset.kind === 'background' && (scenes || []).find((s) => s.backgroundId === asset.id);
  return scene ? `“${asset.name}” is the background of the “${scene.name}” scene. Choose another one there first.` : '';
};

// Delete a graphic from the Studio Remote, unless it's in use (checked again as it's deleted)
export const deleteRemoteGraphic = async (asset) => {
  await runTransaction(db, async tx => {
    const control = (await tx.get(controlRef())).data();
    const scenes = (await tx.get(libraryRef())).data()?.scenes;
    const reason = graphicInUse(asset, control, scenes);
    if (reason) throw Object.assign(new Error(reason), { inUse: true });
    tx.delete(doc(db, 'liveStudioAssets', asset.id));
  });
  if (asset.storagePath) await deleteObject(storageRef(storage, asset.storagePath)).catch(() => {});
};

// ---------- What's on screen now (liveStudio/control) ----------
// Shared by every open studio, so a co-host on another computer can switch scenes, layouts,
// graphics and captions while the streaming computer sends the video.

// Fonts for a countdown's numbers (free Google Fonts from src/index.css; '' = the studio's usual font)
export const COUNTDOWN_FONTS = [
  { id: '', label: 'Default', family: 'Inter', weight: 700 },
  { id: 'montserrat', label: 'Montserrat', family: 'Montserrat', weight: 700 },
  { id: 'poppins', label: 'Poppins', family: 'Poppins', weight: 700 },
  { id: 'oswald', label: 'Oswald', family: 'Oswald', weight: 700 },
  { id: 'bebas', label: 'Bebas Neue', family: 'Bebas Neue', weight: 400 },
  { id: 'robotomono', label: 'Roboto Mono', family: 'Roboto Mono', weight: 700 },
  { id: 'orbitron', label: 'Orbitron (digital)', family: 'Orbitron', weight: 700 },
  { id: 'playfair', label: 'Playfair Display', family: 'Playfair Display', weight: 700 },
  { id: 'caslon', label: 'Libre Caslon', family: 'Libre Caslon Text', weight: 700 },
  { id: 'fredoka', label: 'Fredoka', family: 'Fredoka', weight: 600 },
  { id: 'comfortaa', label: 'Comfortaa', family: 'Comfortaa', weight: 700 },
  { id: 'righteous', label: 'Righteous', family: 'Righteous', weight: 400 },
  { id: 'bungee', label: 'Bungee', family: 'Bungee', weight: 400 },
  { id: 'bangers', label: 'Bangers', family: 'Bangers', weight: 400 },
  { id: 'luckiest', label: 'Luckiest Guy', family: 'Luckiest Guy', weight: 400 },
  { id: 'marker', label: 'Permanent Marker', family: 'Permanent Marker', weight: 400 },
  { id: 'pacifico', label: 'Pacifico', family: 'Pacifico', weight: 400 },
  { id: 'caveat', label: 'Caveat', family: 'Caveat', weight: 700 }
];
export const countdownFont = (id) => COUNTDOWN_FONTS.find((f) => f.id === (id || '')) || COUNTDOWN_FONTS[0];

export const DEFAULT_CONTROL = {
  sceneId: 'live',
  sceneEndsAt: 0,
  layout: 'camera',
  swap: false,
  second: 'screen', // what fills the screen's box: 'screen' or 'phone' (phone camera)
  cameraSource: 'webcam', // what fills the camera's box while a screen is shared: 'webcam' or 'phone'
  trioTurn: 0, // screen/webcam/phone layout: how many times the pictures were turned clockwise
  clip: null, // { id, startedAt, sceneId? } while a video clip plays (sceneId: started by a Media scene)
  tickerSpeed: 110, // pixels per second
  chatShown: null, // { id, author, text, platform }: a chat message on screen
  cameraRadius: 12,
  screenRadius: 12,
  cameraShape: 'rect',
  placement: {}, // small box position and size per layout
  logo: '',
  overlay: '',
  background: '',
  lowerThird: null,
  ticker: null,
  qr: null,
  micMute: null, // { muted, at } from the Studio Remote; the streaming computer applies each new one
  micVolume: 1, // the streaming computer's microphone volume: 1 = normal, up to 20
  phoneToken: '' // the phone camera link (livePhoneLinks/<token>), shared so a co-host can show its QR code
};

const controlRef = () => doc(db, 'liveStudio', 'control');

// What to put in control to show a scene. A Media scene also starts its video.
export const sceneChanges = (s) => ({
    sceneId: s.id,
    sceneEndsAt: s.kind === 'countdown' ? Date.now() + (Number(s.minutes) || 5) * 60000 : 0,
    ...(s.kind === 'media' && s.videoId ? { clip: { id: s.videoId, startedAt: Date.now(), sceneId: s.id } } : {})
  });

// Transactions fail offline so a tap can't be queued for a later service.
export const sendRemoteChange = (uid, changes, expires) =>
  runTransaction(db, async (tx) => {
    const snapshot = await tx.get(controlRef());
    if (Date.now() >= expires) throw new Error('Preview expired');
    tx.set(controlRef(), {
      ...changes(snapshot.data() || {}), updatedAt: new Date().toISOString(), updatedBy: uid
    }, { merge: true });
  });

export const useStudioControl = (uid) => {
  const [control, setControl] = useState(DEFAULT_CONTROL);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => onSnapshot(controlRef(), (snap) => {
    const data = snap.data() || {};
    setLoaded(true);
    setControl(Object.fromEntries(Object.keys(DEFAULT_CONTROL).map((k) => [k, data[k] ?? DEFAULT_CONTROL[k]])));
  }, (error) => console.error('Error loading studio controls:', error)), []);

  // Change what's on screen: shows here at once, and on every other open studio a moment later
  const updateControl = useCallback((changes) => {
    setControl((prev) => ({ ...prev, ...changes }));
    setDoc(controlRef(), { ...changes, updatedAt: new Date().toISOString(), updatedBy: uid || '' }, { merge: true })
      .catch((error) => console.error('Error saving studio controls:', error));
  }, [uid]);

  return { control, updateControl, loaded };
};

// ---------- On-air preview for co-hosts (liveStudio/monitor) ----------

const monitorRef = () => doc(db, 'liveStudio', 'monitor');

export const postMonitor = (data) =>
  setDoc(monitorRef(), { ...data, updatedAt: new Date().toISOString() }).catch((error) => console.error('Error posting preview:', error));

export const useStudioMonitor = (enabled) => {
  const [monitor, setMonitor] = useState(null);
  useEffect(() => {
    if (!enabled) { setMonitor(null); return undefined; }
    return onSnapshot(monitorRef(), (snap) => setMonitor(snap.data() || null), (error) => console.error('Error loading preview:', error));
  }, [enabled]);
  return monitor;
};

// ---------- Video clips (intros, outros) ----------
// The file goes to Storage (liveStudioVideos/<id>.<ext>); liveStudioAssets/<id> holds its name,
// length and a thumbnail. To play one, the streaming computer downloads it through the
// liveStudioVideo function (see functions/src/liveStudioVideo.ts) into memory.

const MAX_VIDEO_BYTES = 300 * 1024 * 1024;
const CLIP_URL = `${FUNCTIONS_BASE_URL}/liveStudioVideo`;

// A thumbnail and the length, read from the file before uploading
const describeVideo = (file) => new Promise((resolve, reject) => {
  const url = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  const timer = setTimeout(() => done(null, new Error('That video took too long to open. Try again, or use an MP4 (H.264) file.')), 30000);
  const done = (result, error) => { clearTimeout(timer); URL.revokeObjectURL(url); if (error) reject(error); else resolve(result); };
  video.onloadedmetadata = () => { video.currentTime = Math.min(1, (video.duration || 2) / 2); };
  video.onseeked = () => {
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 320 / (video.videoWidth || 320));
    canvas.width = Math.max(1, Math.round((video.videoWidth || 320) * scale));
    canvas.height = Math.max(1, Math.round((video.videoHeight || 180) * scale));
    canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
    done({ thumbnail: canvas.toDataURL('image/jpeg', 0.7), duration: Math.round(video.duration || 0) });
  };
  video.onerror = () => done(null, new Error('This browser can\'t play that video. Use an MP4 (H.264) file.'));
  video.src = url;
});

// kind: 'video' for a clip, 'background' for a moving background (loops silently)
export const addVideo = async (file, onProgress, kind = 'video') => {
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  if (!['mp4', 'mov', 'm4v', 'webm'].includes(ext)) throw new Error('Use an MP4, MOV or WebM video.');
  if (file.size > MAX_VIDEO_BYTES) throw new Error('That video is over 300 MB. Shorten or compress it first.');
  const { thumbnail, duration } = await describeVideo(file);
  const id = newId();
  const storagePath = `liveStudioVideos/${id}.${ext}`;
  const contentType = file.type || (ext === 'webm' ? 'video/webm' : ext === 'mov' ? 'video/quicktime' : 'video/mp4');
  await new Promise((resolve, reject) => {
    const task = uploadBytesResumable(storageRef(storage, storagePath), file, { contentType });
    task.on('state_changed', (snap) => onProgress?.(snap.bytesTransferred / snap.totalBytes), reject, resolve);
  });
  await setDoc(doc(db, 'liveStudioAssets', id), {
    kind,
    name: (file.name || 'Video').replace(/\.[^.]+$/, '').slice(0, 80),
    dataUrl: thumbnail,
    storagePath,
    size: file.size,
    duration,
    createdAt: new Date().toISOString()
  });
  return id;
};

// An animated GIF overlay: the file goes to Storage like a clip (GIFs are too big for Firestore);
// the asset keeps a still first frame as its thumbnail. The streaming computer downloads the
// GIF with loadClip and the mixer plays it.
const MAX_GIF_BYTES = 25 * 1024 * 1024;
export const isGifFile = (file) => file?.type === 'image/gif' || /\.gif$/i.test(file?.name || '');
export const addGifOverlay = async (file, onProgress) => {
  if (file.size > MAX_GIF_BYTES) throw new Error('That GIF is over 25 MB. Make it smaller (fewer frames or a smaller size) first.');
  const thumbnail = await imageFileToDataUrl(file, 'logo');
  const id = newId();
  const storagePath = `liveStudioVideos/${id}.gif`;
  await new Promise((resolve, reject) => {
    const task = uploadBytesResumable(storageRef(storage, storagePath), file, { contentType: 'image/gif' });
    task.on('state_changed', (snap) => onProgress?.(snap.bytesTransferred / snap.totalBytes), reject, resolve);
  });
  await setDoc(doc(db, 'liveStudioAssets', id), {
    kind: 'overlay',
    name: (file.name || 'GIF').replace(/\.[^.]+$/, '').slice(0, 80),
    dataUrl: thumbnail,
    storagePath,
    size: file.size,
    duration: 0,
    createdAt: new Date().toISOString()
  });
  return id;
};

// Add a logo, overlay or background: a picture, an animated GIF overlay, or a video background.
// onProgress (0 to 1) is only called for the ones that go to Storage.
export const GRAPHIC_FILES = {
  logo: 'image/png,image/jpeg,image/webp',
  overlay: 'image/png,image/jpeg,image/webp,image/gif,.gif',
  background: 'image/png,image/jpeg,image/webp,video/mp4,video/quicktime,video/webm,.mp4,.mov,.m4v,.webm'
};
export const isVideoFile = (file) => !!file && ((file.type || '').startsWith('video/') || /\.(mp4|mov|m4v|webm)$/i.test(file.name || ''));
export const addGraphic = (kind, file, onProgress) => (
  kind === 'background' && isVideoFile(file) ? addVideo(file, onProgress, 'background')
    : kind === 'overlay' && isGifFile(file) ? addGifOverlay(file, onProgress)
      : addAsset(kind, file)
);

export const isGifAsset = (asset) => /\.gif$/i.test(asset?.storagePath || '');

export const removeVideo = async (asset) => {
  if (asset.storagePath) await deleteObject(storageRef(storage, asset.storagePath)).catch(() => {});
  await deleteDoc(doc(db, 'liveStudioAssets', asset.id));
};

// Has a file in Storage (a clip, a moving background, or a GIF overlay)
export const isVideoAsset = (asset) => !!asset?.storagePath;

// Download a clip (or moving background) into memory once; returns a blob: URL the stream canvas can draw
const clipCache = new Map();
export const loadClip = (assetId) => {
  if (!clipCache.has(assetId)) {
    const pending = (async () => {
      const token = await auth.currentUser?.getIdToken();
      if (!token) throw new Error('Please sign in again.');
      const res = await fetch(`${CLIP_URL}?id=${encodeURIComponent(assetId)}`, { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) throw new Error((await res.text().catch(() => '')) || 'The clip could not be loaded.');
      return URL.createObjectURL(await res.blob());
    })();
    pending.catch(() => clipCache.delete(assetId));
    clipCache.set(assetId, pending);
  }
  return clipCache.get(assetId);
};
