# CLI对标与职责

本表以VideoSeed的公开CLI帮助、resources分层帮助及业务服务职责为参照，描述当前知识库CLI的覆盖与边界。目标是人在界面与Agent在CLI中使用相同知识库语义，视频创作专用能力另列范围。

[工作副本命令](working-copy.md)与 SDK、工作台复用同一服务。正式读取、工作版本、等待回执和迁移范围分别列明。

## 常用流程

用 `capsule me` 核对身份，按 `capsule help 组或命令` 展开参数。CLI 默认输出 JSON，程序调用可追加 `--json-errors`。正文或 JSON 的文件参数可用 `-` 从标准输入读取，无需额外的转换工具。

`capsules` 和 `mounts` 是帮助组。执行时直接用 `capsule list` 查询全库可见胶囊，用 `capsule ls /父路径` 查看直属下级。只知道名称时用 `where 名称` 找路径，选定完整路径后可用 `position /完整路径` 读取子树和位置 token。

在已有的 `/课程` 下新建一篇文档，先查看同级内容，再核对名称。名称在当前库内全局唯一，最终由服务端检查。发现同名胶囊时先用 `stat` 和 `where` 核对，挂载已有胶囊用 `mount`。

```sh
capsule ls /课程
capsule list --query 课程笔记.md
capsule create 课程笔记.md --kind markdown --into /课程
capsule where 课程笔记.md
```

`--into` 接受父路径，CLI 自动拼接完整名称。成功回执含 `path`、创建提交号和 token。父胶囊的所有入口共享这个下级。顶层用 `--into /`，省略时仍只创建。名称中的 `.md` 原样保留，CLI 不自动补后缀或推断类型，省略 `--kind` 仍为 text。用 `--body 本地文件` 可初始化 Markdown 的 README.md。

创建与挂载分两次写入。父路径不存在或已知不可编辑时在创建前停止。创建成功后，若挂载失败或结果未知，命令非零退出，保留创建回执、目标 `targetPath` 和 `status`（`mount-failed` 或 `mount-unknown`）。使用 `--json-errors` 时这些字段位于 `result`。先查 `where 课程笔记.md`，核对身份、路径及权限，确认缺失后只补 `mount 课程笔记.md /课程/课程笔记.md`。若创建本身未确认，用 `stat` 和原事件核对，勿重复创建。

`entries` 只列胶囊自己的文件，即使有下级也可能只有 README.md。`read` 默认最多 80 行，若 `lines.nextLine` 为 81，可用 `read 课程笔记.md --from 81` 续读并核对同一 token。完整导出用 `get 课程笔记.md ./笔记副本.md`，目标文件须尚未存在。

跨文档查正文用 `search /课程 --text 关键词`，查单个胶囊用 `query 课程笔记.md --text 关键词`。搜索结果按行返回，同一行可能有多处匹配。位置从 1 开始，`column` 是摘录起始列，`matchColumn` 是该行首次命中的列，均按 UTF-16 代码单元计数。`--around` 定位到 Markdown 安全起点后向后读取，查看第 99 行上下各 3 行可用 `read 课程笔记.md --from 96 --limit 7`。

上传 Markdown 附件要写明 `assets/` 路径，省略时会替换正文。复制时可用 `--into` 直接挂到已有父路径，沿用上面的两步写入与失败处理规则。以下两个 TOKEN 分别取自上传前和上传后的版本。

```sh
capsule entries 原书.md --directory=
capsule entries 原书.md --directory assets --limit 30
capsule put 原书.md assets/说明.txt ./说明.txt --token 上传前TOKEN
capsule copy 原书.md 教案副本.md --token 上传后TOKEN --into /课程
```

批量操作的四种 JSON 清单示例可直接用 `help import-batch`、`help edit`、`help put-batch` 和 `help organize` 查看。导入新胶囊用 `import-batch`。其默认类型是 markdown，纯文本文件需写明 `"kind":"text"`。若同时新增父子项，父项排在前面，path 写完整挂载路径。

导入及正文编辑预演退出码 0 表示预演已完成，仍需核对 `canApply`。加 `--out` 时终端同时显示 `canApply` 和 `blockedCount`。若有阻塞项，先核对逐项结果，修正清单并重新预演。使用 `--fields` 也会保留逐项状态和错误原因。

