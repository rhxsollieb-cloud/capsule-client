import { action } from "./api.mjs";
import { button, formField, node } from "./dom.mjs";

function size(bytes) {
  const unit = bytes >= 1e9 ? 3 : bytes >= 1e6 ? 2 : bytes >= 1000 ? 1 : 0;
  return (bytes / 1000 ** unit).toLocaleString("zh-CN", { maximumFractionDigits: 2 }) + " " + ["B", "KB", "MB", "GB"][unit];
}

export function cacheDialog(dialogs, request = action) {
  const { fields, form, actions, error } = dialogs.form("原件缓存");
  const usage = node("strong");
  const meter = node("progress", "cache-meter");
  meter.setAttribute("aria-label", "原件缓存已用比例");
  const space = node("p", "property-note");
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
  fields.append(usage, meter, space, formField("当前缓存位置", current), formField("管理操作", operation),
    limitField, moveField, hint, detail, node("small", "property-note", "仅管理本机可重新下载的原件。工程、同步仓库、草稿和运行资料不受影响。"));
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
      clear: "清空后保留容量设置，下次打开时按需重新下载。",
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
    space.textContent = state.entries.toLocaleString("zh-CN") + " 个原件 · 磁盘可用 " + size(state.freeBytes);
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
        detail.textContent = result.destination ? "已迁移并校验 " + result.moveEntries + " 个原件。" : "已完成，回收 " + size(result.removeBytes) + "。";
        if (result.retained) error.textContent = "旧目录仍有 " + result.retained + " 个文件需要手动核对。";
      } else {
        preview = result;
        detail.textContent = result.destination
          ? "将迁移 " + result.moveEntries + " 个原件（" + size(result.moveBytes) + "）到 " + result.destination + "。目标盘可用 " + size(result.destinationFreeBytes) + "。"
          : "上限 " + result.nextLimitGB + " GB，将回收 " + result.removeEntries + " 个原件（" + size(result.removeBytes) + "）。";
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
