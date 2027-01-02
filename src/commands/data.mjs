import { capsuleName, entryPath } from "../system/paths.mjs";
import { readJsonInput, readTextInput } from "./input.mjs";
import { revalidatedContent } from "../cache/content.mjs";
import { queryCapsule } from "../operations/query.mjs";

function parameters(value) {
  if (value === undefined) return undefined;
  let result;
  try {
    result = JSON.parse(value);
  } catch {
    throw new Error("--params 需为有效 JSON 数组或参数对象");
  }
  if (result === null || typeof result !== "object")
    throw new Error("--params 需为 JSON 数组或参数对象");
  return result;
}

async function writeInput(values, context) {
  if (values.body !== undefined) {
    return {
      token: values.token,
      ...(values.entry === undefined ? {} : { entry: entryPath(values.entry) }),
      body: await readTextInput(values.body, context),
    };
  }
  let statements;
  if (values.sql !== undefined) {
    const bindings = parameters(values.params);
    statements = [{
      sql: values.sql,
      ...(bindings === undefined ? {} : { parameters: bindings }),
    }];
  } else {
    statements = await readJsonInput(values.file, context);
    if (!Array.isArray(statements) || !statements.length)
      throw new Error("--file 需包含非空 statements JSON 数组");
  }
  return { token: values.token, statements };
}

export async function dataCommand(api, { command, positional, values }, context) {
  const name = capsuleName(positional[0]);
  if (command === "get") {
    const entry = positional.length === 2 ? undefined : entryPath(positional[1]);
    const result = await api.download(api.path(name, "content", { entry }), positional.at(-1), {
      openResponse: async () => (await revalidatedContent(api, name, entry, { allowStreaming: true })).response,
    });
    return { name, entry, ...result };
  }
  if (command === "query") return queryCapsule(api, name, { ...values, params: parameters(values.params) });
  const input = await writeInput(values, context);
  return api.json(api.path(name, command), "POST", input);
}