```sh
capsule import-batch 清单.json --dry-run
capsule import-batch 清单.json --verify --out 导入回执.json
```

```json
[
  {"file":"课程笔记.md","name":"课程.md","path":"/课程.md"},
  {"file":"价格表.txt","name":"价格表.txt","kind":"text","path":"/课程.md/价格表.txt"},
  {"file":"示例图.png","name":"示例图.png","kind":"image","path":"/课程.md/示例图.png"},
  {"directory":"资料目录","name":"资料包","kind":"files","path":"/课程.md/资料包"}
]
```

虚拟挂载记录直接父胶囊与子胶囊的关系，顶层的父位置是 `/`。`where 名称` 分页列出全部可见路径，`ls 路径` 展开该路径下的直属子项。即使入口不同，同一胶囊展开的下级也相同。向某个父胶囊挂载一次即可。先预演挂载，再查看位置和断开范围。

```sh
capsule mount 词形索引.md /知识库.md/摄影.md/词形索引.md --dry-run
capsule mount 词形索引.md /知识库.md/摄影.md/词形索引.md
capsule position /知识库.md/摄影.md/词形索引.md
capsule unmount /知识库.md/摄影.md/词形索引.md --dry-run
capsule unmount /知识库.md/摄影.md/词形索引.md --token TOKEN
```

`mount --dry-run` 核对胶囊、目标父路径和是否已挂载。`targetAliases` 列出同一目标父级下的其他可见路径。即使胶囊当前没有可见路径，重新挂载时也会显示其已有下级。预演不展开这部分下级。`unmount` 只断开一条父子关系，允许带下级。此父胶囊所有入口下的对应路径同时消失，胶囊、内部父子关系和来自其他父级的挂载保留。

移动只有一条可见路径的胶囊时，用全名预演即可。再使用预演返回的 `path` 和位置 `token` 提交，目标末段由父路径与原名称组成。

```sh
capsule move 词形索引.md --into /知识库.md/术语表.md --dry-run
capsule move /知识库.md/摄影.md/词形索引.md --into /知识库.md/术语表.md --token TOKEN
```

多条可见路径须指定源虚拟路径。移动会从源父级的所有入口移除这棵子树，并在目标父级的所有入口显示它。`position`、`unmount --dry-run` 和 `move --dry-run` 的 `items` 只展开指定路径的子树，`aliases` 列出同一父子关系的其他可见根路径。预演的 `affected` 是选定入口下的路径数，包含自身。移动的 `targetAliases` 列出目标处额外出现的可见根路径。这些入口的子路径后缀相同。可用 `--out` 保存完整响应。

单次预演只读，使用当前身份可见的路径，提交时由服务端核对写权限、循环和目标冲突。移动和断开须使用原位置 token。目标父级在预演后仍可能变化，需要同时固定源与目标时，管理员可使用 `organize` 的全库基线。

管理员及有权编辑源 cap、每处直接父节点和所有后代且可读全部祖先的编辑者均能原地重命名。只有管理员可以同时移动指定挂载和子树。`--into` 要求源为精确虚拟路径，目标父路径为 `/` 时移到顶层。保存预演后可直接提交原计划。

```sh
capsule rename /知识库.md/摄影.md '《电影摄影》.md' --into / --dry-run --out 改名计划.json
capsule rename --plan 改名计划.json
```

预演给出 `canApply`、`affectedPositions` 和 `blockedReasons`。回执给出最终路径、`movedPositions` 与 `eventId`。重命名同步更新每处挂载及其子路径。指定 `--into` 会同时变更直接父级，覆盖源与目标父胶囊的全部入口。变更清单用 `from` 和 `path` 表示旧路径与新路径。其他入口下消失的路径为 `path: null`，新增的路径为 `from: null`。只改名时可省略 `--into`，源也可用全库唯一名称。双 token 提交仍可用。提交结果未知时先用 `stat 新名称` 和 `event 事件ID` 核对，未取得 ID 时查 `events`。

更新导航文字时，先查看精确匹配数和当前版本。预演 `canApply` 为 true 时，用返回的正文 token 提交，只有明确使用 `--all` 才会替换全部匹配。

