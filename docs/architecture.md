# 客户端架构

- 状态：开发中，API v3。
- 依据：服务端顶层元数据、单文件/目录cap与事件队列设计。

## 边界与分层

胶囊内容、元数据和全库目录的权威读写通过[服务端契约](../../capsule-server/docs/api.md)。本机运行状态与记录由客户端管理。CLI和图形工作台使用同一客户端模块，参数呈现、协议、缓存、运行及本地数据库各有职责。

src/work/service.mjs 为 CLI、SDK 和回环服务组装[共享工作副本](working-copy.md)。access 核对身份和范围，copy 与 changes 校验本机工作版本，store 管理顶层 client.sqlite 的短事务，worker 在事务外调用原有 v3 内容和事件接口。工作台管理后台任务生命周期，独立运行目录不参与工作副本分区。

web/维护浏览器呈现和草稿，src/ui/提供本地静态资源与同源桥接。桥接复用ApiClient和现有同步/运行模块，服务端认证值保留在本地进程。浏览器预览与流媒体经统一HTTP内容接口取用，不等于Git同步，也不自动写入同步缓存。图形接口见[ui.md](ui.md)。

src/connection/store.mjs维护当前用户私有的connection.sqlite，保存连接及有到期的登录会话令牌，不保存密码。src/operations/auth.mjs维护统一Authentication，src/commands/auth.mjs与src/ui/auth.mjs复用其连接、登录、退出、改密及状态；src/connection/local-auth.mjs先核对本机桥接的配置身份，发送POST后不因未知结果转为独立重放。人和Agent统一用用户名密码登录，前端与CLI默认共享同一配置的12小时会话和权限。显式CAPSULE_TOKEN优先级仅为旧脚本兼容保留，图形工作台忽略该长期令牌。配置位置和生命周期见[登录说明](login.md)。

web/connection.mjs负责按需登录弹窗，web/identity-transition.mjs核对草稿与稳定用户ID。会话过期后的同一用户重登保留草稿，其他身份或连接变更在有草稿时拒绝；外部CLI切换后隐藏旧内容，要求登录原账户处理。BFF身份变化停止原Skill管理器并轮换本机会话，防止旧页面继续使用原身份。浏览器不接收服务端Bearer，密码不写localStorage或cap。

src/commands/catalog/按能力维护唯一命令声明，参数解析、分层帮助和分派由同一目录派生。CLI负责输入与输出，src/operations/维护CLI与本地图形桥接共用的发现、位置组织、活动查询和文字替换操作；权威版本校验和事务仍由服务端完成。help及guide在连接配置解析前执行；guide只读随包文档，其他实际查询与本机Skill通道的区别见[CLI说明](cli-parity.md)。

web/shell.mjs负责按需工具与导航折叠，document-header.mjs管理内容标题、保存状态、活动提示和菜单，tree-actions.mjs提供节点菜单，library-management.mjs编排断链/清除预览及确认。inspector.mjs维护独立属性弹窗、版本与说明草稿，inspector-details.mjs负责分页正文和按需媒体浏览；属性查看不切换中央编辑器，文字只引用已有正文。web/activity.mjs维护可过期的编辑心跳及活动呈现，不替代token或事件回执。Workspace在确认清除且没有同名重建后失效对应请求与视图；删除与回撤分别处理终态。交互规则由[ui.md](ui.md)维护。

src/operations/leases.mjs与CLI、BFF共用占用协议，proof只随白名单写入发送；web/edit-lease.mjs负责请求代次、5秒续期、保守到期、立即释放及同tab面板引用共享。失联不自动重新获取或重放保存。正文、属性、表格与Office各自维护编辑意图和草稿，统一租约规则由服务端裁决，见[并发说明](../../capsule-server/docs/concurrency.md)。

src/office/sessions.mjs为CLI和图形桥接提供ONLYOFFICE会话、保存及恢复入口。web/office.mjs维护编辑器生命周期，office-state.mjs单独维护脏状态与保存确认，活跃编辑器不会被后台cap刷新重建。服务端保存回调仍通过统一内容写入及Git提交；具体边界见office.md。src/preview/和其余office批处理模块继续承担Agent渐进提取与显式结构化修改，不再提供主界面模板编辑。

src/database/从SQLite自身读取表结构，适配带主键的业务行操作；SQL仍由服务端node:sqlite执行。浏览器Tabulator网格负责排序、筛选与编辑草稿，保存经共享适配和原有SQL事务入口，不增加内部查询库。browser/仅维护浏览器依赖入口，esbuild生成忽略的web/vendor/供同源加载。

