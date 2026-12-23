import { action } from "./api.mjs";
import { button, formField, kindLabels, node } from "./dom.mjs";

function size(bytes) {
  const unit = bytes >= 1e9 ? 3 : bytes >= 1e6 ? 2 : bytes >= 1000 ? 1 : 0;
  return (bytes / 1000 ** unit).toLocaleString("zh-CN", { maximumFractionDigits: 2 }) + " " + ["B", "KB", "MB", "GB"][unit];
}

const categoryLabels = { ...kindLabels, text: "文字与配置", document: "文档", derived: "派生缓存", other: "其他" };

function showUsage(container, categories) {
  container.hidden = !categories;
  if (!categories) return;
  const lines = [];
  for (const group of [["image", "video", "audio"], ["text", "document"], ["derived", "other"]]) {
    const parts = group.filter(key => categories[key]).map(key => {
      const { entries, usedBytes } = categories[key];
      return categoryLabels[key] + " " + size(usedBytes) + "（" + entries.toLocaleString("zh-CN") + " 条）";
    });
    if (parts.length) lines.push(node("div", "", parts.join(" · ")));
  }
  lines.push(node("div", "", "原件类型按文件扩展名估算。Skill 缩略图和附件已计入总量。"));
  container.replaceChildren(...lines);
}

export function cacheDialog(dialogs, request = action) {
  const { fields, form, actions, error } = dialogs.form("原件缓存");
  const usage = node("strong");
  const meter = node("progress", "cache-meter");
  meter.setAttribute("aria-label", "原件缓存已用比例");
  const space = node("p", "property-note");
  const breakdown = node("div", "property-note");
  const current = node("input", "property-input");
  current.readOnly = true;
  const operation = node("select", "property-input");
  for (const [key, title] of [["limit", "调整容量上限"], ["move", "迁移缓存位置"], ["reset", "迁回默认位置"], ["clear", "清空原件缓存"]]) {
    const option = node("option", "", title);
    option.value = key;
    operation.append(option);
  }
  const limit = node("input", "property-input");
  Object.assign(limit, { type: "number", min: "0", max: "1000000", step: "1" });
  const destination = node("input", "property-input");
  destination.placeholder = "输入新目录或专用空目录的绝对路径";
  const limitField = formField("容量上限（GB）", limit);
  const moveField = formField("新缓存位置", destination);
  const hint = node("p", "property-note");
  const detail = node("p", "property-note cache-result", "正在读取缓存信息…");
  detail.setAttribute("role", "status");
  const submit = node("button", "button primary", "预览");
  const refresh = button("刷新", () => load());
  const close = button("关闭", () => dialogs.element.close());
  actions.replaceChildren(refresh, close, submit);
  fields.append(usage, meter, space, breakdown, formField("当前缓存位置", current), formField("管理操作", operation),
    limitField, moveField, hint, detail, node("small", "property-note", "仅管理本机可重新下载或生成的缓存。工程、同步仓库、草稿和运行资料不受影响。"));
  const controls = [operation, limit, destination, submit];
  let data, preview, busy = false;
  function lock(value) {
    busy = value;
    for (const control of controls) control.disabled = value || !data;
    refresh.disabled = value;
  }
  function reset() {
    preview = null;
    submit.textContent = "预览";
    const mode = operation.value;
    limitField.classList.toggle("hidden", mode !== "limit");
    moveField.classList.toggle("hidden", mode !== "move");
    limit.required = mode === "limit";
    destination.required = mode === "move";
    if (mode !== "limit" && data) limit.value = data.limitGB;
    hint.textContent = {
      limit: "默认 100 GB。调低时按最近使用时间回收，设为 0 会清空并停用。",
      move: "先复制并逐个校验，再切换目录并回收旧副本。请保持两块磁盘连接。",
      reset: "迁回 " + (data?.defaultLocation || "默认缓存目录"),
      clear: "清空后保留容量设置，下次打开时按需重新下载或生成。",
    }[mode];
    detail.textContent = "";
    error.textContent = "";
  }
  function show(state) {
    data = state;
    current.value = state.location;
    limit.value = state.limitGB;
    usage.textContent = state.limitBytes ? size(state.usedBytes) + " / " + size(state.limitBytes) : "缓存已停用";
    meter.max = state.limitBytes || 1;
    meter.value = state.usedBytes;
    space.textContent = state.entries.toLocaleString("zh-CN") + " 条缓存 · 磁盘可用 " + size(state.freeBytes) + " · 预留 " + size(state.reserveBytes) +
      (state.freeBytes <= state.reserveBytes ? "，空间紧张，已暂停新增缓存" : "");
    showUsage(breakdown, state.byCategory ?? state.mediaByExtension);
    operation.querySelector('[value="reset"]').disabled = state.isDefault;
    if (state.isDefault && operation.value === "reset") operation.value = "limit";
    reset();
  }
  async function load() {
    lock(true);
    try { show(await request("cache")); }
    catch (cause) { detail.textContent = ""; error.textContent = cause.message; }
    finally { lock(false); }
  }
  operation.addEventListener("change", reset);
  limit.addEventListener("input", reset);
  destination.addEventListener("input", reset);
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (busy || !data) return;
    const change = { limit: { limitGB: limit.valueAsNumber }, move: { moveTo: destination.value },
      reset: { resetLocation: true }, clear: { clear: true } }[operation.value];
    const apply = Boolean(preview);
    lock(true);
    error.textContent = "";
    detail.textContent = apply ? "正在处理，请勿断开磁盘或停止工作台…" : "正在核对…";
    try {
      const result = await request("cache", { ...change, dryRun: !apply, ...(apply && { revision: preview.revision }) });
      if (apply) {
        show(result);
        if (result.destination) destination.value = "";
        detail.textContent = result.destination ? "已迁移并校验 " + result.moveEntries + " 条缓存。" : "已完成，回收 " + size(result.removeBytes) + "。";
        if (result.retained) error.textContent = "旧目录仍有 " + result.retained + " 个文件需要手动核对。";
      } else {
        preview = result;
        detail.textContent = result.destination
          ? "将迁移 " + result.moveEntries + " 条缓存（" + size(result.moveBytes) + "）到 " + result.destination + "。目标盘可用 " + size(result.destinationFreeBytes) + "。"
          : "上限 " + result.nextLimitGB + " GB，将回收 " + result.removeEntries + " 条缓存（" + size(result.removeBytes) + "）。";
        submit.textContent = result.destination ? "确认迁移" : change.clear ? "确认清空" : "确认调整";
      }
    } catch (cause) {
      reset();
      error.textContent = cause.message + (apply ? " 请刷新核对当前状态。" : "");
    } finally { lock(false); }
  });
  dialogs.show();
  return load();
}

