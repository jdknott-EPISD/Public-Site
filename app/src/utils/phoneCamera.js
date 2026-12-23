// Phone camera for Live Studio: someone opens a link on their phone (/phone-cam/:token) and
// the phone's camera goes straight to the streaming computer over WebRTC, as a second picture.
//
// Firestore only carries the handshake, in livePhoneLinks/{token}:
//   uid        the member who made the link (any member can change or delete it)
//   active     deviceId currently on air
//   devices    { [deviceId]: { name, at } }
//   offers     { [deviceId]: { id, sdp, at, phone? } }
//   answers    { [deviceId]: { id, sdp } }
//   kick       time the studio disconnected the phones
// Every running phone stays pre-connected so switching `active` swaps the live MediaStream
// immediately without re-running ICE or WebRTC negotiation.
import { useCallback, useEffect, useRef, useState } from 'react';
import { deleteDoc, deleteField, doc, onSnapshot, setDoc } from 'firebase/firestore';
import { db } from '../firebase/config';

export const ICE_SERVERS = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];
const OFFER_FRESH_MS = 2 * 60 * 1000;

export const phoneLinkDoc = (token) => doc(db, 'livePhoneLinks', token);
export const phoneLinkUrl = (token) => `${window.location.origin}/phone-cam/${token}`;

// Removes phones that left without saying so (closed page, dead battery): silent for 2 minutes. The
// rules allow 10 of each, so leftovers would lock new phones out. Returns { devices, offers, answers }
// for a merge write; empty ones are left out, since merging an empty map would clear the field.
const GONE_MS = 2 * 60 * 1000;
export const staleCameras = (link, ownId, now = Date.now()) => {
  const { devices = {}, offers = {}, answers = {} } = link || {};
  const gone = (id) => id !== ownId && now - (devices[id]?.at || offers[id]?.at || 0) > GONE_MS;
  return Object.fromEntries(Object.entries({ devices, offers, answers })
    .map(([field, map]) => [field, Object.fromEntries(Object.keys(map).filter(gone).map((id) => [id, deleteField()]))])
    .filter(([, map]) => Object.keys(map).length));
};

export const randomToken = (length = 40) => {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return Array.from(bytes, (b) => chars[b % chars.length]).join('');
};

// Resolves quickly once ICE candidates are available (srflx immediately, or 250ms after host)
export const waitForIce = (pc, maxMs = 900) => new Promise((resolve) => {
  if (pc.iceGatheringState === 'complete') { resolve(); return; }
  let settled = false;
  let hostTimer = null;
  const done = () => {
    if (settled) return;
    settled = true;
    pc.removeEventListener('icegatheringstatechange', onState);
    pc.removeEventListener('icecandidate', onCandidate);
    clearTimeout(maxTimer);
    clearTimeout(hostTimer);
    resolve();
  };
  const onState = () => { if (pc.iceGatheringState === 'complete') done(); };
  const onCandidate = (e) => {
    const cand = e.candidate?.candidate || '';
    if (!cand) { done(); return; }
    if (cand.includes(' typ srflx ')) { done(); return; }
    if (cand.includes(' typ host ') && !hostTimer) {
      hostTimer = setTimeout(done, 250);
    }
  };
  const maxTimer = setTimeout(done, maxMs);
  pc.addEventListener('icegatheringstatechange', onState);
  pc.addEventListener('icecandidate', onCandidate);
});

const linkKey = (uid) => `kaStudioPhoneLink:${uid}`;
const readToken = (uid) => { try { return localStorage.getItem(linkKey(uid)) || ''; } catch { return ''; } };
const saveToken = (uid, token) => { try { if (token) localStorage.setItem(linkKey(uid), token); else localStorage.removeItem(linkKey(uid)); } catch { /* this visit only */ } };

