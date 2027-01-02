import { capsuleName, entryPath } from "../system/paths.mjs";

// Native query objects for both the CLI and Skill SDK. The server executes
// SQL through its read-only query endpoint, never the transaction endpoint.
export function queryCapsule(api, name, { sql, params, text, entry, limit, offset, signal } = {}) {
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 100) ||
      offset !== undefined && (!Number.isInteger(offset) || offset < 0 || offset > 1000000))
    throw new Error("查询分页范围无效");
  const input = {};
  if (sql !== undefined) {
    if (typeof sql !== "string" || !sql.trim() || text !== undefined || entry !== undefined)
      throw new Error("请指定只读 SQL，不可同时指定文本或内部条目");
    input.sql = sql;
    if (params !== undefined) {
      if (!params || typeof params !== "object") throw new Error("查询参数应为数组或对象");
      input.parameters = params;
    }
  } else {
    if (params !== undefined || text !== undefined && typeof text !== "string")
      throw new Error("文本检索不能使用 SQL 参数");
    if (text !== undefined) input.text = text;
    if (entry !== undefined) input.entry = entryPath(entry);
  }
  if (limit !== undefined) input.limit = limit;
  if (offset !== undefined) input.offset = offset;
  return api.json(api.path(capsuleName(name), "query"), "POST", input, {}, { signal });
}
