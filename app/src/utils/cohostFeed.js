// Live preview for co-hosts: the streaming computer sends its program picture (and sound) straight
// to each co-host's studio over WebRTC, so a co-host sees what viewers see with almost no delay.
// The preview pictures posted every few seconds (liveStudio/monitor) stay as the fallback.
//
// Firestore only carries the handshake, in liveCohostFeeds/{feedId} (one per open co-host studio):
//   uid      the co-host member
//   offer    { id, sdp, at }  written by the co-host; a new id each time it (re)connects
//   answer   { id, sdp }      written by the streaming computer for that offer id
// Both sides wait for all their network candidates before writing (no trickle ICE), as for the
// phone camera. Only free STUN servers are used: on a network that blocks direct connections the
// co-host keeps the every-few-seconds pictures.
import { useEffect, useRef, useState } from 'react';
import { collection, deleteDoc, doc, onSnapshot, setDoc } from 'firebase/firestore';
import { db } from '../firebase/config';
import { ICE_SERVERS, randomToken, waitForIce } from './phoneCamera';

const feeds = () => collection(db, 'liveCohostFeeds');
const feedDoc = (id) => doc(db, 'liveCohostFeeds', id);
const OFFER_FRESH_MS = 60 * 1000;       // the streaming computer answers offers newer than this
const RETRY_MS = 20 * 1000;             // a co-host asks again this often until it's connected
const STALE_MS = 6 * 60 * 60 * 1000;    // left-over requests (a closed browser) are tidied away
const MAX_VIEWERS = 4;
// Kept small, so the co-host feeds don't take upload speed from the stream itself
const VIDEO_LIMITS = { maxBitrate: 900_000, maxFramerate: 24, scaleResolutionDownBy: 1.5 };

// Streaming computer: answer each co-host's request with the program picture and sound.
// tracks: { video, audio } (the mixer's output tracks). Returns how many co-hosts are watching.
export const useCohostFeedSender = (enabled, tracks) => {
  const [watching, setWatching] = useState(0);
  const peersRef = useRef(new Map()); // feedId -> { pc, offerId }
  const tracksRef = useRef(tracks);
  tracksRef.current = tracks;

  useEffect(() => {
    if (!enabled) return undefined;
    const peers = peersRef.current;
    let stopped = false;
    const count = () => setWatching([...peers.values()].filter((p) => p.pc.connectionState === 'connected').length);
    const close = (id) => {
      peers.get(id)?.pc.close();
      peers.delete(id);
      count();
    };

    const answer = async (id, offer) => {
      close(id);
      const { video, audio } = tracksRef.current || {};
      if (!video) return;
      const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
      peers.set(id, { pc, offerId: offer.id });
      pc.onconnectionstatechange = () => {
        if (peers.get(id)?.pc !== pc) return;
        if (pc.connectionState === 'failed' || pc.connectionState === 'closed') close(id);
        else count();
      };
      try {
        await pc.setRemoteDescription({ type: 'offer', sdp: offer.sdp });
        const stream = new MediaStream([video, ...(audio ? [audio] : [])]);
        // The co-host offered to receive; send the tracks on those transceivers
        pc.getTransceivers().forEach((t) => {
          const track = t.receiver.track.kind === 'video' ? video : audio;
          if (!track) return;
          t.direction = 'sendonly';
          t.sender.replaceTrack(track);
          t.sender.setStreams?.(stream);
        });
        await pc.setLocalDescription(await pc.createAnswer());
        const videoSender = pc.getSenders().find((s) => s.track?.kind === 'video');
        if (videoSender) {
          const params = videoSender.getParameters();
          params.encodings = (params.encodings?.length ? params.encodings : [{}]).map((e) => ({ ...e, ...VIDEO_LIMITS }));
          videoSender.setParameters(params).catch(() => {});
        }
        await waitForIce(pc);
        if (stopped || peers.get(id)?.pc !== pc) return;
        await setDoc(feedDoc(id), { answer: { id: offer.id, sdp: pc.localDescription.sdp } }, { merge: true });
      } catch (e) {
        console.error('Co-host preview answer failed:', e);
        if (peers.get(id)?.pc === pc) close(id);
      }
    };

    const unsub = onSnapshot(feeds(), (snap) => {
      const present = new Set();
      snap.docs.forEach((d) => {
        present.add(d.id);
        const { offer } = d.data();
        const age = Date.now() - (offer?.at || 0);
        if (age > STALE_MS) { deleteDoc(d.ref).catch(() => {}); return; }
        if (!offer?.id || !offer.sdp || age > OFFER_FRESH_MS) return;
        if (peers.get(d.id)?.offerId === offer.id) return;
        if (!peers.has(d.id) && peers.size >= MAX_VIEWERS) return;
        answer(d.id, offer);
      });
      // A co-host that closed its studio
      [...peers.keys()].forEach((id) => { if (!present.has(id)) close(id); });
    }, (e) => console.error('Co-host preview requests could not be read:', e));

    return () => {
      stopped = true;
      unsub();
      [...peers.keys()].forEach(close);
    };
  }, [enabled]);

  // New output tracks (the mixer was made again): send those instead
  useEffect(() => {
    peersRef.current.forEach(({ pc }) => pc.getSenders().forEach((s) => {
      const track = s.track?.kind === 'audio' ? tracks?.audio : s.track?.kind === 'video' ? tracks?.video : null;
      if (track && s.track !== track) s.replaceTrack(track).catch(() => {});
    }));
  }, [tracks]);

  return watching;
};