```sh
capsule edit 摄影.md --old-text 旧导航 --new-text 新导航 --dry-run
capsule edit 摄影.md --old-text 旧导航 --new-text 新导航 --token TOKEN
```

多处已知正文修改用同一清单预演。每份原件的所有修改在同一个提交中保存。

```json
[
  {"name":"《电影摄影》.md","entry":"README.md","replacements":[{"oldText":"# 摄影","newText":"# 电影摄影"}]},
  {"name":"知识库.md","replacements":[{"oldText":"/知识库.md/摄影.md","newText":"/《电影摄影》.md","expected":1}]}
]
```

```sh
capsule edit --prepare 更新清单.json --out 正文计划.json
capsule edit --plan 正文计划.json --out 正文回执.json
```

`expected` 默认 `1`。预演按原正文核对匹配数，报告零匹配、数量偏差和重叠。省略 `entry` 时，纯文本使用自身原件，HTML 使用 index.html，Markdown、代码及文件/数据库目录使用各自默认正文。每个 cap 一个 UTF-8 原件、单文件最多 1MiB，一份清单最多 32 个 cap 和 100 条替换。保留 BOM 与原有换行。纯 CRLF 原件中的多行片段也按 CRLF 应用。正式提交先核对原计划全部版本，再逐 cap 保存。占用、版本冲突或网络结果未知时停在当前项，回执可查 `applied`、`failed`、`unknown` 和 `skipped`。单次写入在没有活跃占用时使用原 token 即可。需要已持有的租约时，可用对应的单 cap 计划提交。

查找范围未知的正文引用时，可用 `capsule search / --text 旧路径 --scan-all --out 搜索结果.json`。自动读取最多 20 个候选页，保留 `scanned`、`incomplete` 和各命中截断信息。到达页数或输出预算时，从 `nextOffset` 续查。输出文件预算约 210 万字符。

批量移动、挂载和断链把操作写入一个 JSON 数组。管理员用 `--prepare` 取得基线并交给服务端预演，`--out` 保存完整计划，审阅后直接提交该文件。

```sh
capsule organize --prepare operations.json --out plan.json
capsule organize --plan plan.json
capsule organize --receipt RECEIPT
```

批量整理沿用文件中的基线。同一父子关系只需操作一次。按 `index` 核对每条操作展开出的路径。一个 `move` 还可能包含其他入口下的 `unmount` 和 `mount`。`counts.operations` 是输入操作数，`counts.affected` 是展开的路径变动数。文件保存完整计划和当前预演页，按 `nextOffset` 续查。读到版本冲突时重新核对范围和计划。预演和回执分页见下文。

## 覆盖表

