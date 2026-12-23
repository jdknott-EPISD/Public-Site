// The Studio Remote's scenes: show one, and add, edit, reorder or delete them with Live Studio's
// own form (components/live/SceneForm.jsx). Also the handles that move and resize a countdown's
// numbers on the remote's preview, as Live Studio's preview does.
import { useEffect, useMemo, useRef, useState } from 'react';
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors } from '@dnd-kit/core';
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { SCENE_KINDS, SceneForm } from '../live/SceneForm';
import { countdownNumbersBox, formatCountdown } from '../../utils/liveMixer';
import { countdownFont, dropScene, moveScene, patchScene, putScene, sceneProblem } from '../../utils/liveStudioLibrary';

// The numbers' font, so they fit the box measured for them
export const numbersFont = scene => {
  const { family, weight } = countdownFont(scene.numberFont);
  return { fontFamily: `"${family}", Inter, system-ui, sans-serif`, fontWeight: weight };
};

export const sceneLength = scene => formatCountdown((Number(scene.minutes) || 5) * 60000);

function SceneRow({ scene, onScreen, asking, disabled, onEdit, onAsk, onKeep, onDelete }) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: scene.id, disabled });
  const kind = scene.kind === 'countdown' ? `Countdown · ${sceneLength(scene)}` : (SCENE_KINDS[scene.kind] || 'Scene').replace(/ \(.*/, '');
  return <li ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition }}
    className={`relative flex min-h-16 items-center gap-1 rounded-xl bg-remote-raised p-2 text-sm shadow-card ${isDragging ? 'z-10 opacity-70' : ''}`}>
    <button ref={setActivatorNodeRef} {...attributes} {...listeners} aria-label={`Drag to reorder ${scene.name}`} title="Drag to reorder"
      className="touch-none cursor-grab self-stretch px-2 text-remote-dim active:cursor-grabbing">
      <svg className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 9h14M5 15h14" /></svg>
    </button>
    {asking ? <>
      <span className="min-w-0 flex-1 break-words">Delete “{scene.name}”?</span>
      <button className="rounded-lg bg-remote-live px-3 py-2 font-semibold text-white" onClick={onDelete}>Delete</button>
      <button className="px-2 py-2 font-semibold text-remote-link" onClick={onKeep}>Keep</button>
    </> : <>
      <span className="min-w-0 flex-1 break-words font-semibold">{scene.name}
        <span className="block font-normal text-remote-dim">{onScreen ? 'On screen now' : kind}</span></span>
      <button className="px-2 py-2 font-semibold text-remote-link" aria-label={`Edit ${scene.name}`} onClick={onEdit}>Edit</button>
      {!onScreen && <button className="px-2 py-2 font-semibold text-remote-warn" aria-label={`Delete ${scene.name}`} onClick={onAsk}>Delete</button>}
    </>}
  </li>;
}

// children: the buttons that show a scene
export function RemoteScenes({ scenes, control, assets, changeScenes, connected, children }) {
  const [managing, setManaging] = useState(false);
  const [editing, setEditing] = useState(null); // the scene in the form; {} for a new one
  const [asking, setAsking] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [order, setOrder] = useState(null); // the list as dropped, until the save comes back
  const sensors = useSensors(useSensor(PointerSensor), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));
  const list = order || scenes || [];

  async function change(work) {
    setSaving(true);
    setError('');
    try {
      await changeScenes(work);
      return true;
    } catch (err) {
      setError(sceneProblem(err));
      return false;
    } finally {
      setSaving(false);
    }
  }
  async function drop({ active, over }) {
    if (!over || active.id === over.id || saving) return;
    const work = moveScene(active.id, over.id);
    setOrder(work(scenes));
    await change(work);
    setOrder(null);
  }

  return <>
    <div className="mb-1 flex items-center gap-4 text-sm font-semibold">
      <h2 className="flex-1 text-base">Scenes</h2>
      {scenes?.length > 0 && <button className="py-2 text-remote-link" aria-pressed={managing}
        onClick={() => { setManaging(!managing); setAsking(''); setError(''); }}>{managing ? 'Done' : 'Edit scenes'}</button>}
      <button disabled={!scenes} className="py-2 text-remote-link" onClick={() => { setError(''); setEditing({}); }}>+ Add</button>
    </div>
    {error && !editing && <p role="alert" className="pb-2 text-sm text-remote-warn">{error}</p>}
    {!managing ? <div className={`grid grid-cols-2 gap-3 ${connected ? '' : 'opacity-50'}`}>{children}</div>
      : <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={drop}>
        <SortableContext items={list.map(s => s.id)} strategy={verticalListSortingStrategy}>
          <ul className="space-y-2">{list.map(scene => <SceneRow key={scene.id} scene={scene} disabled={saving}
            onScreen={scene.id === control.sceneId} asking={asking === scene.id}
            onEdit={() => { setError(''); setAsking(''); setEditing(scene); }}
            onAsk={() => { setError(''); setAsking(scene.id); }} onKeep={() => setAsking('')}
            onDelete={() => { setAsking(''); change(dropScene(scene.id)); }} />)}</ul>
        </SortableContext>
      </DndContext>}
    {editing && <SceneForm scene={editing} scenes={scenes || []} saving={saving} saveError={error}
      backgrounds={(assets || []).filter(a => a.kind === 'background')} videos={(assets || []).filter(a => a.kind === 'video')}
      onSave={async scene => { if (!saving && await change(putScene(editing, scene))) setEditing(null); }}
      // Asked about in the list: easier than a pop-up on a phone
      onDelete={() => {
        setEditing(null);
        if (editing.id === control.sceneId) setError(sceneProblem(new Error('scene-on-screen')));
        else { setManaging(true); setAsking(editing.id); }
      }}
      onClose={() => { if (!saving) { setEditing(null); setError(''); } }} />}
  </>;
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round4 = v => Math.round(v * 10000) / 10000;

