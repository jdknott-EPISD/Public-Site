// Gets a picture ready for the church TV: turned the right way up, no bigger than the
// screen (1920 x 1080), and saved as a JPEG so any format the browser can open works.
const MAX_WIDTH = 1920;
const MAX_HEIGHT = 1080;

const cantOpen = (file) => {
  const isHeic = /\.(heic|heif)$/i.test(file.name);
  const error = new Error(`Cannot open ${file.name}`);
  error.userMessage = isHeic
    ? `"${file.name}" is an iPhone photo format this browser can't open. Add it from Safari or your iPhone, or save it as a JPEG first.`
    : `"${file.name}" isn't a picture this page can open. Save it as a JPEG or PNG and try again.`;
  return error;
};

export const pictureForTv = async (file) => {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    try {
      await image.decode();
    } catch {
      throw cantOpen(file);
    }
    // An SVG can have no size of its own
    const width = image.naturalWidth || MAX_WIDTH;
    const height = image.naturalHeight || MAX_HEIGHT;
    const scale = Math.min(1, MAX_WIDTH / width, MAX_HEIGHT / height);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff'; // behind see-through PNGs
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92));
    if (!blob) throw cantOpen(file);
    return blob;
  } finally {
    URL.revokeObjectURL(url);
  }
};
