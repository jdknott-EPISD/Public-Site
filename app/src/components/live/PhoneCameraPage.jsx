// Phone camera page: /phone-cam/:token (no sign-in; the token in the link is the key).
// Sends this phone's camera (and, if turned on, its microphone) to the teacher's Live Studio
// over WebRTC. See utils/phoneCamera.js for the handshake.
import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { deleteField, onSnapshot, setDoc } from 'firebase/firestore';
import { ICE_SERVERS, phoneLinkDoc, randomToken, staleCameras, waitForIce } from '../../utils/phoneCamera';

const CONNECT_TIMEOUT_MS = 25000;
const DROP_GRACE_MS = 6000;
const HEARTBEAT_MS = 10000;

// A name the studio shows for this camera (the phone's type; can be changed before starting)
const defaultName = () => {
  try { const saved = localStorage.getItem('phoneCamName'); if (saved) return saved; } catch { /* private mode */ }
  const ua = navigator.userAgent;
  return /iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) ? 'iPad'
    : /iPhone/.test(ua) ? 'iPhone' : /Android/.test(ua) ? 'Android phone' : 'Phone';
};

const PhoneCameraPage = () => {
  const { token } = useParams();
  const [link, setLink] = useState(undefined); // undefined = loading, null = turned off
  const [running, setRunning] = useState(false);
  const [status, setStatus] = useState('idle'); // idle | starting | connecting | connected | retrying
  const [facing, setFacing] = useState('environment');
  const [mic, setMic] = useState(false);
  const [error, setError] = useState('');
  const [kicked, setKicked] = useState(false);
  // Several phones can have the camera on; the one the link names as active sends, the rest wait on standby
  const deviceRef = useRef(randomToken(12));
  const [name, setName] = useState(defaultName);
  const live = !!link?.active && link.active === deviceRef.current;
  const liveRef = useRef(false);
  liveRef.current = live;
  const linkRef = useRef(null);
  linkRef.current = link;
  // Zoom: the camera's own zoom when the browser offers it ('camera'), otherwise the studio
  // crops the picture to the zoom sent in the link ('crop')
  const [zoom, setZoom] = useState(1);
  const [zoomRange, setZoomRange] = useState({ min: 1, max: 5, mode: 'crop' });
  const zoomRef = useRef(1);
  const cropZoom = useRef(true);
  const faceRef = useRef(null);
  const pinchRef = useRef({ pointers: new Map(), distance: 0, zoom: 1 });

  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const pcRef = useRef(null);
  const offerIdRef = useRef('');
  const timersRef = useRef({});
  const startedAtRef = useRef(0);
  const runningRef = useRef(false);
  const wakeRef = useRef(null);
  const connectRef = useRef(null);

  const clearTimers = () => {
    Object.values(timersRef.current).forEach(clearTimeout);
    timersRef.current = {};
  };

  const getMedia = useCallback(async (face, withMic) => {
    const s = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: face }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } },
      audio: withMic ? { echoCancellation: true, noiseSuppression: true } : false
    });
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = s;
    // The other camera (front/back) starts at its normal view; the same camera keeps its zoom
    // (the camera restarts when the microphone is turned on or off)
    const track = s.getVideoTracks()[0];
    const caps = track?.getCapabilities?.()?.zoom;
    const range = caps && caps.max > caps.min
      ? { min: Math.max(caps.min, 0.5), max: Math.min(caps.max, 10), mode: 'camera' }
      : { min: 1, max: 5, mode: 'crop' };
    const sameCamera = faceRef.current === face;
    faceRef.current = face;
    const normal = range.mode === 'camera' ? Math.max(range.min, Math.min(range.max, 1)) : 1;
    const z = sameCamera ? Math.min(range.max, Math.max(range.min, zoomRef.current)) : normal;
    cropZoom.current = range.mode === 'crop';
    zoomRef.current = z;
    setZoomRange(range);
    setZoom(z);
    if (range.mode === 'camera' && z !== normal) track.applyConstraints({ advanced: [{ zoom: z }] }).catch(() => {});
    if (videoRef.current) {
      videoRef.current.srcObject = s;
      videoRef.current.play().catch(() => {});
    }
    return s;
  }, []);

  const closePeer = () => {
    pcRef.current?.close();
    pcRef.current = null;
  };

  // The zoom the studio should crop to (only when the camera can't zoom itself)
  // Always sent (1 when the camera zooms itself), since the link's phone details are merged, not replaced
  const phoneZoom = () => ({ zoom: cropZoom.current ? Math.min(5, Math.max(1, Math.round(zoomRef.current * 100) / 100)) : 1 });

  const applyBitrate = (pc, isLive) => {
    if (!pc) return;
    pc.getSenders().filter((x) => x.track?.kind === 'video').forEach((sender) => {
      const p = sender.getParameters();
      if (!p.encodings?.length) p.encodings = [{}];
      p.encodings[0].maxBitrate = isLive ? 2500000 : 350000;
      sender.setParameters(p).catch(() => {});
    });
  };

  // Send a fresh offer for this device; the studio answers it and keeps it pre-connected
  const connect = useCallback(async () => {
    if (!runningRef.current || !streamRef.current) return;
    clearTimers();
    closePeer();
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    pcRef.current = pc;
    streamRef.current.getTracks().forEach((t) => pc.addTrack(t, streamRef.current));
    setStatus((s) => (s === 'connected' ? 'retrying' : 'connecting'));

    const retry = (ms) => {
      clearTimeout(timersRef.current.retry);
      timersRef.current.retry = setTimeout(() => { if (pcRef.current === pc && runningRef.current) connectRef.current?.(); }, ms);
    };
    pc.onconnectionstatechange = () => {
      if (pcRef.current !== pc) return;
      const s = pc.connectionState;
      if (s === 'connected') {
        clearTimeout(timersRef.current.retry);
        setError('');
        setStatus('connected');
        applyBitrate(pc, liveRef.current);
      } else if (s === 'disconnected') {
        setStatus('retrying');
        retry(DROP_GRACE_MS);
      } else if (s === 'failed') {
        setStatus('retrying');
        retry(1500);
      }
    };
    retry(CONNECT_TIMEOUT_MS);

    try {
      await pc.setLocalDescription(await pc.createOffer());
      await waitForIce(pc);
      if (pcRef.current !== pc) return;
      const id = randomToken(12);
      offerIdRef.current = id;
      const phoneMeta = { facing, mic, ...phoneZoom(), at: Date.now() };
      const stale = staleCameras(linkRef.current, deviceRef.current);
      await setDoc(phoneLinkDoc(token), {
        ...stale,
        offers: { ...stale.offers, [deviceRef.current]: { id, sdp: pc.localDescription.sdp, at: Date.now(), phone: phoneMeta } },
        ...(liveRef.current ? { phone: phoneMeta } : {})
      }, { merge: true });
      setError('');
    } catch (e) {
      console.error('Phone camera offer failed:', e);
      if (pcRef.current === pc) {
        const detail = e?.code ? ` (${e.code})` : '';
        setError(`Could not reach the studio${detail}. Trying again…`);
        retry(5000);
      }
    }
  }, [token, facing, mic]);
  connectRef.current = connect;

  // The link, the studio's answer, and the studio's Disconnect
  useEffect(() => {
    if (!token) { setLink(null); return undefined; }
    return onSnapshot(phoneLinkDoc(token), (snap) => {
      if (!snap.exists()) { setLink(null); return; }
      const data = snap.data();
      setLink(data);
      const pc = pcRef.current;
      const ans = data.answers?.[deviceRef.current] || data.answer;
      if (pc && ans?.id && ans.id === offerIdRef.current && pc.signalingState === 'have-local-offer') {
        pc.setRemoteDescription({ type: 'answer', sdp: ans.sdp }).catch((e) => console.error('Answer failed:', e));
      }
      if (data.kick && data.kick > startedAtRef.current && runningRef.current) {
        setKicked(true);
        stopRef.current?.();
      }

    }, () => setLink(null));
  }, [token]);

  // Keep the screen on while sending
  const keepAwake = async () => {
    try { wakeRef.current = await navigator.wakeLock?.request('screen'); } catch { /* not supported */ }
  };
  useEffect(() => {
    const again = () => { if (document.visibilityState === 'visible' && runningRef.current) keepAwake(); };
    document.addEventListener('visibilitychange', again);
    return () => document.removeEventListener('visibilitychange', again);
  }, []);

  const start = async () => {
    setError('');
    setKicked(false);
    setStatus('starting');
    try {
      await getMedia(facing, mic);
    } catch (e) {
      console.error('Camera error:', e);
      setStatus('idle');
      setError('The camera could not start. Allow camera access for this site in your phone\'s browser settings, then try again.');
      return;
    }
    startedAtRef.current = Date.now();
    runningRef.current = true;
    setRunning(true);
    keepAwake();
    try { localStorage.setItem('phoneCamName', name.trim()); } catch { /* private mode */ }
    // Starting puts this camera on air (another phone on air goes to standby)
    goLive();
  };

  // On air: name this phone as the active one
  const goLive = () => {
    const stale = staleCameras(linkRef.current, deviceRef.current);
    return setDoc(phoneLinkDoc(token), {
      ...stale,
      active: deviceRef.current,
      devices: { ...stale.devices, [deviceRef.current]: { name: name.trim().slice(0, 30) || 'Phone', at: Date.now() } }
    }, { merge: true }).catch(() => setError('Could not reach the studio. Check your connection.'));
  };

  const stop = useCallback(() => {
    // Leave the list of cameras (and the air, if this one was on it)
    if (runningRef.current) {
      setDoc(phoneLinkDoc(token), {
        devices: { [deviceRef.current]: deleteField() },
        offers: { [deviceRef.current]: deleteField() },
        answers: { [deviceRef.current]: deleteField() },
        ...(liveRef.current ? { active: deleteField() } : {})
      }, { merge: true }).catch(() => {});
    }
    runningRef.current = false;
    clearTimers();
    closePeer();
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    faceRef.current = null;
    wakeRef.current?.release?.().catch(() => {});
    wakeRef.current = null;
    setRunning(false);
    setStatus('idle');
  }, [token]);
  const stopRef = useRef(stop);
  stopRef.current = stop;

  // Keep every running phone pre-connected (reconnecting only when the microphone is toggled)
  useEffect(() => {
    if (running) connect();
    else { clearTimers(); closePeer(); setStatus('idle'); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running, mic]);

  // Adjust bitrate and sync metadata immediately when this phone goes on air or standby
  useEffect(() => {
    if (!running) return;
    applyBitrate(pcRef.current, live);
    if (live) {
      setDoc(phoneLinkDoc(token), {
        phone: { facing, mic, ...phoneZoom(), at: Date.now() }
      }, { merge: true }).catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running, live]);

  // Stay in the studio's list of cameras while the camera is on
  useEffect(() => {
    if (!running) return undefined;
    const beat = () => {
      // Clear out cameras that stopped long ago without saying so (the link holds 10)
      const stale = staleCameras(linkRef.current, deviceRef.current);
      setDoc(phoneLinkDoc(token), {
        ...stale,
        devices: { ...stale.devices, [deviceRef.current]: { name: name.trim().slice(0, 30) || 'Phone', at: Date.now() } }
      }, { merge: true }).catch(() => {});
    };
    beat();
    const id = setInterval(beat, HEARTBEAT_MS);
    return () => clearInterval(id);
  }, [running, token, name]);

  useEffect(() => () => stopRef.current?.(), []);

  // Front/back: swap the picture without reconnecting
  const flip = async () => {
    const next = facing === 'environment' ? 'user' : 'environment';
    setFacing(next);
    if (!runningRef.current) return;
    try {
      const s = await getMedia(next, mic);
      const track = s.getVideoTracks()[0];
      const audio = s.getAudioTracks()[0];
      const senders = pcRef.current?.getSenders() || [];
      await Promise.all(senders.map((sender) => {
        if (sender.track?.kind === 'video' || (!sender.track && track)) return sender.replaceTrack(track);
        if (sender.track?.kind === 'audio' && audio) return sender.replaceTrack(audio);
        return null;
      }));
      if (liveRef.current) setDoc(phoneLinkDoc(token), { phone: { facing: next, mic, ...phoneZoom(), at: Date.now() } }, { merge: true }).catch(() => {});
    } catch (e) {
      console.error('Flip failed:', e);
      setError('Could not switch cameras.');
    }
  };

  const toggleMic = async () => {
    const next = !mic;
    if (runningRef.current) {
      try { await getMedia(facing, next); } catch { setError('The microphone could not start.'); return; }
    }
    setMic(next);
  };

  // Set the zoom: on the camera itself, or (a moment later, to keep writes few) in the link for the studio
  const applyZoom = (value) => {
    const next = Math.round(Math.min(zoomRange.max, Math.max(zoomRange.min, value)) * 10) / 10;
    if (next === zoomRef.current) return;
    zoomRef.current = next;
    setZoom(next);
    if (zoomRange.mode === 'camera') {
      streamRef.current?.getVideoTracks()[0]?.applyConstraints({ advanced: [{ zoom: next }] }).catch(() => {});
      return;
    }
    clearTimeout(timersRef.current.zoom);
    timersRef.current.zoom = setTimeout(() => {
      if (liveRef.current) setDoc(phoneLinkDoc(token), { phone: { facing, mic, ...phoneZoom(), at: Date.now() } }, { merge: true }).catch(() => {});
    }, 200);
  };

  // Pinch with two fingers on the picture
  const pinchDistance = () => {
    const [a, b] = [...pinchRef.current.pointers.values()];
    return Math.hypot(a.x - b.x, a.y - b.y);
  };
  const onPointerDown = (e) => {
    if (!running) return;
    pinchRef.current.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinchRef.current.pointers.size === 2) {
      pinchRef.current.distance = pinchDistance();
      pinchRef.current.zoom = zoomRef.current;
    }
  };
  const onPointerMove = (e) => {
    const pinch = pinchRef.current;
    if (!pinch.pointers.has(e.pointerId)) return;
    pinch.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch.pointers.size === 2 && pinch.distance > 0) applyZoom(pinch.zoom * pinchDistance() / pinch.distance);
  };
  const onPointerUp = (e) => {
    pinchRef.current.pointers.delete(e.pointerId);
    pinchRef.current.distance = 0;
  };
  // Keep Safari from zooming the page instead
  useEffect(() => {
    const block = (e) => e.preventDefault();
    document.addEventListener('gesturestart', block);
    return () => document.removeEventListener('gesturestart', block);
  }, []);
  const normalZoom = zoomRange.mode === 'camera' ? Math.max(zoomRange.min, 1) : 1;
  // A cropped zoom is shown on this preview too; the camera's own zoom already is
  const previewScale = zoomRange.mode === 'crop' ? zoom : 1;

  const statusText = {
    idle: '', starting: 'Starting the camera…', connecting: 'Connecting to Live Studio…',
    connected: 'On air: this camera is in Live Studio', retrying: 'Reconnecting…',
    standby: link?.active ? 'Standby: another camera is on air' : 'Standby: no camera is on air'
  }[status];

  if (link === undefined) {
    return <div className="min-h-screen bg-[#18181b] text-white flex items-center justify-center">Loading…</div>;
  }
  if (link === null) {
    return (
      <div className="min-h-screen bg-[#18181b] text-white flex flex-col items-center justify-center p-6 text-center gap-3">
        <h1 className="text-xl font-semibold">This phone camera link is turned off</h1>
        <p className="text-white/60">Open Live Studio and scan the new QR code under Phone camera.</p>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 bg-black text-white flex flex-col" style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}>
      <div className="relative flex-1 min-h-0 overflow-hidden" style={{ touchAction: running ? 'none' : 'auto' }}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}>
        <video ref={videoRef} muted playsInline autoPlay className="absolute inset-0 w-full h-full object-contain"
          style={{ transform: `scale(${facing === 'user' ? -previewScale : previewScale}, ${previewScale})` }} />
        {!running && (
          <div className="absolute inset-0 flex flex-col items-center justify-center p-6 text-center gap-4">
            <img src="/images/logo.png" alt="" className="w-16 h-16 object-contain bg-white rounded-xl p-1" />
            <h1 className="text-2xl font-semibold">Phone camera for Live Studio</h1>
            <p className="text-white/70 max-w-sm">
              {kicked ? 'The studio disconnected this phone.' : 'This phone\'s camera will show up in Live Studio on the streaming computer.'}
              {' '}Turn the phone sideways for a wide picture.
            </p>
            <label className="flex items-center gap-2 text-sm text-white/70">Camera name
              <input value={name} maxLength={30} onChange={(e) => setName(e.target.value)}
                className="w-40 rounded-lg bg-white/10 px-3 py-2 text-white" />
            </label>
            <button onClick={start} className="px-8 py-3 rounded-full bg-red-600 font-semibold text-lg">Start camera</button>
          </div>
        )}
        {running && (
          <span className={`absolute top-3 left-3 right-3 sm:right-auto px-3 py-1.5 rounded-full text-sm font-medium text-center ${status === 'connected' ? 'bg-green-600/90' : status === 'standby' ? 'bg-amber-500/90 text-black' : 'bg-black/60'}`}
            style={{ marginTop: 'env(safe-area-inset-top)' }}>
            {statusText}
          </span>
        )}
        {running && (
          <button onClick={() => applyZoom(normalZoom)} aria-label={`Zoom ${zoom}×. Pinch the picture to zoom; tap to go back to ${normalZoom}×`}
            className="absolute bottom-3 left-3 px-3 py-1.5 rounded-full bg-black/60 text-sm font-semibold">
            {zoom === normalZoom ? 'Pinch to zoom' : `${zoom}× · Reset`}
          </button>
        )}
      </div>
      {error && <p className="px-4 py-2 text-sm text-red-300 bg-red-900/40">{error}</p>}
      {running && (
        <div className="flex flex-wrap items-center justify-center gap-3 p-3 bg-[#18181b]">
          {!live && <button onClick={goLive} className="px-4 py-3 rounded-full bg-red-600 font-semibold">Switch to this camera</button>}
          <button onClick={flip} className="px-4 py-3 rounded-full bg-white/10 font-medium">{facing === 'environment' ? 'Use front camera' : 'Use back camera'}</button>
          <button onClick={toggleMic} className={`px-4 py-3 rounded-full font-medium ${mic ? 'bg-church-blue' : 'bg-white/10'}`}>{mic ? 'Mic on' : 'Mic off'}</button>
          <button onClick={stop} className="px-4 py-3 rounded-full bg-white text-black font-semibold">Stop</button>
        </div>
      )}
    </div>
  );
};

export default PhoneCameraPage;
