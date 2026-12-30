import { text, flag, integer, requiredText, version } from "./options.mjs";

export const group = {
  id: "capsules", title: "胶囊与身份",
  commands: [
  {
    name: "list", arity: [0,0], handler: "capsule",
    options: { "query": text, "kind": text, "limit": integer(1, 100), "offset": integer(0, 1000000) },
    help: "list [--kind 类别] [--query 文本] [--limit 数量] [--offset 偏移]\n在当前库全局查询可见胶囊概要，含未挂载胶囊。查看直属下级用 ls /父路径，按名称查路径用 where 名称。单文件为text/image/audio/video/excel/word/file，目录为markdown/html/files/database/code。",
  },
  {
    name: "create", arity: [1,1], handler: "capsule",
    options: { "description": text, "body": text, "kind": text, "into": text },
    help: "create 名称 [--into 父虚拟路径] [--kind 类别=text] [--description 简介] [--body 本地文件]\n名称全库唯一，.md 原样保留，不自动添加或推断类型。markdown 正文为 README.md，html 为 index.html，code 自动创建 SKILL.md 和 scripts/cli.mjs。\n新建下级用 create 课程笔记.md --kind markdown --into /课程。--into 先核对父路径，再创建并挂载到父胶囊所有入口，根路径用 /。省略时只创建。两次写入独立，挂载失败先用 where 名称 核对，确认缺失后只补 mount，勿重复创建。",
  },
  {
    name: "import", arity: [2,2], handler: "import",
    options: { kind: text, description: text },
    help: "import 本地目录 新cap名称 [--kind markdown|html|files|code --description 简述]\n一次流式归档导入全新cap并形成初始提交，不覆盖名称、不自动挂载。markdown为README.md+assets/，html为根目录index.html和页面资源，files为说明.md+assets/，code为完整Skill目录。导入不执行代码。拒绝链接、运行目录和凭据文件。使用系统或Git for Windows附带的tar；未知结果先查目标和eventId，不重放。",
  },
  {
    name: "import-batch", arity: [1,1], handler: "importBatch",
    options: { "dry-run": flag, "verify": flag },
    help: "import-batch 清单JSON文件或- [--dry-run] [--verify]\n[{\"file\":\"价格表.txt\",\"kind\":\"text\",\"name\":\"价格表.txt\",\"path\":\"/课程/价格表.txt\"}]\n清单为 1–100 项 JSON 数组，每项含 file 或 directory、name 及可选 kind、description、path。默认 markdown，不按扩展名推断。目录型文件集合用 kind 为 files，HTML 单页或目录用 html。父路径须已存在或排在子项之前。\n--dry-run 只预演，退出码 0 表示预演完成，须核对 canApply 和逐项状态。正式导入按序创建新胶囊并按 path 挂载，拒绝覆盖。--verify 用 HEAD 核对单文件原件，目录使用归档校验。首次失败停止，保留逐项回执。",
  },
  {
    name: "copy", arity: [2,2], handler: "copy",
    options: { "token": version, "into": text },
    help: "copy 源名称 副本名称 --token 源token [--into 父虚拟路径]\n复制已保存的正文和附件为独立副本。只需源读取权限，单文件保留扩展名。副本默认 edit，不继承历史、权限或挂载。\n可用 --into /父路径 在复制后挂载副本，省略时只复制。两次写入独立，结果未知先查副本及原事件。已复制时用 where 核对，确认缺失后只补 mount。",
  },
  {
    name: "stat", arity: [1,1], handler: "capsule",
    options: { "commit": text },
    help: "stat 名称 [--commit 提交号]\n取得当前概要与token，或读取指定提交的历史元数据。",
  },
  {
    name: "update", arity: [1,1], handler: "capsule",
    options: { "description": { ...text, required: true }, "token": version },
    help: "update 名称 --token 当前token --description 简介\n保存简述并形成对应提交。使用 --description= 清空简述。",
  },
  {
    name: "rename", arity: [0,2], handler: "management",
    options: { "dry-run": flag, "into": text, "plan": text, "token": text, "mounts-token": text },
    help: "rename 旧名称或虚拟路径 新名称 [--into 目标父路径] --dry-run [--out 预演文件]\nrename --plan 预演文件或-\nrename 旧名称或虚拟路径 新名称 [--into 目标父路径] --token 实体token --mounts-token 挂载范围token\n管理员及具有全部受影响位置编辑权的编辑者可原地重命名，同步更新全部挂载及其子路径。--into仅限管理员，需要原精确虚拟路径，同时变更直接父级，影响源和目标父胶囊的全部入口。预演可保存并直接提交，沿用原实体和挂载范围版本。结果未知时先核对新名称和原事件。",
  },
  {
    name: "removal", arity: [1,1], handler: "management",
    options: {  },
    help: "removal 名称\n预览整个胶囊清除范围，取得当前token、mountsToken、所有挂载与阻止原因。",
  },
  {
    name: "delete", arity: [1,1], handler: "management",
    options: { "token": version, "mounts-token": requiredText, "timeout": integer(1, 86400) },
    help: "delete 名称 --token 当前token --mounts-token 挂载版本 [--timeout 秒=1800]\n清除整个胶囊及其全部挂载，加入持久事件队列并等待终态。清除后不能回撤；超时保留事件ID，不能自动重放。",
  },
  ],
};
