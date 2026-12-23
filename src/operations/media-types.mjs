import { extname } from "node:path";

const previewTypes = new Map([
  [".jpg", "image/jpeg"], [".jpeg", "image/jpeg"], [".png", "image/png"],
  [".gif", "image/gif"], [".webp", "image/webp"], [".avif", "image/avif"],
  [".mp4", "video/mp4"], [".webm", "video/webm"], [".mov", "video/quicktime"],
  [".mp3", "audio/mpeg"], [".wav", "audio/wav"], [".ogg", "audio/ogg"],
  [".m4a", "audio/mp4"], [".txt", "text/plain; charset=utf-8"],
]);

export function mediaType(filename) {
  return previewTypes.get(extname(filename).toLowerCase());
}
