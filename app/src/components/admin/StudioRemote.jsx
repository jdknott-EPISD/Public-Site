import RemoteTools, { preparePhoneLink } from './RemoteTools';
import { CountdownHandles, RemoteScenes, numbersFont, sceneLength } from './RemoteScenes';
import { RemoteGraphics } from './RemoteGraphics';
import { useEffect, useRef, useState } from 'react';
import { LowerThirdForm, TickerForm } from '../live/StudioPanels';
import { HEIGHT, LAYOUTS, WIDTH, countdownNumbersBox, formatCountdown, layoutGeometry } from '../../utils/liveMixer';
import { BASIC_LAYOUTS, LayoutIcon, SOURCE_STYLE, SourceLegend, camerasShown, labelFor, layoutSources } from '../live/LayoutIcons';
import { PhoneCameraSwitcher } from '../live/PhoneCameraSwitcher';
import { useCohostFeed } from '../../utils/cohostFeed';
import { Link } from 'react-router-dom';
import { useMemberAuth } from '../../context/MemberAuthContext';
import {
  addGraphic as addStudioGraphic, changeRemoteScenes, deleteRemoteGraphic, deleteRemoteLayout, newId, saveRemoteCaption, saveRemoteLayout, sceneChanges, sendRemoteChange, useStudioControl, useStudioLibrary, useStudioMonitor
} from '../../utils/liveStudioLibrary';

const groups = [
  ['lowerThird', 'Lower thirds', 'lowerThirds', ({ id, title, subtitle, style, frame }) =>
    ({ id, title, subtitle: subtitle || '', style: style || 'classic', frame: !!frame })],
  ['ticker', 'Tickers', 'tickers', ({ id, text }) => ({ id, text })],
  ['qr', 'QR codes', 'qrCodes', ({ id, label, url }) => ({ id, label: label || '', url })]
];

// The most-used sections get a tab each; the rest sit under More.
const MAIN_TABS = ['Scenes', 'Graphics', 'Overlays', 'Layouts'];
// Phone cam pairs a phone as a camera.
const MORE_TABS = ['Audio', 'Clips', 'Phone cam', 'Chat', 'Health'];

// Line icons for the tab bar, the scenes and the status row
const PATHS = {
  Scenes: 'M4 5h16v11H4zM9 20h6',
  Graphics: 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15 9h.01',
  Overlays: 'M4 5h16v14H4zM7 15h7',
  Layouts: 'M4 5h16v14H4zM13 12h7M13 12v7',
  More: 'M5 12h.01M12 12h.01M19 12h.01',
  live: 'M4 7h11v10H4zM15 11l5-3v8l-5-3',
  countdown: 'M12 7v5l3 2M12 3a9 9 0 100 18 9 9 0 000-18z',
  media: 'M4 5h16v14H4zM10 9l5 3-5 3z',
  card: 'M4 5h16v14H4zM8 10h8M8 14h5',
  mic: 'M12 3a3 3 0 00-3 3v5a3 3 0 006 0V6a3 3 0 00-3-3zM5 11a7 7 0 0014 0M12 18v3',
  micOff: 'M12 3a3 3 0 00-3 3v5a3 3 0 006 0V6a3 3 0 00-3-3zM5 11a7 7 0 0014 0M12 18v3M4 4l16 16',
  sound: 'M4 10v4h3l5 4V6L7 10zM16 9a4 4 0 010 6M18.5 6.5a8 8 0 010 11',
  soundOff: 'M4 10v4h3l5 4V6L7 10zM16 10l4 4M20 10l-4 4'
};
const Glyph = ({ name, className = 'h-5 w-5' }) => <svg className={`shrink-0 ${className}`} fill="none" stroke="currentColor"
  strokeWidth={name === 'More' ? 3 : 1.8} strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24" aria-hidden="true"><path d={PATHS[name]} /></svg>;

// Quick layout: a big picture with one or two small ones in a corner. Saved as a custom layout.
const PICTURE_NAMES = { phone: 'Phone', screen: 'Screen', camera: 'Camera' };
const SIZES = [['S', 'Small', 0.22], ['M', 'Medium', 0.3], ['L', 'Large', 0.4]];
const CORNERS = [['tl', 'Top left'], ['tr', 'Top right'], ['bl', 'Bottom left'], ['br', 'Bottom right']];

export const quickLayoutBoxes = (big, small, corner, size) => {
  const w = SIZES.find(s => s[0] === size)[2];
  const at = c => ({ x: c[1] === 'r' ? 1 - w - 0.025 : 0.025, y: c[0] === 't' ? 0.044 : 1 - w - 0.044 });
  const other = (corner[0] === 't' ? 'b' : 't') + corner[1];
  return [{ source: big, x: 0, y: 0, w: 1, h: 1, shape: 'rect' },
    ...small.map((source, i) => ({ source, ...at(i ? other : corner), w, h: w, shape: 'rect' }))]
    .map(b => ({ ...b, x: Math.round(b.x * 10000) / 10000, y: Math.round(b.y * 10000) / 10000 }));
};

const round4 = v => Math.round(v * 10000) / 10000;
const clampTo = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const isFull = b => b.w >= 0.99 && b.h >= 0.99;

// Which corner a box's resize handle is on: the one facing the middle of the frame, so it can always grow
const handleSide = b => ({ right: b.x + b.w / 2 < 0.5, bottom: b.y + b.h / 2 < 0.5 });

