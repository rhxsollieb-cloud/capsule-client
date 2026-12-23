import { button, node } from "./dom.mjs";

const reads = { read: "读取正文", query: "查询数据", entries: "列出文件", media: "读取原件" };

// Keep quoted strings and invisible controls unambiguous, including in SQL parameters.
function display(value, indent) {
  return JSON.stringify(value, null, indent).replace(/[\p{Cf}\p{Zl}\p{Zp}\u007f-\u009f]/gu, character =>
    character.split("").map(unit => "\\u" + unit.charCodeAt(0).toString(16).padStart(4, "0")).join(""));
}

function field(list, label, value) {
  list.append(node("dt", "", label), node("dd", "html-request-value", display(value)));
}

export async function confirmHtmlAccess({ source, entry, commit, draft, target, operation, statements, signal }) {
  const write = operation === "write";
  if (signal?.aborted || ![source, entry, commit, target].every(value => typeof value === "string" && value)) return false;
  if (write) {
    if (!Array.isArray(statements) || !statements.length || !statements.every(item => typeof item?.sql === "string" && item.sql.trim())) return false;
  } else if (!Object.hasOwn(reads, operation)) return false;

  const title = write ? "工作台 · 确认数据库写入" : "工作台 · 确认读取权限";
  const dialog = node("dialog", "html-consent");
  dialog.setAttribute("aria-label", title);
  const header = node("div", "dialog-header");
  header.append(node("h2", "", title));
  const body = node("div", "html-consent-body");
  const fields = node("dl", "html-request-fields");
  field(fields, "来源胶囊", source);
  field(fields, "预览入口", entry);
  field(fields, draft ? "未保存草稿的基础版本" : "已保存版本", commit);
  field(fields, write ? "目标数据库" : "目标胶囊", target);
  body.append(fields);
  const detail = write
    ? "本次将向目标数据库提交 " + statements.length + " 条 SQL。请逐条核对语句和参数，提交后无法在此页面撤销。"
    : "页面请求" + reads[operation] + "。允许后，在本次预览期间，页面可以读取整个目标胶囊，包括正文、附件和可查询的数据。若其他操作更新了目标胶囊，再次读取时会重新询问。";
  body.append(node("p", "", detail));
  body.append(node("p", "html-consent-risk", "页面可能将获得的信息带出知识库。请仅允许你信任的页面。"));
  if (write) body.append(node("pre", "html-request-value html-write-statements", display(statements, 2)));
  const actions = node("div", "dialog-actions");
  const reject = button("拒绝");
  reject.autofocus = true;
  const accept = button(write ? "提交本次写入" : "允许本次预览读取", null, write ? "button danger" : "button primary");
  actions.append(reject, accept);
  dialog.append(header, body, actions);

  return new Promise(resolve => {
    const lifecycle = new AbortController();
    const listeners = { signal: lifecycle.signal };
    const finish = allowed => {
      if (lifecycle.signal.aborted) return;
      lifecycle.abort();
      if (dialog.open) dialog.close();
      dialog.remove();
      resolve(allowed);
    };
    const deny = () => finish(false);
    reject.addEventListener("click", deny, listeners);
    accept.addEventListener("click", () => finish(dialog.open && !signal?.aborted && !document.fullscreenElement), listeners);
    dialog.addEventListener("cancel", deny, listeners);
    dialog.addEventListener("close", deny, listeners);
    signal?.addEventListener("abort", deny, listeners);

    async function show() {
      if (document.fullscreenElement) await document.exitFullscreen();
      if (lifecycle.signal.aborted) return;
      if (document.fullscreenElement || document.querySelector("dialog[open]")) return deny();
      document.body.append(dialog);
      dialog.showModal();
      reject.focus({ preventScroll: true });
    }
    show().catch(deny);
  });
}

export function clearHtmlWriteReports() {
  document.getElementById("html-write-reports")?.remove();
}

export function reportHtmlWrite({ source, target, eventId, ok, uncertain, message }) {
  let reports = document.getElementById("html-write-reports");
  if (!reports) {
    reports = node("section", "html-write-reports");
    reports.id = "html-write-reports";
    reports.setAttribute("aria-label", "工作台 · HTML 页面写入结果");
    document.body.append(reports);
  }
  const success = ok && !uncertain;
  const result = uncertain ? "写入结果待核对" : success ? "写入成功" : "写入失败";
  const item = node("article", "html-write-report");
  const content = node("div");
  content.setAttribute("role", success ? "status" : "alert");
  const fields = node("dl", "html-request-fields");
  field(fields, "来源胶囊", source);
  field(fields, "目标数据库", target);
  if (eventId) field(fields, "事件 ID", eventId);
  if (message) field(fields, "详情", message);
  content.append(node("strong", success ? "" : "error-message", "工作台 · " + result), fields);
  if (uncertain) content.append(node("p", "", "请先核对原操作的结果，避免重复提交。"));
  item.append(content, button("关闭", () => {
    item.remove();
    if (!reports.childElementCount) reports.remove();
  }));
  reports.prepend(item);
  reports.scrollTop = 0;
}
