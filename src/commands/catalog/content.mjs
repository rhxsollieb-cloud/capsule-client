import { text, flag, integer, requiredText, version } from "./options.mjs";

export const group = {
  id: "content", title: "正文与原件",
  commands: [
  {
    name: "work", arity: [1,3], handler: "work",
    options: { file: text, project: text, id: text, fresh: flag, history: flag, limit: integer(1, 100), offset: integer(0,1000000), concurrency: integer(1,4) },
    help: "work read|stat 名称 [条目] [--fresh] | submit 名称 --file 请求.json或- | status [名称] [--id 编号] [--history] | flush [--concurrency 2] | wait|inspect|recover 编号 [条目] | resolve 编号 --file 请求.json或-\n共享工作副本。可指定 --project 工程。submit 提交 revision 和 changes 数组，本地落盘即返回。wait 等服务端确认，结果未明请用原编号查询。详见 docs/working-copy.md。",
  },
  {
    name: "entries", arity: [1,1], handler: "capsule",
    options: { "directory": text, "limit": integer(1, 100), "offset": integer(0, 1000000) },
    help: "entries 名称 [--directory 相对目录] [--limit 数量] [--offset 偏移]\n仅列胶囊内部文件，Markdown 包含 README.md 和可选的 assets/ 附件。查看虚拟下级用 ls /父路径，路径未知先用 where 名称。默认平铺，--directory= 列根层，--directory assets 列该目录直属文件及子目录。续页核对 commit。",
  },
  {
    name: "read", arity: [1,2], handler: "capsule",
    options: { "from": integer(1, Number.MAX_SAFE_INTEGER), "around": integer(1, Number.MAX_SAFE_INTEGER), "anchor": text, "limit": integer(1, 10000) },
    help: "read 名称 [相对路径] [--from 行号 | --around 行号 | --anchor ID] [--limit 行数]\n单文件直接读取自身，markdown 默认 README.md、html 默认 index.html、code 默认 SKILL.md、files/database 默认说明.md。\n查看第 99 行及上下各 3 行用 --from 96 --limit 7。--around 和 --anchor 从 Markdown 安全起点向后读，保留代码块和表格，不保证包含上文。三种定位方式互斥。\n支持超过 1 MiB 的 UTF-8 正文。默认 80 行、最多 10000 行，JSON 预算可能提前分页，按 lines.nextLine 续读并核对同一 token。完整原件用 get 名称 [内部路径] 新文件，单行过大明确失败，避免把摘录当全文写回。",
  },
  {
    name: "edit", arity: [0,2], handler: "edit",
    options: { "old-text": text, "new-text": text, "all": flag, "token": text, "dry-run": flag, "description": text, prepare: text, plan: text },
    help: "edit --prepare 修改清单.json或- [--out 预演.json] | --plan 预演.json或-\n[{\"name\":\"课程.md\",\"replacements\":[{\"oldText\":\"旧名\",\"newText\":\"新名\",\"expected\":2}]}]\nedit 名称 [内部路径] --old-text 原文 --new-text 新文 [--all] [--description 简述] (--dry-run [--token 当前token] | --token 当前token)\n单篇省略路径时编辑统一详述，可同次更新简述。预演返回 token 和匹配数，多处替换用 --all。\n批量修改用 --prepare 清单.json --out 计划.json，每个胶囊一个 UTF-8 原件，可用 entry 指定内部路径。expected 是预期出现次数，默认 1。预演 canApply 为 true 后用 --plan 计划.json，沿用原版本逐个提交。",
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
    help: "query 名称 [--sql SQL --params JSON] [--text 文本 --entry 相对路径] [--limit 数量 --offset 偏移]\n检索单个胶囊的文本或只读查询 SQLite，参数采用 JSON 数组或对象。跨文档查正文用 search /父路径 --text 关键词。",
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
    help: "put 名称 [相对路径] 本地文件 --token 当前token\nMarkdown 附件要写明 assets/ 下的路径，例如 put 课程.md assets/说明.txt ./说明.txt --token TOKEN。省略内部路径会替换 README.md。\n单文件省略相对路径，html、code 省略时替换默认正文。files/database 需指定相对路径。用 stat 名称 获取当前 token，上传后使用新版本。多个附件用 put-batch。",
  },
  {
    name: "put-batch", arity: [1,1], handler: "putBatch",
    options: { file: requiredText, token: text, "dry-run": flag, atomic: flag, plan: text },
    help: "put-batch 名称 --file 清单.json或- ([--atomic] --dry-run [--out 预演.json] | --plan 预演.json | [--atomic] --token 原版本)\n[{\"local\":\"说明.txt\",\"remote\":\"assets/说明.txt\"}]\n相对源路径以清单目录为准，标准输入以当前目录为准。默认逐文件提交，--atomic 在一次 Git 提交中写入同一胶囊的非媒体小文件，限 files、code、markdown、html，含编码的请求最多 1 MiB。\n保留名称和 --file，用 --plan 预演.json 沿用预演版本和提交模式。校验本地路径、目标、大小和修改时间，不保存文件快照。也可手动传 --token 并沿用原 --atomic 选项。自动获取并续租，结束立即释放。已有 --lease 由调用者维护。首次失败停止，先核对回执再继续。",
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