客户端顶层client.sqlite保存每个服务端/cap/提交的元数据快照、当前缓存头、Skill登记和运行记录。缓存目录保存Git对象及原生内容，数据库不存放第二份代码或媒体原件。

分段阅读由web/reader.mjs编排，reader-structure.mjs增量识别完整块，reader-pages.mjs负责有界续读，reader-cache.mjs管理当前版本的有限段缓存与相邻历史；read-record.mjs校验页面连续性，不复制整本正文。任意行和锚点通过统一read接口让服务端定位，不在浏览器维护全书索引。workspace-text与Workspace记录在途读取，避免后台轮询重复启动同版本慢读；切换时取消。UI读取断连通过src/ui/read-signal.mjs传给只读API和媒体流，写入与未知结果仍走原回执协议。具体预算与可见行为见[界面说明](ui.md)与[原件缓存](content-cache.md)。

## 扩展一项跨端操作

以移动挂载为例，CLI 的 `src/commands/mounts.mjs` 和工作台的 `src/ui/actions.mjs` 都调用 `src/operations/mounts.mjs` 的 `moveMount`。要修改请求字段或返回语义，先核对[服务端 API 契约](../../capsule-server/docs/api.md)，再修改这一个操作及两处入口的参数声明。CLI 帮助来自 `src/commands/catalog/`。

`src/api/client.mjs` 统一发送 JSON 或流式请求。`src/api/request-policy.mjs` 在网络请求前限定目标、凭据传输和携带租约的路由。新增写入如果受编辑租约保护，要同时核对这份路由表和服务端锁内检查。两端入口一致性可参考 `test/cli-edit-operations.test.mjs`，传输和租约分别见 `test/api-authority.test.mjs`、`test/lease-client.test.mjs`。

## 同步与运行

src/cache/content.mjs、content-store.mjs 和 content-stream.mjs 共用原件索引，content-seed.mjs 在导入与上传确认后登记可重验的候选，登记和磁盘 LRU 位于 client.sqlite。content-budget.mjs 使用 SQLite 触发器维护总量，content-hot.mjs 通过 lru-cache 管理热点字节。默认字节放在 content-cache/，CLI 和工作台通过 management.mjs 共用容量管理及跨盘迁移，位置在回读校验后切换。完整下载还通过 synced-content.mjs 查找已同步的本机原件，每次用当前凭据重验 ETag。src/operations/capsule-archive.mjs 按虚拟位置组织本机 ZIP 流，原件走同一缓存入口。web/polling.mjs 管理纯查询可见性，web/api.mjs 只合并进行中的只读请求。容量、回收及查询频率见[原件缓存与流量](content-cache.md)。

src/operations/admin.mjs维护员工登录设置、兼容凭据、cap三档权限、审计和备份协议，CLI的admin能力组与src/ui/actions.mjs共用。web/admin.mjs负责弹窗生命周期，admin-users/admin-backups/admin-common各自负责面板。服务端根据read/edit/none档位和创建者身份计算有效权限，新cap默认edit。web/permissions.mjs读取me及cap权限投影，以控制交互。兼容长期凭据只在签发时展示。本地原件、缓存和运行记录仍由既有模块管理，账户、密码哈希、会话、保护、审计与备份登记均在服务端顶层SQLite。详见[员工身份](../../capsule-server/docs/access.md)和[备份恢复](../../capsule-server/docs/backups.md)。

同步在持锁后取得提交及元数据，校验本地对象，必要时下载bundle，核对checkout后发布缓存记录。单文件仓库树只有该文件，目录仓库树就是原生内容；客户端缓存不按虚拟路径搬动。

缓存按服务端根地址与cap名称隔离。src/cache/lock.mjs先写完唯一claim，再用hardlink原子发布跨进程锁，避免暴露半写身份。同步和运行快照读取共享同一锁；默认最多等待30秒，超时返回409/CACHE_BUSY，不启动另一份同cap传输。取得锁后stat一次，返回提交是本次同步基准，服务端此后仍可能更新。命中缓存仍会联网取得基准并检查完整性，不是离线运行。

同步要求服务端支持 API v3 的 `GET /api/capsules/:name/bundle?commit=…&base=…`，此接口从服务端提交 `7a67b51` 起支持增量基线。[服务端 API 契约](../../capsule-server/docs/api.md)列有请求和响应格式。首次下载只传目标提交。已有缓存时用已校验的旧 HEAD 作为 base。服务端按祖先关系返回增量包或完整包。服务端重建历史后，客户端可直接接收新历史的完整包，原有提交仍由 `refs/capsule-cache` 保留。

