// Announcements: the pictures and videos that loop on the church TV (public/tv.html, opened by the mini PC).
// Everything the TV needs is in one Firestore document, announcements/screen, so the TV only
// reads one document per check. The files are in Storage under announcements/.
import { useEffect, useRef, useState } from 'react';
import { doc, onSnapshot, runTransaction } from 'firebase/firestore';
import { ref, uploadBytesResumable, getDownloadURL, deleteObject } from 'firebase/storage';
import { DndContext, closestCenter, KeyboardSensor, PointerSensor, useSensor, useSensors } from '@dnd-kit/core';
import { arrayMove, SortableContext, sortableKeyboardCoordinates, verticalListSortingStrategy, useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { db, storage, SITE_URL } from '../../firebase/config';
import { useMemberAuth } from '../../context/MemberAuthContext';
import { pictureForTv } from '../../utils/announcementPicture';
import { checkVideoForTv, isVideo, MAX_VIDEO_MB } from '../../utils/announcementVideo';
import AdminNav from './AdminNav';

const SCREEN_DOC = doc(db, 'announcements', 'screen');
const MAX_SLIDES = 60; // the security rules allow no more
const DEFAULT_SECONDS = 10;
const SECONDS_OPTIONS = [5, 8, 10, 15, 20, 30, 60];
const TV_URL = `${SITE_URL}/tv`;

const todayKey = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const formatDate = (key) =>
  new Date(`${key}T12:00:00`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });

// Same rule as public/tv.html: the first and last days are both included
const statusOf = (slide, today) => {
  if (slide.hidden) return { label: 'Hidden', className: 'bg-gray-100 text-gray-600' };
  if (slide.end && slide.end < today) return { label: `Ended ${formatDate(slide.end)}`, className: 'bg-red-50 text-church-red-dark' };
  if (slide.start && slide.start > today) return { label: `Starts ${formatDate(slide.start)}`, className: 'bg-church-gold/25 text-church-ink' };
  return { label: 'On the TV', className: 'bg-green-100 text-green-800', live: true };
};

const inputClass = 'w-full px-3 py-2 text-sm border border-church-border rounded-lg focus:ring-2 focus:ring-church-navy focus:border-transparent outline-none bg-white';

