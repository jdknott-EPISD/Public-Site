// Add or edit a scene: the same form in Live Studio (components/admin/LiveStudio.jsx) and in the
// Studio Remote (components/admin/RemoteScenes.jsx), and what plays after a scene.
import { useRef, useState } from 'react';
import { COUNTDOWN_FONTS, addVideo, countdownFont, newId } from '../../utils/liveStudioLibrary';
import { Field, Modal, darkInput } from './StudioPanels';

export const SCENE_KINDS = {
  live: 'Live (camera and screen)',
  countdown: 'Countdown',
  card: 'Title card',
  media: 'Media (intro or outro video)'
};

// A Media scene's "next scene in the list" (Live if it's the last one)
export const NEXT_IN_LIST = 'next';
// A countdown's next scene: '' = Live, NEXT_IN_LIST, a scene id, or STAY. Older countdowns only had
// thenLive (true = Live, false = stay).
export const STAY = 'stay';
export const countdownThen = (scene) => scene.countdownThen ?? (scene.thenLive === false ? STAY : '');
export const sceneAfter = (scenes, scene, liveScene) => {
  if (scene.thenSceneId === NEXT_IN_LIST) {
    const i = scenes.findIndex((s) => s.id === scene.id);
    return (i >= 0 && scenes[i + 1]) || liveScene;
  }
  return scenes.find((s) => s.id === scene.thenSceneId && s.id !== scene.id) || liveScene;
};

const TEXT_COLORS = [
  { value: '#ffffff', label: 'White' },
  { value: '#10295e', label: 'Navy' },
  { value: '#18202d', label: 'Black' },
  { value: '#e6252e', label: 'Red' },
  { value: '#e7bd49', label: 'Gold' }
];

// Swatches plus a custom color; '' (for the countdown numbers) means "same as the text"
const ColorChoice = ({ label, value, onChange, allowSame }) => (
  <div>
    <span className="block text-sm font-medium text-white/80 mb-1">{label}</span>
    <div className="flex flex-wrap items-center gap-2">
      {allowSame && (
        <button type="button" onClick={() => onChange('')}
          className={`px-2 h-8 rounded-full text-xs border ${!value ? 'border-church-blue ring-2 ring-church-blue' : 'border-white/20'}`}>Same as text</button>
      )}
      {TEXT_COLORS.map((c) => (
        <button key={c.value} type="button" onClick={() => onChange(c.value)} title={c.label} aria-label={c.label}
          className={`w-8 h-8 rounded-full border-2 ${value?.toLowerCase() === c.value ? 'border-church-blue ring-2 ring-church-blue' : 'border-white/30'}`}
          style={{ background: c.value }} />
      ))}
      <label className="flex items-center gap-1.5 text-xs text-white/70 cursor-pointer">
        <input type="color" value={value || '#ffffff'} onChange={(e) => onChange(e.target.value)} className="w-8 h-8 rounded cursor-pointer bg-transparent" />
        Custom
      </label>
    </div>
  </div>
);

