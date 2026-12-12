# 连接、登录与 Agent 操作

人和Agent都用用户名、密码登录同一账户，通过同一个/api/access/login取得登录会话。前端与CLI复用身份、权限和保存接口，同一配置默认共享会话。员工不需要修改环境文件，客户端不保存密码。

## 首次连接

安装依赖后运行 `npm run ui`，Windows PowerShell 使用 `npm.cmd run ui`。打开终端输出的回环地址，在连接页填写管理员单独提供的知识库服务器地址、用户名及密码。Office 地址在「Office 连接设置」填写。参照[远程连接说明](tencent-connection.md)填写完整地址。

登录后进入知识库。cube菜单的“连接与登录”可查看身份、换服务器、换账户、修改密码或退出；“账户与管理”提供管理员工、凭据、cap权限、审计及备份功能，不增加常驻账户栏。

远程账户写入以及携带登录会话、长期 Bearer 或编辑租约的请求都使用 HTTPS。前端和 CLI 在发送前检查实际目标。CLI 收到本机错误 `HTTPS_REQUIRED` 表示请求尚未发送。原来通过环境变量配置远程 HTTP 的脚本，需将服务端根地址改为对应的 HTTPS 地址。本机开发可使用 127.0.0.1、localhost 或 [::1] 的 HTTP 地址。错误密码、停用账户或未配置密码时不会覆盖当前有效连接；网络失败保留资料和诊断，不据此自动注销或重新提交。

人或 Agent 可使用 CLI 连接、登录。先把示例域名和用户名替换为管理员提供的实际值：

```sh
node src/cli.mjs connection https://knowledge.example.com --office-url https://office.example.com
node src/cli.mjs login 你的用户名
node src/cli.mjs me
node src/cli.mjs whoami
node src/cli.mjs ls /
```

login隐藏交互输入密码；未提供用户名时也会询问。Agent在非交互环境使用`--password-file UTF-8文件`或`--password-file -`从标准输入读取同一账户密码，不另行签发长期令牌。命令不接受明文密码argv；密码文件放在本人私有目录，不写共享脚本、命令历史、cap或Git。connection不带地址显示当前地址和配置位置，不返回令牌。

同一配置的工作台正在运行时，CLI连接、登录、退出和改密优先调用该本机桥接，协调Skill生命周期及身份切换；未发现匹配桥接时才独立操作。POST发送后的超时或未知响应不会回退并重放；先用connection与me核对实际状态。不同CAPSULE_CONFIG_HOME的工作台相互独立。 工作台将身份查询计入在途操作。登录、连接、退出或改密独占切换过程，并在发布新身份前等待已开始的请求结束。切换期间新发起的身份查询或业务操作返回 HTTP 409，调用方可在当前操作结束后重新查询状态。

## 账户与会话

用户UUID是稳定身份；username是可修改且规范化后全库唯一的登录名，name是显示名称。管理员可修改两者、重设密码或停用员工，修改携读取时的用户revision。用户名按NFKC及小写规范化，允许2至64字符的Unicode字母、数字及._@-，以字母或数字开头。

密码为12至256字符，不得全为空白或含NUL/换行。服务端保存带随机盐的scrypt哈希，不返回密码或哈希。登录生成12小时有效、可撤销的session，过期后需重新登录；服务端每次请求及实际提交前检查会话、员工状态和权限。当前没有自动刷新、企业SSO、MFA或邮件找回，忘记密码由管理员重设。

可在连接页修改本人密码，也可执行：

```sh
node src/cli.mjs password-change
node src/cli.mjs logout
```

改密撤销该账户的全部登录会话，人和Agent都需重新登录；管理员重设密码同样生效。退出撤销当前会话，同一配置的前端和CLI随之退出；其他独立配置的会话不会因本次退出一起撤销。更改用户名不改变UUID、既有cap授权或审计，后续登录使用新用户名。

## 本机保存与隔离

macOS 可为当前项目启用 CLI 到期重登。在登录钥匙串创建通用密码，服务名为 `capsule-client:<项目绝对路径>:<服务端根地址>`，账户填登录名，密码填该账户的密码。在项目的 `.local/keychain-login.json` 保存 `serverUrl`、`username`、`userId` 三个字段，用户 ID 取自 `me` 的 `principal.id`。下次业务命令遇到该账户已到期的本机会话时，会在执行命令前从钥匙串重新登录。并发命令共用新会话。显式退出会清除会话，切换账户或隔离配置后也不会触发原账户重登。删除本项目的配置文件即可停用，到「钥匙串访问」可移除保存的密码。

