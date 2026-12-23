const paths = {
  more: "M5 12h.01M12 12h.01M19 12h.01",
  edit: "m16 3 5 5-12 12-6 1 1-6L16 3ZM13 6l5 5",
  eye: "M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z",
  search: "m21 21-5-5M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Z",
  library: "M4 3h5v18H4zM13 3h5v18h-5zM1 21h21",
  events: "M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01",
  terminal: "m4 6 5 5-5 5M12 18h8",
  refresh: "M20 7v5h-5M4 17v-5h5M6.1 6a7 7 0 0 1 11.5-1L20 8M4 16l2.4 3a7 7 0 0 0 11.5-1",
  plus: "M12 5v14M5 12h14",
  close: "m6 6 12 12M6 18 18 6",
  branch: "M6 4v12a3 3 0 0 0 6 0v-2a6 6 0 0 1 6-6V4M3 4a3 3 0 1 0 6 0 3 3 0 0 0-6 0ZM15 4a3 3 0 1 0 6 0 3 3 0 0 0-6 0Z",
  capsule: "m12 3 9 5v8l-9 5-9-5V8l9-5ZM3 8l9 5 9-5M12 13v8",
  chevron: "m9 5 7 7-7 7",
  text: "M5 3h10l4 4v14H5V3ZM14 3v5h5M8 12h8M8 16h6",
  markdown: "M3 5h18v14H3zM6 15V9l3 3 3-3v6M16 9v6m-2-2 2 2 2-2",
  html: "M3 4h18v16H3zM3 8h18M6 6h.01M9 6h.01M9 11l-3 3 3 3m6-6 3 3-3 3M13 11l-2 6",
  file: "M5 3h10l4 4v14H5V3ZM14 3v5h5",
  files: "M3 6h7l2 2h9v12H3V6ZM3 6V4h7l2 2",
  directory: "M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z",
  code: "m8 6-6 6 6 6M16 6l6 6-6 6M14 3l-4 18",
  database: "M21 5c0 2-4 4-9 4S3 7 3 5s4-3 9-3 9 1 9 3ZM3 5v14c0 2 4 3 9 3s9-1 9-3V5M3 12c0 2 4 3 9 3s9-1 9-3",
  image: "M3 3h18v18H3zM3 17l6-7 5 5 3-4 4 5M16 7h.01",
  "image-sparkles": "M13 6H5a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-7M3 17l5-5 4 4 3-3 5 5M18.5 2.5l.9 2.6 2.6.9-2.6.9-.9 2.6-.9-2.6-2.6-.9 2.6-.9.9-2.6Z",
  editor: "M6 4h14a1.5 1.5 0 0 1 1.5 1.5v13A1.5 1.5 0 0 1 20 20H6a1.5 1.5 0 0 1-1.5-1.5v-13A1.5 1.5 0 0 1 6 4Zm-1.5 4h17M8 6h.01M10.5 6h.01M7.5 16.5l4-4 2.8 2.8 2.2-2.2 2 2.1M17.5 11h.01",
  canvas: "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM3 9h18M9 9v12",
  layers: "M12 3 3 8l9 5 9-5-9-5ZM3 12l9 5 9-5M3 16l9 5 9-5",
  audio: "M10 17V4l10-2v13M10 8l10-2M4 16a3 3 0 1 0 0 6 3 3 0 0 0 0-6ZM14 14a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z",
  video: "M3 5h13v14H3zM16 9l5-3v12l-5-3",
  excel: "M4 3h16v18H4zM4 9h16M4 15h16M10 3v18",
  word: "M5 3h10l4 4v14H5V3ZM8 11l2 6 2-4 2 4 2-6",
  history: "M3 11a9 9 0 1 1 3 8M3 4v7h7M12 7v5l3 2",
  play: "m8 4 13 8-13 8V4Z",
  upload: "M12 16V3m-5 5 5-5 5 5M4 16v5h16v-5",
  download: "M12 3v13m-5-5 5 5 5-5M4 17v4h16v-4",
  save: "M4 3h14l3 3v15H3V3h1ZM7 3v6h10V3M7 21v-8h10v8",
  copy: "M9 8h12v13H9zM5 17H3V3h13v2",
  info: "M12 11v6M12 7h.01M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0Z",
};

export function isIconPreset(name) {
  return typeof name === "string" && Object.hasOwn(paths, name);
}

export function icon(name, className = "") {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.5");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  if (className) svg.setAttribute("class", className);
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", paths[isIconPreset(name) ? name : "file"]);
  svg.append(path);
  return svg;
}

export function fillIcons(root = document) {
  for (const element of root.querySelectorAll("[data-icon]")) {
    element.replaceChildren(icon(element.dataset.icon));
  }
}
