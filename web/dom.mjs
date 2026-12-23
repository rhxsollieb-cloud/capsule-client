import { directoryKinds, isHtmlPage } from "./capsule-kinds.mjs";

export { directoryKinds };
export { documentEntry, kindLabels } from "./capsule-kinds.mjs";

export function node(tag, className = "", text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = String(text);
  return element;
}

export function button(text, handler, className = "button secondary") {
  const element = node("button", className, text);
  element.type = "button";
  if (handler) element.addEventListener("click", handler);
  return element;
}

export function releaseMedia(element, { images = false } = {}) {
  for (const media of element.querySelectorAll(images ? "audio, video, img" : "audio, video")) {
    media.pause?.();
    media.removeAttribute("src");
    media.load?.();
  }
}

export function replace(element, ...children) {
  releaseMedia(element, { images: true });
  element.replaceChildren(...children.filter(Boolean));
}

export function capSuffixStart({ name, kind }) {
  if (directoryKinds.has(kind) && kind !== "markdown" && !isHtmlPage(kind, name)) return -1;
  return name.lastIndexOf(".");
}

export function entryIcon(kind, path) {
  return isHtmlPage(kind, path) ? "html" : fileKind(path);
}

export function fileKind(name, kind = "file") {
  if (["image", "audio", "video", "excel", "word", "text"].includes(kind)) return kind;
  const extension = name.split(".").at(-1).toLowerCase();
  if (["png", "jpg", "jpeg", "gif", "webp", "avif"].includes(extension)) return "image";
  if (["mp3", "wav", "ogg", "m4a", "flac"].includes(extension)) return "audio";
  if (["mp4", "webm", "mov", "m4v"].includes(extension)) return "video";
  if (["xls", "xlsx"].includes(extension)) return "excel";
  if (["doc", "docx", "pdf"].includes(extension)) return "word";
  if (["sqlite", "db", "zip", "exe", "bin", "pptx", "ppt"].includes(extension)) return "file";
  return "text";
}

export function sizeLabel(size) {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

export function timeLabel(value) {
  if (!value) return "";
  return new Date(value).toLocaleString("zh-CN", { hour12: false });
}

export function shortCommit(value) {
  return value?.slice(0, 8) || "—";
}

export function formField(label, control) {
  const field = node("label", "field");
  field.append(node("span", "property-label", label), control);
  return field;
}