// Co-host: ask the streaming computer for the live picture. Returns the MediaStream once it's
// connected (null until then, or if it can't connect: the preview pictures are used instead).
export const useCohostFeed = (enabled, uid) => {
  const [stream, setStream] = useState(null);

  useEffect(() => {
    if (!enabled || !uid) { setStream(null); return undefined; }
    const id = `${uid.slice(0, 12)}-${randomToken(16)}`;
    let pc = null;
    let stopped = false;
    let answered = '';
    let offerId = '';
    let retry = null;

    const connect = async () => {
      clearTimeout(retry);
      if (stopped) return;
      pc?.close();
      const mine = new RTCPeerConnection({ iceServers: ICE_SERVERS });
      pc = mine;
      mine.addTransceiver('video', { direction: 'recvonly' });
      mine.addTransceiver('audio', { direction: 'recvonly' });
      mine.ontrack = (e) => {
        if (pc !== mine) return;
        setStream(e.streams[0] || new MediaStream(mine.getReceivers().map((r) => r.track)));
      };
      mine.onconnectionstatechange = () => {
        if (pc !== mine) return;
        if (mine.connectionState === 'failed' || mine.connectionState === 'closed') {
          setStream(null);
          retry = setTimeout(connect, 3000);
        }
      };
      try {
        await mine.setLocalDescription(await mine.createOffer());
        await waitForIce(mine);
        if (stopped || pc !== mine) return;
        offerId = randomToken(12);
        await setDoc(feedDoc(id), { uid, offer: { id: offerId, sdp: mine.localDescription.sdp, at: Date.now() } });
      } catch (e) {
        console.error('Co-host preview request failed:', e);
      }
      // No answer, or no connection yet (the streaming computer isn't open): ask again later
      retry = setTimeout(() => { if (mine.connectionState !== 'connected') connect(); }, RETRY_MS);
    };

    const unsub = onSnapshot(feedDoc(id), (snap) => {
      const a = snap.data()?.answer;
      if (!a?.sdp || a.id !== offerId || a.id === answered || !pc || pc.signalingState !== 'have-local-offer') return;
      answered = a.id;
      pc.setRemoteDescription({ type: 'answer', sdp: a.sdp }).catch((e) => console.error('Co-host preview answer could not be used:', e));
    }, () => {});

    connect();
    const leave = () => { deleteDoc(feedDoc(id)).catch(() => {}); };
    window.addEventListener('pagehide', leave);
    return () => {
      stopped = true;
      clearTimeout(retry);
      unsub();
      pc?.close();
      setStream(null);
      window.removeEventListener('pagehide', leave);
      leave();
    };
  }, [enabled, uid]);

  return stream;
};
