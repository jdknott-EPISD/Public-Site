// Every phone camera on the studio's link, and which one is on air. A phone that started its
// camera stays on standby (picture on, not sent) until it's chosen; the chosen one sends.
//   livePhoneLinks/{token}.devices  { [deviceId]: { name, at } }  each phone's heartbeat (every 10 s)
//   livePhoneLinks/{token}.active   the deviceId on air
// Switching sets active; the phones see it and the new one connects (utils/phoneCamera.js).
import { useEffect, useState } from 'react';
import { onSnapshot, setDoc } from 'firebase/firestore';
import { phoneLinkDoc } from '../../utils/phoneCamera';

const FRESH_MS = 30000;

export const usePhoneCameras = (token) => {
  const [link, setLink] = useState(null);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!token) { setLink(null); return undefined; }
    return onSnapshot(phoneLinkDoc(token), (snap) => setLink(snap.data() || null), () => setLink(null));
  }, [token]);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(id);
  }, []);
  const cameras = Object.entries(link?.devices || {})
    .filter(([, d]) => d && now - (d.at || 0) < FRESH_MS)
    .map(([id, d]) => ({ id, name: String(d.name || 'Phone').slice(0, 30) }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  // Two with the same name get a number
  const named = cameras.map((c) => {
    const same = cameras.filter((o) => o.name === c.name);
    return same.length > 1 ? { ...c, name: `${c.name} ${same.indexOf(c) + 1}` } : c;
  });
  const switchTo = (id) => setDoc(phoneLinkDoc(token), { active: id }, { merge: true });
  return { cameras: named, active: link?.active || '', switchTo };
};

// phoneOnAir: whether the phone is in the live picture (a shared screen or the main camera can fill
// it). A camera sharing the picture with another keeps its Switch button, to fill the picture.
// A list of the cameras with On air / Switch. dark: Live Studio's style; otherwise the remote's.
export const PhoneCameraSwitcher = ({
  token,
  dark = false,
  light = false, // the Studio Remote's cream page
  compact = false,
  disabled = false,
  mainCamera = null,
  phoneOnAir = true,
  onPhoneSelect,
  onSwitched
}) => {
  const { cameras, active, switchTo } = usePhoneCameras(token);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  if (!cameras.length || (compact && !mainCamera && cameras.length < 2)) return null;
  const pickPhone = async (id) => {
    setBusy(id);
    setError('');
    try {
      await switchTo(id);
      await onPhoneSelect?.(id);
      onSwitched?.();
    } catch { setError('Could not switch. Check your connection and try again.'); }
    setBusy('');
  };
  const pickMain = async () => {
    if (!mainCamera?.onSelect) return;
    setBusy('__main__');
    setError('');
    try {
      await mainCamera.onSelect();
      onSwitched?.();
    } catch { setError('Could not switch. Check your connection and try again.'); }
    setBusy('');
  };
  const chip = light ? 'border border-remote-line bg-remote-raised text-remote-ink disabled:opacity-50' : 'bg-white/10 text-white hover:bg-white/15 disabled:opacity-50';
  const row = dark ? 'bg-white/5' : 'bg-remote-raised';
  const mainLabel = mainCamera?.label || 'Main camera';
  const mainOnAir = !!mainCamera?.active;
  const both = mainOnAir && phoneOnAir;
  return (
    <div className={compact ? 'flex flex-wrap gap-2 py-1' : 'space-y-2'} role="group" aria-label="Cameras">
      {!compact && <p className={`text-sm ${dark ? 'text-white/70' : 'text-remote-dim'}`}>Cameras ({cameras.length + (mainCamera ? 1 : 0)})</p>}
      {mainCamera && (compact ? (
        <button key="__main__" disabled={disabled || (mainOnAir && !both) || !!busy} onClick={pickMain} aria-pressed={mainOnAir}
          className={`rounded-full px-3 py-1.5 text-sm font-semibold ${mainOnAir ? 'bg-remote-gold text-remote-ink' : chip}`}>
          {mainOnAir ? `● ${mainLabel}` : busy === '__main__' ? 'Switching…' : `Switch to ${mainLabel}`}
        </button>
      ) : (
        <div key="__main__" className={`flex items-center justify-between gap-3 rounded-xl px-3 py-2 ${row}`}>
          <span className="min-w-0 truncate font-medium">{mainLabel}</span>
          <span className="flex shrink-0 items-center gap-2">
            {mainOnAir && <span className="rounded px-2 py-0.5 text-xs font-bold bg-remote-gold text-remote-ink">ON AIR</span>}
            {(!mainOnAir || both) && <button disabled={disabled || !!busy} onClick={pickMain}
              className={`rounded-lg px-3 py-1.5 text-sm font-semibold disabled:opacity-50 ${dark ? 'bg-white/10 hover:bg-white/20' : 'bg-remote-gold text-remote-ink'}`}>
              {busy === '__main__' ? 'Switching…' : 'Switch'}
            </button>}
          </span>
        </div>
      ))}
      {cameras.map((c) => {
        const onAir = phoneOnAir && c.id === active;
        return compact ? (
          <button key={c.id} disabled={disabled || (onAir && !both) || !!busy} onClick={() => pickPhone(c.id)} aria-pressed={onAir}
            className={`rounded-full px-3 py-1.5 text-sm font-semibold ${onAir ? 'bg-remote-gold text-remote-ink' : chip}`}>
            {onAir ? `● ${c.name}` : busy === c.id ? 'Switching…' : `Switch to ${c.name}`}
          </button>
        ) : (
          <div key={c.id} className={`flex items-center justify-between gap-3 rounded-xl px-3 py-2 ${row}`}>
            <span className="min-w-0 truncate font-medium">{c.name}</span>
            <span className="flex shrink-0 items-center gap-2">
              {onAir && <span className="rounded px-2 py-0.5 text-xs font-bold bg-remote-gold text-remote-ink">ON AIR</span>}
              {(!onAir || both) && <button disabled={disabled || !!busy} onClick={() => pickPhone(c.id)}
                className={`rounded-lg px-3 py-1.5 text-sm font-semibold disabled:opacity-50 ${dark ? 'bg-white/10 hover:bg-white/20' : 'bg-remote-gold text-remote-ink'}`}>
                {busy === c.id ? 'Switching…' : 'Switch'}
              </button>}
            </span>
          </div>
        );
      })}
      {error && <p role="alert" className="text-sm text-remote-warn">{error}</p>}
    </div>
  );
};
