import { expectedContentToken } from "../cache/content.mjs";
import { readOriginal } from "../operations/original.mjs";
import { capsuleName, entryPath } from "../system/paths.mjs";
import { withSkillApi } from "./remote.mjs";

// Keep the local development server alive until the consumer finishes.
// A range is never expanded into a whole-file download for cache population.
export function withSkillContentStream(name, entry, options, consume) {
  name = capsuleName(name);
  if (entry !== undefined) entry = entryPath(entry);
  const expectedToken = expectedContentToken(options.expectedToken);
  const { range, signal } = options;
  if (range !== undefined && (typeof range !== "string" || !/^bytes=(?:\d+-\d*|-\d+)$/.test(range)))
    throw Object.assign(new Error("只支持单一字节范围"), { status: 416 });
  if (typeof consume !== "function") throw new TypeError("原件读取需要流处理函数");
  return withSkillApi(process.env, options, async api => {
    const response = await readOriginal(api, { method: "GET", headers: { range } }, { name, entry, expectedToken, signal });
    try {
      if (range && response.status !== 206)
        throw Object.assign(new Error("服务端未确认原件读取范围"), { status: 502, code: "INVALID_RESPONSE" });
      return await consume(response);
    } finally {
      if (!response.body.locked) await response.body.cancel().catch(() => {});
    }
  });
}
