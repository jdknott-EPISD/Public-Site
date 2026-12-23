// The Studio Remote's Graphics tab: rows of logos, overlays and backgrounds. Tap one to show or
// hide it; add from this device, or delete, as in Live Studio.
import { useEffect, useRef, useState } from 'react';
import { GRAPHIC_FILES, graphicInUse, isGifAsset, isVideoAsset } from '../../utils/liveStudioLibrary';

const ONE = { logo: 'a logo', overlay: 'an overlay', background: 'a background' };

function GraphicRow({ kind, title, items, active, ready, live, managing, upload, toggle, onAdd, onRemove, whyNot }) {
  const track = useRef(null);
  const input = useRef(null);
  const [asking, setAsking] = useState('');
  const selectedIndex = items.findIndex(item => item.id === active);
  const asked = managing && items.find(item => item.id === asking);
  const reason = asked ? whyNot(asked) : '';
  useEffect(() => {
    const row = track.current;
    const tile = row?.children[selectedIndex];
    if (tile && (tile.offsetLeft < row.scrollLeft ||
        tile.offsetLeft + tile.offsetWidth > row.scrollLeft + row.clientWidth)) {
      row.scrollLeft = tile.offsetLeft - (row.clientWidth - tile.offsetWidth) / 2;
    }
  }, [active, selectedIndex]);

  function page(direction) {
    const row = track.current;
    row.scrollBy({ left: direction * row.clientWidth * 0.9,
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  }

  return <div className="mb-2">
    <div className="flex h-11 items-center gap-2 text-sm">
      <h2 className="font-semibold">{title}</h2>
      <span className="text-xs text-remote-dim">{items.length}</span>
      <div className="flex-1" />
      {active && !managing && <button className="h-full px-3 font-semibold text-remote-link"
        aria-label={`Hide active graphic in ${title}`} disabled={!ready} onClick={() => toggle('')}>Hide</button>}
      <button className="h-full px-2 font-semibold text-remote-link disabled:text-remote-dim" disabled={!!upload}
        aria-label={`Add ${title.toLowerCase()}`} onClick={() => input.current.click()}>
        {upload?.kind === kind ? `Adding…${upload.progress ? ` ${Math.round(upload.progress * 100)}%` : ''}` : '+ Add'}</button>
      <input ref={input} type="file" accept={GRAPHIC_FILES[kind]} className="hidden" data-kind={kind}
        onChange={e => { const file = e.target.files?.[0]; e.target.value = ''; if (file) onAdd(kind, file); }} />
      {items.length > 3 && <div className="hidden [@media(hover:hover)]:flex">
        {[-1, 1].map(dir => <button key={dir} className="h-11 w-10 text-2xl text-remote-dim hover:text-remote-link"
          aria-label={`${dir < 0 ? 'Previous' : 'Next'} ${title}`}
          onClick={() => page(dir)}>{dir < 0 ? '‹' : '›'}</button>)}
      </div>}
    </div>
    {!items.length && <p className="text-sm text-remote-dim">Nothing here yet. Tap + Add to choose {ONE[kind]} from this device.</p>}
    <div ref={track} role="group" aria-label={title}
      className="relative flex snap-x snap-mandatory gap-2 overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      {items.map((item, index) => {
        const selected = active === item.id;
        const name = item.name || `${title} ${index + 1}`;
        return <button key={item.id} title={name} aria-label={managing ? `Delete ${name}` : name} aria-pressed={managing ? asking === item.id : selected}
          disabled={!managing && !ready} onClick={() => managing ? setAsking(asking === item.id ? '' : item.id) : toggle(selected ? '' : item.id)}
          className={`relative w-[29%] shrink-0 snap-start aspect-video rounded-xl overflow-hidden border-2 bg-remote-raised transition-colors
            ${asked?.id === item.id ? 'border-remote-warn' : selected ? (live ? 'border-remote-live' : 'border-remote-gold') : 'border-remote-line hover:border-remote-link'}`}>
          <img draggable="false" loading="lazy" className="absolute inset-0 w-full h-full object-contain" src={item.dataUrl} alt="" />
          {managing && <span aria-hidden="true" className="absolute right-1 top-1 grid h-6 w-6 place-items-center rounded-full bg-remote-live text-white">
            <svg className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18" /></svg></span>}
          {isVideoAsset(item) && <span className="absolute bottom-0 right-0 rounded-tl-md bg-black/70 px-1.5 py-0.5 text-[10px] font-bold text-white">{isGifAsset(item) ? 'GIF' : 'VIDEO'}</span>}
          {selected && <span className={`absolute bottom-0 left-0 rounded-tr-md px-1.5 py-0.5 text-[10px] font-bold ${live ? 'bg-remote-live text-white' : 'bg-remote-gold text-remote-ink'}`}>
            {live ? 'ON AIR' : 'SELECTED'}
          </span>}
        </button>;
      })}
    </div>
    {asked && <div className="mt-2 flex min-h-14 items-center gap-2 rounded-xl bg-remote-raised p-2 pl-3 text-sm shadow-card">
      <span className="min-w-0 flex-1 break-words">{reason || `Delete “${asked.name}” for every studio?`}</span>
      {!reason && <button className="rounded-lg bg-remote-live px-3 py-2 font-semibold text-white" onClick={() => { setAsking(''); onRemove(asked); }}>Delete</button>}
      <button className="px-2 py-2 font-semibold text-remote-link" onClick={() => setAsking('')}>{reason ? 'OK' : 'Keep'}</button>
    </div>}
  </div>;
}

