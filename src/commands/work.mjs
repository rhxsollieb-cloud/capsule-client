import { readJsonInput } from "./input.mjs";
import { workRequest } from "../work/transport.mjs";
import { invalid } from "../work/store.mjs";

export async function workCommand(api, { positional: [operation, target, entry], values }, context) {
  const { file, ...options } = values;
  const data = file === undefined ? {} : await readJsonInput(file, context);
  if (!data || Array.isArray(data) || typeof data !== "object") throw invalid("工作请求需要 JSON 对象");
  const input = { ...data, ...options };
  const field = ["wait","inspect","resolve","recover"].includes(operation) ? "id" : "name";
  if (target) {
    if (input[field] !== undefined && input[field] !== target) throw invalid("工作请求目标不一致");
    input[field] = target;
  }
  if (entry) input.entry = entry;
  return workRequest(api, operation, input);
}