| 能力 | 当前覆盖 | 边界 |
| --- | --- | --- |
| 连接与登录 | connection/login/logout/password-change、me/whoami | 前端与CLI共用Authentication和ConnectionStore；隐藏输入或密码文件，不保存密码；人和Agent统一账户密码、默认共享同一配置的12h会话与权限，Agent非交互用--password-file文件或- |
| cap创建、导入、改名、概要、正文、原件、详述与清除 | create/import/import-batch/copy/rename/stat/update/read/put/get/details/write-details/removal/delete | import导入一个原生目录，import-batch按清单导入多项并可挂载。改名与清除预览均核对实体token与挂载范围token |
| 虚拟位置 | ls/mount/position/move/unmount/where | where 列出可见路径，挂载、移动和断开均可预演，变更作用于直接父子关系 |
| 位置批量规划 | organize inspect/prepare/dry-run/apply/receipt | 支持mount/move/unmount按序计划及同一目录事务提交；内容写入各用cap版本 |
| 版本与未知结果 | history/revert/event/events/sync，稳定HTTP错误码和未知结果提示 | 回撤形成新提交；超时、网络中断先核对回执，不自动换基线或重放 |
| 缓存复用 | sync、run及Skill注册共享跨进程缓存锁 | 同提交与完整本地对象复用；新版本可增量下载，changed只表示checkout变化。默认等锁30秒，CACHE_BUSY及异常锁见[缓存架构](architecture.md#同步与运行) |
| CLI 写后刷新 | 成功提交后自动刷新本机已有缓存 | 原件按受影响入口重验，Git 按胶囊同步。局部失败保留提交回执并提示 `cacheWarnings`，导出文件保持原样。见[写入后刷新](content-cache.md#cli-写入后刷新) |
| 运行空间管理 | 工作台「运行空间管理」和 `run-space` 共享本机校验及预览 | 只处理与原提交完全一致的重复成功副本，传 `--apply` 和预览标识复核执行 |
| 小原件复用 | get、preview 及工作台原件按 ETag 重验，内部库按宿主与身份隔离 | 每次重验当前权限。单文件最多 16 MiB，已登记磁盘缓存默认共用 100 GB，CLI 用 `cache`、工作台用「原件缓存管理」调节上限或迁移位置。Range 和大媒体不整包预取，见[流量说明](content-cache.md) |
| 渐进读取 | read/details行范围，read及正文型details的around/anchor定位，list/entries/query分页，fields/raw/max-chars/out | 大于1MiB的UTF-8原文按完整行有界读取，JSON预算可能提前分页；核对token与nextLine，单行过大明确413，不把摘录当完整正文 |
| 范围查询 | overview/where/search，以及单cap query | 搜索直接读取实际内容/元数据详述，不增加cap内部索引。候选游标与命中数分开 |
| 精确文字修改 | edit 单处、edit --prepare/--plan 多处 | 预演报告匹配数量，应用时校验原版本并逐 cap 保存，回执记录各项结果 |
| 管道输入 | 正文及JSON文件参数接受- | 严格UTF-8，默认最多1MiB，拒绝NUL；二进制原件继续使用流式put/get |
| 人类和机器帮助 | 按组/命令help及help --json | 同一catalog派生arity/options/help/group/handler；未知原型属性不会作为命令 |
| 离线规范说明 | guide、guide data、guide cli、guide skills、guide skill-sdk | 直接按行读取随包文件，保留范围及续读，离线运行 |
| 本机诊断 | doctor/paths | paths不创建目录、不联网，只显示客户端工作区；不返回或猜测远端原件真实文件系统路径 |
| 胶囊活动 | activity 名称 | 只读查询全部未过期会话、未完成事件、Office及队列状态；CLI不按tab排除自身，不注册心跳，会话数不是人数，提示不是锁 |
| 编辑占用 | lease-status/acquire/renew/release及写命令--lease | 与前端共用operations/leases；cap级20秒租约，5秒续期，完成立即释放；原版本token继续校验，见[并发说明](../../capsule-server/docs/concurrency.md) |
| Office与数据库 | 独立Office会话与提取/批处理、SQLite查询/表格写入 | 复用对应业务模块，格式与保存边界由Office及数据库说明维护 |
| Skill | 固定CLI、精确提交运行、本机注册及可选协作界面 | 依赖与工具业务归Skill自身，客户端不假定仅支持Node内置依赖，不自动安装依赖 |
| 员工、权限与审计 | me/whoami/users/user-create/user-update/credentials/credential-create/credential-revoke/cap-access/audit | 账户仅admin/editor；cap统一非管理员read/edit/none，携权限revision |
| 整库备份与恢复 | backups/backup-create/backup-inspect/backup-register/backup-verify/backup-download/backup-restore-preview/backup-restore/backup-receipt | 管理员维护屏障快照、独立校验、外存目录认领及隔离恢复；不自动覆盖运行库或切换服务 |

## 命令与共享操作

创建 Skill 使用 `capsule create 名称 --kind code`，服务端准备固定入口 `scripts/cli.mjs`。原 create/update 的 `--engine`、`--entry` 已移除。通过 `put` 更新该入口的文件内容，通过 `update --description` 更新简述。

src/commands/catalog/按身份连接、胶囊、正文、数据库、位置、版本、Office、Skill、诊断划分声明；每条只有一份名称、参数类型/范围、必需标记、位置参数数量、帮助、组和处理器归属。catalog初始化拒绝重名。specification和help投影同一声明，dispatch只选择业务处理器；跨参数依赖保留在validation。

CLI把位置参数和文件/标准输入转换成规范对象，src/operations/负责发现、位置组织、活动、文字替换和身份协议，BFF复用这些操作。连接、登录、退出、改密优先使用同配置的本机桥接；未发现匹配桥接时才独立调用Authentication，POST发送后的失败不回退重放。Skill管理命令经专门本机通道调用SkillManager；其他知识读写直接调用统一服务端API，不依赖BFF action分发，也不直接修改服务端目录或登记SQLite。服务端负责权限、最终版本校验和持久事务。

connection保存地址，login隐藏交互输入密码或用--password-file文件/stdin；password-change对应当前/新密码文件参数，用户管理通过--username与--password-file设置或重设登录。默认输出不含登录会话令牌；会话保存在当前用户的私有connection.sqlite，前端与Agent CLI默认共用。显式CAPSULE_TOKEN仅为兼容旧脚本保留CLI优先级，whoami返回实际身份；图形工作台忽略该长期令牌。连接路径、密码要求、草稿及外部切换规则见[登录说明](login.md)。

账户只有管理员和普通员工。cap-access读取或携--permission read/edit/none与--revision设置整个cap的非管理员访问，不逐员工授权。旧脚本用过 `grants 名称` 的地方改用 `cap-access 名称`。原 `cap-protect --protected=true|false` 对应显式的 `--permission none|edit`。旧 `grant-set` 指定个人，迁移时需先核对整项权限范围。普通员工可复制任何可读cap为新的独立可编辑cap，源只读不影响复制，源无访问则拒绝。

`capsule help`先列能力组，`capsule help content`或`capsule help read`再展开；追加--json返回机器声明。帮助在解析配置与连接服务前完成，不触发业务初始化。

guide无主题先列索引，data、cli、skills分别读取随包的数据规范、CLI流程和Skill约定。仅白名单主题可读，默认60行，最多200行，按lines.nextLine或next续读。guideVersion标识指南响应格式，scope=client-bundled标明随客户端发布。正文支持raw，--fields保留来源与续读。guide在连接配置加载前离线运行。

## 输入、输出和失败

input.mjs共用文件与标准输入读取，按实际读取字节限制，普通文件预检与流式上限同时执行，UTF-8错误不替换为乱码。文字BOM与换行保留，JSON输入允许BOM。原件put/get仍走流式传输，不受文字输入格式替代。

普通命令用 `--` 结束选项，之后的文字作为位置参数，例如 `capsule stat -- --2026书目.md`。对 `run`，分隔符之后的参数原样传给Skill。整数选项使用十进制。

entries省略--directory时保留旧平铺列表，`--directory=`展开根目录，`--directory assets/子目录`展开相对目录。逐层列表返回kind与commit，续页时核对同一commit，调用服务端已支持的目录接口。

edit先验证分页起止、总行数、承接位置、commit和token，再计算匹配及写入预算。--dry-run返回matches与canApply，原文无匹配、多匹配或替换后的正文超限可从blockedBy区分。预演时可选--token锁定预期版本，正式写入必须传入原token。默认详述可加--description更新简述，两项以同一版本保存。

`import 本地目录 新cap名称 --kind markdown|html|files|code`通过operations/import归档后流式发送未压缩PAX tar至统一服务端接口，30分钟有界超时，不逐图片提交。markdown目录为README.md和assets/，html目录为根部的index.html及其脚本、样式、子页面等原生文件，files为说明.md和assets/，code为含SKILL.md与scripts/cli.mjs的实际Skill目录；导入不执行代码。使用系统tar，Windows可使用系统或Git for Windows附带的tar，不需额外工具链。客户端拒绝链接、特殊文件、运行/凭据目录和不兼容Windows的路径；归档前后核对文件与目录集合、版本签名，变化时在发送前失败。默认最多10000路径、512MiB单文件、2GiB总文件，服务端仍最终校验。目标必须全新，不覆盖、不自动挂载；成功返回标准cap与eventId。结果未知先查目标和原事件，不能重放导入。多个目录分别调用不构成跨cap原子事务。

`import-batch 清单.json` 接受 1–100 项。每项含 `name` 和一个 `file` 或 `directory`，可选 `kind`、`description` 和完整挂载 `path`。`kind` 缺省为 `markdown`；单文件另支持 `html`、`text`、`image`、`audio`、`video`、`excel`、`word`、`file` 和单个 SQLite `database` 原件，目录支持 `markdown`、`html`、`files` 和 `code`。相对源路径从清单所在目录解析，清单来自 `-` 时从当前目录解析。父挂载须已存在或排在子项之前。单文件 Markdown 保存为 README.md，单文件 HTML 保存为 index.html。包含附件时使用目录导入保留相对路径。

预演检查本机源、挂载父路径及远端可见同名项，正式导入仍由服务端核对名称与权限。`--verify` 通过 HEAD 核对单文件原件的 Git 对象哈希和提交，无需回传正文。目录沿用归档校验，SQLite 沿用服务端完整性校验，两者在回执的 `verification` 中标明。SQLite 导入需符合数据库原件接口规则，存量媒体记录需按该接口要求处理。

各项按序提交。失败会停在当前项并返回非零状态，`--out` 仍保存完整回执，其中包含已创建或挂载的结果、失败步骤及后续未提交项。大文本、媒体和 SQLite 用两步创建并上传，上传失败可能留下已创建的未挂载 cap。先用 `stat`、`where` 或 `event` 核对回执再继续；仅挂载失败时可补做挂载。批次已成功的条目会直接保留。

output.mjs默认JSON不改变小结果结构；字段选择后保留身份与版本/续读，页面预算从末尾减少完整记录并重算游标，正文按整行减少。不能安全分割的结果标记dataOmitted；具备行/候选游标时保留重试起点，不跳过未输出内容。run等结果没有stdout续读游标，不能通过分页取回被省略的输出。必要回执本身过大时整字段省略并记录omittedFields，不切断token或事件ID。read/details与guide主题的--raw输出所选正文，不附JSON或额外换行；超预算报错，不输出半份正文。正文行结束符按读取接口归一化，原件字节应通过get取得。

--out在执行前检查目标不存在，完成后以同目录临时文件和hardlink发布所选字段的完整JSON，不覆盖既有文件、不留半份JSON；它不自动读取剩余页。输出失败不等于业务未执行，应先核对回执。run会尝试把结果保存到client.sqlite，本机日志失败会有logError，不能保证结果已持久化；事前可用--out，不能为取更多stdout重跑有副作用的Skill。

user-create和credential-create可能只返回一次个人凭据，调用前拒绝--fields；显式小于2048字符的输出预算须改用--out或增大预算，避免执行后才遗漏唯一令牌。这两类--out文件以0600模式发布，Windows 则须将输出目录放在当前用户的 NTFS 私有目录，不能把该模式视为已设置 NTFS ACL。成功时stdout只返回文件回执；若签发已完成而保存文件失败，失败回执会保留一次性令牌并提醒立即保存，应按敏感响应处理。不能把输出失败理解为未签发并直接重做。

默认stdout为JSON结果/必要事件回执，stderr为宿主异常诊断。--json-errors在捕获宿主异常时输出机器错误，保留HTTP status、code、eventId及uncertain/unknownResult。Skill子进程非零或logError仍返回普通run回执并非零退出，不自动包装error，也不代表没有执行。已知CAPSULE_TOKEN在配置前参数错误及宿主错误输出中隐藏。run的--之后原样交给Skill，不把Skill的--help或--json-errors当宿主参数。

事件等待错误在已有有效ID时保留eventId：已知failed/conflict透传事件自身error的status/code，保持确定失败；等待超时、轮询失败、无效回执或无效成功结果分别返回EVENT_WAIT_TIMEOUT、EVENT_POLL_FAILED、EVENT_RECEIPT_INVALID、EVENT_RESULT_INVALID，并标记uncertain。最后收到的回执若存在则放在result中，其有效性仍需按错误判断，不能把未知等待结果当作未执行而重放。

## 搜索与组织游标

search的total为经过path/kind/query筛选的候选cap数，offset/nextOffset同样按候选计数；scanned说明本页完成处理的候选范围，returned为当前输出命中数。全局字节预算不足以完成某cap时，该cap的部分摘录不输出，nextOffset保留该候选以便次页重新检查。每cap匹配和位置展示另有上限，matchesTruncated、positionsTruncated、incomplete及其next建议显示实际覆盖边界。incomplete.next是单cap继续核对建议，不是全局游标。`search --query`只筛概要，不展开正文；`search --text`不扫描SQLite原件、媒体或其它二进制内容。

--prepare接受以下操作数组：

```json
[
  {"operation":"mount","name":"书目.md","path":"/书目.md"},
  {"operation":"move","path":"/正文.txt","to":"/书目.md/正文.txt"}
]
```

输出含影响范围和完整plan。按 `--plan 预演文件 --dry-run --offset 偏移` 可续查预演结果，保持原计划与基线。`--plan`也继续接受原始计划对象：

```json
{"version":1,"baseline":"TOKEN","operations":[
  {"operation":"unmount","path":"/旧主题.md/正文.txt"},
  {"operation":"mount","name":"正文.txt","path":"/新主题.md/正文.txt"}
]}
```

dry-run和apply使用同一规划器及基线校验，apply的offset必须为0。提交回执只读续查，不通过重放计划翻页。组织原子性仅涵盖顶层目录SQLite的位置变更，不涉及跨cap Git或正文事务。

## 仍未实现及不适用

整库备份经服务端维护屏障生成catalog、原件、Git和必要恢复资料的一致快照；每cap bundle、本机缓存或单文件下载不能替代它。backup-restore仅生成隔离工作区，生产切换、异机存储、周期调度、自动保留和客户端本机state备份仍由独立运维流程负责，见[备份恢复](../../capsule-server/docs/backups.md)。

`copy 源cap 副本名称 --token 源token [--into 父路径]` 生成独立原件和新 Git 历史，不继承挂载或源权限。省略 `--into` 时只复制，后续可用 mount 组织。只读源也可复制，无访问源拒绝。未知结果先查询副本及事件，不自动重提。具体见[复制说明](../../capsule-server/docs/copy.md)。尚未实现通用跨 cap 内容引用登记、来源追踪、人工审核或标签系统。where 只查挂载。

视频生成、时间轴组合、混音、模型资产、供应商作业恢复与达芬奇交接属于VideoSeed领域能力，不作为知识库CLI缺口。机器JSON帮助和稳定结构化错误是本项目增强；没有声称VideoSeed已有同名机器接口或所有领域能力均已1:1迁移。

### 复刻与发布

`capsule search 关键词` 在全库查概要，`capsule search /虚拟目录 --query 关键词` 限定范围。分页阅读用 `read`，脚本需要完整 JSON、原始换行或媒体字节时用 `capsule get 名称 内部路径 新文件`。

`capsule run 名称 --raw -- 参数` 将子进程的标准输出和诊断分别送往 stdout 和 stderr，可直接接解析器。默认运行回执仍包含版本及运行 ID。预期输出较大时事前用 `--out` 保存完整回执；超预算后先核对原运行。

同一目录型 cap 的多文件更新使用以下两个步骤。清单是 JSON 数组，例如 `[{"local":"video.mp4","remote":"assets/video.mp4"}]`。

要让同一目录的多个小文件共用一个 Git 提交，在预演时加 `--atomic`。服务端 stat 须声明 `batchWriteBytes`。仅支持 files、code、markdown、html 的非媒体文件，包含 Base64 编码的整个请求不超过 1 MiB。所有项共享事件及提交号。失败不降级为逐项重试，结果未知先查版本和事件。以下示例使用非媒体附件清单 `[{"local":"说明.txt","remote":"assets/说明.txt"}]`。

```sh
capsule put-batch 课程.md --file 附件.json --atomic --dry-run --out 附件预演.json
capsule put-batch 课程.md --file 附件.json --plan 附件预演.json --out 附件回执.json
```

`--plan` 沿用预演 token 和提交模式，仍须传原名称和 `--file`。核对清单次序、源文件绝对路径、目标路径、大小和修改时间，不保存文件内容快照。文件变化应重新预演。旧版预演缺少校验信息，需要重新生成。也可继续用 `--token` 提交，手动提交时要在两次命令中保持相同的 `--atomic` 设置。下面示例使用默认的逐文件模式。

```sh
capsule put-batch "视频案例" --file 发布清单.json --dry-run
capsule put-batch "视频案例" --file 发布清单.json --token 预演返回的token --out 发布回执.json
```

每个文件有独立版本。回执的 items 按顺序列出成功写入，failedEntry 标出停止位置，counts.remaining 包含该项。遇到结果未知先核对事件或该文件版本，再从剩余项建立清单。外部传入的租约仍由调用者续租和释放。
