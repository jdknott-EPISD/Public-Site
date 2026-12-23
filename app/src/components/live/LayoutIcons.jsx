// Layout pictures: colored boxes for the camera, shared screen and phone. Used by Live Studio
// and the Studio Remote so both show the same icons.
import { ICONS } from './StudioPanels';
import { LAYOUTS, fixedSources, trioOrder } from '../../utils/liveMixer';

export const PHONE_ICON = 'M12 18h.01M8 21h8a2 2 0 002-2V5a2 2 0 00-2-2H8a2 2 0 00-2 2v14a2 2 0 002 2z';
// Each picture has its own color and symbol, so the camera, the shared screen and the phone are
// easy to tell apart in the layout buttons and in the layout preview
export const SOURCE_STYLE = {
  camera: { color: '#38bdf8', icon: ICONS.camera, name: 'Camera' },
  screen: { color: '#34d399', icon: ICONS.screen, name: 'Shared screen' },
  phone: { color: '#fbbf24', icon: PHONE_ICON, name: 'Phone' }
};

// Which two pictures a two-box layout shows (the phone can stand in for the webcam or the screen)
export const PICTURES = {
  'screen-webcam': { cameraSource: 'webcam', second: 'screen' },
  'screen-phone': { cameraSource: 'phone', second: 'screen' },
  'phone-webcam': { cameraSource: 'webcam', second: 'phone' }
};
export const PICTURE_CHOICES = [['screen-webcam', 'Screen + Camera'], ['screen-phone', 'Screen + Phone'], ['phone-webcam', 'Phone + Camera']];

// The basic layouts, shown first; the other built-in ones wait under More layouts
export const BASIC_LAYOUTS = {
  camera: 'Camera only', screen: 'Screen only', pip: 'Screen, small camera',
  split: 'Side by side', side: 'Large screen beside camera', cameraPip: 'Camera, small screen'
};

// The picture in each box of a built-in layout, in the order of its boxes (as layoutGeometry gives them)
export const layoutSources = (layoutId, { pictures = 'screen-webcam', swap = false, trioTurn = 0 } = {}) => {
  if (layoutId === 'trio') return trioOrder(trioTurn);
  const fixed = LAYOUTS.find((l) => l.id === layoutId && l.sources);
  if (fixed) return fixedSources(fixed, swap);
  const cam = pictures === 'screen-phone' ? 'phone' : 'camera';
  const other = pictures === 'phone-webcam' ? 'phone' : 'screen';
  if (layoutId === 'camera') return [cam];
  if (layoutId === 'screen') return [other];
  return !!LAYOUTS.find((l) => l.id === layoutId)?.cameraFirst !== !!swap ? [cam, other] : [other, cam];
};

// Whether the main camera and the phone are in the live picture now, worked out as the mixer draws it.
// on: { camera, screen, phone }, which pictures are on
export const camerasShown = (control, on, customLayouts = []) => {
  const { layout, swap, trioTurn } = control;
  const custom = customLayouts.find((l) => l.id === layout);
  const known = LAYOUTS.find((l) => l.id === layout);
  const second = on.screen || on.phone;
  let sources;
  if (custom) sources = custom.boxes.map((b) => b.source);
  else {
    const pictures = on.screen && on.phone && control.cameraSource === 'phone' ? 'screen-phone'
      : on.phone && (!on.screen || control.second === 'phone') ? 'phone-webcam' : 'screen-webcam';
    // The mixer's stand-ins when a layout's pictures aren't all on
    const drawn = !known ? 'camera'
      : known.needsThree && !(on.camera && on.screen && on.phone) ? (second ? 'side' : 'camera')
        : known.needsScreen && !second ? 'camera' : layout;
    sources = layoutSources(drawn, { pictures, swap, trioTurn });
    if (known?.sources && !on.phone) sources = sources.map((s) => (s === 'phone' ? 'camera' : s));
  }
  return { main: !!on.camera && sources.includes('camera'), phone: !!on.phone && sources.includes('phone') };
};

// A layout's name, with "Phone" where the phone takes the camera's or the screen's place
export const labelFor = (label, pictures) => {
  if (LAYOUTS.some((l) => l.sources && l.label === label)) return label; // phone-large layouts name their pictures
  if (pictures === 'phone-webcam') return label.replace('Screen', 'Phone').replace('screen', 'phone');
  if (pictures === 'screen-phone') return label.replace('Camera', 'Phone').replace('camera', 'phone');
  return label;
};

export const LayoutIcon = ({ boxes, sources = [], className = 'w-14 h-8', symbolClassName = 'w-3 h-3' }) => (
  <span className={`relative block ${className}`}>
    {boxes.map(([x, y, w, h], i) => {
      const st = SOURCE_STYLE[sources[i]];
      return (
        <span key={i} className={`absolute rounded-sm flex items-center justify-center ${i > 0 ? 'ring-1 ring-[#2a2a2f]' : ''} ${st ? '' : i === 0 ? 'bg-white/35' : 'bg-white/60'}`}
          style={{ left: `${x * 100}%`, top: `${y * 100}%`, width: `${w * 100}%`, height: `${h * 100}%`, ...(st ? { background: st.color, opacity: i === 0 && boxes.length > 1 && w >= 0.99 ? 0.55 : 0.9 } : {}) }}>
          {st && w >= 0.3 && h >= 0.3 && (
            <svg className={`${symbolClassName} text-[#18181b]`} fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d={st.icon} />
            </svg>
          )}
        </span>
      );
    })}
  </span>
);

// What each color means, under the layout buttons
export const SourceLegend = () => (
  <div className="mt-2 flex flex-wrap justify-center gap-x-4 gap-y-1 text-xs opacity-70" aria-hidden="true">
    {Object.values(SOURCE_STYLE).map((st) => (
      <span key={st.name} className="flex items-center gap-1.5">
        <span className="w-3 h-2 rounded-sm" style={{ background: st.color }} /> {st.name}
      </span>
    ))}
  </div>
);

