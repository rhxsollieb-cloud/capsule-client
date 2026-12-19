import { text, flag, integer } from "./options.mjs";

export const group = {
  id: "mounts", title: "位置组织",
  commands: [
  {
    name: "ls", arity: [0,1], handler: "mounts",
    options: { "limit": integer(1, 100), "offset": integer(0, 1000000) },
    help: "ls [虚拟路径=/] [--limit 数量] [--offset 偏移]\n列出当前路径的直属子项。同一父胶囊的所有入口共享下级。",
  },
  {
    name: "mount", arity: [2,2], handler: "mounts",
    options: { "dry-run": flag },
    help: "mount 名称 虚拟路径 [--dry-run]\n新增父子挂载，末段等于胶囊全名。已有下级会在目标父胶囊所有入口显示。预演列出目标的其他可见路径 targetAliases。",
  },
  {
    name: "position", arity: [1,1], handler: "mounts",
    options: {  },
    help: "position 虚拟路径\n取得当前路径子树、位置 token 及同一父子挂载的其他可见入口 aliases。",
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
    help: "organize --inspect | --prepare 操作数组JSON文件或- | --plan 计划或预演文件或- [--dry-run] | --receipt ID或latest [--limit 数量 --offset 偏移]\n操作按父子关系生效，覆盖同一父胶囊的全部入口。--prepare读取当前基线并预演，按页核对所有路径变动。用--out保存后交给--plan提交，沿用原基线。结果未知先查receipt，不能自动重放。",
  },
  ],
};
