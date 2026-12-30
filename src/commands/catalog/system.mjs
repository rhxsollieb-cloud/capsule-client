import { text, flag, integer } from "./options.mjs";

export const group = {
  id: "system", title: "发现与诊断",
  commands: [
  {
    name: "run-space", arity: [0, 0], handler: "runSpace", offline: true,
    options: { apply: { ...text, nonempty: true } },
    help: "run-space [--apply 预览标识]\n预览本机可回收的重复运行副本。仅处理与同一提交逐件匹配的旧成功副本，保留最新成功副本、日志和产出。确认时传入预览返回的 token。",
  },
  {
    name: "cache", arity: [0, 0], handler: "cache", offline: true,
    options: { "limit-gb": integer(0, 1000000), "move-to": { ...text, nonempty: true },
      "reset-location": flag, clear: flag, "dry-run": flag, revision: integer(1, Number.MAX_SAFE_INTEGER) },
    help: "cache [--limit-gb 整数 | --move-to 绝对目录 | --reset-location | --clear] [--dry-run] [--revision 预览版本]\n管理本机原件及 Skill 派生缓存，共享默认 100 GB。byCategory 按文件类型列出用量。0 清空并停用，--clear 保留上限。迁移需新目录或专用空目录，复制校验后切换。操作前可用 --dry-run 预览影响。",
  },
  {
    name: "client-updates", arity: [0, 0], handler: "clientNotices", options: { after: { ...text, nonempty: true } },
    help: "client-updates [--after 上次收到的完整提交号]\n读取知识库推送的客户端版本。指定 --after 时可等待约 20 秒，新发布会提前返回。此命令只读，安装仍用 self-update。",
  },
  {
    name: "self-update", arity: [0, 0], handler: "clientUpdate", offline: true, options: { check: flag },
    help: "self-update [--check]\n检查或更新本机客户端。仅快进官方 Git 主分支，--check 只检查版本。运行中的工作台在下次启动时更新。",
  },
  {
    name: "activity", arity: [1, 1], handler: "activity",
    options: {},
    help: "activity 名称\n只读查询胶囊当前编辑会话、排队/处理中事件与Office状态，不注册或发送心跳。count为编辑会话数，不是人数；占用仅提示，不是排他锁，保存仍需核对原token。",
  },
  {
    name: "guide", arity: [0, 1], handler: "guide", offline: true,
    options: { from: integer(1, 1000000), limit: integer(1, 200) },
    help: "guide [data|cli|skills|skill-sdk] [--from 行号 --limit 行数]\n离线读取随包说明。data 为数据规范，cli 为日常及批量操作，skills 为 Skill 格式，skill-sdk 为远程开发、内部库和缓存。无主题列索引，默认 60 行，最多 200 行，按 lines.nextLine 续读。",
  },
  {
    name: "paths", arity: [0, 0], handler: "paths",
    options: {},
    help: "paths\n离线只读显示本机工作区、数据库、缓存、运行与skill位置，不建目录、不联网；远端原件仍通过统一API取用。",
  },
  {
    name: "health", arity: [0,0], handler: "health",
    options: {  },
    help: "health\n检查服务端协议和状态。",
  },
  {
    name: "doctor", arity: [0,0], handler: "doctor",
    options: {  },
    help: "doctor\n检查本地 Node、Git 和配置，不联网安装依赖。",
  },
  {
    name: "overview", arity: [0,0], handler: "discovery",
    options: {  },
    help: "overview\n只读取得知识库cap、类别、挂载和事件概况，不展开正文。",
  },
  {
    name: "search", arity: [0,1], handler: "discovery",
    options: { "kind": text, "query": text, "text": text, "limit": integer(1, 100), "offset": integer(0, 1000000), "scan-all": flag },
    help: "search [虚拟路径或概要关键词] [--kind 类别 --query 概要文字 --text 正文文字 --limit 数量 --offset 偏移 --scan-all]\n跨文档查正文用 search /父路径 --text 关键词。--query 只查概要。matches 每条表示一行，line 是行号，column 是摘录起始列，matchColumn 是该行首次命中列，均从 1 开始，列按 UTF-16 计数。\n按虚拟范围去重，total、offset、nextOffset 按候选胶囊计数，scanned 表示扫描范围。--scan-all 在页数和输出预算内自动续页。未完成时按 nextOffset 继续，检查 incomplete、matchesTruncated 和 positionsTruncated。预算不足可减小 --limit 或使用 --out。",
  },
  ],
};