仅当服务端返回 `409 MEDIA_SYNC_REQUIRED` 时，客户端保留目标提交和基线，追加 `media=1` 请求带媒体引用的版本包。其他拒绝原样返回并保留原缓存头。新客户端可直接同步旧服务端的普通版本包，旧客户端遇到云媒体胶囊需先升级。带媒体引用的提交在本机由 `refs/capsule-media` 标记。

同步结果含 `originals` 时，在该目录使用完整原件。Git 工作树 `repository` 保留提交内的引用。首次从旧版缓存迁移时，客户端在切换提交前暂存同路径的候选原件。只有长度、Git blob 摘要和 SHA-256 都与新提交的引用匹配时才复用本机文件。新增或变更的媒体先以授权提交的指针核验共享缓存，缺失时再从原件接口下载并核验，再与普通文件一起发布。原件目录内有本机改动时停止更新，下载或登记失败时恢复之前的目录和提交。代码胶囊按提交保留原件，运行和注册会核对所选版本并把原件复制到独立工作目录。

下载包广告头必须指向目标提交；已有库先验证bundle前置对象，再导入，Git完整性检查覆盖树和blob。写入Git属性前核对仓库、.git及属性路径不是符号链接，并核对实际工作树。脏工作树、忽略的本机文件、损坏对象，以及偏离本次服务端提交且未登记的本地HEAD均停止同步，保留本机内容。

对象导入、checkout与SQLite发布不是跨介质原子事务。同提交的元数据在BEGIN IMMEDIATE内比较，JSON键序不作为内容变化。发布前失败会尝试恢复已有HEAD，首次发布失败撤回新仓库；恢复失败明确报告并保留现场。SQLite COMMIT已成功而数据库关闭报错时仍非零退出，诊断说明版本已发布，保留新HEAD与登记。已有库导入的有效对象可供重试，首次失败撤回的临时数据和半包不会被当作完整命中。

锁身份包含PID与唯一token，释放时核对身份及文件inode。空锁、非法结构、已退出owner和被替换的锁分别给出CACHE_LOCK_INVALID、CACHE_LOCK_STALE或CACHE_LOCK_CHANGED诊断，保留现场。PID退出不能证明孤儿Git已停，不能仅凭文件年龄或PID不存在自动删锁；先核对所有使用同一缓存的进程和本机改动，再决定处理。

src/cache/snapshot.mjs在同一缓存锁下核对路径、干净工作树、所选元数据和提交，再克隆独立快照。克隆完成后释放缓存锁，之后的checkout和执行不依赖共享HEAD仍停在该提交。Skill注册按cap/commit另加发布锁，锁序为注册版本锁→缓存锁，不反向嵌套。