const SlideRow = ({ slide, today, onChange, onDelete }) => {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: slide.id });
  const [title, setTitle] = useState(slide.title || '');
  useEffect(() => setTitle(slide.title || ''), [slide.title]);
  const status = statusOf(slide, today);
  const name = slide.title || 'this announcement';
  const mediaClass = `w-full sm:w-44 aspect-video self-start object-contain rounded-lg bg-church-navy-deep flex-shrink-0 mb-3 sm:mb-0 ${status.live ? '' : 'opacity-50'}`;

  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.5 : 1 }}
      className="flex items-start gap-3 sm:gap-4 py-4 bg-white"
    >
      <button
        type="button"
        {...attributes}
        {...listeners}
        style={{ touchAction: 'none' }}
        className="mt-1 p-2 -ml-2 cursor-grab active:cursor-grabbing text-gray-400 hover:text-gray-600"
        aria-label={`Drag to reorder ${name}`}
      >
        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 8h16M4 16h16" />
        </svg>
      </button>

      <div className="flex-1 min-w-0 sm:flex sm:gap-4">
        {slide.type === 'video' ? (
          <video src={`${slide.url}#t=0.5`} controls muted playsInline preload="metadata" aria-label={slide.title || 'Announcement video'} className={mediaClass} />
        ) : (
          <img src={slide.url} alt={slide.title || 'Announcement'} className={mediaClass} />
        )}
        <div className="flex-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2 mb-2">
            <span className={`px-2.5 py-0.5 rounded-full text-xs font-semibold ${status.className}`}>{status.label}</span>
            {slide.type === 'video' && (
              <label className="ml-auto flex items-center gap-2 text-sm text-gray-700 cursor-pointer">
                <input type="checkbox" checked={!!slide.sound} onChange={(e) => onChange(slide.id, { sound: e.target.checked })} className="w-4 h-4 accent-church-navy" />
                Play sound
              </label>
            )}
          </div>
          <input
            type="text"
            aria-label="Name (only you see this)"
            placeholder="Name (only admins see this)"
            maxLength={80}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={() => title.trim() !== (slide.title || '') && onChange(slide.id, { title: title.trim() })}
            onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
            className={inputClass}
          />
          <div className="grid grid-cols-2 gap-3 mt-3">
            <label className="text-xs font-medium text-gray-700">
              First day <span className="text-church-muted font-normal">(optional)</span>
              <input type="date" value={slide.start || ''} max={slide.end || undefined}
                onChange={(e) => onChange(slide.id, { start: e.target.value })} className={`${inputClass} mt-1`} />
            </label>
            <label className="text-xs font-medium text-gray-700">
              Last day <span className="text-church-muted font-normal">(optional)</span>
              <input type="date" value={slide.end || ''} min={slide.start || undefined}
                onChange={(e) => onChange(slide.id, { end: e.target.value })} className={`${inputClass} mt-1`} />
            </label>
          </div>
          <div className="flex gap-1 mt-2 -ml-3">
            <button type="button" onClick={() => onChange(slide.id, { hidden: !slide.hidden })}
              className="px-3 py-1.5 text-sm text-church-navy hover:bg-church-cream rounded-lg font-medium">
              {slide.hidden ? 'Show' : 'Hide'}
            </button>
            <button type="button" onClick={() => onDelete(slide)}
              className="px-3 py-1.5 text-sm text-church-red-dark hover:bg-red-50 rounded-lg font-medium">
              Delete
            </button>
          </div>
        </div>
      </div>
    </li>
  );
};