const ROWS = [['logo', 'Logos'], ['overlay', 'Overlays'], ['background', 'Backgrounds']];

// upload and setUpload live in the remote, so a long upload still shows after changing tabs
export function RemoteGraphics({ assets, control, scenes, ready, connected, live, toggle, addGraphic, deleteGraphic, upload, setUpload }) {
  const [managing, setManaging] = useState(false);
  const [error, setError] = useState('');

  async function add(kind, file) {
    setUpload({ kind, progress: 0 });
    setError('');
    let problem = '';
    try {
      await addGraphic(kind, file, progress => setUpload({ kind, progress }));
    } catch (err) {
      console.error('Upload failed:', err);
      // Firebase's own errors have a code and aren't written for people
      problem = err.code || !err.message ? 'Could not add it. Check your connection and try again.' : err.message;
    }
    setError(problem);
    setUpload(problem ? { problem } : null);
  }
  async function remove(asset) {
    setError('');
    try {
      await deleteGraphic(asset);
    } catch (err) {
      setError(err.inUse ? err.message : 'Could not delete it. Check your connection and try again.');
    }
  }
  const problem = error || upload?.problem;

  if (!assets) return <p>Loading studio graphics…</p>;
  return <>
    <div className="flex items-center gap-4 text-sm font-semibold">
      <p className="flex-1 font-normal text-remote-dim">{managing ? 'Tap a graphic to delete it.' : 'Tap a graphic to show or hide it.'}</p>
      {(assets.some(a => ROWS.some(([kind]) => kind === a.kind)) || managing) && <button className="py-2 text-remote-link" aria-pressed={managing}
        onClick={() => { setManaging(!managing); setError(''); }}>{managing ? 'Done' : 'Delete graphics'}</button>}
    </div>
    {problem && <p role="alert" className="pb-1 text-sm text-remote-warn">{problem}</p>}
    {ROWS.map(([kind, title]) => <GraphicRow key={kind} {...{ kind, title, live, managing }} items={assets.filter(a => a.kind === kind)}
      active={control[kind]} ready={ready} upload={upload?.problem ? null : upload} toggle={id => toggle(kind, id)}
      onAdd={add} onRemove={remove} whyNot={asset => graphicInUse(asset, control, scenes)} />)}
    {!connected && <p className="mt-2 text-sm text-remote-dim">You can add and delete graphics now. Showing one needs the studio open.</p>}
  </>;
}
