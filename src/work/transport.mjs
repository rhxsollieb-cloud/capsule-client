import { operations, workingCopy } from "./service.mjs";
import { invalid } from "./store.mjs";

// JSON callers never supply a filesystem path, identity, host API or proof.
export async function workRequest(api, operation, input) {
  if (!operations.includes(operation)) throw invalid("未知工作副本操作");
  const value = await workingCopy(api)[operation](input);
  const result = { ...value };
  for (const key of ["bytes","local","remote"]) {
    if (!Buffer.isBuffer(result[key])) continue;
    const bytes = result[key];
    delete result[key];
    const text = bytes.toString("utf8");
    const string = Buffer.from(text).equals(bytes) && !text.includes("\0");
    const data = string ? { text } : { base64: bytes.toString("base64") };
    if (key === "bytes") Object.assign(result, data);
    else result[key] = data;
  }
  return result;
}
