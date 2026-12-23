import { useEffect, useState } from 'react';
import { collection, doc, limitToLast, onSnapshot, orderBy, query, runTransaction } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import QRCode from 'qrcode';
import { db, functions, SITE_URL } from '../../firebase/config';
import { phoneLinkDoc, randomToken } from '../../utils/phoneCamera';
import { ChatPanel } from '../live/StudioPanels';
import { PhoneCameraSwitcher } from '../live/PhoneCameraSwitcher';

const action = 'rounded-xl bg-remote-gold text-remote-ink font-semibold px-4 py-3 disabled:opacity-50';

// The private camera link: the current one if it still exists, otherwise a new one
export const preparePhoneLink = (uid) => {
  const fresh = randomToken();
  return runTransaction(db, async tx => {
    const ref = doc(db, 'liveStudio', 'control');
    const existing = (await tx.get(ref)).data()?.phoneToken;
    if (existing && (await tx.get(phoneLinkDoc(existing))).exists()) return existing;
    tx.set(phoneLinkDoc(fresh), { uid, createdAt: Date.now() });
    tx.set(ref, { phoneToken: fresh, updatedBy: uid, updatedAt: new Date().toISOString() }, { merge: true });
    return fresh;
  });
};

function Camera({ uid, token, ready, occupied, cameraSwitch }) {
  const [link, setLink] = useState(null);
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  async function prepare() {
    setWorking(true);
    setError('');
    try {
      const value = await preparePhoneLink(uid);
      const url = `${SITE_URL}/phone-cam/${value}`;
      setLink({ value, qr: await QRCode.toDataURL(url, { width: 360 }) });
    } catch {
      setError('Could not prepare the camera. Check your connection and retry.');
    } finally { setWorking(false); }
  }
  return <div className="space-y-3 py-3 text-sm">
    <h2 className="text-lg font-semibold">Phone or tablet camera</h2>
    <PhoneCameraSwitcher light token={token} disabled={!ready} {...cameraSwitch} />
    {occupied && <p className="rounded-xl bg-remote-raised p-3">A phone camera is on air. Starting the camera on another phone puts it on air, and the first one waits on standby: switch between them here.</p>}
    {<>
      <p>Starting the camera can put it on air immediately. The microphone starts off. Keep the camera page open while sending video.</p>
      {link && link.value === token ? <>
        {location.protocol === 'https:' && ready &&
          <a className={action + ' inline-block'} href={'/phone-cam/' + token}>Use this camera</a>}
        <p>Scan with another phone or tablet, then tap Start camera. Keep this code private.</p>
        <img className="mx-auto w-44 rounded-lg" src={link.qr} alt="Private camera pairing code" />
      </> : <button disabled={!ready || working} className={action} onClick={prepare}>Set up camera</button>}
      {error && <p role="alert">{error}</p>}
    </>}
  </div>;
}

function Chat({ state, control, send, ready, live }) {
  const [messages, setMessages] = useState([]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!live) return;
    return onSnapshot(query(collection(db, 'liveChat'), orderBy('at'), limitToLast(300)),
      snap => {
        setFailed(false);
        setMessages(snap.docs.map(d => ({ id: d.id, ...d.data() })));
      }, () => setFailed(true));
  }, [live]);
  const shown = control.chatShown;
  // The chat list is Live Studio's own, made for a dark background
  return <div className="my-3 rounded-2xl bg-remote-ink p-4 text-white">
    {shown && <button className={action} disabled={!ready} onClick={() => send(() => ({ chatShown: null }))}>Hide comment</button>}
    {failed && <p role="alert">Unable to load chat.</p>}
    {!live ? <p>Chat opens when the studio is live.</p> :
      <ChatPanel messages={messages.filter(m => Date.parse(m.at) >= Date.parse(state.startedAt))}
        live={live} available={{ youtube: !!state.youtubeBroadcastId, facebook: !!state.facebookLiveVideoId }}
        shownId={shown?.id} onShow={({ id, author, text, platform }) => send(() => ({
          chatShown: shown?.id === id ? null : { id, author, text, platform }
        }))}
        onSend={async (text, platforms) => {
          try {
            const { data } = await httpsCallable(functions, 'liveStream')({ action: 'chatSend', text, platforms });
            return data;
          } catch (err) { throw err; }
        }} />}
  </div>;
}

export default function RemoteTools({ tab, uid, control, monitor, connected, now, ready, send, cameraSwitch }) {
  const [state, setState] = useState(null);
  useEffect(() => onSnapshot(doc(db, 'liveStream', 'state'),
    snap => setState(snap.data() || null), () => setState(null)), []);
  const broadcasting = state?.status === 'live' && now - Date.parse(state.heartbeatAt || state.startedAt) < 90000;
  const live = broadcasting && connected && monitor.live;
  if (tab === 'Phone cam') return <Camera uid={uid} token={control.phoneToken} ready={ready} occupied={connected && monitor.phone} cameraSwitch={cameraSwitch} />;
  if (tab === 'Chat') return <Chat state={state} live={live} control={control} send={send} ready={ready} />;
  const seconds = Math.max(0, Math.floor((now - Date.parse(state?.startedAt)) / 1000));
  const duration = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(n => String(n).padStart(2, '0')).join(':');
  const helper = connected && monitor.helper;
  return <div className="space-y-3 py-3">
    <h2 className="text-lg font-semibold">Stream health</h2>
    <p>{!connected ? 'Studio preview unavailable' : live ? 'Live · ' + duration :
      monitor.live || broadcasting ? 'Waiting for broadcast confirmation' : 'Preview only'}</p>
    <p>Stream Helper · {helper?.ok ? 'Connected' : 'Unavailable'}</p>
    {live && state.destinations?.map((channel, i) => {
      const status = helper?.outputs?.[i]?.status || 'unknown';
      return <div key={channel.id} className="flex justify-between rounded-xl bg-remote-raised p-3">
        <span>{channel.name}</span>
        <strong className={status === 'active' ? 'text-emerald-700' : 'text-remote-warn'}>{status}</strong>
      </div>;
    })}
  </div>;
}