// The picture with its boxes: drag a small box to move it, drag its corner to resize it (same shape)
function LayoutCanvas({ boxes, onChange }) {
  const frame = useRef(null);
  const drag = useRef(null);
  function down(e, i, mode) {
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { i, mode, x: e.clientX, y: e.clientY, box: boxes[i], rect: frame.current.getBoundingClientRect() };
  }
  function move(e) {
    const d = drag.current;
    if (!d) return;
    const dx = (e.clientX - d.x) / d.rect.width;
    const dy = (e.clientY - d.y) / d.rect.height;
    const b = d.box;
    let next;
    if (d.mode === 'move') {
      next = { ...b, x: clampTo(b.x + dx, 0, 1 - b.w), y: clampTo(b.y + dy, 0, 1 - b.h) };
    } else {
      // The opposite corner stays put; the box keeps its shape and stays inside the frame
      const { right, bottom } = handleSide(b);
      const ratio = b.h / b.w;
      const ax = right ? b.x : b.x + b.w;
      const ay = bottom ? b.y : b.y + b.h;
      const grow = ((right ? dx : -dx) + (bottom ? dy : -dy) / ratio) / 2;
      const w = clampTo(b.w + grow, 0.1, Math.min(right ? 1 - ax : ax, (bottom ? 1 - ay : ay) / ratio));
      const h = w * ratio;
      next = { ...b, x: right ? ax : ax - w, y: bottom ? ay : ay - h, w, h };
    }
    onChange(boxes.map((box, i) => (i === d.i ? { ...next, x: round4(next.x), y: round4(next.y), w: round4(next.w), h: round4(next.h) } : box)));
  }
  const up = () => { drag.current = null; };
  return <div ref={frame} className="relative w-full aspect-video overflow-hidden rounded-lg bg-remote-raised touch-none select-none">
    {boxes.map((b, i) => {
      const st = SOURCE_STYLE[b.source];
      const full = isFull(b);
      // Every picture moves and resizes; a full-frame one shrinks first
      return <div key={i} role="group" aria-label={`${st?.name || b.source}: drag to move`}
        className={`absolute flex cursor-move items-center justify-center rounded-sm text-xs font-bold text-remote-ink ${full ? '' : 'ring-2 ring-white/80'}`}
        style={{ left: `${b.x * 100}%`, top: `${b.y * 100}%`, width: `${b.w * 100}%`, height: `${b.h * 100}%`,
          background: st?.color || '#64748b', opacity: full && boxes.length > 1 ? 0.6 : 0.95 }}
        onPointerDown={e => down(e, i, 'move')} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
        {st?.name}
      </div>;
    })}
    {/* The resize dots sit above every picture, so an overlapping picture never hides one */}
    {boxes.map((b, i) => {
      const { right, bottom } = handleSide(b);
      const name = (SOURCE_STYLE[b.source]?.name || b.source).toLowerCase();
      return <span key={'size' + i} aria-label={`Drag to resize the ${name}`}
        onPointerDown={e => down(e, i, 'size')} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
        className={`absolute -ml-3 -mt-3 h-6 w-6 rounded-full border-2 border-remote-bg bg-white ${right === bottom ? 'cursor-nwse-resize' : 'cursor-nesw-resize'}`}
        style={{ left: `calc(${(right ? b.x + b.w : b.x) * 100}% ${right ? '- 14px' : '+ 14px'})`,
          top: `calc(${(bottom ? b.y + b.h : b.y) * 100}% ${bottom ? '- 14px' : '+ 14px'})`,
          borderColor: SOURCE_STYLE[b.source]?.color }} />;
    })}
  </div>;
}