// saving and saveError: for a caller that waits for the save (the Studio Remote)
export const SceneForm = ({ scene, scenes, backgrounds, videos, onSave, onDelete, onClose, saving = false, saveError = '' }) => {
  const [draft, setDraft] = useState({ name: '', kind: 'card', text: '', minutes: 5, backgroundId: '', thenLive: true, textColor: '#ffffff', numberColor: '', videoId: '', thenSceneId: NEXT_IN_LIST, ...scene });
  const [error, setError] = useState('');
  const [progress, setProgress] = useState(null);
  const fileRef = useRef(null);
  const set = (changes) => setDraft((d) => ({ ...d, ...changes }));
  const otherScenes = scenes.filter((s) => s.id !== draft.id);
  const upload = async (file) => {
    if (!file) return;
    setError('');
    setProgress(0);
    try {
      const id = await addVideo(file, setProgress);
      setDraft((d) => ({ ...d, videoId: id, name: d.name || file.name.replace(/\.[^.]+$/, '').slice(0, 40) }));
    } catch (err) {
      console.error('Video upload failed:', err);
      setError(err.message || 'Upload failed.');
    }
    setProgress(null);
  };
  return (
    <Modal title={scene.id ? 'Edit scene' : 'Add a scene'} onClose={onClose} saving={saving} error={error || saveError}
      onSubmit={() => {
        setError('');
        if (progress !== null) { setError('Wait for the video to finish uploading.'); return; }
        if (!draft.name.trim()) { setError('Give the scene a name.'); return; }
        if (draft.kind === 'media' && !videos.some((v) => v.id === draft.videoId)) { setError('Choose or upload a video.'); return; }
        const minutes = Math.min(180, Math.max(0.25, Number(draft.minutes) || 5));
        onSave({ ...draft, id: draft.id || newId(), name: draft.name.trim().slice(0, 40), text: (draft.text || '').slice(0, 300), minutes });
      }}>
      <Field label="Name"><input autoFocus type="text" maxLength={40} value={draft.name} onChange={(e) => set({ name: e.target.value })} placeholder="e.g. Before service" className={darkInput} /></Field>
      <Field label="Type">
        <select value={draft.kind} onChange={(e) => set({ kind: e.target.value })} className={darkInput}>
          {Object.entries(SCENE_KINDS).map(([id, label]) => <option key={id} value={id} className="text-black">{label}</option>)}
        </select>
      </Field>
      {draft.kind === 'media' && (
        <>
          <Field label="Video" hint="Plays full screen with its sound. MP4 works best (up to 300 MB).">
            <div className="flex gap-2">
              <select value={draft.videoId || ''} onChange={(e) => set({ videoId: e.target.value })} className={darkInput}>
                <option value="" className="text-black">Choose a video…</option>
                {videos.map((v) => <option key={v.id} value={v.id} className="text-black">{v.name}</option>)}
              </select>
              <button type="button" onClick={() => fileRef.current?.click()} disabled={progress !== null}
                className="flex-shrink-0 px-3 rounded-lg bg-white/10 hover:bg-white/15 text-sm font-medium disabled:opacity-60">
                {progress !== null ? `Uploading ${Math.round(progress * 100)}%` : 'Upload'}
              </button>
              <input ref={fileRef} type="file" accept="video/mp4,video/quicktime,video/webm,.mp4,.mov,.m4v,.webm" className="hidden"
                onChange={(e) => { upload(e.target.files?.[0]); e.target.value = ''; }} />
            </div>
          </Field>
          <Field label="When the video ends, switch to">
            <select value={draft.thenSceneId || ''} onChange={(e) => set({ thenSceneId: e.target.value })} className={darkInput}>
              <option value={NEXT_IN_LIST} className="text-black">
                The next scene in the list{draft.id ? ` (now: ${sceneAfter(scenes, draft, { name: 'Live' }).name})` : ''}
              </option>
              <option value="" className="text-black">The Live scene</option>
              {otherScenes.filter((s) => s.kind !== 'live').map((s) => <option key={s.id} value={s.id} className="text-black">{s.name}</option>)}
            </select>
          </Field>
        </>
      )}
      {draft.kind !== 'live' && draft.kind !== 'media' && (
        <Field label="Text" hint="The first line is large. Press Enter for more lines.">
          <textarea rows={3} maxLength={300} value={draft.text} onChange={(e) => set({ text: e.target.value })} className={darkInput} />
        </Field>
      )}
      {draft.kind !== 'live' && draft.kind !== 'media' && (
        <ColorChoice label="Text color" value={draft.textColor || '#ffffff'} onChange={(v) => set({ textColor: v || '#ffffff' })} />
      )}
      {draft.kind === 'countdown' && (
        <ColorChoice label="Countdown numbers color" value={draft.numberColor || ''} onChange={(v) => set({ numberColor: v })} allowSame />
      )}
      {draft.kind === 'countdown' && (
        <Field label="Countdown numbers size">
          <div className="flex items-center gap-3">
            <input type="range" min="0.5" max="2.5" step="0.05" value={Number(draft.numberSize) || 1} onChange={(e) => set({ numberSize: Number(e.target.value) })}
              className="w-full accent-church-blue" aria-label="Countdown numbers size" />
            <span className="w-12 text-right text-sm tabular-nums text-white/80">{Math.round((Number(draft.numberSize) || 1) * 100)}%</span>
            <button type="button" onClick={() => set({ numberSize: 1 })} className="text-xs text-white/60 hover:text-white hover:underline whitespace-nowrap">Reset</button>
          </div>
          <p className="mt-1 text-xs text-white/50">
            While this countdown is on screen you can also drag the numbers on the preview to move them, or drag a corner to resize them.
            {draft.numberPos && <> <button type="button" onClick={() => set({ numberPos: null })} className="text-white/80 hover:text-white underline">Put them back in the middle</button></>}
          </p>
        </Field>
      )}
      {draft.kind === 'countdown' && (
        <Field label="Countdown numbers font">
          <div className="flex items-center gap-3">
            <select value={draft.numberFont || ''} onChange={(e) => set({ numberFont: e.target.value })} className={darkInput}>
              {COUNTDOWN_FONTS.map((f) => <option key={f.id} value={f.id} className="text-black">{f.label}</option>)}
            </select>
            <span className="shrink-0 text-3xl text-white" style={{ fontFamily: `"${countdownFont(draft.numberFont).family}", sans-serif`, fontWeight: countdownFont(draft.numberFont).weight }}>12:34</span>
          </div>
        </Field>
      )}
      {draft.kind === 'countdown' && (
        <>
          <Field label="Minutes"><input type="number" min="0.25" max="180" step="0.25" value={draft.minutes} onChange={(e) => set({ minutes: e.target.value })} className={darkInput} /></Field>
          <Field label="When it reaches zero, switch to">
            <select value={countdownThen(draft)} onChange={(e) => set({ countdownThen: e.target.value, thenLive: e.target.value !== STAY })} className={darkInput}>
              <option value="" className="text-black">The Live scene</option>
              <option value={NEXT_IN_LIST} className="text-black">
                The next scene in the list{draft.id ? ` (now: ${sceneAfter(scenes, { ...draft, thenSceneId: NEXT_IN_LIST }, { name: 'Live' }).name})` : ''}
              </option>
              {otherScenes.filter((s) => s.kind !== 'live').map((s) => <option key={s.id} value={s.id} className="text-black">{s.name}</option>)}
              <option value={STAY} className="text-black">Stay on the countdown (shows 0:00)</option>
            </select>
          </Field>
        </>
      )}
      <div>
        <span className="block text-sm font-medium text-white/80 mb-1">In this scene</span>
        <div className="flex flex-wrap gap-x-5 gap-y-2">
          <label className="flex items-center gap-2 text-sm text-white/80">
            <input type="checkbox" checked={!draft.micOff} onChange={(e) => set({ micOff: !e.target.checked })} className="w-4 h-4 accent-church-blue" />
            Microphone on
          </label>
          <label className="flex items-center gap-2 text-sm text-white/80">
            <input type="checkbox" checked={!draft.cameraOff} onChange={(e) => set({ cameraOff: !e.target.checked })} className="w-4 h-4 accent-church-blue" />
            Camera on
          </label>
          {(draft.kind === 'card' || draft.kind === 'countdown') && (
            <label className="flex items-center gap-2 text-sm text-white/80">
              <input type="checkbox" checked={!draft.logoOff} onChange={(e) => set({ logoOff: !e.target.checked })} className="w-4 h-4 accent-church-blue" />
              Logo
            </label>
          )}
        </div>
        <p className="mt-1 text-xs text-white/50">Only while this scene is on screen; other scenes keep their own setting.{draft.kind !== 'live' ? ' (Title cards, countdowns and videos never show the camera.)' : ''}</p>
      </div>
      <Field label="Background" hint={draft.kind === 'media' ? 'Shown for a moment while the video loads.' : 'Upload backgrounds under Graphics.'}>
        <select value={draft.backgroundId || ''} onChange={(e) => set({ backgroundId: e.target.value })} className={darkInput}>
          <option value="" className="text-black">The studio's background</option>
          {backgrounds.map((b) => <option key={b.id} value={b.id} className="text-black">{b.name}</option>)}
        </select>
      </Field>
      {scene.id && (
        <button type="button" onClick={onDelete} className="text-sm text-red-300 hover:underline">Delete this scene</button>
      )}
    </Modal>
  );
};
