// Names are globally unique. Never use a display name, mount path or URL as a fallback key.
const uuid = "[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}";
const formats = new Map([
  ["Print Seed", new RegExp(`^${uuid}(?:~${uuid})?(?:@[a-f0-9]{16})?$`, "u")],
  ["品牌图文采集与对比", /^(?:shop-[a-f0-9]{16}|KB\d{2,16}(?:-(?:[MDG]\d{2,16}|L))?@[a-f0-9]{24})$/u],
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
