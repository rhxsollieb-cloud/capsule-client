// Names are globally unique. Never use a display name, mount path or URL as a fallback key.
const uuid = "[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}";
export const taskBoard = "品牌图文任务分配表";
const label = "[\\p{L}\\p{N}_-]{1,40}";
const index = "[1-9][0-9]{0,8}";
const editorKey = new RegExp(`^${uuid}(?:~${uuid})?(?:@[a-f0-9]{16})?$`, "u");
const formats = new Map([
  [taskBoard, new RegExp(`^${label}/R${index}C${index}-${label}@(?:main|${uuid})\\.${index}\\.${index}$`, "u")],
  ["Print Seed", editorKey],
  ["品牌图文创作台", editorKey],
  ["品牌图文采集与对比", /^(?:(?:shop|link)-[a-f0-9]{16}|KB\d{2,16}(?:-(?:[MSDG]\d{2,16}|L))?@[a-f0-9]{24})$/u],
]);

export function parseSkillLocation(text) {
  const [name, key, extra] = text.trim().split("::/");
  if (extra !== undefined || !formats.get(name)?.test(key))
    throw new Error("无法识别内部路径，请重新复制完整路径");
  return { name, key };
}

export function copiedPath(name, item) {
  if (!formats.has(name)) return item.path;
  const key = item.locationKey;
  if (typeof key !== "string" || !formats.get(name).test(key))
    throw new Error("当前页面没有提供可定位的路径，请更新并重开 Skill");
  return name + "::/" + key;
}