const AnnouncementsManager = () => {
  const { memberProfile } = useMemberAuth();
  const [screen, setScreen] = useState(null); // { slides, seconds }
  const [uploading, setUploading] = useState('');
  const [error, setError] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const fileInput = useRef(null);
  const today = todayKey();

  useEffect(() => onSnapshot(
    SCREEN_DOC,
    (snap) => setScreen({ slides: snap.data()?.slides || [], seconds: snap.data()?.seconds || DEFAULT_SECONDS }),
    (err) => {
      console.error('Error loading announcements:', err);
      setError('Could not load the announcements. Please refresh the page.');
    }
  ), []);

  // Every change goes through here: re-read the list, change it, save it. Two admins working
  // at the same time then can't undo each other's changes.
  const save = async (change) => {
    setError('');
    try {
      await runTransaction(db, async (tx) => {
        const snap = await tx.get(SCREEN_DOC);
        const current = { slides: snap.data()?.slides || [], seconds: snap.data()?.seconds || DEFAULT_SECONDS };
        tx.set(SCREEN_DOC, {
          ...current,
          ...change(current),
          updatedAt: new Date().toISOString(),
          updatedBy: memberProfile.uid
        });
      });
      return true;
    } catch (err) {
      console.error('Error saving announcements:', err);
      setError('Could not save that change. Please check the internet and try again.');
      return false;
    }
  };

  const changeSlide = (id, fields) => {
    const slide = { ...screen.slides.find((s) => s.id === id), ...fields };
    if (slide.start && slide.end && slide.end < slide.start) {
      setError('The last day has to be on or after the first day.');
      return;
    }
    save(({ slides }) => ({ slides: slides.map((s) => (s.id === id ? { ...s, ...fields } : s)) }));
  };

  const addFiles = async (fileList) => {
    const files = [...fileList];
    if (!files.length || uploading) return;
    setError('');
    const problems = [];
    let room = MAX_SLIDES - screen.slides.length;
    for (const [i, file] of files.entries()) {
      if (room <= 0) {
        problems.push(`There is room for ${MAX_SLIDES} announcements. Delete some old ones first.`);
        break;
      }
      const adding = files.length > 1 ? `Adding ${i + 1} of ${files.length}` : 'Adding';
      setUploading(`${adding}...`);
      let fileRef = null;
      try {
        const video = isVideo(file);
        if (video) await checkVideoForTv(file);
        const blob = video ? file : await pictureForTv(file);
        const id = crypto.randomUUID();
        const path = `announcements/${id}.${video ? 'mp4' : 'jpg'}`;
        const type = video ? 'video' : 'picture';
        fileRef = ref(storage, path);
        const upload = uploadBytesResumable(fileRef, blob, {
          contentType: video ? 'video/mp4' : 'image/jpeg',
          cacheControl: 'public, max-age=31536000'
        });
        upload.on('state_changed', (snap) => {
          if (video) setUploading(`${adding}... ${Math.round((snap.bytesTransferred / snap.totalBytes) * 100)}%`);
        });
        await upload;
        const url = await getDownloadURL(fileRef);
        const title = file.name.replace(/\.[^.]+$/, '').slice(0, 80);
        const saved = await save(({ slides }) => {
          if (slides.length >= MAX_SLIDES) throw new Error('The list is full');
          return { slides: [...slides, { id, type, url, path, size: blob.size, title, start: '', end: '', hidden: false, ...(video && { sound: false }) }] };
        });
        if (!saved) throw new Error('not saved');
        room -= 1;
      } catch (err) {
        console.error('Error adding announcement:', err);
        if (fileRef) deleteObject(fileRef).catch(() => {});
        problems.push(err.userMessage || `"${file.name}" could not be added. Please try again.`);
      }
    }
    setUploading('');
    if (fileInput.current) fileInput.current.value = '';
    if (problems.length) setError(problems.join(' '));
  };

  const deleteSlide = async (slide) => {
    if (!window.confirm(`Delete "${slide.title || 'this announcement'}"? It will come off the TV and can't be brought back.`)) return;
    const saved = await save(({ slides }) => ({ slides: slides.filter((s) => s.id !== slide.id) }));
    if (saved) deleteObject(ref(storage, slide.path)).catch((err) => console.error('Error deleting file:', err));
  };

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );
  const handleDragEnd = ({ active, over }) => {
    if (!over || active.id === over.id) return;
    const reorder = (slides) => {
      const from = slides.findIndex((s) => s.id === active.id);
      const to = slides.findIndex((s) => s.id === over.id);
      return from < 0 || to < 0 ? slides : arrayMove(slides, from, to);
    };
    setScreen((s) => ({ ...s, slides: reorder(s.slides) })); // no jump back while it saves
    save(({ slides }) => ({ slides: reorder(slides) }));
  };

  const liveCount = screen ? screen.slides.filter((s) => statusOf(s, today).live).length : 0;

  return (
    <div className="min-h-screen bg-church-paper font-sans text-church-ink">
      <AdminNav />

      <div className="container mx-auto px-4 sm:px-6 py-8 max-w-4xl">
        <div className="flex flex-wrap items-end justify-between gap-4 mb-6">
          <div>
            <h1 className="font-serif text-3xl md:text-4xl text-church-navy">Announcements</h1>
            <p className="text-church-muted mt-1">These pictures and videos loop on the church TV. Changes show up there in about a minute; a new video can take a little longer.</p>
          </div>
          <a href="/tv" target="_blank" rel="noreferrer"
            className="px-5 py-2.5 border border-church-border bg-white hover:bg-church-cream text-church-navy font-semibold rounded-lg transition">
            See the TV screen
          </a>
        </div>

        {error && <p role="alert" className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2 mb-4">{error}</p>}

        {screen === null ? (
          !error && (
            <div className="flex justify-center py-8">
              <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-church-navy"></div>
            </div>
          )
        ) : (
          <>
            <div
              onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => { e.preventDefault(); setDragOver(false); addFiles(e.dataTransfer.files); }}
              className={`rounded-xl border-2 border-dashed p-6 sm:p-8 mb-6 text-center transition ${dragOver ? 'border-church-navy bg-church-cream' : 'border-church-border bg-white'}`}
            >
              <input ref={fileInput} id="announcementFiles" type="file" accept="image/*,video/mp4,video/quicktime" multiple className="hidden"
                onChange={(e) => addFiles(e.target.files)} />
              <button type="button" disabled={!!uploading} onClick={() => fileInput.current.click()}
                className="px-6 py-2.5 bg-church-red hover:bg-church-red-dark disabled:opacity-60 text-white font-semibold rounded-lg transition">
                {uploading || '+ Add pictures or videos'}
              </button>
              <p className="text-sm text-church-muted mt-3">
                <span className="hidden sm:inline">Or drag them here. </span>Wide pictures (16:9, like 1920 × 1080) fill the TV best.
                <span className="block mt-1">Videos: MP4, up to {MAX_VIDEO_MB} MB. Each one plays all the way through, muted unless you turn on its sound.</span>
              </p>
            </div>

            <div className="bg-white rounded-xl shadow-sm border border-church-border p-5 sm:p-6 mb-6">
              <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-church-border">
                <h2 className="font-semibold text-church-navy text-lg">{liveCount} on the TV now</h2>
                <label className="text-sm text-gray-700 flex items-center gap-2">
                  Show each picture for
                  <select value={screen.seconds} onChange={(e) => { const seconds = Number(e.target.value); save(() => ({ seconds })); }}
                    className="px-2 py-1.5 border border-church-border rounded-lg bg-white">
                    {SECONDS_OPTIONS.map((s) => <option key={s} value={s}>{s} seconds</option>)}
                  </select>
                </label>
              </div>
              {screen.slides.length === 0 ? (
                <p className="text-sm text-church-muted py-6">Nothing here yet. The TV shows the church logo until you add a picture or video.</p>
              ) : (
                <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
                  <SortableContext items={screen.slides.map((s) => s.id)} strategy={verticalListSortingStrategy}>
                    <ul className="divide-y divide-church-border">
                      {screen.slides.map((slide) => (
                        <SlideRow key={slide.id} slide={slide} today={today} onChange={changeSlide} onDelete={deleteSlide} />
                      ))}
                    </ul>
                  </SortableContext>
                </DndContext>
              )}
            </div>

            <details className="bg-white rounded-xl shadow-sm border border-church-border p-5 sm:p-6">
              <summary className="font-semibold text-church-navy cursor-pointer">Set up the TV computer (one time)</summary>
              <ol className="list-decimal pl-5 mt-4 space-y-2 text-sm text-gray-700">
                <li>On the TV computer, right-click the desktop and choose <b>New › Shortcut</b>.</li>
                <li>Paste this as the location:
                  <code className="block mt-1 p-3 bg-church-cream rounded-lg break-all select-all">{`"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" --kiosk --app=${TV_URL} --user-data-dir=C:\\ChurchTV --no-first-run --disable-extensions --disable-sync --autoplay-policy=no-user-gesture-required`}</code>
                </li>
                <li>Name it <b>Announcements</b> and double-click it to try it.</li>
                <li>To start it with the computer, press <b>Windows + R</b>, type <b>shell:startup</b>, press Enter, and copy the shortcut into that folder.</li>
                <li>In Windows Settings › Power, set the screen and sleep to <b>Never</b>.</li>
              </ol>
              <p className="text-sm text-church-muted mt-3">To close the announcements, press Alt + F4. If the internet goes out, the TV keeps playing the last announcements it had.</p>
            </details>
          </>
        )}
      </div>
    </div>
  );
};

export default AnnouncementsManager;
