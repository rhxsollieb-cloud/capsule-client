import { overview, scanCapsules, searchCapsules, whereCapsule } from "../operations/discovery.mjs";

export function discoveryCommand(api, { command, positional, values, output }) {
  if (command === "overview") return overview(api);
  if (command === "where") return whereCapsule(api, positional[0], values);
  const { "scan-all": scanAll, ...query } = values;
  const [scope] = positional;
  const keyword = scope && !scope.startsWith("/");
  if (keyword && query.query !== undefined) throw new Error("概要关键词重复。限定范围请传以 / 开头的虚拟路径");
  const input = { ...query, ...(keyword ? { query: scope } : {}), path: keyword ? "/" : scope || "/" };
  return scanAll ? scanCapsules(api, input, output) : searchCapsules(api, input);
}