ConnectionStore在当前用户私有目录保存connection.sqlite，记录服务器和Office地址、本机桥接地址及登录会话令牌，不保存密码。人和Agent在同一操作系统用户、同一配置下默认读取同一会话，具有同样的账户权限和12小时有效期。

| 系统 | 默认连接目录 |
| --- | --- |
| Windows | `%LOCALAPPDATA%\Capsule`；缺少LOCALAPPDATA时使用用户目录的AppData\Local\Capsule |
| macOS | `~/Library/Application Support/Capsule` |
| Linux | `$XDG_CONFIG_HOME/capsule`；未设置时为`~/.config/capsule` |

显式CAPSULE_CONFIG_HOME优先指定连接目录；未设置它时，显式CAPSULE_CLIENT_HOME也隔离连接。相对值按启动目录解析，跨入口使用同一个绝对路径。连接目录与缓存目录各有职责：paths显示缓存/运行位置，connection显示连接数据库位置；Windows默认同根，macOS/Linux缓存仍默认位于安装目录.local。不会自动搬迁或删除旧缓存。

会话令牌依赖操作系统文件权限保护，不宣称已经加密或接入系统钥匙串。macOS/Linux配置文件设置0600，Windows须位于当前员工的NTFS私有目录并核对ACL。不要共享活动配置、复制connection.sqlite给同事、提交Git，或放进cap、网络共享和跨电脑同步目录。每名员工应在自己的系统账户下登录。

## 草稿与账户切换

存在未保存正文、表格、属性或Office修改时，界面拒绝切换服务器、其他账户、退出或改密，先保存或处理草稿。同一服务器、同一用户在会话过期后重新登录可保留草稿；客户端同时核对稳定用户ID，不因用户名被重新使用而误认原账户。

CLI或另一进程从外部切换同一配置后，旧页面会隐藏原账户内容并要求核对身份；原草稿不转交给新用户。需要处理旧草稿时，用旧账户重新登录，再保存或导出。网络错误不当作身份变更，不自动丢弃草稿。连接切换会停止本机客户端管理的Skill页面并重建会话，不借用旧账户继续访问。

## Agent与权限

Agent执行CLI login，或直接使用同一配置中已经登录的会话，随后用me/whoami核对实际账户。没有单独的Agent角色或额外权限；同一会话的审计主体及credentialId相同，不宣称区分每一步是人还是Agent执行。需要隔离时使用不同账户或不同CAPSULE_CONFIG_HOME，并按相同用户名密码流程登录。

既有长期Bearer接口及CAPSULE_TOKEN环境配置保留用于兼容旧脚本和维护，不作为新的Agent接入流程。显式CAPSULE_TOKEN仍优先于CLI保存的会话，旧脚本改用登录会话前须核对并移除遗留环境值；图形工作台忽略该兼容令牌。长期凭据仍可单独撤销，且不会由普通退出或改密自动撤销。部署管理员bootstrap属于独立维护恢复入口，不作为员工或Agent的日常账户。

账户仅分管理员admin和普通员工editor。管理员拥有全部权限，并为每个cap设置访问档位。`edit`允许普通员工读取和编辑。`read`保留创建者的编辑权限，其他普通员工可读取、下载或复制为新cap后编辑。`none`仅允许管理员访问。新建或复制的cap默认`edit`，副本的创建者为执行复制的账户，拥有独立的权限和版本历史。普通员工不能更改cap权限。服务端将旧viewer迁为editor并保留用户UUID。

权限适用于该cap全部挂载，不继承虚拟父节点，也不随内容回撤改变；同名重建是新的普通cap。管理员在“账户与管理→胶囊权限”使用三档下拉设置，CLI使用相同接口：

```sh
node src/cli.mjs cap-access 产品说明.md
node src/cli.mjs cap-access 产品说明.md --revision 当前权限修订 --permission read
node src/cli.mjs copy 产品说明.md 我的副本.md --token 源cap的token
node src/cli.mjs mount 我的副本.md /我的副本.md
```

cap-access不传修改字段时只读查询；权限revision来自该查询，不能用正文token代替。旧脚本权限命令的迁移见[CLI 说明](cli-parity.md#命令与共享操作)。复制不获取源编辑锁、不改变源内容，CLI成功后另行挂载；若复制结果未知，先查目标名称和原eventId，不自动重放。具体规则由[服务端身份说明](../../capsule-server/docs/access.md)维护。

登录会话、兼容长期凭据、正文版本token、位置token和编辑租约proof不能互换。登录不绕过版本保护或占用检查；启动Skill时从子进程环境移除客户端指定认证变量，不构成安全沙箱。
