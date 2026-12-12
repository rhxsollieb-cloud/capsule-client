import { parseRenamePlan, preparedRename, sameRenameRange, validRenameRange } from "./rename-plan.mjs";

const invalidResponse = (message, details) => Object.assign(new Error(message), { status: 502, code: "INVALID_RESPONSE", ...details });
const nonempty = (value) => typeof value === "string" && value.length > 0;

export async function applyRename(api, input, expectedPositions) {
  const { sourceName, name, token, mountsToken, path, into } = input;
  try {
    const result = await api.json(api.path(sourceName, "rename"), "POST", { name, token, mountsToken, path, into });
    if (result?.name !== name || result.previousName !== sourceName || !nonempty(result.commit) || !nonempty(result.token) || !nonempty(result.eventId) ||
        !validRenameRange(result.movedPositions, result.path, input) || (expectedPositions && !sameRenameRange(expectedPositions, result.movedPositions)))
      throw invalidResponse("重命名响应缺少有效的范围、版本或事件ID", { uncertain: true, ...(nonempty(result?.eventId) ? { eventId: result.eventId } : {}) });
    return result;
  } catch (error) {
    if (!error.status || error.uncertain || error.status >= 500) {
      error.unknownResult = true;
      error.uncertain = true;
      error.message += `；重命名结果未知，请查询 stat ${name}${error.eventId ? ` 及 event ${error.eventId}` : " 与 events"}，不能自动重放`;
    }
    throw error;
  }
}

export async function previewRename(api, input) {
  const { sourceName, name, path, into } = input;
  const preview = await api.json(api.path(sourceName, "rename", { name, path, into }));
  const prepared = preparedRename(preview, input);
  if (!prepared) throw invalidResponse("重命名预演缺少有效的名称、范围或版本");
  return prepared;
}

export function applyRenamePreview(api, preview, { allowMove = true } = {}) {
  const { plan, affectedPositions } = parseRenamePlan(preview);
  if (!allowMove && plan.into !== undefined)
    throw Object.assign(new Error("工作台改名不支持同时移动位置"), { status: 400 });
  return applyRename(api, plan, affectedPositions);
}