// New layout (start), edit a saved custom one (layout), or make one from a built-in one
// (layout without an id: { name, boxes }). onScreen: the layout being edited is on the stream now.
function QuickLayout({ startWith, layout, onScreen, save, close }) {
  const editing = !!layout?.id;
  const [big, setBig] = useState(startWith);
  const [small, setSmall] = useState(startWith === 'screen' ? ['camera'] : ['screen']);
  const [corner, setCorner] = useState('br');
  const [size, setSize] = useState('M');
  const [boxes, setBoxes] = useState(() => layout ? layout.boxes : quickLayoutBoxes(startWith, startWith === 'screen' ? ['camera'] : ['screen'], 'br', 'M'));
  const [moved, setMoved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  // Picking a choice starts the boxes over from it
  function choose(changes) {
    const next = { big, small, corner, size, ...changes };
    setBig(next.big); setSmall(next.small); setCorner(next.corner); setSize(next.size);
    setBoxes(quickLayoutBoxes(next.big, next.small, next.corner, next.size));
    setMoved(false);
  }
  const [typed, setTyped] = useState(layout?.name || ''); // empty: the suggested name
  const cornerName = CORNERS.find(c => c[0] === corner)[1].toLowerCase();
  const suggested = layout ? layout.name : (small.length
    ? `${PICTURE_NAMES[big]} + ${small.map(s => PICTURE_NAMES[s].toLowerCase()).join(' + ')}${moved ? '' : ` (${cornerName})`}`
    : `${PICTURE_NAMES[big]} only`).slice(0, 40);
  const name = typed.trim() || suggested;
  const choice = on => `rounded-xl border px-3 py-2.5 font-semibold ${on ? 'border-remote-gold bg-remote-gold text-remote-ink' : 'border-remote-line bg-remote-raised'}`;

  async function store(show) {
    if (saving) return;
    setSaving(show ? 'show' : 'keep');
    setError('');
    try {
      await save({ id: editing ? layout.id : 'custom-' + newId(), name, boxes }, editing, show);
      close();
    } catch (err) {
      setError(err.message === 'layout-limit' ? 'There are 20 custom layouts already. Delete one under My layouts first.'
        : err.message === 'layout-gone' ? 'This layout was deleted on another device.'
          : 'Could not save. Check your connection and try again.');
      setSaving(false);
    }
  }

  return <div role="dialog" aria-modal="true" aria-labelledby="quick-layout" className="fixed inset-0 z-50 overflow-y-auto bg-remote-bg bg-linen text-remote-ink">
    <div className="mx-auto max-w-lg space-y-4 p-4">
      <div className="flex items-center justify-between">
        <h2 id="quick-layout" className="text-lg font-semibold">{editing ? 'Edit layout' : layout ? 'Customize layout' : 'New layout'}</h2>
        <button className="p-2 text-remote-link" onClick={close}>Cancel</button>
      </div>
      <LayoutCanvas boxes={boxes} onChange={next => { setBoxes(next); setMoved(true); }} />
      <p className="text-sm text-remote-dim">Drag any picture to move it, or its white dot to resize it.</p>
      {!layout && <>
        <fieldset><legend className="mb-2 text-sm text-remote-dim">Big picture</legend>
          <div className="grid grid-cols-3 gap-2">{Object.keys(PICTURE_NAMES).map(p =>
            <button key={p} aria-pressed={big === p} className={choice(big === p)}
              onClick={() => choose({ big: p, small: small.filter(s => s !== p) })}>{PICTURE_NAMES[p]}</button>)}</div>
        </fieldset>
        <fieldset><legend className="mb-2 text-sm text-remote-dim">Small pictures</legend>
          <div className="grid grid-cols-2 gap-2">{Object.keys(PICTURE_NAMES).filter(p => p !== big).map(p =>
            <button key={p} aria-pressed={small.includes(p)} className={choice(small.includes(p))}
              onClick={() => choose({ small: small.includes(p) ? small.filter(s => s !== p) : [...small, p] })}>{PICTURE_NAMES[p]}</button>)}</div>
        </fieldset>
        {small.length > 0 && <>
          <fieldset><legend className="mb-2 text-sm text-remote-dim">Corner{small.length > 1 ? ' (the second goes above or below it)' : ''}</legend>
            <div className="grid grid-cols-2 gap-2">{CORNERS.map(([id, label]) =>
              <button key={id} aria-pressed={!moved && corner === id} className={choice(!moved && corner === id)} onClick={() => choose({ corner: id })}>{label}</button>)}</div>
          </fieldset>
          <fieldset><legend className="mb-2 text-sm text-remote-dim">Size</legend>
            <div className="grid grid-cols-3 gap-2">{SIZES.map(([id, label]) =>
              <button key={id} aria-pressed={!moved && size === id} className={choice(!moved && size === id)} onClick={() => choose({ size: id })}>{label}</button>)}</div>
          </fieldset>
        </>}
      </>}
      {error && <p role="alert" className="text-remote-warn">{error}</p>}
      <label className="block text-sm text-remote-dim">Name
        <input value={typed} maxLength={40} placeholder={suggested} onChange={e => setTyped(e.target.value)}
          className="mt-1.5 block w-full rounded-xl border border-remote-line bg-remote-panel px-3 py-2.5 text-base text-remote-ink placeholder:text-remote-dim" />
      </label>
      <button disabled={!!saving} onClick={() => store(true)}
        className="w-full rounded-xl bg-remote-gold p-4 font-bold text-remote-ink disabled:opacity-50">{saving === 'show' ? 'Saving…' : onScreen ? 'Save' : 'Save and show now'}</button>
      {!onScreen && <button disabled={!!saving} onClick={() => store(false)}
        className="w-full rounded-xl border border-remote-line bg-remote-panel p-3.5 font-semibold disabled:opacity-50">{saving === 'keep' ? 'Saving…' : 'Save for later'}</button>}
      <p className="text-sm text-remote-dim">{onScreen ? 'This layout is on screen now, so saving changes the picture right away.' : 'It stays under My layouts, ready to use again, until you delete it.'}</p>
    </div>
  </div>;
}

function CaptionEditor({ list, item, close, saveCaption }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const Form = list === 'lowerThirds' ? LowerThirdForm : TickerForm;
  async function save(value) {
    if (saving) return;
    setSaving(true);
    setError('');
    try {
      await saveCaption(list, item, value);
      close();
    } catch (err) {
      setError(err.message === 'caption-conflict'
        ? 'Another device changed this item. Cancel and reopen it to see the latest version.'
        : 'Could not save. Check your connection and try again.');
      setSaving(false);
    }
  }
  return <Form item={item} saving={saving} saveError={error} onSave={save}
    onClose={() => { if (!saving) close(); }} />;
}

// The practice preview's own countdown numbers, where the stream would draw them
function PracticeCountdown({ scene, left }) {
  const text = formatCountdown(Math.max(0, left));
  const b = countdownNumbersBox(scene, text);
  return <span className="absolute inset-0 [container-type:size]"><span className="absolute flex items-center justify-center whitespace-nowrap leading-none"
    style={{ ...numbersFont(scene), left: `${b.x * 100}%`, top: `${b.y * 100}%`, width: `${b.w * 100}%`, height: `${b.h * 100}%`, fontSize: `${b.h * 100}cqh`, color: scene.numberColor || scene.textColor || '#fff' }}>{text}</span></span>;
}

export default function StudioRemote({ onSignOut }) {
  const { memberProfile } = useMemberAuth();
  const uid = memberProfile?.uid || memberProfile?.id;
  const { library, assets } = useStudioLibrary();
  const { control, loaded } = useStudioControl(uid);
  const monitor = useStudioMonitor(true);
  return <RemotePanel {...{ uid, library, assets, control, loaded, monitor, onSignOut }} />;
}

export function RemotePanel({ uid, library, assets, control, loaded, monitor, onSignOut,
  saveCaption = saveRemoteCaption, saveLayout = saveRemoteLayout, deleteLayout = deleteRemoteLayout,
  changeScenes = changeRemoteScenes, addGraphic = addStudioGraphic, deleteGraphic = deleteRemoteGraphic, command = sendRemoteChange, practice = false }) {
  const [now, setNow] = useState(Date.now);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(null);
  const [tab, setTab] = useState('Scenes');
  const [building, setBuilding] = useState(false); // true: new; or the layout to edit or start from
  const [managing, setManaging] = useState(false); // My layouts: edit and delete
  const [deleting, setDeleting] = useState('');
  const [moreLayouts, setMoreLayouts] = useState(false);
  const [upload, setUpload] = useState(null); // a graphic being added: { kind, progress } or { problem }
  const [cameraStarting, setCameraStarting] = useState(false);
  // Live video of the stream from the streaming computer (as co-hosts get), or the pictures every
  // few seconds. Remembered on this device; sound starts off so it doesn't echo in the room.
  const [liveVideo, setLiveVideo] = useState(() => localStorage.getItem('remoteLiveVideo') !== 'off');
  const [listen, setListen] = useState(false);
  const feed = useCohostFeed(!practice && liveVideo && !!uid, uid);
  const feedVideo = useRef(null);
  const [moreTab, setMoreTab] = useState(MORE_TABS[0]);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const expires = Date.parse(monitor?.updatedAt) + 15000;
  const connected = practice || (navigator.onLine && now < expires);
  const ready = connected && loaded && library && uid && !busy;
  useEffect(() => {
    const v = feedVideo.current;
    if (!v) return;
    if (v.srcObject !== feed) v.srcObject = feed;
    if (feed) v.play().catch(() => {});
  }, [feed, connected]); // the video element comes back with the studio connection
  const countdownLeft = control.sceneEndsAt - now; // milliseconds
  const shownScene = library?.scenes.find(s => s.id === control.sceneId);
  const countdownShown = connected && shownScene?.kind === 'countdown' && control.sceneEndsAt > 0 && !control.clip;

  const second = monitor?.sharing || monitor?.phone;
  const trio = monitor?.sharing && monitor?.phone && monitor?.cameraOn;
  // Which pictures fill the boxes, worked out as Live Studio does: the phone can stand in for the camera or the screen
  const camIsPhone = monitor?.sharing && monitor?.phone && control.cameraSource === 'phone';
  const pictures = camIsPhone ? 'screen-phone'
    : monitor?.phone && (!monitor?.sharing || control.second === 'phone') ? 'phone-webcam' : 'screen-webcam';
  // The camera switcher: what's on air, and filling the picture with the main camera or a phone
  const shown = camerasShown(control, { camera: monitor?.cameraOn, screen: monitor?.sharing, phone: monitor?.phone }, library?.layouts);
  const cameraSwitch = {
    phoneOnAir: shown.phone,
    mainCamera: {
      label: 'Main camera',
      active: shown.main,
      onSelect: () => send(() => ({ layout: 'camera', cameraSource: 'webcam', second: 'screen' }))
    },
    onPhoneSelect: () => send(() => ({ layout: 'screen', second: 'phone', cameraSource: 'webcam' }))
  };
  const volume = control.micVolume;
  // Muted with the button (a scene can also keep the mic off; then the button waits for the next scene)
  const muted = !!monitor?.micMuted && !monitor?.sceneMicOff;
  const setMuted = (value) => send(() => ({ micMute: { muted: value, at: Date.now() } }));
  const speed = control.tickerSpeed;
  const layoutItems = [...LAYOUTS, ...(library?.layouts || [])].map(layout => {
    const custom = !layout.label;
    return {
      id: layout.id,
      custom,
      label: custom ? layout.name : labelFor(BASIC_LAYOUTS[layout.id] || layout.label, pictures),
      selected: control.layout === layout.id,
      // Like Live Studio: a layout needs a second picture (screen or phone). The three-picture
      // layout without all three is drawn side by side, so it only needs a second picture too.
      unavailable: !!((layout.needsScreen && !second) || (layout.needsPhone && !monitor?.phone)),
      // Why it can't be set yet, for the iPhone camera screen
      reason: layout.needsPhone && !monitor?.phone ? 'Needs: connect the phone camera'
        : layout.needsScreen && !second ? 'Needs: share a screen or connect the phone camera' : '',
      boxes: custom ? layout.boxes.map(b => [b.x, b.y, b.w, b.h]) : layout.boxes,
      sources: custom ? layout.boxes.map(b => b.source)
        : layoutSources(layout.id, { pictures, swap: !!control.swap, trioTurn: control.trioTurn || 0 })
    };
  });
  // Basic ones first (and the one on screen, if it's another built-in), then the saved ones
  const basicLayouts = layoutItems.filter(l => !l.custom && (BASIC_LAYOUTS[l.id] || l.selected));
  const myLayouts = layoutItems.filter(l => l.custom);
  const otherLayouts = layoutItems.filter(l => !l.custom && !basicLayouts.includes(l));
  const setLayout = id => send(() => ({ layout: id }));
  const onAirCustom = (library?.layouts || []).find(l => l.id === control.layout);

  // One tap from the top of the remote: pair this phone and open its camera
  const cameraBusy = connected && !!monitor?.phone;
  async function openCamera() {
    if (!ready || cameraStarting) return;
    setCameraStarting(true);
    setError('');
    try {
      const token = await preparePhoneLink(uid);
      location.href = '/phone-cam/' + token;
    } catch {
      setError('Could not start the camera. Check your connection and try again.');
    } finally {
      setCameraStarting(false);
    }
  }
  const closeBuilder = () => setBuilding(false);
  // Save the layout, and put it on screen if asked
  const saveQuickLayout = async (layout, editingLayout, show) => {
    if (show && !ready) throw new Error('not-ready');
    await saveLayout(layout, editingLayout);
    if (show && control.layout !== layout.id) await command(uid, () => ({ layout: layout.id }), expires);
  };
  async function removeLayout(id) {
    setDeleting('');
    setError('');
    try {
      await deleteLayout(id);
    } catch (err) {
      setError(err.message === 'layout-on-screen' ? 'That layout is on screen now. Switch to another one first, then delete it.'
        : 'Could not delete the layout. Check your connection and try again.');
    }
  }
  // A new custom layout that starts as the built-in one on screen
  const customizeCurrent = () => {
    const current = layoutItems.find(l => l.selected);
    const round = v => Math.round(v * 10000) / 10000;
    setBuilding({ name: `My ${current.label.toLowerCase()}`.slice(0, 40), boxes: layoutGeometry(current.id, control.placement)
      .map((b, i) => ({ source: current.sources[i], x: round(b.x / WIDTH), y: round(b.y / HEIGHT), w: round(b.w / WIDTH), h: round(b.h / HEIGHT), shape: 'rect' })) });
  };
  const layoutTile = ({ id, label, selected, unavailable, reason, boxes, sources }) =>
    <button key={id} aria-pressed={selected} disabled={!ready || unavailable}
      aria-label={label + (unavailable ? ', source unavailable' : '')} title={reason || label}
      onClick={() => setLayout(id)}
      className={`relative min-w-0 rounded-xl border-2 p-2 touch-manipulation ${selected
        ? connected && monitor.live ? 'border-remote-live bg-remote-raised' : 'border-remote-gold bg-remote-raised'
        : 'border-transparent bg-remote-raised shadow-card enabled:hover:border-remote-line active:bg-remote-line'} ${unavailable ? 'opacity-40' : ''}`}>
      <LayoutIcon boxes={boxes} sources={sources} className="w-full aspect-video" symbolClassName="w-5 h-5" />
      <span className="mt-1.5 line-clamp-2 text-left text-[11px] leading-tight text-remote-dim">{label}</span>
      {selected && <span className={`absolute right-1 top-1 rounded-md px-1.5 text-[10px] font-bold leading-4 ${connected && monitor.live
        ? 'bg-remote-live text-white' : 'bg-remote-gold text-remote-ink'}`}>{connected && monitor.live ? 'LIVE' : '✓'}</span>}
    </button>;
  // Show a graphic or a clip, or take it down ('' for id), unless another device changed it first
  const showGraphic = (kind, id) => {
    const video = kind === 'video';
    const active = video ? control.clip?.id : control[kind];
    return send(current => {
      if (((video ? current.clip?.id : current[kind]) || '') !== (active || '')) throw new Error('Selection changed');
      return video ? { clip: id ? { id, startedAt: Date.now() } : null } : { [kind]: id };
    });
  };
  const clips = assets?.filter(a => a.kind === 'video') || [];

  async function send(change) {
    if (!ready) return;
    setBusy(true);
    setError('');
    try {
      await command(uid, change, expires);
    } catch {
      setError('Change unconfirmed. Check the preview before trying again.');
    } finally {
      setBusy(false);
    }
  }

  // live: this is on the air now (red instead of gold); icon: a Glyph name
  function pad(id, label, selected, change, detail, { live = false, icon } = {}) {
    return <button key={id} aria-pressed={selected} disabled={!ready || !change}
      onClick={() => send(change)}
      className={`flex w-full min-w-0 min-h-16 items-center gap-2.5 rounded-2xl border p-3 text-left font-semibold touch-manipulation transition-colors ${selected
        ? live ? 'border-remote-live bg-remote-live text-white' : 'border-remote-gold bg-remote-gold text-remote-ink'
        : 'border-remote-line/70 bg-remote-raised shadow-card enabled:hover:border-remote-link/60 active:bg-remote-line'}`}>
      {icon && <Glyph name={icon} className={`h-5 w-5 min-[380px]:h-6 min-[380px]:w-6 ${selected ? '' : 'text-remote-dim'}`} />}
      <span className="min-w-0 flex-1 break-words">
        {!icon && selected && '✓ '}{label}
        {(detail || (live && selected)) && <span className="block text-sm font-normal opacity-85">{live && selected ? ['On air', detail].filter(Boolean).join(' · ') : detail}</span>}
      </span>
    </button>;
  }

  return <main className="min-h-screen bg-remote-bg bg-linen text-remote-ink [&_:focus-visible]:outline [&_:focus-visible]:outline-2 [&_:focus-visible]:outline-offset-2 [&_:focus-visible]:outline-remote-link">
    <div className="mx-auto flex h-screen h-[100dvh] max-w-lg flex-col px-4 min-[860px]:grid min-[860px]:max-w-6xl min-[860px]:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] min-[860px]:grid-rows-[auto_minmax(0,1fr)] min-[860px]:gap-x-7 min-[860px]:px-7 min-[860px]:pb-6">
      <header className="flex items-center gap-3 py-2 min-[860px]:col-span-2 min-[860px]:py-4">
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-lg font-bold leading-tight">{practice ? 'Practice studio' : 'Studio Remote'}</h1>
          <p className="flex items-center gap-1.5 text-xs text-remote-dim">
            <span className={`h-1.5 w-1.5 rounded-full ${!connected ? 'bg-remote-warn' : monitor.live ? 'bg-remote-live' : 'bg-emerald-600'}`} />
            {!connected ? 'Studio not open' : monitor.live ? 'On air' : 'Studio connected'}
          </p>
        </div>
        {onSignOut ? <button className="px-1 py-2 text-sm text-remote-link" onClick={onSignOut}>{practice ? 'Exit practice' : 'Sign out'}</button> : <Link to="/admin/dashboard" className="px-1 py-2 text-sm text-remote-link">Dashboard</Link>}
        {!practice && location.protocol === 'https:' &&
          <button disabled={!ready || cameraStarting} onClick={openCamera}
            aria-label={cameraBusy ? 'Another phone is the camera. Switch to this phone' : 'Use this phone as a camera'}
            className="flex items-center gap-1.5 rounded-full bg-remote-gold px-3.5 py-2 text-sm font-semibold text-remote-ink disabled:bg-remote-raised disabled:text-remote-dim">
            <svg className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d="M15 10l4.55-2.28A1 1 0 0121 8.62v6.76a1 1 0 01-1.45.9L15 14M5 18h8a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v8a2 2 0 002 2z" />
            </svg>
            {cameraStarting ? 'Starting…' : cameraBusy ? 'Switch to this phone' : 'Camera'}
          </button>}
      </header>
      {/* The monitor side: what viewers see, and its status. Beside the controls on a wide window. */}
      <div className="shrink-0 space-y-2 min-[860px]:min-h-0 min-[860px]:space-y-3 min-[860px]:overflow-y-auto min-[860px]:p-1">
      <div className={`relative mx-auto w-full max-w-[52dvh] aspect-video overflow-hidden rounded-2xl bg-remote-panel shadow-card min-[860px]:max-w-none ${connected && monitor.live
        ? 'ring-2 ring-remote-live' : 'ring-1 ring-remote-line'}`}>
        {connected ? <>
          <img className="w-full" src={monitor.image} alt="Studio preview" />
          <video ref={feedVideo} muted={!listen} playsInline autoPlay aria-label="Live video from the studio"
            className={`absolute inset-0 h-full w-full bg-black object-cover ${feed && liveVideo ? '' : 'hidden'}`} />
          {countdownShown && !practice && <CountdownHandles key={shownScene.id} scene={shownScene} left={countdownLeft} changeScenes={changeScenes} onError={setError} />}
          {!practice && <div className="absolute right-2 top-2 flex gap-1.5 text-white text-xs font-semibold">
            {feed && liveVideo && <button onClick={() => { setListen(!listen); feedVideo.current?.play().catch(() => {}); }}
              aria-pressed={listen} aria-label={listen ? 'Turn the stream sound off' : 'Listen to the stream'}
              className="flex items-center gap-1 rounded-full bg-black/70 px-2.5 py-1"><Glyph name={listen ? 'sound' : 'soundOff'} className="h-4 w-4" />Sound</button>}
            <button onClick={() => { const next = !liveVideo; setLiveVideo(next); localStorage.setItem('remoteLiveVideo', next ? 'on' : 'off'); }}
              aria-pressed={liveVideo} aria-label={liveVideo ? 'Show pictures every few seconds instead of live video' : 'Show live video'}
              className="rounded-full bg-black/70 px-2.5 py-1">{liveVideo ? (feed ? 'Live video' : 'Connecting…') : 'Pictures'}</button>
          </div>}
          {practice && <div className="absolute inset-0 flex flex-col justify-center items-center bg-black/40 text-center text-white">
            {!countdownShown && <strong className="text-xl">{shownScene?.name}</strong>}
            {countdownShown && <PracticeCountdown scene={shownScene} left={countdownLeft} />}
            {control.logo && <img src={assets.find(a => a.id === control.logo)?.dataUrl} alt="" className="absolute top-3 right-3 w-10" />}
            {control.overlay && <div className="absolute inset-0 border-4 border-remote-gold" />}
            {control.lowerThird && <div className="absolute left-3 bottom-7 bg-remote-ink px-3 text-left border-l-4 border-remote-gold">{control.lowerThird.title}<small className="block">{control.lowerThird.subtitle}</small></div>}
            {control.ticker && <div className="absolute bottom-0 w-full truncate bg-remote-gold text-remote-ink text-sm">{control.ticker.text}</div>}
          </div>}
          {countdownShown && practice && <CountdownHandles key={shownScene.id} scene={shownScene} left={countdownLeft} changeScenes={changeScenes} onError={setError} />}
          <span className={`absolute left-3 top-3 rounded-full text-white px-2.5 py-1 text-xs font-bold ${monitor.live ? 'bg-remote-live' : 'bg-black/70'}`}>
            {monitor.live ? '● LIVE' : 'Preview'}
          </span>
        </> : <p className="absolute inset-0 grid place-content-center p-6 text-center text-remote-dim">
          Waiting for the studio…<br />Open Live Studio on the streaming computer.
        </p>}
      </div>
      {connected && <div className="flex items-center gap-3 rounded-2xl bg-remote-panel p-2 pr-3.5 shadow-card text-sm">
        <button disabled={!ready || monitor.sceneMicOff} onClick={() => setMuted(!muted)}
          aria-label={muted ? 'Unmute studio microphone' : 'Mute studio microphone'}
          className={`flex shrink-0 items-center gap-1.5 rounded-xl px-3 py-2 font-semibold disabled:opacity-50 ${monitor.micMuted
            ? 'bg-remote-live text-white' : 'bg-remote-raised shadow-card'}`}>
          <Glyph name={monitor.micMuted ? 'micOff' : 'mic'} />
          {monitor.sceneMicOff ? 'Off for scene' : muted ? 'Unmute' : 'Mute'}
        </button>
        {/* Sound level: green, then gold, then red when too loud */}
        <div className="relative h-2 flex-1 overflow-hidden rounded-full bg-gradient-to-r from-emerald-500 from-60% via-remote-gold via-80% to-remote-live">
          <div className="absolute inset-y-0 right-0 bg-remote-line transition-[left] duration-300 motion-reduce:transition-none"
            style={{ left: monitor.micMuted ? 0 : Math.min(1, monitor.micPeak || 0) * 100 + '%' }} />
        </div>
        <span className={monitor.sharing ? '' : 'text-remote-dim'}>{monitor.sharing ? 'Screen shared' : 'No screen'}</span>
      </div>}
      {!practice && connected && <PhoneCameraSwitcher
        compact
        light
        token={control.phoneToken}
        disabled={!ready}
        {...cameraSwitch}
      />}
      {error && <p role="alert" className="py-2 text-remote-warn">{error}</p>}
      </div>
      {/* The controls side. On a phone the tabs sit at the bottom, by the thumb. */}
      <div className="flex min-h-0 flex-1 flex-col pt-2 min-[860px]:rounded-3xl min-[860px]:bg-remote-panel/90 min-[860px]:p-4 min-[860px]:shadow-card">
      <nav aria-label="Remote sections" className="order-last -mx-4 grid grid-cols-5 border-t border-remote-line bg-remote-panel px-2 pb-1 pt-1.5 min-[860px]:order-none min-[860px]:mx-0 min-[860px]:mb-4 min-[860px]:gap-1 min-[860px]:rounded-2xl min-[860px]:border-0 min-[860px]:bg-remote-bg min-[860px]:p-1.5">
        {[...MAIN_TABS, 'More'].map(name => {
          const selected = name === 'More' ? MORE_TABS.includes(tab) : tab === name;
          return <button key={name} aria-pressed={selected}
            className={`flex min-w-0 flex-col items-center gap-0.5 rounded-xl py-1.5 text-[11px] font-semibold transition-colors min-[860px]:text-xs ${selected
              ? 'text-remote-ink' : 'text-remote-dim hover:text-remote-ink'}`}
            onClick={() => setTab(name === 'More' ? moreTab : name)}><span className={`rounded-full px-4 py-0.5 ${selected ? 'bg-remote-gold' : ''}`}><Glyph name={name} className="h-6 w-6" /></span>{name}</button>;
        })}
      </nav>
      {MORE_TABS.includes(tab) && <div className="mb-2 flex shrink-0 gap-1.5 overflow-x-auto text-sm [scrollbar-width:none] min-[860px]:flex-wrap">
        {MORE_TABS.map(name => <button key={name} aria-pressed={tab === name}
          className={`shrink-0 rounded-full border px-3 py-1.5 font-semibold ${tab === name
            ? 'border-remote-gold bg-remote-gold text-remote-ink' : 'border-remote-line bg-remote-panel text-remote-dim'}`}
          onClick={() => { setTab(name); setMoreTab(name); }}>{name}</button>)}
      </div>}
      <section key={tab} className={`min-h-0 flex-1 overflow-y-auto px-0.5 pb-3 pt-0.5 [scrollbar-width:thin] [scrollbar-color:theme(colors.remote.line)_transparent] ${connected || ['Scenes', 'Graphics', 'Overlays', 'Health', 'Chat'].includes(tab) ? '' : 'opacity-50'}`}>
        {['Phone cam', 'Chat', 'Health'].includes(tab) ?
          practice ? <p className="py-4">Practice stays on this device. Camera pairing, live chat and stream health require a connected studio.</p> : <RemoteTools {...{ tab, uid, control, monitor, connected, now, ready, send, cameraSwitch }} /> :
          tab === 'Scenes' ? <RemoteScenes {...{ scenes: library?.scenes, control, assets, changeScenes, connected }}>
          {library?.scenes.map(scene => {
            const active = scene.id === control.sceneId;
            const timed = scene.kind === 'countdown';
            const media = scene.kind === 'media';
            return pad(scene.id, scene.name, active,
              (active && !media && !timed) || (media && !scene.videoId) ? null :
                current => ({
                  ...(current.clip?.sceneId && !media ? { clip: null } : {}),
                  ...sceneChanges(scene)
                }),
              active && timed && countdownLeft > 0 ? formatCountdown(countdownLeft) + ' · Restart' :
                active && media ? 'Replay' : timed ? sceneLength(scene) : '',
              { live: !!(connected && monitor.live), icon: PATHS[scene.kind] ? scene.kind : 'card' });
          })}
        </RemoteScenes> : tab === 'Graphics' ? <RemoteGraphics {...{ assets, control, ready, connected, addGraphic, deleteGraphic, upload, setUpload }}
          scenes={library?.scenes} live={connected && monitor.live} toggle={showGraphic} /> : tab === 'Clips' ? <>
          {!assets && <p>Loading studio graphics…</p>}
          <div className="flex items-center justify-between mb-2">
            <h2 className="font-semibold">Video clips</h2>
            {control.clip?.id && <button className="text-remote-link p-3" disabled={!ready}
              onClick={() => showGraphic('video', '')}>Stop clip</button>}
          </div>
          {assets && !clips.length && <p className="text-sm text-remote-dim">Add these in Live Studio.</p>}
          <div className="grid grid-cols-2 gap-3">
            {clips.map(item => {
              const selected = control.clip?.id === item.id;
              return <button key={item.id} disabled={!ready} aria-pressed={selected}
                onClick={() => showGraphic('video', selected ? '' : item.id)}
                className={`rounded-xl overflow-hidden text-left border ${selected ? 'bg-remote-gold text-remote-ink border-remote-gold' : 'bg-remote-raised border-remote-line'}`}>
                <img loading="lazy" className="aspect-video w-full object-contain bg-remote-line" src={item.dataUrl} alt="" />
                <span className="block p-2 text-sm break-words">{selected ? '✓ ' : '▶ '}{item.name}</span>
              </button>;
            })}
          </div>
        </> : tab === 'Layouts' ? <>
          {!second && <p className="mb-3 text-remote-dim">Share a screen or connect a phone camera in Live Studio for more layouts.</p>}
          <div className="grid grid-cols-3 gap-2">{basicLayouts.map(layoutTile)}</div>
          {!onAirCustom && LAYOUTS.some(l => l.id === control.layout) && <button disabled={!library} onClick={customizeCurrent}
            className="mt-2 w-full rounded-xl border border-remote-line bg-remote-panel py-3 font-semibold text-remote-link disabled:opacity-50">Customize the one in use</button>}

          <div className="mb-2 mt-5 flex items-center gap-4 text-sm font-semibold">
            <h2 className="flex-1 text-base">My layouts</h2>
            {myLayouts.length > 0 && <button className="py-2 text-remote-link" aria-pressed={managing}
              onClick={() => { setManaging(!managing); setDeleting(''); }}>{managing ? 'Done' : 'Edit or delete'}</button>}
            <button disabled={!library} className="py-2 text-remote-link" onClick={() => setBuilding(true)}>+ New</button>
          </div>
          {!myLayouts.length && <p className="text-sm text-remote-dim">Customize a layout above, or tap + New. It stays here to use again.</p>}
          {!managing ? <div className="grid grid-cols-3 gap-2">{myLayouts.map(layoutTile)}</div>
            : <ul className="space-y-2">{myLayouts.map(l => <li key={l.id} className="flex min-h-16 items-center gap-3 rounded-xl bg-remote-raised p-2 text-sm shadow-card">
              <LayoutIcon boxes={l.boxes} sources={l.sources} className="w-20 shrink-0 aspect-video" symbolClassName="w-3 h-3" />
              {deleting === l.id ? <>
                <span className="min-w-0 flex-1 break-words">Delete “{l.label}”?</span>
                <button className="rounded-lg bg-remote-live px-3 py-2 font-semibold" onClick={() => removeLayout(l.id)}>Delete</button>
                <button className="px-2 py-2 font-semibold text-remote-link" onClick={() => setDeleting('')}>Keep</button>
              </> : <>
                <span className="min-w-0 flex-1 break-words font-semibold">{l.label}{l.selected && <span className="block font-normal text-remote-dim">On screen now</span>}</span>
                <button className="px-2 py-2 font-semibold text-remote-link" aria-label={`Edit ${l.label}`}
                  onClick={() => setBuilding(library.layouts.find(x => x.id === l.id))}>Edit</button>
                {!l.selected && <button className="px-2 py-2 font-semibold text-remote-warn" aria-label={`Delete ${l.label}`} onClick={() => setDeleting(l.id)}>Delete</button>}
              </>}
            </li>)}</ul>}

          <button aria-expanded={moreLayouts} onClick={() => setMoreLayouts(!moreLayouts)}
            className="mt-5 w-full py-2 text-left text-sm font-semibold text-remote-link">{moreLayouts ? 'Hide the other layouts' : `More layouts (${otherLayouts.length})`}</button>
          {moreLayouts && <div className="mt-1 grid grid-cols-3 gap-2">{otherLayouts.map(layoutTile)}</div>}
          <SourceLegend />
          <div className="mt-4 grid grid-cols-2 gap-3">
            {second && LAYOUTS.find(l => l.id === control.layout)?.boxes.length === 2 &&
              pad('swap', 'Swap pictures', false, c => ({ swap: !c.swap }))}
            {trio && control.layout === 'trio' &&
              pad('rotate', 'Rotate pictures', false, c => ({ trioTurn: ((c.trioTurn || 0) + 1) % 3 }))}
          </div>
        </> : tab === 'Audio' ? <>
          <h2 className="mb-3 font-semibold">Studio microphone · {volume}×</h2>
          <div className="mb-5 grid grid-cols-2 gap-3">
            {pad('mute', 'Mute', connected && muted, connected && !muted ? () => ({ micMute: { muted: true, at: Date.now() } }) : null)}
            {pad('unmute', 'Unmute', connected && !monitor.micMuted, connected && muted ? () => ({ micMute: { muted: false, at: Date.now() } }) : null)}
          </div>
          {connected && monitor.sceneMicOff && <p className="mb-4 text-sm text-remote-warn">This scene keeps the microphone off. It comes back on the next scene unless it's muted.</p>}
          <div className="grid grid-cols-4 gap-2">
            {[0.5, 1, 2, 4].map(level => pad('level' + level, level + '×',
              volume === level, () => ({ micVolume: level }), level === 1 ? 'Normal' : ''))}
          </div>
          <h3 className="mt-5 mb-2 text-sm text-remote-dim">Fine tune</h3>
          <div className="grid grid-cols-2 gap-3">
            {[-0.25, 0.25].map(step => pad(step, step < 0 ? '− 0.25×' : '+ 0.25×', false,
              c => ({ micVolume: Math.min(20, Math.max(0.25, (c.micVolume || 1) + step)) })))}
          </div>
          <p className="mt-4 text-sm text-remote-dim">Mute and volume affect the broadcast. The streaming Mac's mute button stays in step.</p>
        </> : groups.map(([key, title, list, payload]) => {
          const items = library?.[list] || [];
          const shown = control[key];
          return <div key={key} className="mb-5">
            <div className="flex items-center justify-between mb-2">
              <h2 className="font-semibold">{title}</h2>
              {key !== 'qr' && <button disabled={!library} className="py-2 pl-3 text-sm text-remote-link font-semibold"
                onClick={() => setEditing({ list, item: {} })}>+ Add {key === 'ticker' ? 'ticker' : 'lower third'}</button>}
            </div>
            <div className="grid gap-2">
              {key === 'ticker' && <div className="flex items-center justify-between rounded-2xl bg-remote-raised text-sm shadow-card">
                <button disabled={!ready || speed <= 30} className="p-3 text-remote-link" onClick={() => send(c => ({ tickerSpeed: Math.max(30, (c.tickerSpeed || 110) - 10) }))}>Slower</button>
                <span>{speed} px/s</span>
                <button disabled={!ready || speed >= 300} className="p-3 text-remote-link" onClick={() => send(c => ({ tickerSpeed: Math.min(300, (c.tickerSpeed || 110) + 10) }))}>Faster</button>
              </div>}
              {items.map(item => {
                const selected = shown?.id === item.id;
                const changed = selected && key !== 'qr' && JSON.stringify(payload(shown)) !== JSON.stringify(payload(item));
                const tile = pad(item.id, item.title || item.text || item.label || item.url, selected,
                  () => ({ [key]: selected ? null : payload(item) }), item.subtitle);
                if (key === 'qr') return tile;
                return <div key={item.id}>
                  <div className="flex gap-2">
                    {tile}
                    <button className="rounded-2xl border border-remote-line bg-remote-panel px-4 text-sm font-semibold text-remote-link"
                      aria-label={`Edit ${item.title || item.text}`}
                      onClick={() => setEditing({ list, item })}>Edit</button>
                  </div>
                  {changed && <button className="w-full py-3 text-remote-warn" disabled={!ready}
                    onClick={() => send(current => {
                      if (current[key]?.id !== item.id) throw new Error('Selection changed');
                      return { [key]: payload(item) };
                    })}>Update on screen</button>}
                </div>;
              })}
              {shown && !items.some(item => item.id === shown.id) &&
                pad('clear', 'Remove from screen', true, () => ({ [key]: null }))}
              {!items.length && !shown && key === 'qr' && <p className="text-sm text-remote-dim">Add these in Live Studio.</p>}
            </div>
          </div>;
        })}
        {!['Graphics', 'Camera', 'Phone cam', 'Chat', 'Health'].includes(tab) && <p className="mt-6 text-sm text-remote-dim">{practice ? 'Practice changes stay on this device until you exit.' : tab === 'Overlays' ? 'Save to the library first. Tap a card to show or hide it.' : 'Changes go straight to the studio. The preview refreshes every few seconds.'}</p>}
      </section>
      </div>
    </div>
    {editing && <CaptionEditor saveCaption={saveCaption} {...editing} close={() => setEditing(null)} />}
    {building && <QuickLayout startWith={monitor?.phone || practice ? 'phone' : 'camera'} layout={building === true ? null : building} onScreen={!!building?.id && building.id === control.layout}
      save={saveQuickLayout} close={closeBuilder} />}
  </main>;
}
