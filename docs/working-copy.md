# 共享工作副本与本机同步

人、CLI、同机 Agent 和 Skill 在同一客户端目录、连接、账号、内部库和工程下共享已落盘的最新内容。正式历史、发布、注册、运行、外部固定引用以服务端确认的版本为准。不同机器要等服务端确认后才能看到变更。

## 使用

遇到服务端已有事件或锁占用，保留本地内容，继续同步其他工程。占用者的事件号不能当作本次写入的回执。再次发送前先核对正式版本，版本已变就提示冲突。结果未知的写入仅核对，不自动重发。

工作台顶部的「本机同步」汇总当前账号有权查看的待办。打开正在编辑的文本或最近的工作副本，保存后即可切走。打开详情能看到工作项编号、已确认的原件数、阻塞原因和已知事件。打开单个冲突文本可对照远端、修改后另存合并结果，或明确采用远端。多文件按下文处理。普通编辑器和未点保存的输入仍遵循各自草稿规则，工作副本不会接管或覆盖旧草稿。

离线前先在线打开工作副本及要用的附件。断网重启工作台后，在仍有授权的情况下可从同步面板继续编辑。首次登录、首次打开未下载的资源、启动需要核验正式提交的 Skill、解决冲突等仍需联网。工作台运行时每 1.25 秒检查本地任务，统一负责续传。全部进程退出后，未完成工作留在本机。下次打开工作台自动恢复，无界面的 Agent 可以显式同步或等待。

以下以已有的单文件为例。在源码目录可用 `node src/cli.mjs` 代替 `capsule`。内部库在命令前加 `--scope 宿主名称`，按需设置 `--project`，同一工程的所有入口使用相同值。默认工程等于胶囊名。

```sh
capsule work read 文稿.txt
capsule work submit 文稿.txt --file change.json
capsule work status 文稿.txt --limit 10
capsule work status --id 工作项编号
capsule work flush --concurrency 2
capsule work wait 工作项编号
capsule read 文稿.txt
```

`change.json` 中填入刚读到的完整 revision。可用 `--file -` 从标准输入传入。请求编号可选，建议发起方在调用前生成 UUID 并记录。调用返回前失联时先按编号查状态。同编号同内容返回已有回执，改变目标、基线、依赖或内容会被拒绝。

```json
{
  "revision": "替换为工作版本",
  "changes": [{ "text": "修改后的全文" }]
}
```

## SDK 和桥接

```js
import { randomUUID } from "node:crypto";
const { createSkillClient } = await import(process.env.CAPSULE_SKILL_SDK);
const { work } = createSkillClient({ scope: process.env.CAPSULE_SKILL_NAME });
const target = { name: "画布", project: "画布" };
const current = await work.readJSON({ ...target, entry: "document.json" });
const doc = current.value;
doc.layers[0].x = 120;
const saved = await work.submitManifest({
  ...target, revision: current.revision, requestId: randomUUID(),
  manifest: { entry: "document.json", text: JSON.stringify(doc) },
  mergeKey: "move/" + doc.layers[0].id
});
const progress = await work.status({ id: saved.id });
const official = await work.wait({ id: saved.id, timeoutMs: 30000 });
```

