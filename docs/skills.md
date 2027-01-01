# 代码 Skill 与本机协作

远程开发、内部库与原件缓存见 [远程 Skill 开发 SDK](skill-sdk.md)。在客户端执行 `capsule guide skill-sdk --limit 150 --raw` 可离线读取完整说明与示例。

新建 Node.js Skill 可用 [`createSkillClient`](skill-sdk.md#统一内容接口) 在同一实例里读取目录、文字和原件，提供媒体预览，按需生成可回收的派生内容。它与 CLI 共用本机缓存和容量管理。适合浏览的权限窗口最长为 60 秒，下载和编辑前应即时核验。

## 本机 SDK 与按需附件

本机 Skill 在本机执行，工作文件、任务和结果由本机管理。读取知识库里某个文件不要求开通内部库。通过 `CAPSULE_CLIENT_CLI` 入口加载客户端提供的两个方法。

- 外部规范文档用 `readSkillContent(胶囊名称, 原生路径)` 读取所需附件，保存回执中的 commit、entry 和文档名。调用时省略 scope。
- 本 Skill 随包资源用 `readSkillAsset(代码根目录, 原生路径)` 取得 Buffer。普通本地文件直接读。云媒体按需验证当前 Cap、提交、原件长度、Git 对象标识和 SHA-256，并复用本机原件缓存。该方法的上限是 16 MiB，大文件另用 get 流式读取并核验版本。

若代码胶囊含云媒体，在确认所有相关读取点都支持按需取件后，将以下字段加入 SKILL.md 的 YAML 头。

```yaml
metadata:
  capsule-media: lazy-v1
```

仅在服务端明确要求云媒体协议时，客户端为 code 胶囊重新请求带引用的 Git 包，并核对精确提交上的声明。快照和工作目录保留原始引用。未声明的 Skill 继续使用完整下载。文件校验不符或权限失效时停止。不要把引用文件本身当成媒体。示例适用于 scripts 下的模块。

```js
import { fileURLToPath, pathToFileURL } from "node:url";
const sdk = await import(pathToFileURL(process.env.CAPSULE_CLIENT_CLI).href);
const root = fileURLToPath(new URL("../", import.meta.url));
const bytes = await sdk.readSkillAsset(root, "assets/sample.wav");
```

客户端run仅接受code类别的Skill。它沿用Agent Skills的SKILL.md说明形式，并增加胶囊客户端的版本、固定CLI和可选本机协作约定。格式、服务端校验与显式转换以[服务端API契约](../../capsule-server/docs/api.md)为准，普通files中的代码仍作为内容管理。本页可通过`capsule guide skills`离线渐进查询，数据模型见`capsule guide data`。

开发新 Skill 或接入旧工具时，请先看[本地与远程开发](#本地与远程开发)。两种模式共用命令、通道和 SDK。

## 与常规Agent Skill的关系

[Agent Skills规范](https://agentskills.io/specification)要求SKILL.md，脚本是可选资源，不强制统一CLI、Git或UI。胶囊Skill在此说明形式之上增加以下宿主约定：

| 方面 | 胶囊Skill约定 |
| --- | --- |
| 身份 | 顶层cap名称全库唯一，可为中文；SKILL.md的name是小写字母/数字/连字符标识，两者分别使用 |
| 数据所有权 | 每个code cap拥有独立内容与Git，不共享其他cap文件，不另放cap.json/skill.json/登记库 |
| 可执行入口 | 必需scripts/cli.mjs，固定Node.js 24或以上启动，可调用其他语言与本机工具 |
| 协作入口 | scripts/ui.mjs 可选。选中 Skill 节点会在本机启动或复用页面，右侧内容区直接显示 |
| 版本 | 更新原cap产生新commit；客户端同步并核验精确提交，运行记录包含实际commit |
| 状态 | 代码版本与本机持久状态分开，CLI/UI通过CAPSULE_SKILL_STATE共享后者 |
| 升级 | 工作台点「更新并重载」，或保存修改后执行 `skill-reload 名称`。待核对的会话须先确认旧进程已关闭 |

cap名称不要求等于frontmatter的name，客户端物理工作区目录也不以该name命名。传统规范要求技能目录名与name一致；若将内容交给其他Skill宿主，应另按该name组织目录并核对其要求。当前没有自动导出/安装到其他Agent的命令，也不把普通Skill目录原样导入就宣称可运行。

两种说明字段也不同：顶层cap.description是最多180字符的全库简述；SKILL.md的description是最多1024字符、用于说明Skill何时使用的元数据。code的完整详述就是SKILL.md，不在顶层重复保存一份正文。

```text
SKILL.md            # YAML frontmatter: name、description；正文说明何时及如何使用
scripts/cli.mjs     # 必需，独立 CLI
scripts/ui.mjs      # 可选，本机协作页面的启动器
```

无需 cap.json、skill.json 或 cap 内登记库。原生工程文件、资源与依赖配置可按 Skill 的实际需要组织。当前稳定启动入口是 Node.js 24；CLI 和 UI 启动器可调用本机其他语言、框架和系统工具，不限于内置模块，客户端不自动安装依赖。

## CLI 与注册通道

不需要人机协作的 Skill 直接使用独立 CLI，不启动页面或图形进程。`run`仍先读取服务端提交、同步精确版本并创建隔离运行快照，输出与实际提交写入客户端 SQLite。

```sh
node src/cli.mjs run 工具名称 -- 参数
node src/cli.mjs skill-register 工具名称
node src/cli.mjs skill-status 工具名称
node src/cli.mjs skill-start 工具名称
node src/cli.mjs skill-reload 工具名称
node src/cli.mjs skill-stop 工具名称
```

## 本机委派接口

CLI 先通过 `GET /ui/session` 核对服务端地址和本机连接标识，再向 `POST /ui/action` 发送调用方 Bearer 凭据、`X-Capsule-Server`、`X-Capsule-Connection` 和本机会话头。委派仅支持 `skill-register`、`skill-status`、`skill-start`、`skill-reload`、`skill-stop`。这些操作均以调用方身份核对目标 cap。其他本机 API 收到委派标记时返回 403。普通内容与管理自动化使用统一服务端 API。

维护入口在 `src/ui/skill-delegation.mjs`。该模块声明委派操作及允许字段，工作台参数校验与委派鉴权共用这份声明。增加 Skill 操作时，在对应的本机管理服务实现行为，并覆盖调用方身份与 cap 可见性的测试。

CLI 默认连接 `http://127.0.0.1:5183`。设置 `CAPSULE_UI_PORT` 时跟随对应端口，也可用 `CAPSULE_CLIENT_URL` 指定工作台根地址。工作台进程提供该接口。独立的 `run` 直接运行 Skill CLI。

人和Agent通过相同用户名密码登录，Agent用CLI login或读取同一配置已有会话；非交互从--password-file文件或-读入密码，不传明文密码argv。前端和Agent CLI默认共享12小时会话及账户权限，run的远端查询和审计使用该身份。身份切换会停止工作台管理的Skill页面；连接、会话保存与草稿规则见[登录说明](login.md)。Skill可读及可运行范围仍由对应身份权限判断，cap统一按非管理员read/edit/none判断，源可读即可下载或复制，none不可读取；权限不是按员工单独设置。

注册只同步、验证并登记，不执行UI。登记位于顶层client.sqlite；每个服务端/cap有独立本机目录，版本snapshot、可安装依赖的work副本和持久state分别管理。同提交并发准备由版本发布锁保护，复用已发布工作区；跨版本不会覆盖旧work中的本机修改。物理布局和缓存失败处理见[客户端架构](architecture.md#同步与运行)。

查询分三层：`guide skills`离线解释宿主约定，`details 名称`从服务端按行读取该Skill的SKILL.md，`skill-status 名称`经本机客户端查询登记提交、CLI路径与UI状态，并请求服务端当前概要判断升级。latestHasUI 标记服务端当前提交的入口，hasUI 对已注册 Skill 表示登记版本，对未注册 Skill 表示已发现的服务端版本。远端失败时status保留本机结果及serverError，已登记Skill的updateAvailable为null，不能据此确认最新。`help run --json`查询宿主命令参数；`run 名称 -- --help`会实际执行该Skill的CLI。

脚本可用 `capsule run 名称 --raw -- 参数` 直接接收 Skill 的 stdout 与 stderr。需保存完整运行回执时，在执行前指定 `--out 新文件.json`。

有旧版协作页且需保留草稿时，可用 `capsule run 名称 --isolated --raw -- 参数`。每次仍同步、校验服务端当前提交并记录执行结果。此选项把 `CAPSULE_SKILL_STATE` 定位到该 Skill 的 `cli-state/<提交号>`，同一提交的独立 CLI 复用该目录，不读取、复制或迁移页面状态，不更新 UI 登记。默认运行仍拒绝跨版本共用状态。此模式只隔离本机 Skill 状态，沿用同一身份、权限、原件缓存和共享库，远端写入照常生效。依赖旧页面的登录、选区或未提交输入时先保存并核对，不能用此选项替代。

run每次从精确提交创建独立运行work，不复用注册UI工作区中安装的依赖。依赖与本机工具按SKILL.md准备，客户端不自动安装。status对已登记Skill返回cli.command、entry、cwd、state；直接调用该路径时，需要使用对应cwd、显式设置CAPSULE_SKILL_STATE并自行核对环境与代码。这种调用绕过客户端的远端版本检查、工作区校验、环境过滤和运行日志链；需要这些检查时使用run。

## 生产日志

`capsule run 名称 --journal-cap 生产日志数据库 -- 子命令及参数` 将支持生产回执的工具关联到指定的 database 胶囊。工具在 `CAPSULE_PRODUCTION_RECEIPT` 指向的本次运行文件中写入一条 UTF-8 JSON 回执。查询和帮助可省略回执。客户端在子进程退出后校验回执，用当前用户身份、数据库内容 token 和参数化 SQL 写入 `production_events`。本机运行 ID 与业务事件 ID 都随运行结果返回。账户凭据由宿主保管。

回执限定 64 KiB，包含 `version: 1`、UUID `id`、`tool`、`action`、带时区的 `startedAt` 与 `finishedAt`、整数 `exitCode`、`details`，以及可选的剧集名 `episode`、工作上下文 `context`。详情字段限于模型、供应商、任务号和状态、时长、费用及币种、输入文件摘要、提示词指纹、输出文件名和计量数据。知识库可按剧集、工具、时间与任务筛选。

日志写入失败时保留子进程原退出码、回执和诊断，CLI 用非零状态提示 `logError.journal`。先按返回的服务端事件 ID 查询未知提交。修复时用 `capsule journal-replay 本机运行ID --journal-cap 生产日志数据库` 从原运行目录重放回执。相同事件 ID 和内容可重复交付，同 ID 内容冲突时事务回滚。该命令只补日志。

## 本机页面协议

选中有前端的 Skill 节点或调用 skill-start 时执行 scripts/ui.mjs，前端自托管在独立回环端口，框架、页面路由和其本机API由Skill自己维护。客户端不为Skill生成固定表单，也不把知识库HTTP入口复制进页面。

需要跨重载复用浏览器缓存的 Skill 可以在创建 HTTP 服务后调用 SDK 的 `listenSkillUI`。传入当前内部库的工作副本上下文。函数只在本机回环地址监听，在当前 Skill 状态目录按用户和内部库身份记住端口。端口被占用或不可用时自动申请新端口。使用返回的实际地址报告就绪。

```js
const { createSkillClient, listenSkillUI } = await import(process.env.CAPSULE_SKILL_SDK);
const client = createSkillClient({ scope: process.env.CAPSULE_SKILL_NAME });
const url = await listenSkillUI(server, await client.work.context());
```

入口页面与写接口仍应使用独立会话及 `no-store`。静态模块可使用内容摘要作为 ETag，响应设置 `private, no-cache` 并支持条件请求。SDK 的 `servePreview` 对带强 ETag 的完整预览在权限与版本核验通过后支持 304。媒体片段保留 Range 语义。调用 `work.read` 时传入 `reportSource: true` 可从带字节的结果读取 `source`，`cache` 表示使用本机副本，`network` 表示获取了远端正文。

启动器收到CAPSULE_SKILL_STATE、CAPSULE_SKILL_NAME、CAPSULE_SKILL_COMMIT及CAPSULE_SKILL_READY_FD。开始监听后向该文件描述符写一行JSON：

```js
import { writeSync } from 'node:fs';
writeSync(Number(process.env.CAPSULE_SKILL_READY_FD), JSON.stringify({ url: 'http://127.0.0.1:实际端口/' }) + '\n');
```

URL必须使用127.0.0.1或localhost、HTTP和明确端口，不能含用户名密码。就绪回执独立于stdout/stderr；15秒内没有回执、返回远端地址、页面不可访问或进程提前退出会停止本次启动并给出诊断。启动登记写入失败同样停止已创建的进程，保留原始错误及清理诊断。普通日志有界保留在本机登记记录。

run与UI启动器通过同一环境构造继承宿主环境，再移除CAPSULE_TOKEN、CAPSULE_LEASE_TOKEN和CAPSULE_ONLYOFFICE_JWT_SECRET；Windows 按环境变量名大小写不敏感地移除。这不是环境白名单，也不会移除其他任意密钥。run 和 UI 都会收到当前 Skill 名称、模式、状态目录、CLI 和 SDK 入口。两者也会收到精确提交 CAPSULE_SKILL_COMMIT。UI 额外收到就绪文件描述符。直接调用登记CLI不经过这层过滤。

客户端向 CLI 和协作页面提供 `CAPSULE_CLIENT_CLI`，值为当前安装的 Node CLI 绝对路径。需要读取独立知识文档时，可用 `process.execPath` 和独立参数启动该入口，通过当前用户的连接和读取权限获取指定胶囊的版本。

同一服务端/cap的注册、启动、重载和停止使用跨进程生命周期短锁，不同本机端口共享home也不能并发双启或覆盖lastSession；已运行页面不持续占锁。CAPSULE_SKILL_STATE为Skill自行管理的业务状态，多次CLI与协作页面并行读写须使用SQLite事务或细粒度原子协议，客户端不替任意Skill锁住整个state，详见[并发说明](../../capsule-server/docs/concurrency.md)。

选中 Skill 后，右侧内容区自动嵌入本机协作页。没有前端时直接渲染 SKILL.md。手动关闭后，当前视图的后台刷新会保持关闭；再次选中该节点可重新启动。切换节点只卸载页面。正常关闭客户端会关闭自己启动的UI进程树：POSIX 使用进程组的 SIGTERM/SIGKILL，Windows 使用系统 taskkill.exe /T /F。Windows 不提供等价的 SIGTERM 清理回调，Skill 应在每次确认保存时持久提交，不把业务保存仅放在退出处理器中。Skill页面拥有独立来源与自身前端策略，主工作台只额外允许回环HTTP frame，Office脚本来源与工作台自身脚本限制不变。

页面加载及工作台切换主题时，工作台向该 iframe 的准确来源发送 `{type: "capsule:theme", theme: "light" | "dark"}`。需要跟随主题的页面可监听 `message`，核对来源为回环 HTTP 工作台及 `event.source === window.parent` 后使用该值。

## Skill 共享工作区

提供独立内部库的服务端使用宿主 Skill 的名称定位工作区。命令前加 `--scope`，也可用 `--remote --scope`。例如在已登录的客户端中读取 Print Seed 的团队工作区：

```sh
capsule --scope "Print Seed" extensions
capsule --scope "Print Seed" list
capsule --scope "Print Seed" stat "Print Seed 共享工作区"
```

`extensions` 从 `GET /api/scopes/{宿主名称}` 取得宿主提交、权限和稳定身份 `incarnation`。Skill 连续调用时将该身份通过 `CAPSULE_SCOPE_INCARNATION` 传给后续带前缀的命令。未传时，客户端在本次命令开始时查询身份。内部库操作使用 `/api/scopes/{宿主名称}/…` 并发送和核对 `X-Capsule-Scope-Incarnation`。同名重建出现 `SCOPE_CHANGED` 时应停下并重新核对工作区。写入回执身份异常时先查原事件和版本，禁止自动重放。

内部库和外层复用同一份命令目录和执行逻辑。使用 `capsule --scope "Print Seed" help --json` 查看可用的通用命令，再用 `extensions` 查看宿主的自定义命令。原版本 token、租约和权限检查照常生效。`lease-acquire` 命令后的 `--scope content` 等仍指定编辑范围。查询当前账号的 `me` 始终使用外层身份接口。未支持的命令以及不支持作用域的服务端会返回错误，不会回退到外层同名胶囊。

内部库 `get` 每次都向服务端鉴权并核对内部库身份。小原件按服务端、宿主路径、`incarnation`、胶囊名和文件入口隔离缓存。服务端确认强 ETag 未变并返回 304 时，可复用本机字节。返回 200 时读取本次正文。内部库不读取外层同名原件或 Git 同步目录。详见[原件缓存与流量](content-cache.md)。

## Skill 内部胶囊

打开 Skill 时，文件源码通过标题菜单的文件概览或 `SKILL.md` 进入。Skill 可以在协作页面中声明内部胶囊栏。声明后，Skill 标题、注册和胶囊控件共用一行，右侧协作页从同一高度开始。可拖动栏位右侧的分隔线调整宽度，或在聚焦分隔线后按左右方向键。内部栏沿用知识树的单行列表、筛选、展开、分页和底部刷新。节点菜单提供属性和路径，Skill 可声明额外操作。使用 SDK 或 --scope 创建和编辑时，内容写入所选环境下该 Skill 独立的内部库。旧 Skill 的页面可以继续使用自己的存储适配器，原有数据需显式迁移。

Print Seed、品牌图文创作台和品牌图文采集与对比支持跨层定位。点「复制路径」，或在图库点图复制原件路径。将结果粘贴到外层知识库筛选框，按回车进入对应页面。也可粘贴到对应创作工具的侧栏或图库搜索框并回车。普通节点沿用原有路径。路径使用全局唯一名称和内部标识，省略父目录、商品信息、外链、凭据及本机位置。它仍可识别资源，请仅分享给需要的协作者。读取时沿用当前账户权限。

```sh
capsule locate '复制的完整路径'
capsule locate '复制的完整路径' --original ./新文件
```

品牌图文采集与对比直接展示图库，店铺和商品不再重复显示在内部胶囊栏。用「全部店铺」筛选后可复制店铺路径，在商品详情可复制链接路径。未收录图集的链接也能打开，复制的内部路径使用 `link-` 加 16 位十六进制标识。补入图集后原链接标识仍可定位，图片继续按编号和图集版本定位。旧客户端需要更新才能在外层识别新链接标识和使用仅定位模式。

在图库顶栏点「打开采集浏览器」可打开或切回独立的采集专用 Chrome 工作台。首次在专用窗口点「如何收集」配置登录和扩展。打开窗口不会启动采集。

「品牌图文创作台」与「Print Seed」使用相同的内部标识格式，工作区按 Skill 名称独立定位。请保留复制路径中的完整名称。创作台的三维图层用 `--original` 取得已保存的 PNG，继续编辑时用 `node src/cli.mjs run 品牌图文创作台 --raw -- scene3d read 工程ID 图层ID` 读取场景参数与版本。

品牌图文采集与对比的搜索图使用 S 编号（如 KB03-S01），与主图 M、详情 D/G、长图 L 共用图集版本。旧客户端需升级后才能在外层定位 S 编号。

命令会运行相应 Skill 的定位入口。默认回执仅含工具、标识、类型和是否有原件。加 `--original` 将经过校验的原件另存为新文件，回执增加字节数和 SHA-256。图片使用原始字节，HTML 使用模板源码。目录、工程、店铺、商品没有单一原件。图集版本或所附图片摘要不一致时停止，请重新核对。普通可编辑资源按当前版本打开。

提供内部侧栏的 Skill 可通过节点的 `locationKey` 提供受限标识，声明 `locate` 后接收 `{key}`，打开资源并返回 `{item}`。客户端只接受已登记的 `名称::/标识`，显式回车才定位。CLI 使用同一格式，提供者收到 `locate 标识 [--out 新文件]`。

品牌图文任务分配表支持定位到共享表中的单元格。悬停或用键盘聚焦，点右上角的复制按钮。把整条路径粘贴到外层知识库筛选框，按回车切到目标表、清除筛选并高亮目标格。路径包含简化表名、复制时的行列序号和列名、表标识与行列标识，不含单元格内容。行列从 1 开始计数。显示名称和序号只用于阅读，定位以当前内部库中的标识为准。目标移除时会提示重新复制。旧客户端需更新并刷新工作台。

```sh
capsule locate '品牌图文任务分配表::/任务分配表/R10C5-成品图片@main.10.5'
capsule run 品牌图文任务分配表 --raw --max-chars 200000 -- cell '品牌图文任务分配表::/任务分配表/R10C5-成品图片@main.10.5'
```

单元格的 `locate` 回执给出当前表名、行列序号及列名。使用 `cell` 获取已授权的本格文字和图片路径。图片可能有多张，不支持对格子直接使用 `--original`。

iframe 加载后，工作台发送 `{type:"capsule:internal:connect",version:1,supportsLocateOnly:true}`。当支持仅定位模式时，图库和表格可只声明 `locate`，不提供 `ls` 或 `list`，工作台不会为此新增侧栏。此模式的请求为 `{key}`，成功返回相同的 `{key}`。选择启用的 Skill 在核对来源和窗口后返回 `{type:"capsule:internal:declare",version:1,methods:[...]}`。声明随页面关闭或重载失效。双方使用 `{type:"capsule:internal:request",id,method,params}` 与 `{type:"capsule:internal:response",id,result}` 交换数据，失败用 `error` 字符串替代 `result`。`capsule:internal:refresh` 通知目录变化。

声明 `list` 的 Skill 可同时提供 `views:[{kind,label,icon?}]`。工作台在内部胶囊的视图菜单显示这些选项，选择后将对应的 `kind` 传给 `list`。可选的 `icon` 接受工作台内置图标名称，例如 `canvas`、`image`、`code`、`layers`，同时用于菜单项和同类型节点。省略或传入未知值时沿用该类型的默认图标。

内部节点也可提供 `icon`，例如 `image-sparkles` 或 `directory`。节点优先使用自己声明的有效预设，其次使用同类型视图的预设，最后使用 `kind` 的默认图标。视图菜单仍使用视图声明的图标。

| 方法 | 输入与结果 |
| --- | --- |
| `ls` / `list` | `ls` 接受 `path`，`list` 接受 `query`、`kind`。两者接受 `offset`、`limit`，返回 `items`、`total`、`nextOffset`。节点包含 `id`、`name`、`path`、`kind`、`description` 和 `hasChildren`，可声明 `icon`、`selectable`、`draggable`、`exportable`。自定义 `kind` 可继续使用通用文件图标。 |
| `open` / `create` / `move` | `open` 接受选中的节点描述。`create` 接受 `{target}`，由 Skill 提供实际创建交互。`move` 接受 `{item,target}`，在同一个 Skill 内操作。`open` 和 `move` 可返回 `{item}`，供工作台同步选中位置。 |
| `action` | 可选。节点声明 `actions:[{id,label}]` 后，工作台把 `{item,actionId}` 交给 Skill 处理。 |
| `drop-target` / `place` | 可选。拖到协作页面时，宿主交给 Skill iframe 内的落点坐标。`drop-target({point})` 把它转换为 `import` 的目标，返回空值时结束拖放。`place({item,point})` 用现有内部节点完成放置。 |
| `accept` | 可选。`accept({source,target})` 在下载前检查已核对版本的来源。单原件的 `source` 可包含 `filename`、`mime` 和 `size`。返回 `{accepted,reason?}`，`reason` 可显示在工作台。 |
| `import` | 接受 `{source,file,target}`。`source` 含名称、类别、简介和提交。`file` 是工作台从该版本读取的 `File`，文件集合和数据库提供来源描述。Skill 决定导入、转换或拒绝。 |
| `export` | 接受 `{item}`，返回 `{name,kind,description,file}`。Skill 将自定义节点转换为标准胶囊可收录的单原件、Markdown 正文或 HTML 入口页。工作台打开「发布副本」表单，用户提交后才新建外层胶囊。 |
| `prepare-leave` | 可选。工作台在切换节点、打开源码、关闭或更新重载页面时传入 `{reason}`，值为 `switch`、`source` 或 `close`。更新重载沿用 `close`。Skill 返回 `{allowed}`，可要求用户先在页面内保存或放弃草稿。 |

声明后，Skill 可发送 `{type:"capsule:internal:state",dirty,active?}` 同步未保存状态和当前节点。`dirty` 为布尔值。`active` 可传节点描述或 `null`，省略时保留原选中项。

工作台通过一次性票据和当前登录身份读取外层来源，把原件和来源版本交给 Skill。协作页也可读取拖拽数据的 `application/x-capsule-external` 并发送 `{type:"capsule:internal:drop",ticket,target}` 自行提交落点。内部行拖入自家页面时，`application/x-capsule-internal-node` 提供节点标识，Skill 负责落点和后续操作。跨内外边界交接副本，原胶囊继续由其所在层管理。

## 启动和状态

固定入口均通过当前 Node 可执行文件直接启动，Windows 无需 bash，fd 3 的就绪协议不变。客户端不把 .cmd/.bat 当作可直接执行的程序，也不自动拼接 shell 命令；Skill 需要其他本机工具时应声明平台依赖并自行采用安全的独立参数调用。PowerShell、路径与安装说明见[Windows 使用说明](windows.md)。

图形工作台在 Skill 标题旁显示本机注册入口。可在此注册和查看已登记版本。启动或关闭、运行 CLI、查看 SKILL.md 等操作沿用标题菜单。仅有 CLI 的 Skill 直接呈现说明正文。

## 共享状态与升级

同一个环境和 Skill 的 CLI 与 UI 共享本机 CAPSULE_SKILL_STATE。缓存、依赖、个人草稿可存放于此。多人共同编辑的内容通过内部库保存，写入需核对版本。代码快照与业务内容独立。

工作台在 Skill 区域上方显示本机和服务端的提交号。新提交不会打断当前页面。保存修改后，在提示条或标题菜单点「更新并重载」。页面可以通过 `prepare-leave` 拒绝关闭。只报告 `dirty` 的页面须先清除未保存状态。工作台会核对点击时的 `sessionId` 和 `latestCommit`，会话或目标版本变化时请重新查看提示。

- 已关闭页面可点「更新并启动」。新版只提供 CLI 时，运行中显示「关闭并更新」，未运行时显示「更新本机版本」。
- 命令行用 `capsule skill-reload 名称`。它只重启本工作台正在运行且版本落后的页面，未启动时只更新注册。版本一致时保留原会话。CLI 无法询问浏览器草稿，请先在所有打开该 Skill 的窗口保存修改。其他窗口若报告有草稿，工作台会保留其页面供备份，旧进程关闭后可能无法继续保存。
- 本机客户端在同一生命周期锁内同步精确提交、核验已登记的工作区并准备新版，成功后才停止旧进程、切换登记并按需启动。下载或校验失败会保留原页面。若新进程启动失败，检查提示和新版依赖，再从标题菜单启动协作页面。命令超时先用 `skill-status` 核对结果。
- 注册、重载和启动逐文件核对 work 中的受管代码与 snapshot，发现本机修改就停止并保留文件。非受管依赖可保存在 work，snapshot 须保持干净。普通注册与 `run` 仍拒绝在旧页面活跃或待核对时混用不同提交。`run` 使用独立副本。

同机多个工作台使用同一配置、服务器和员工身份时，可通过启动进程对随机挑战的签名确认活跃页面并直接嵌入。其他工作台可收起页面，结束进程由启动它的工作台负责。旧版登记或失联进程继续显示待核对。正常关闭有完整停止链；强制杀死客户端或系统异常后的旧UI不被新进程盲目按旧PID终止，status会显示未知会话，应先核对并关闭旧本机进程，再使用skill-stop重置旧登记；旧页面仍可访问时拒绝重置，不按旧PID盲目终止。运行内容不承担生产级进程托管或沙箱隔离。

## 示例

[examples/quote-skill](../examples/quote-skill/SKILL.md)是自包含报价示例。CLI与UI共享运行区SQLite；页面保留未提交输入，Agent的CLI更新通过轮询可见，写入核对状态版本。无需UI时仍可独立执行CLI。

旧演示脚本的环境入口仅作兼容或维护用途，例如`node --env-file=受保护配置文件 scripts/skill-demo-seed.mjs`；不要求普通员工编辑环境文件。此脚本只创建缺失的“报价协作 Skill”，已有同名cap会跳过，不覆盖用户修改；也可直接选中节点进入页面。

## 本地与远程开发

`--local` 使用独立开发库，`--remote` 使用已配置的团队服务。省略时读取 `CAPSULE_SKILL_MODE`，未设置时默认远程。命令行前缀优先。两种模式的代码都在本机运行，切换只改变数据来源和运行目录，无法连通时会报错。团队库写入会直接影响同事可见的内容。

使用 Node.js 24 及以上和 Git。本地模式还需要已安装依赖的同级 `capsule-server` 源码，也可用 `CAPSULE_SERVER_ROOT` 指向该仓库。开发库位于客户端 home 的 `development` 子目录。通过 `capsule --local paths` 查询实际位置。开发服务只监听本机回环地址，无需团队登录。依赖安装和业务脚本自身仍可能联网。

### 从空白工具开始

```sh
capsule --local create "画板示例" --kind code
capsule --local --scope "画板示例" extensions
capsule --local --scope "画板示例" create "笔记" --kind text
capsule --local --scope "画板示例" mount "笔记" "/笔记"
capsule --local --scope "画板示例" ls /
capsule --local run "画板示例" -- capsules ls /
```

新模板自带 `capsules` 子命令。所有符合约定的旧 Skill 均可直接用 `--scope`，保留原来的 `run 名称 -- 参数`、UI、脚本和已保存的内容。原来使用本机 SQLite 或独立共享库的工具需主动接入 SDK 才会改变保存位置。业务工具的协作和撤销规则由工具提供。

已有源码可以用以下方式在独立库首次导入。示例目录应包含 SKILL.md 和 scripts/cli.mjs，有 scripts/ui.mjs 时可预览页面。

```sh
capsule --local import ./my-skill "海报工具" --kind code
capsule --local run "海报工具" -- --help
capsule --local dev "海报工具"
```

`dev` 在前台输出本机地址。预览期间可开其他终端运行 CLI，按 Ctrl+C 停止页面。多个预览共用本地服务，最先启动的进程会等待其他使用者退出。需要跨命令续租时保持预览运行。单次命令退出后本地内容保留，服务端临时占用随进程结束。

确认代码和依赖清单后，首次发布用 `capsule --remote import ./my-skill "海报工具" --kind code`，已有同名工具用 `stat` 读取版本，再用 `put` 或 `put-batch` 提交指定修改。只提交获准共享的源码和资源。发布不会自动带上本地内部库、个人草稿、缓存或依赖。切换为 `--remote` 后可使用相同的 `run`、`dev` 和 `--scope` 命令。

### 内外胶囊共用的能力

外层和每个内部库通过同一个 createLibrary 创建服务实例。两者共用胶囊、目录、版本、事件、租约与导入逻辑。客户端共用 ApiClient、命令定义、参数校验、处理器和写后刷新。内部请求额外核对宿主和稳定身份。宿主的读写权限实时生效。各库各自存放内容，同名不会串用。

用 `capsule --scope "Print Seed" extensions --fields native,inherited,types,commands,channels` 读取本机实际能力。SDK 的 registry() 提供相同字段。inherited 根据当前命令目录生成。集成版核验清单如下。

| 能力 | 通用命令 |
| --- | --- |
| 胶囊管理 | list、create、import、import-batch、copy、stat、update、rename、removal、delete |
| 内容与附件 | entries、read、edit、details、write-details、query、write、get、put、put-batch、remove-entry、preview |
| 数据库与文档 | table、table-write、office-write |
| 位置与批量组织 | ls、mount、position、move、unmount、where、organize |
| 版本与同步 | history、revert、event、events、sync |
| 运行与日志 | run、journal-replay、convert-skill |
| 发现与身份 | activity、guide、paths、health、doctor、overview、search、me、whoami |
| 编辑占用 | lease-status、lease-acquire、lease-renew、lease-release |

内部还提供 extensions 和 channel。登录连接、账户管理、备份管理、工作台启停、客户端升级和 Office 在线会话归外层管理。内部库目前使用服务端独立原件存储。标准操作共享不代表具体 Skill 的页面或自定义对象会自动获得全部菜单、业务协作和撤销逻辑。跨库走通道，页面适配需按协议实现。

### 内部库和自定义命令

`capsule --scope "海报工具" help` 列出继承的基础命令。可用 `list`、`stat`、`ls`、`read`、`put`、`mount`、`history` 及数据库等操作。完整类型以 `extensions` 的 native 为准，当前包括 text、image、audio、video、excel、word、file、files、database、code、markdown、html。HTML 的完整目录通过 CLI 或 SDK 的通道复制，页面拖拽只传单个文件。内部 Word 和 Excel 支持文件操作，在线 Office 会话由外层管理。权限跟随宿主 Skill，各库独立维护名称、原件、挂载、版本和占用。重命名保留内部库，删除后同名重建会得到新库。内部库不递归创建下一级作用域。

可在代码根目录添加 `capsule.extensions.json`，上限 64 KiB。省略文件时自动使用标准类型和通用命令。

```json
{
  "version": 1,
  "types": {
    "board": { "base": "files", "body": "# 画板", "description": "海报工程" }
  },
  "commands": {
    "boards": { "command": "list", "kind": "board" },
    "design": { "command": "create", "kind": "board" },
    "layout": { "skill": "layout" }
  },
  "channels": {
    "import": [
      { "use": "allow-kinds", "kinds": ["image", "markdown"] },
      { "use": "limit-bytes", "bytes": 52428800 },
      { "use": "receipt" }
    ],
    "export": [
      { "use": "require-description" },
      { "use": "prefix-description", "prefix": "海报组 " }
    ]
  }
}
```

`design 封面` 新建画板，`boards` 按类型列出画板，`layout` 调用本 Skill 的 CLI 子命令。自定义类型可基于 files 或 markdown，使用 `assets/capsule.type.json` 记录类型，保留原生存储格式。禁止覆盖内置类型或命令。按类型分页时继续使用返回的 nextOffset，直到它为空。

### 导入与导出

同一环境内，`channel import` 从外层读入，`channel export` 向外层发布。先预演，核对来源提交、体积和目标，再将来源 token 传给第二次调用。可另取目标名，挂载路径末段需与目标名一致。

```sh
capsule --local --scope "海报工具" channel import "参考图" "素材" --path /素材 --dry-run
capsule --local --scope "海报工具" channel import "参考图" "素材" --path /素材 --token "$SOURCE_TOKEN"
capsule --local --scope "海报工具" channel export "封面" "发布稿" --dry-run
```

仅复制该版本的内容和简述。目标独立创建，重名或来源变化时停止。历史、登录凭据、权限和原有挂载不随副本迁移。数据库附件与挂载可能在目标创建后单独失败，遇到 incomplete、未知事件或已有回执时先核对目标，避免重复写入。

拖拽使用当前注册版本的同一组通道规则。页面仍可用 accept、import、export 进行业务转换。拖出先产生发布草稿，提交后才创建外层副本。需要复制完整目录、数据库附件和版本回执时使用 CLI 或 SDK。

### 在脚本中使用 SDK

```js
const { openSkill } = await import(process.env.CAPSULE_SKILL_SDK);
const library = await openSkill({
  hooks: [async (context, next) => {
    const result = await next();
    console.error(context.direction, result.target, result.dryRun);
  }]
});
try {
  const page = await library.execute(["list"]);
  const plan = await library.transfer({ direction: "import", name: "参考图", dryRun: true });
  console.log(JSON.stringify({ count: page.total, bytes: plan.bytes }));
} finally {
  await library.close();
}
```

`library.mode` 可核对当前环境，`registry()` 获取类型与命令。SDK 直接返回对象。每个自定义钩子可以检查来源、修改简述、拒绝传输或调用一次 `await next()` 后处理结果。声明式规则先运行，SDK 钩子随后运行。预演也会经过钩子，外部副作用应等待正式提交成功。

### Print Seed 示例

```sh
capsule --remote --scope "Print Seed" artworks
capsule --remote --scope "Print Seed" editors list
capsule --remote --scope "Print Seed" resources ls /项目
```

Print Seed 将共享工程保存在内部库，选中元素本身不会占用。实际编辑时才申请占用，停止操作约 1 秒后释放。撤销和重做按当前操作者及选中元素处理。多个 Agent 应各用稳定、独立的身份。旧本机作品不会自动上传。
