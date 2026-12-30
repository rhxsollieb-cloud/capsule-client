import { commandDefinition, kinds } from "./catalog.mjs";

export function validateValues(command, values, positional = [], { scoped = false } = {}) {
  if (["ls", "position"].includes(command) && positional.length && !positional[0].startsWith("/"))
    throw Object.assign(new Error(`${command} 需要以 / 开头的虚拟路径。只知道名称时先用 where 名称 查询可见路径`), { status: 400, code: "BAD_REQUEST" });
  if (command === "create" && (positional[0]?.includes("/") || values.into !== undefined && !values.into.startsWith("/")))
    throw new Error("create 只接受单个名称，父虚拟路径用 --into /父路径 指定，例如 create 课程笔记.md --kind markdown --into /课程");
  if (command === "entries" && positional[0]?.startsWith("/"))
    throw new Error("查看直属下级用 ls /父路径。entries 名称 只列胶囊内部文件");
  if (["read", "details"].includes(command)) {
    if (["from", "around", "anchor"].filter((key) => values[key] !== undefined).length > 1)
      throw new Error(`${command}的--from、--around与--anchor只能选择一项`);
    if (values.anchor !== undefined && !values.anchor) throw new Error("--anchor不能为空");
  }
  const customKind = scoped && ["create", "list"].includes(command) && typeof values.kind === "string" && values.kind.trim();
  if (values.kind !== undefined && !customKind && !kinds.includes(values.kind))
    throw new Error("类别需为 " + kinds.join("、"));
  for (const [key, option] of Object.entries(commandDefinition(command).options))
    if (option.required && (values[key] === undefined || (option.nonempty && values[key] === "")))
      throw new Error(option.missing || `需要--${key}参数，请查看${command}帮助`);
  if (values.status !== undefined &&
      !["pending", "running", "succeeded", "failed", "conflict"].includes(values.status))
    throw new Error("不支持的事件状态");
  if (command === "query") {
    if (values.sql !== undefined && (values.text !== undefined || values.entry !== undefined))
      throw new Error("SQL 查询不能同时指定 --text 或 --entry");
    if (values.params !== undefined && values.sql === undefined)
      throw new Error("--params 需要同时指定 --sql");
    if (values.sql === "") throw new Error("--sql 不能为空");
  }
  if (command === "write") {
    const sources = [values.sql, values.file, values.body]
      .filter((value) => value !== undefined);
    if (sources.length !== 1)
      throw new Error("write 需指定 --sql、--file 或 --body 中的一项");
    if (values.params !== undefined && values.sql === undefined)
      throw new Error("--params 需要同时指定 --sql");
    if (values.entry !== undefined && values.body === undefined)
      throw new Error("文本入口 --entry 需要同时指定 --body");
    if (sources[0] === "") throw new Error("write 输入不能为空");
  }
  if (command === "put-batch") {
    if (values.plan !== undefined) {
      if (!values.plan || ["token", "atomic", "dry-run"].some(key => values[key] !== undefined))
        throw new Error("put-batch --plan 沿用预演的版本和提交模式，请保留 --file，省略 --token、--atomic 和 --dry-run");
      if (values.plan === "-" && values.file === "-") throw new Error("清单和预演文件不能同时从标准输入读取");
    } else if (values["dry-run"] ? values.token !== undefined : !values.token)
      throw new Error("put-batch 预演使用 --dry-run，提交使用 --plan 预演文件或 --token 原版本");
  }
  if (command === "edit") {
    if (values.prepare !== undefined || values.plan !== undefined) {
      if ((values.prepare === undefined) === (values.plan === undefined) || !(values.prepare ?? values.plan) || positional.length ||
          ["old-text", "new-text", "token", "all", "dry-run", "description"].some((key) => values[key] !== undefined) ||
          (values.prepare !== undefined && values.lease !== undefined))
        throw new Error("计划方式请选择--prepare或--plan，按帮助提供一个清单或预演文件");
      return;
    }
    if (!positional.length) throw new Error("edit需要胶囊名称、--prepare或--plan");
    if (!values["old-text"] || values["new-text"] === undefined)
      throw new Error("edit需要--old-text与--new-text，原文不能为空，新文字可为空");
    if (values.token === "" || !values["dry-run"] && !values.token)
      throw new Error("文字写入需要--token，请先预演或读取当前版本");
    if (values.description !== undefined && (positional.length > 1 || values.description.length > 180))
      throw new Error("--description仅用于默认详述，最多180字符");
  }
  if (command === "move") {
    if ((positional.length === 2) === (values.into !== undefined) || values.into === "")
      throw new Error("move请选择目标完整路径或--into目标父路径");
    if (values["dry-run"] && values.token !== undefined) throw new Error("move预演不携--token");
    if (!values["dry-run"] && !values.token) throw new Error("移动需要--token，请先预演或读取源子树");
  }
  if (command === "unmount" && (values["dry-run"] ? values.token !== undefined : !values.token))
    throw new Error("unmount 预演使用 --dry-run，提交使用 --token 原位置版本");
  if (command === "rename") {
    if (values.plan !== undefined) {
      if (!values.plan || positional.length || ["dry-run", "into", "token", "mounts-token"].some((key) => values[key] !== undefined))
        throw new Error("rename --plan仅接受预演文件或-，不能与位置参数及其他改名选项混用");
    } else {
      if (positional.length !== 2) throw new Error("重命名需要旧名称或虚拟路径和新名称");
      if (values.into !== undefined && (!values.into || !positional[0].startsWith("/"))) throw new Error("rename --into需要原精确虚拟路径与目标父路径");
      if (values["dry-run"] && (values.token !== undefined || values["mounts-token"] !== undefined))
        throw new Error("重命名预演不携--token或--mounts-token");
      if (!values["dry-run"] && (!values.token || !values["mounts-token"]))
        throw new Error("重命名需要--token和--mounts-token，请先使用--dry-run");
    }
  }
  if (command === "organize") {
    if ([values.inspect, values.prepare !== undefined, values.plan !== undefined, values.receipt !== undefined].filter(Boolean).length !== 1)
      throw new Error("organize需要--inspect、--prepare、--plan或--receipt中的一项");
    if (values["dry-run"] && values.plan === undefined) throw new Error("--dry-run需要--plan");
    if (values.prepare === "") throw new Error("--prepare不能为空");
    if (values.plan !== undefined && !values.plan) throw new Error("--plan不能为空");
    if (values.receipt !== undefined && !values.receipt) throw new Error("--receipt不能为空");
    if (values.plan !== undefined && !values["dry-run"] && (values.offset || 0) > 0)
      throw new Error("正式提交不能通过offset翻页，请查询receipt");
  }
}