外层库使用 `createSkillClient()`。内部库的 scope 和可选 incarnation 在构造时固定，不能由浏览器逐次传入。需要内外库协同时使用 `openSkillWorkspace()`。已有的 `openSkill()` 会话也提供 `.work`。JS SDK 的 `work.readJSON` 和 `work.submitManifest` 复用下表的读取和提交机制，详见[共享工作区与原生操作](skill-sdk.md#共享工作区与原生操作)。普通原件仍可使用 `work.read` 和 `work.submit`。

新接入的 Skill 缺少所需 SDK 能力时提示升级客户端。已有调用方可以沿用公开接口。每个编辑流程只选择一条写入路径，超时后保留工作项编号并查询状态，禁止换入口重发。

本地同源桥接沿用 `POST /ui/action` 的会话头、Host 和 Origin 校验。请求为 `{action:"work", operation:"read", input:{name,entry}}`，内部库另带顶层 `scope` 和 `incarnation`。仅桌面宿主可用 `{action:"work-overview",limit,offset,opened:true}` 汇总跨库待办和最近 20 个已读原件。浏览器与 CLI 返回无 NUL 的 UTF-8 文本或 base64，SDK 返回 Buffer。CLI 文件和回环请求上限 1 MiB，较大的写入直接用 SDK。较长 CLI 输出可用 `--out` 保存完整 JSON。

| 方法 | 输入与返回 |
| --- | --- |
| `context`、`directory` | 当前身份标识、宿主与内部库身份。内部库可按 path、limit、offset 缓存已读目录页。目录只用于导航，读取内容另查授权。 |
| `stat`、`read` | name、可选 project。read 可指定 entry 及期望 revision。fresh 主动探测服务端，断网时仍受离线授权限制。返回 revision、lastRevision、最后的正式 commit 和 token、editable、state，存在待办时 id 指向最早待处理项。read 另给 bytes、deleted 或本机探测的 notLocal。 |
| `submit` | revision 与有序 changes。每项提供原生 entry 及 text、bytes、base64、delete 四选一。单文件省略 entry。可重取的附件可逐项指定 retain 为 false。返回 id、revision、state、done、total。工作版本形如 `local:UUID`，不得作为服务端 token。 |
| `status` | id 查单项，或按 name、project、limit、offset 分页。默认只列待办，history 包含已完成项。可查 initialToken、initialCommit、needs、attempts、parts 里的基线、事件与实际提交。 |
| `flush`、`wait` | flush 默认处理至多 32 个分片，并发 1–4，processed 只表示已处理数。wait 按 id 跟随已合并项，返回最终正式回执。超时默认 30 秒，范围 0–1800000 毫秒，可通过 CLI 的 JSON 文件传 timeoutMs。超时不取消在途写。 |
| `inspect`、`resolve`、`recover` | 见下节。归档原件按 id 和从 0 开始的 pos 读取。 |

## 大附件与本机读取

按需读取的附件可以在整组确认后交给客户端有容量上限的原件缓存。下面的操作先将附件和清单一起写入工作副本，再由后台同步。清单沿用默认保留策略。

```js
const { revision } = await work.stat({ name });
const saved = await work.submit({ name, revision, changes: [
  { entry: "media/clip.mp4", bytes: video, retain: false },
  { entry: "index.json", text: JSON.stringify(index) }
] });
const clip = await work.read({ name, entry: "media/clip.mp4", revision: saved.revision, retain: false });
```

- 提交项的 `retain: false` 仅用于可从服务端重新取得的内容。附件一直保留到整组确认，遇到冲突或结果未知时仍可在本机读取。明确放弃的分支依旧归档。已确认的附件不再占用工作基线，同一路径的旧基线也会清除。删除操作保留删除标记。缓存不足或留存失败不影响正式回执，不能因此重发。
- `work.read({ name, entry, revision, retain: false })` 优先读取本机工作内容，未命中时按预期版本通过统一原件缓存读取，跳过新增工作基线。它不会清理原来已保留的工作内容。需要保证离线可读的原件沿用默认读取与提交方式。
- `work.read({ name, entry, revision, localOnly: true })` 只查工作副本。命中时照常返回 bytes 或 `deleted: true`，其余返回带版本信息的 `notLocal: true`。未命中不能据此判断远端是否存在。此选项不请求远端正文，也不读取普通原件缓存，账号和版本校验仍可能联网。
- 有待办时 revision 指向最新本机版本。整组确认且没有后续待办时 revision 变为正式提交，lastRevision 仍指向刚确认的工作版本。若读取期间后台确认了分片，只有本机工作版本不变时才会按已确认的新 token 有限重读。出现新编辑须重新核对工作版本，远端并发修改不会自动成为待办的基线。
- 如果后台回执恰逢下一次保存前的授权刷新，同一工作版允许重新核对一次授权。后续本地入队仍校验工作版本，写入和上传不会因这次刷新而重复执行。

## 顺序、故障与冲突

- 单次提交最多 1000 项，不重复操作同一路径。单个原件最多 128 MiB，合计最多 256 MiB。组内附件在前、引用清单在后，整组本地事务落盘。服务端依次确认，可能产生多个正式提交。中断后只续传未确认部分，已上传的附件可能先于清单可见。超过 16 MiB 的工作原件分块发送，单次上传超时为 30 分钟，期间定期续期本机领取权。服务端配置的上传限制仍然有效。
- 同一工作副本按顺序执行。跨胶囊依赖用同一工程内已入队的 `after: [id]`。不同工程编辑同一实体会分别核对服务端基线。仅完整单原件替换可显式声明 mergeKey，以 250 毫秒延迟给连续编辑留出合并机会。仅合并同键同路径相邻、未领取未尝试且无依赖的尾项。复制、删除、撤销、恢复和上传不要指定键。被替换项为 merged，保留 successor。
- queued 表示本机已保存，checking 正在核对，sending 正在提交，confirmed 已取得正式回执。SQLite 写事务短暂领取任务，同一目标不并发发送。进程退出后领取权 45 秒到期。发送前断网或明确繁忙按退避重试，间隔最长 60 秒。每一项先复核在线权限与版本，再携带 If-Match。
- uncertain 表示发送结果未明。有 eventId 时仅查原事件。没有编号时，只在当前版本是原基线的直接后继、事件成功且原件字节或删除结果相符时认定目标已达成。API v3 不提供客户端请求号查重，这种核对无法证明写入者身份。其余情况暂停写入且只查询，禁止盲目重放。
- conflict、failed 或 uncertain 时，按队首编号 `work inspect 编号 [条目]` 逐项核对 entries、local、remote、revision 和 remoteToken。远端缺失时 remote 为 null。用 `work resolve 编号 --file resolution.json`，提供两端刚核对的 revision、remoteToken。选择 `strategy: "remote"` 采用正式版，或 `strategy: "merge"` 并提交完整的合并 changes。两种选择都会归档该目标本地分支的全部待办，相关依赖停止，已确认的服务端历史保留。原件可用 `work recover 编号 --file position.json` 取回，文件内容如 `{"pos":1}`。有未决事件时不能手工重放，无编号的未知项还需人工核对并显式传 reviewed 为 true。
- WORK_CHANGED 表示本机版本已前进，重新读取并由业务合并。权限或身份失效时停止展示和提交，原用户在线重新授权后核对。发生胶囊删除重建或历史锚点不可核验时保留旧记录并隔离，需管理员核对历史，不能按同名自动移交。

## 生命周期与权限

顶层 client.sqlite 保留现有 user_version 3，按需增加版本为 1 的 work_* 表。首次写事务为已有 work_parts 补充 retain 列，原工作项默认保留。事务使用同步落盘。原件先走统一内容校验，已打开的工作基线、排队附件和归档内容独立保存，清理可再下载缓存不会删除它们。已确认组释放排队字节，SQLite 可复用这些空间，数据库文件不会因此立即缩小。默认保留的基线和归档不会自动清理，需关注磁盘空间。请保护本机账户和工作目录，工作内容按普通本地文件存储。

服务地址、连接配置、用户、开发根、宿主和内部库身份、工程、胶囊名限定可见范围。记录凭据摘要，凭据明文留在原认证设施。正式版本以提交、token 和历史事件核验。正常复核窗口 60 秒，无法连接时最多沿用上次成功授权 12 小时且不超过凭据有效期。网络失败不会延长授权。退出、身份变化或收到拒绝时停止沿用相应授权。断网时无法即时察觉未传到本机的撤权。发送始终要求在线验证。

## 接入清单与升级回滚

| 写入入口 | 处理方式 |
| --- | --- |
| 现有 Cap 的原件、附件、文本、完整清单 | 可用 work。CLI、SDK、回环和工作台同步面板共用一套实现。业务编辑器负责校验、草稿和撤销，交出完整变更后不另建发送队列。 |
| 旧 read、get、stat、put、write、edit、普通编辑器保存、直接上传与批量导入 | 保留正式读取、原租约、原子批次和确认语义。并行写入会触发版本核对，避免两条路径同时编辑同一目标。 |
| 创建、删除整库对象、挂载、重命名、属性与说明联写、回撤 | 需全局名称、位置 token、联合提交或既有服务端事件，继续在线处理。 |
| SQL、表格、Office、转移、受信代码启动、发布与收费调用 | 保留事务、协作会话、预演或远端回执，不能用文件替换模拟。 |
| 第三方 Skill | 按能力检测迁移，工作版本只用于编辑。固定引用、正式导出或依赖确认版本的流程先 wait。 |

升级前保存各入口草稿，核对当前账号和客户端目录。关闭写进程后备份完整目录，尤其是 client.sqlite、业务私有草稿和原件。先升级客户端，重启工作台，再更新并重新加载适配的 Skill。无需修改 API v3 服务端或批量转换历史。用隔离数据依次验证离线保存、跨入口读取、回连确认、冲突和历史。

回滚前停止新写入，逐库检查待办。能确认的先确认，余下记录编号并保留整份目录。关闭新版进程后回退客户端和配套 Skill。旧客户端忽略新增表，不会发送或展示待办，存在未决项时暂停对应目标的旧版写入。恢复新版后用原账号、原目录重新核对。不要用旧数据库覆盖含新草稿的文件，也不要为回滚删除正式历史。
