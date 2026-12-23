// Native types are shared by the workbench, CLI, archive importer and local cache.
export const kindLabels = Object.freeze({
  text: "文本", image: "图片", audio: "音频", video: "视频", excel: "Excel",
  word: "Word", file: "文件", files: "文件集合", database: "SQLite 数据库", code: "Skill",
  markdown: "Markdown · 正文与附件", html: "HTML · 交互页面",
});

export const pageEntries = Object.freeze({ markdown: "README.md", html: "index.html" });
export const defaultOriginals = Object.freeze({ code: "SKILL.md", ...pageEntries });
export const bodyEntries = Object.freeze({ files: "说明.md", database: "说明.md", ...defaultOriginals });
export const nativeKinds = Object.freeze(Object.keys(kindLabels));
export const directoryKinds = new Set(Object.keys(bodyEntries));
export const singleKinds = Object.freeze(nativeKinds.filter((kind) => !directoryKinds.has(kind)));
export const directoryImportKinds = Object.freeze([...directoryKinds].filter((kind) => kind !== "database"));

export function documentEntry(kind) {
  return Object.hasOwn(pageEntries, kind) ? pageEntries[kind] : undefined;
}

export function isHtmlPage(kind, entry) {
  return kind === "html" && typeof entry === "string" && /\.html?$/iu.test(entry);
}