export function runSpaceDialog(dialogs, request = action) {
  const { fields, actions, error } = dialogs.form("运行空间管理");
  const detail = node("p", "property-note cache-result", "先扫描本机外层运行目录，文件较多时可能需要几分钟。");
  detail.setAttribute("role", "status");
  fields.append(node("strong", "", "回收重复的运行副本"),
    node("p", "property-note", "每个工具的每个提交保留最新成功副本。仅处理与原提交逐文件一致的旧成功副本。新增文件、修改、失败记录、运行输出和生产回执均保留。"),
    node("p", "property-note", "请先关闭使用旧副本的程序。显示的是文件大小，磁盘实际释放量可能更小。"), detail);
  let token;
  const close = button("关闭", () => dialogs.element.close());
  const scan = button("扫描并预览", async () => {
    const apply = token;
    token = undefined;
    scan.disabled = true;
    error.textContent = "";
    detail.textContent = apply ? "正在复核并回收，请勿停止工作台…" : "正在核对运行记录、目录和原提交…";
    try {
      const result = await request("run-space", apply ? { apply } : {});
      token = result.token;
      detail.textContent = (apply ? "已回收 " : "可回收 ") + result.copies + " 个副本（" + size(result.bytes) +
        "），跳过 " + result.skipped + " 个。磁盘可用 " + size(result.freeBytes) + "。";
    } catch (cause) {
      detail.textContent = "";
      error.textContent = cause.message + " 请重新扫描。";
    } finally {
      scan.disabled = false;
      scan.textContent = token ? "确认回收" : "重新扫描";
    }
  });
  actions.replaceChildren(close, scan);
  dialogs.show();
}
