import { text, flag, integer, requiredText, version } from "./options.mjs";

export const group = {
  id: "content", title: "正文与原件",
  commands: [
  {
    name: "entries", arity: [1,1], handler: "capsule",
    options: { "directory": text, "limit": integer(1, 100), "offset": integer(0, 1000000) },
    help: "entries 名称 [--directory 相对目录] [--limit 数量] [--offset 偏移]\n默认平铺列出内部文件。--directory= 列根层，--directory assets 列该目录直属文件及子目录；续页核对commit。",
  },
  {
    name: "read", arity: [1,2], handler: "capsule",
    options: { "from": integer(1, Number.MAX_SAFE_INTEGER), "around": integer(1, Number.MAX_SAFE_INTEGER), "anchor": text, "limit": integer(1, 10000) },
    help: "read 名称 [相对路径] [--from 行号 | --around 行号 | --anchor ID] [--limit 行数]\n单文件直接读取自身，markdown默认README.md、html默认index.html、code默认SKILL.md、files/database默认说明.md。around或anchor由服务端定位Markdown安全起点，保留代码块和表格，不逐页下载前文；三种定位方式互斥。支持超过1MiB的UTF-8正文；默认80行、最多10000行，实际JSON预算可能提前分页，按lines.nextLine续读并核对同一token；下载完整 JSON 清单或任意原件使用 get 名称 [内部路径] 新文件；单行过大明确失败，不把摘录当全文写回。",
  },
  {
    name: "edit", arity: [0,2], handler: "edit",
    options: { "old-text": text, "new-text": text, "all": flag, "token": text, "dry-run": flag, "description": text, prepare: text, plan: text },
    help: "edit --prepare 修改清单.json或- [--out 预演.json] | --plan 预演.json或-\n清单每个cap指定一个UTF-8原件及多条字面替换。预演核对匹配次数；提交沿用原版本并逐cap返回回执。\nedit 名称 [内部路径] --old-text 原文 --new-text 新文 [--all] [--description 简述] (--dry-run [--token 当前token] | --token 当前token)\n省略路径编辑统一详述，可同次更新简述；显式路径编辑原生文本。预演只读，返回范围、token与匹配数；正式替换须提交原token。0匹配不写入，多匹配需要--all。",
  },
  {
    name: "details", arity: [1,1], handler: "details",
    options: { "from": integer(1, Number.MAX_SAFE_INTEGER), "around": integer(1, Number.MAX_SAFE_INTEGER), "anchor": text, "limit": integer(1, 10000) },
    help: "details 名称 [--from 行号 | --around 行号 | --anchor ID] [--limit 行数]\n分页读取cap详述及来源。text、markdown、html、code 复用默认正文，files/database 使用说明.md。正文可按 around 定位，anchor 仅限 Markdown。单文件媒体使用顶层元数据详述，仅支持 from/limit。",
  },
  {
    name: "write-details", arity: [1,1], handler: "details",
    options: { "file": requiredText, "description": text, "token": version },
    help: "write-details 名称 --file UTF-8文本文件 --token 当前token [--description 简述]\n经统一详述接口保存，最多1MiB。提供简述时与详述在同一版本事务中写入。",
  },
  {
    name: "query", arity: [1,1], handler: "data",
    options: { "sql": text, "params": text, "text": text, "entry": text, "limit": integer(1, 100), "offset": integer(0, 1000000) },
    help: "query 名称 [--sql SQL --params JSON] [--text 文本 --entry 相对路径] [--limit 数量 --offset 偏移]\n通过同一接口查询SQLite或检索实际文本文件。SQLite查询只读，参数采用JSON数组或对象。",
  },
  {
    name: "write", arity: [1,1], handler: "data",
    options: { "sql": text, "params": text, "file": text, "entry": text, "body": text, "token": version },
    help: "write 名称 --token 当前token [--sql SQL --params JSON | --file statements数组文件 | --body 文本文件 --entry 相对路径]\n统一文本写入或SQLite事务写入，成功形成一次提交。",
  },
  {
    name: "get", arity: [2,3], handler: "data",
    options: {  },
    help: "get 名称 [相对路径] 目标文件\n单文件省略相对路径，html、markdown、code 省略时获取默认正文。流式获取原件并拒绝覆盖已有目标，数据库媒体路径使用media/文件名。",
  },
  {
    name: "put", arity: [2,3], handler: "capsule",
    options: { "token": version },
    help: "put 名称 [相对路径] 本地文件 --token 当前token\n单文件省略相对路径，html、markdown、code 省略时替换默认正文。files/database 需指定相对路径。流式上传原件并生成提交。",
  },
  {
    name: "put-batch", arity: [1,1], handler: "putBatch",
    options: { file: requiredText, token: text, "dry-run": flag, atomic: flag },
    help: "put-batch 名称 [--atomic] --file 清单.json或- (--dry-run | --token 预演版本)\n--atomic 将小文件清单写入一次 Git 提交，限非媒体 files、code、markdown、html，含编码的请求最多 1 MiB。默认将 [{local, remote}] 逐文件提交到同一目录型 cap。相对源路径以清单目录为准，标准输入以当前目录为准。自动获取并续租，占用结束立即释放；使用已有 --lease 时由调用者续租与释放。首次失败停止，返回已完成条目和最后确认的 token，先核对失败项再继续。",
  },
  {
    name: "remove-entry", arity: [2,2], handler: "capsule",
    options: { "token": version },
    help: "remove-entry 名称 内部条目 --token 当前token\n删除内部文件并生成提交。",
  },
  {
    name: "preview", arity: [1,2], handler: "preview",
    options: {  },
    help: "preview 名称 [相对路径]\n只读提取 .docx 正文与表格、.xlsx 工作表。最大 16 MiB 原件，最多 8 张表、每表 200 行与 30 列；保留提交号与截断提示，公式不执行。",
  },
  ],
};
