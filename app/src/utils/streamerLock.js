// Only one Live Studio is the streaming computer at a time. Two would both answer the phone cameras, and
// both report to co-hosts.
//   liveStudio/streamer { id, browser, busy, at, updatedBy }
//     id       the studio window holding the role ('' = given up)
//     browser  its browser: a new window on the same computer takes over from an idle old one
//     busy     live or recording: nobody can take over
//     at       server time, renewed every few seconds; an old one means that studio is gone
// If the check itself fails (offline, say) the computer streams as usual: a safeguard must never
// stop a service from going out.
import { useCallback, useEffect, useRef, useState } from 'react';
import { doc, onSnapshot, runTransaction, serverTimestamp } from 'firebase/firestore';
import { db } from '../firebase/config';

export const LOCK_FRESH_MS = 30000;
const RENEW_MS = 8000;
const CHECK_TIMEOUT_MS = 4000;
// A studio opened just after a crash waits for its old claim to run out, then takes the role by
// itself. Later on it asks first, so a co-host's camera doesn't come on by surprise.
const SETTLE_MS = 60000;

const lockRef = () => doc(db, 'liveStudio', 'streamer');
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
const stored = (store, key, reuse = true) => {
  try {
    const old = reuse && store().getItem(key);
    if (old) return old;
    const id = newId();
    store().setItem(key, id);
    return id;
  } catch { return newId(); }
};
const reloaded = () => { try { return performance.getEntriesByType('navigation')[0]?.type === 'reload'; } catch { return false; } };
const BROWSER_ID = stored(() => localStorage, 'studioBrowser');
// The same window after a reload (a duplicated tab copies sessionStorage, so it gets its own id)
const WINDOW_ID = stored(() => sessionStorage, 'studioWindow', reloaded());

const millis = (at) => at?.toMillis?.() ?? 0;

// Who has the role: 'mine', 'other' (another studio, renewed recently) or 'free'
export const lockHolder = (lock, me, now = Date.now()) =>
  (!lock?.id ? 'free' : lock.id === me.id ? 'mine' : now - millis(lock.at) < LOCK_FRESH_MS ? 'other' : 'free');

// how: 'open' (first check when a studio opens), 'force' (Take over), 'wait' (only if nobody has it), 'renew' (already has it)
export const mayClaim = (lock, me, how, busy, now = Date.now()) => {
  if (lockHolder(lock, me, now) !== 'other') return true;
  if (how === 'renew') return busy; // never interrupted while live
  if (lock.busy) return false;
  return how === 'force' || (how === 'open' && lock.browser === me.browser);
};

// Resolves to { mine, busy } (busy: the other studio's)
export const claimLock = (me, how, busy, uid, ref = lockRef(), database = db) => runTransaction(database, async (tx) => {
  const lock = (await tx.get(ref)).data();
  if (!mayClaim(lock, me, how, busy)) return { mine: false, busy: !!lock.busy };
  tx.set(ref, { id: me.id, browser: me.browser, busy: !!busy, at: serverTimestamp(), updatedBy: uid || '' });
  return { mine: true, busy: false };
});

export const releaseLock = (me, uid, ref = lockRef(), database = db) => runTransaction(database, async (tx) => {
  if ((await tx.get(ref)).data()?.id !== me.id) return;
  tx.set(ref, { id: '', browser: '', busy: false, at: serverTimestamp(), updatedBy: uid || '' });
});

// wants: this computer is set to Streaming computer. force: take the role from an idle studio at once.
// busyRef.current: live, recording or about to start.
// state: 'off' | 'checking' | 'mine' | 'other' | 'free' (nobody has it, and this studio didn't take it)
export const useStreamerLock = ({ uid, wants, force, busyRef }) => {
  const [state, setState] = useState(wants ? 'checking' : 'off');
  const [otherBusy, setOtherBusy] = useState(false);
  const stateRef = useRef(state);
  const forceRef = useRef(force); // the first claim only
  const put = useCallback((s) => { stateRef.current = s; setState(s); }, []);

  useEffect(() => {
    if (!wants) { put('off'); return undefined; }
    if (!uid) return undefined;
    const me = { id: WINDOW_ID, browser: BROWSER_ID };
    const openedAt = Date.now();
    let stopped = false;
    let running = false;
    let lock = null;
    put('checking');
    // No answer: carry on as the streaming computer (a late answer still counts)
    const timeout = setTimeout(() => { if (stateRef.current === 'checking') put('mine'); }, CHECK_TIMEOUT_MS);
    const claim = async (how) => {
      if (running) return;
      running = true;
      try {
        const result = await claimLock(me, how, busyRef.current, uid);
        if (stopped) { if (result.mine) releaseLock(me, uid).catch(() => {}); return; }
        setOtherBusy(result.busy);
        put(result.mine || busyRef.current ? 'mine' : 'other');
      } catch (error) {
        console.error('Streaming computer check failed:', error);
        if (!stopped && stateRef.current === 'checking') put('mine');
      } finally { running = false; }
    };
    const tick = () => {
      if (stateRef.current === 'mine') { claim('renew'); return; }
      if (stateRef.current === 'checking' || lockHolder(lock, me) === 'other') return;
      if (Date.now() - openedAt < SETTLE_MS) claim('wait');
      else put('free');
    };
    claim(forceRef.current ? 'force' : 'open');
    forceRef.current = false;
    const id = setInterval(tick, RENEW_MS);
    // Someone else took over (or gave the role up): react at once
    const unsub = onSnapshot(lockRef(), (snap) => {
      lock = snap.data({ serverTimestamps: 'estimate' }) || null;
      if (lockHolder(lock, me) !== 'other') return;
      setOtherBusy(!!lock.busy);
      if (stateRef.current === 'free' || (stateRef.current === 'mine' && !busyRef.current && !running)) put('other');
    }, () => {});
    return () => {
      stopped = true;
      clearTimeout(timeout);
      clearInterval(id);
      unsub();
      if (stateRef.current === 'mine') releaseLock(me, uid).catch(() => {});
    };
  }, [wants, uid, busyRef, put]);

  // Take the role from an idle studio. False if that one is live, recording or about to start.
  const takeOver = useCallback(async () => {
    const result = await claimLock({ id: WINDOW_ID, browser: BROWSER_ID }, 'force', false, uid);
    setOtherBusy(result.busy);
    if (result.mine) put('mine');
    return result.mine;
  }, [uid, put]);

  return { state, otherBusy, takeOver };
};