// Over the preview while a countdown is on screen: drag the numbers to move them, or a corner to
// resize them. With a finger, the first tap only selects them, so a stray touch can't move them on air.
export function CountdownHandles({ scene, left, changeScenes, onError }) {
  const layer = useRef(null);
  const [selected, setSelected] = useState(false);
  const [drag, setDrag] = useState(null);
  const [, fontsChanged] = useState(0);
  const text = formatCountdown(Math.max(0, left));
  useEffect(() => {
    const again = () => fontsChanged(n => n + 1);
    document.fonts?.addEventListener?.('loadingdone', again);
    return () => document.fonts?.removeEventListener?.('loadingdone', again);
  }, []);
  useEffect(() => {
    if (!selected) return undefined;
    const away = e => { if (!layer.current?.contains(e.target)) setSelected(false); };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [selected]);
  const drawn = drag ? { ...scene, ...(drag.mode === 'move' ? { numberPos: drag.pos } : { numberSize: drag.size }) } : scene;
  const fontReady = document.fonts?.status;
  const box = useMemo(() => countdownNumbersBox(drawn, text), [text, fontReady, JSON.stringify(drawn)]); // eslint-disable-line react-hooks/exhaustive-deps

  function point(e) {
    const r = layer.current.getBoundingClientRect();
    return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
  }
  function start(e, mode) {
    e.preventDefault();
    e.stopPropagation();
    if (drag) return;
    if (e.pointerType === 'touch' && !selected) { setSelected(true); return; }
    e.currentTarget.setPointerCapture(e.pointerId);
    setSelected(true);
    const center = { x: box.x + box.w / 2, y: box.y + box.h / 2 };
    const size = Number(scene.numberSize) || 1;
    setDrag({ mode, start: point(e), center, half: box.w / 2, baseSize: size, pos: center, size });
  }
  function move(e) {
    if (!drag || drag.saving) return;
    const p = point(e);
    if (drag.mode === 'move') {
      let x = clamp(drag.center.x + p.x - drag.start.x, 0.05, 0.95);
      let y = clamp(drag.center.y + p.y - drag.start.y, 0.05, 0.95);
      // Snap to the middle lines (Option to place freely)
      if (!e.altKey && Math.abs(x - 0.5) < 0.015) x = 0.5;
      if (!e.altKey && Math.abs(y - 0.5) < 0.025) y = 0.5;
      setDrag({ ...drag, pos: { x, y } });
    } else {
      const half = Math.max(0.01, Math.abs(p.x - drag.center.x));
      setDrag({ ...drag, size: clamp(Math.round(drag.baseSize * (half / drag.half) * 20) / 20, 0.5, 2.5) });
    }
  }
  async function end() {
    if (!drag || drag.saving) return;
    const moved = drag.mode === 'move' && (Math.abs(drag.pos.x - drag.center.x) > 0.002 || Math.abs(drag.pos.y - drag.center.y) > 0.002);
    const resized = drag.mode === 'size' && drag.size !== drag.baseSize;
    if (!moved && !resized) { setDrag(null); return; }
    setDrag({ ...drag, saving: true }); // stays where it was dropped while it saves
    try {
      await changeScenes(patchScene(scene.id, moved ? { numberPos: { x: round4(drag.pos.x), y: round4(drag.pos.y) } } : { numberSize: drag.size }));
    } catch (err) {
      onError(sceneProblem(err));
    }
    setDrag(null);
  }

  const pad = 0.01;
  return <div ref={layer} data-countdown-layer className="pointer-events-none absolute inset-0 touch-none select-none [container-type:size]"
    onPointerMove={move} onPointerUp={end} onPointerCancel={() => { if (!drag?.saving) setDrag(null); }}>
    <div role="group" aria-label="Countdown numbers: drag to move, or drag a corner to resize" title="Drag to move the countdown; drag a corner to resize it"
      onPointerDown={e => start(e, 'move')}
      className={`group pointer-events-auto absolute flex cursor-move items-center justify-center rounded-md ring-white/80 ${selected ? 'ring-2' : 'hover:ring-1'} ${drag ? 'bg-black/50' : ''}`}
      style={{ left: `${(box.x - pad) * 100}%`, top: `${(box.y - pad) * 100}%`, width: `${(box.w + pad * 2) * 100}%`, height: `${(box.h + pad * 2) * 100}%` }}>
      {/* The preview follows once it's dropped; until then, show the size and place here */}
      {drag && <span aria-hidden="true" className="whitespace-nowrap leading-none text-white" style={{ ...numbersFont(scene), fontSize: `${box.h * 100}cqh` }}>{text}</span>}
      {['-left-2.5 -top-2.5 cursor-nwse-resize', '-right-2.5 -top-2.5 cursor-nesw-resize', '-bottom-2.5 -left-2.5 cursor-nesw-resize', '-bottom-2.5 -right-2.5 cursor-nwse-resize'].map(place =>
        <span key={place} data-corner aria-hidden="true" onPointerDown={e => start(e, 'size')}
          className={`absolute h-5 w-5 rounded-full border-2 border-remote-ink bg-white ${place} ${selected ? '' : 'pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100'}`} />)}
    </div>
  </div>;
}