| 本机位置（相对CAPSULE_CLIENT_HOME） | 职责 |
| --- | --- |
| client.sqlite | 版本元数据、缓存头、Skill登记与运行记录 |
| cache/服务端与cap身份哈希/repository | 共享Git对象及受管工作树 |
| cache/服务端与cap身份哈希/originals | 云媒体版本的完整原件目录，代码胶囊使用 originals-提交号 |
| skills/身份哈希/versions/commit/snapshot、work | 注册版本快照和可安装依赖的工作副本 |
| skills/身份哈希/state | 跨版本CLI/UI共享的本机持久状态 |
| runs/运行ID/work | 单次 run 的独立工作副本。临时 snapshot 在准备或执行结束后移除。重复输入回收见[运行空间管理](content-cache.md#运行空间管理) |

这些本地副本承担不同生命周期，不等于重复网络下载；不把它们合并为同一可写目录或自动按文件相同清除。实际根目录用paths查询，运行和Skill具体路径以回执为准。

Windows 默认 home 位于当前用户 LOCALAPPDATA/Capsule，缺少该变量时按用户主目录的 AppData/Local/Capsule 定位；macOS/Linux 仍用安装目录 .local。显式 CAPSULE_CLIENT_HOME 优先，相对值按启动目录解析，不自动迁移原目录。本机缓存需要支持硬链接的本地文件系统，Windows 使用 NTFS；连接文件和缓存通过当前用户的 NTFS ACL 保护。Windows checkout 前校验原生条目名称及大小写冲突，失败保留远端内容，不通过隐式改名完成同步。安装、路径与运行边界见[Windows 使用说明](windows.md)。

client.sqlite的首次schema检测与建表在BEGIN IMMEDIATE内复查版本，允许多个CLI首次共同初始化；已有v3记录保持原状，未知格式不覆盖。元数据发布及当前缓存头在同一SQLite事务中更新。

run仅允许code Skill，从精确提交构建工作目录，核对所选版本、SKILL.md及固定CLI入口。通过分离argv启动独立CLI，不因工程声明第三方依赖一概拒绝，也不隐式安装依赖。src/skills按格式、注册存储、版本工作区、环境、UI进程与管理编排拆分；workspace.mjs负责工作区发布与Git对象校验，environment.mjs统一移除员工、租约及Office JWT三项指定凭据，其他宿主环境仍继承。Skill注册、启动、重载与停止另用跨进程生命周期短锁，退出回写核对原会话，避免不同BFF覆盖登记；不跨UI整个运行期持锁。物理路径归src/storage/paths.mjs，协议、环境和生命周期见[skills.md](skills.md)。

客户端尝试把实际执行结果、工作位置、收集到的stdout/stderr、退出码写入client.sqlite；--log-cap显式选择数据库cap记录cap_run_logs。本机或远端日志保存失败会返回logError并非零退出，不保证失败的那份记录已经持久化，也不自动重新运行工具。环境、依赖与直接CLI调用边界由[skills.md](skills.md)维护。

客户端受管 Git 入口在 `src/system/process.mjs`。缓存同步与运行快照传入明确工作目录，Git 的仓库发现到该目录为止。子进程清除宿主的 `GIT_*`，禁用用户和系统 Git 配置、外部钩子、文件系统监视器、全局属性与替换对象，只允许本地文件传输。员工的个人 Git 配置和独立 Skill CLI 环境分别维护。受管命令同时禁用自动维护及后台重打包。Git命令退出后不允许另起维护进程越过缓存锁移动pack；完整fsck继续执行，失败保留stdout/stderr诊断并停止同步。缓存空间维护需另行安排受控生命周期，不通过自动重试或忽略校验处理。

## 单文件与目录

单文件可直接read、put、get和write cap名称，调用者无需附加内部entry。目录型cap按原生相对路径访问。markdown固定README.md与assets/，html使用根目录index.html和相对路径资源，省略entry时均默认正文。query按类别执行文本检索或SQLite查询，内容与位置版本分别校验。CLI、缓存与工作台共用 `web/capsule-kinds.mjs` 的类型及默认文件定义。

`web/html-preview.mjs` 只为原生 html 胶囊创建沙箱 iframe，源码沿用工作台文本编辑器和版本草稿。预览请求由 `src/ui/html-preview.mjs` 在独立的 127.0.0.1 动态端口处理。每次打开生成随机路径并绑定当前客户端、胶囊、版本和可选单页草稿。只接受 GET 与 HEAD，逐资源通过统一 content 接口重验权限及版本，草稿仅临时留在本机内存。页面的 CSP 限定站内资源路径和工作台父来源，允许脚本运行，不授予同源权限。模块和数据读取用无凭据 CORS，预览端口不提供工作台路由，也不向页面转发服务端凭据或源页面的版本 token。资源缓存、Range 和断连取消沿用原件访问模块。生命周期与限制见[HTML 交互页面](ui.md#html-交互页面)。

[HTML SDK](html-sdk.md) 使用预览根目录的保留路径 `__capsule__/sdk.js`。每次请求向父工作台转移一次性 MessagePort。工作台 `web/html-access.mjs` 核验来源窗口、沙箱来源、预览 ID 和会话，按白名单解析方法与参数。通过本机 `html-check` 复查源页的版本与读权限。首次读取需在工作台确认，授权绑定本次预览、目标名称与版本。正文、目录和查询结果只转发必要字段，媒体传输 Blob。数据库按查询或上一笔写入返回的版本逐次确认，使用现有编辑占用和写入接口提交，结果不明时保留事件 ID 供核查。关闭预览会取消待确认操作，已发出的写入继续等待回执。

## 回撤

revert携带目标提交及当前token入队，默认等待终态；event和events查询实际状态。成功返回事件与新的cap版本，失败或冲突非零退出。等待超时保留事件ID和已知状态，调用者先查回执。

回撤恢复内容和目标元数据，仍保留后续原历史。虚拟挂载由独立位置操作维护。

## 开发数据

使用干净新格式，取消cap.json读取、分cap state.json、旧runs.sqlite和result.json迁移。检查和测试使用独立临时工作区，运行不依赖服务端源码目录。
