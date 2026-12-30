import { text, flag, integer } from "./options.mjs";

export const group = {
  id: "mounts", title: "位置组织",
  commands: [
  {
    name: "ls", arity: [0,1], handler: "mounts",
    options: { "limit": integer(1, 100), "offset": integer(0, 1000000) },
    help: "ls [虚拟路径=/] [--limit 数量] [--offset 偏移]\n列出虚拟路径的直属下级，包括子文档。只知道名称先用 where 名称。新建下级用 create 名称 --kind markdown --into /父路径。同一父胶囊的所有入口共享下级。",
  },
  {
    name: "mount", arity: [2,2], handler: "mounts",
    options: { "dry-run": flag },
    help: "mount 名称 虚拟路径 [--dry-run]\n挂载已有胶囊，路径末段等于胶囊全名。新建并挂载用 create 名称 --into /父路径。已有下级会在目标父胶囊所有入口显示。预演列出目标的其他可见路径 targetAliases。",
  },
  {
    name: "position", arity: [1,1], handler: "mounts",
    options: {  },
    help: "position 虚拟路径\n指定以 / 开头的完整路径，取得子树、位置 token 及同一父子挂载的其他可见入口 aliases。按名称查路径用 where 名称，只看直属下级用 ls /父路径。",
  },
  {
    name: "move", arity: [1,2], handler: "mounts",
    options: { "token": text, "into": text, "dry-run": flag },
    help: "move 胶囊名称或源虚拟路径 --into 目标父路径 [--dry-run | --token 位置token]\nmove 源虚拟路径 目标完整路径 [--dry-run | --token 位置token]\n--into从源推导目标末段。使用名称须只有一条可见路径。移动影响源和目标父胶囊的全部入口。预演返回选定子树、其他可见入口 aliases 和 targetAliases。提交携原 token，服务端再核对权限、位置和冲突。",
  },
  {
    name: "unmount", arity: [1,1], handler: "mounts",
    options: { "token": text, "dry-run": flag },
    help: "unmount 虚拟路径 --dry-run | --token 位置token\n断开父子挂载，同时移除该父胶囊所有入口下的对应路径。允许有下级，保留胶囊及其下级关系。先预演核对其他可见入口 aliases，再携原 token 提交。",
  },
  {
    name: "where", arity: [1,1], handler: "discovery",
    options: { "limit": integer(1, 100), "offset": integer(0, 1000000) },
    help: "where 名称 [--limit 数量 --offset 偏移]\n列出当前胶囊的全部可见虚拟路径。同一父子挂载可能对应多条路径。",
  },
  {
    name: "organize", arity: [0,0], handler: "organization",
    options: { "inspect": flag, "prepare": text, "plan": text, "receipt": text, "dry-run": flag, "limit": integer(1, 100), "offset": integer(0, 1000000) },
    help: "organize --inspect | --prepare 操作数组JSON文件或- | --plan 计划或预演文件或- [--dry-run] | --receipt ID或latest [--limit 数量 --offset 偏移]\n[{\"operation\":\"move\",\"path\":\"/草稿/课程.md\",\"to\":\"/已发布/课程.md\"}]\n清单为 1–200 项 JSON 数组。move 用 path 和 to 指定完整路径，mount 用 name 和 path，unmount 只需 path。\n用 --prepare 清单.json --out 计划.json 读取基线并预演，按 index 和 nextOffset 核对所有路径变动。用 --plan 计划.json 提交，沿用原基线。每条父子关系影响同一父胶囊的全部入口。结果未知先查 --receipt，不能自动重放。",
  },
  ],
};