// Returns the link, the active phone's MediaStream once connected, and what the phone says it's sending.
export const usePhoneCamera = (uid, enabled, shared) => {
  const token = shared.token || '';
  const setToken = shared.setToken;
  const [status, setStatus] = useState('off');
  const [stream, setStream] = useState(null);
  const [phoneInfo, setPhoneInfo] = useState(null);
  const [error, setError] = useState('');

  // Map<deviceId, { pc, stream, status, phoneInfo, answeredId }>
  const peersRef = useRef(new Map());
  const activeIdRef = useRef('');

  useEffect(() => {
    if (!enabled || !uid || !shared.loaded || token) return;
    const old = readToken(uid);
    if (old) { setToken(old); saveToken(uid, ''); }
  }, [enabled, uid, shared.loaded, token, setToken]);

  const syncActiveState = useCallback(() => {
    const peers = peersRef.current;
    let targetId = activeIdRef.current;
    if (!targetId || !peers.has(targetId)) {
      // Fallback to first connected peer if active isn't set
      for (const [id, entry] of peers.entries()) {
        if (entry.status === 'connected') { targetId = id; break; }
      }
      if (!targetId) targetId = peers.keys().next().value || '';
    }
    const entry = targetId ? peers.get(targetId) : null;
    if (!entry) {
      setStream(null);
      setStatus((s) => (s === 'off' ? 'off' : 'waiting'));
      setPhoneInfo(null);
      return;
    }
    setStatus(entry.status);
    setStream(entry.status === 'connected' ? entry.stream : null);
    setPhoneInfo(entry.phoneInfo || null);
  }, []);

  const closePeer = useCallback((deviceId) => {
    const entry = peersRef.current.get(deviceId);
    if (!entry) return;
    entry.pc?.close();
    peersRef.current.delete(deviceId);
  }, []);

  const closeAllPeers = useCallback(() => {
    for (const entry of peersRef.current.values()) {
      entry.pc?.close();
    }
    peersRef.current.clear();
    setStream(null);
    setPhoneInfo(null);
  }, []);

  // Answer each new offer per deviceId so all phones stay pre-connected
  useEffect(() => {
    if (!enabled || !uid || !token) { closeAllPeers(); setStatus('off'); return undefined; }
    setStatus((s) => (s === 'off' ? 'waiting' : s));
    let stopped = false;

    const answerDevice = async (deviceId, offer, isLegacy) => {
      closePeer(deviceId);
      const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
      const entry = {
        pc,
        stream: null,
        status: 'connecting',
        phoneInfo: offer.phone || null,
        answeredId: offer.id
      };
      peersRef.current.set(deviceId, entry);
      syncActiveState();

      pc.ontrack = (e) => {
        if (peersRef.current.get(deviceId)?.pc !== pc) return;
        entry.stream = e.streams[0] || new MediaStream([e.track]);
        syncActiveState();
      };
      pc.onconnectionstatechange = () => {
        if (peersRef.current.get(deviceId)?.pc !== pc) return;
        const s = pc.connectionState;
        if (s === 'connected') entry.status = 'connected';
        else if (s === 'failed' || s === 'closed') { entry.stream = null; entry.status = 'waiting'; }
        else if (s === 'disconnected') entry.status = 'connecting';
        syncActiveState();
      };

      try {
        await pc.setRemoteDescription({ type: 'offer', sdp: offer.sdp });
        await pc.setLocalDescription(await pc.createAnswer());
        await waitForIce(pc);
        if (stopped || peersRef.current.get(deviceId)?.pc !== pc) return;
        const payload = isLegacy
          ? { answer: { id: offer.id, sdp: pc.localDescription.sdp } }
          : { answers: { [deviceId]: { id: offer.id, sdp: pc.localDescription.sdp } } };
        await setDoc(phoneLinkDoc(token), payload, { merge: true });
      } catch (e) {
        console.error('Phone camera answer failed:', e);
        if (peersRef.current.get(deviceId)?.pc === pc) {
          closePeer(deviceId);
          syncActiveState();
        }
      }
    };

    const unsub = onSnapshot(phoneLinkDoc(token), (snap) => {
      if (!snap.exists()) return;
      const data = snap.data();
      activeIdRef.current = data.active || '';

      const offers = data.offers || {};
      const now = Date.now();

      // Update phoneInfo and answer any new per-device offers
      for (const [deviceId, offer] of Object.entries(offers)) {
        if (!offer?.id || !offer.sdp || now - (offer.at || 0) >= OFFER_FRESH_MS) continue;
        const existing = peersRef.current.get(deviceId);
        if (existing && offer.phone) existing.phoneInfo = offer.phone;
        if (!existing || existing.answeredId !== offer.id) {
          answerDevice(deviceId, offer, false);
        }
      }

      // Remove peers whose devices left
      const devices = data.devices || {};
      for (const deviceId of Array.from(peersRef.current.keys())) {
        if (deviceId !== '__legacy__' && !devices[deviceId] && !offers[deviceId]) {
          closePeer(deviceId);
        }
      }

      // Legacy single-offer fallback
      if (!Object.keys(offers).length && data.offer?.id && data.offer.sdp && now - (data.offer.at || 0) < OFFER_FRESH_MS) {
        const existing = peersRef.current.get('__legacy__');
        if (existing && data.phone) existing.phoneInfo = data.phone;
        if (!existing || existing.answeredId !== data.offer.id) {
          answerDevice('__legacy__', { ...data.offer, phone: data.phone }, true);
        }
      } else if (data.phone && activeIdRef.current && peersRef.current.has(activeIdRef.current)) {
        peersRef.current.get(activeIdRef.current).phoneInfo = data.phone;
      }

      syncActiveState();
    }, (e) => {
      console.error('Phone camera link error:', e);
      setError('The phone camera link could not be read. Make a new link.');
    });

    return () => { stopped = true; unsub(); closeAllPeers(); };
  }, [enabled, uid, token, closePeer, closeAllPeers, syncActiveState]);

  const ensureLink = useCallback(async () => {
    if (!uid || !shared.loaded) return '';
    if (token) return token;
    const t = randomToken();
    setError('');
    await setDoc(phoneLinkDoc(t), { uid, createdAt: Date.now() });
    setToken(t);
    return t;
  }, [uid, token, shared.loaded, setToken]);

  const newLink = useCallback(async () => {
    const old = token;
    closeAllPeers();
    const t = randomToken();
    setError('');
    await setDoc(phoneLinkDoc(t), { uid, createdAt: Date.now() });
    setToken(t);
    if (old) deleteDoc(phoneLinkDoc(old)).catch(() => {});
    return t;
  }, [uid, token, closeAllPeers, setToken]);

  const disconnect = useCallback(() => {
    closeAllPeers();
    setStatus('waiting');
    if (token) setDoc(phoneLinkDoc(token), { kick: Date.now(), offers: deleteField(), answers: deleteField() }, { merge: true }).catch(() => {});
  }, [token, closeAllPeers]);

  return { token, link: token ? phoneLinkUrl(token) : '', status, stream, phoneInfo, error, ensureLink, newLink, disconnect };
};
