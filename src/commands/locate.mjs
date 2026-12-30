import { resolve } from "node:path";
import { parseSkillLocation, taskBoard } from "../../web/skill-location.mjs";
import { runCapsule } from "../runtime/run.mjs";

export async function locateSkill(api, text, original, run = runCapsule) {
  const { name, key } = parseSkillLocation(text);
  const args = ["locate", key];
  if (original !== undefined) {
    if (name === taskBoard) throw new Error("单元格可包含多张图片，请先用任务表的 cell 命令查看附件");
    if (!original.trim()) throw new Error("请指定保存原件的新文件");
    args.push("--out", resolve(original));
  }
  const result = await run(api, name, args);
  if (result.error || result.exitCode !== 0)
    throw new Error(result.error || result.stderr?.trim() || "内部路径定位失败");
  if (result.logError) throw new Error("定位已执行，运行记录写入失败，请核对结果");
  const data = JSON.parse(result.stdout);
  if (name === taskBoard) {
    const { sheet, row, column, columnName } = data;
    const title = (value) => typeof value === "string" && value.length > 0 && value.length <= 256;
    if (data.key !== key || data.kind !== "cell" || !title(sheet) || !title(columnName) ||
        !Number.isSafeInteger(row) || row < 1 || !Number.isSafeInteger(column) || column < 1)
      throw new Error("单元格定位回执不匹配，请检查任务表版本");
    return { skill: name, key, kind: "cell", hasOriginal: false, sheet, row, column, columnName };
  }
  if (data.key !== key || !["editor", "folder", "element-entity", "html-template",
    "raster-template", "shop", "product", "image"].includes(data.kind))
    throw new Error("内部路径回执不匹配，请检查 Skill 版本");
  const receipt = { skill: name, key, kind: data.kind, hasOriginal: data.hasOriginal === true };
  if (original !== undefined) {
    if (!Number.isSafeInteger(data.bytes) || data.bytes < 0 || !/^[a-f0-9]{64}$/u.test(data.sha256))
      throw new Error("原件回执不完整，请先检查目标文件");
    Object.assign(receipt, { bytes: data.bytes, sha256: data.sha256 });
  }
  return receipt;
}
