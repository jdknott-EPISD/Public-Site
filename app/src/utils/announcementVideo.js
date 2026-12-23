// Checks a video before it's uploaded for the church TV: an MP4 (or iPhone .mov) that a
// Windows PC can play. The browser here may play more than the TV can (Safari and Macs play
// HEVC, for example), so this looks in the file for how the video was made.
export const MAX_VIDEO_MB = 200;

const userError = (message) => Object.assign(new Error(message), { userMessage: message });

const HOW_TO_FIX = 'On the iPhone: Settings › Camera › Formats › Most Compatible, then record it again. Or save the video as an H.264 MP4.';

// An MP4 is a row of boxes: 4 bytes of size, 4 letters of name. "moov" describes the video.
const readMoov = async (file) => {
  let at = 0;
  while (at + 8 <= file.size) {
    const head = new DataView(await file.slice(at, at + 16).arrayBuffer());
    let size = head.getUint32(0);
    const name = String.fromCharCode(head.getUint8(4), head.getUint8(5), head.getUint8(6), head.getUint8(7));
    if (size === 1 && head.byteLength >= 16) size = Number(head.getBigUint64(8));
    if (size === 0) size = file.size - at;
    if (size < 8) return null;
    if (name === 'moov') return new TextDecoder('latin1').decode(await file.slice(at, at + size).arrayBuffer());
    at += size;
  }
  return null;
};

export const checkVideoForTv = async (file) => {
  if (file.size > MAX_VIDEO_MB * 1024 * 1024) {
    throw userError(`"${file.name}" is ${Math.round(file.size / 1024 / 1024)} MB. Videos can be up to ${MAX_VIDEO_MB} MB; save a smaller copy and try again.`);
  }
  const moov = await readMoov(file);
  if (!moov) throw userError(`"${file.name}" isn't an MP4 video. Save it as an MP4 (H.264) and try again.`);
  if (/hvc1|hev1|dvh1|dvhe/.test(moov)) {
    throw userError(`"${file.name}" uses the newer iPhone video format (HEVC), which many Windows PCs can't play. ${HOW_TO_FIX}`);
  }
  if (!/avc1|avc3/.test(moov)) {
    throw userError(`"${file.name}" has a kind of video the TV may not play. Save it as an H.264 MP4 and try again.`);
  }
};

export const isVideo = (file) => file.type.startsWith('video/') || /\.(mp4|m4v|mov|avi|wmv|webm|mkv)$/i.test(file.name);
