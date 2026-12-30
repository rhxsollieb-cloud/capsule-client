import { action, sessionGuard } from "./api.mjs";
import { button, node, replace, shortCommit } from "./dom.mjs";
import { startPolling } from "./polling.mjs";

const labels = { queued: "本地已保存，等待同步", checking: "核对版本", sending: "正在同步",
  uncertain: "结果待核对", failed: "同步失败", conflict: "版本冲突", confirmed: "已确认" };

export function syncLabel({ total, counts }) {
  const attention = (counts.failed || 0) + (counts.conflict || 0) + (counts.uncertain || 0);
  if (attention) return `同步待处理 · ${attention}`;
  if (counts.sending || counts.checking) return `正在同步 · ${total}`;
  return total ? `本地已保存 · 待同步 ${total}` : "无待同步项";
}

export function syncPanel({ enabled, onError, selection }) {
  const indicator = document.getElementById("work-sync");
  const dialog = document.getElementById("work-dialog");
  let dirty = false, generation = 0;
  const run = operation => () => operation().catch(onError);
  const call = (item, operation, input) => action("work", { operation, input,
    ...(item.scope ? { scope: item.scope, incarnation: item.incarnation } : {}) });
  const valid = () => {
    const ticket = ++generation, same = sessionGuard();
    return () => ticket === generation && same() && enabled();
  };
  const leave = () => !dirty || window.confirm("放弃本窗口尚未保存的输入？");
  dialog.addEventListener("cancel", event => { if (!leave()) event.preventDefault(); });
  dialog.addEventListener("close", () => { dirty = false; generation++; replace(dialog); });

  async function open(item, entry, review = false) {
    const current = valid();
    const target = { name: item.name, project: item.project, entry: entry || undefined };
    const record = await call(item, review ? "inspect" : "read", { ...target, id: item.id });
    if (!current()) return;
    const local = review ? record.local : record;
    const heading = node("h2", "", item.name + (entry ? " / " + entry : ""));
    const editor = node("textarea");
    editor.setAttribute("aria-label","本地工作副本");
    editor.value = local?.text ?? "";
    editor.readOnly = !record.editable || local?.text === undefined || review && record.entries.length !== 1;
    editor.oninput = () => { dirty = true; };
    const info = node("p", "", labels[record.state] + " · 正式基线 " + shortCommit(record.commit));
    const actions = node("div", "button-group");
    const save = async strategy => {
      if (!current()) throw new Error("会话已变化，请保留输入并重新核对身份");
      if (review && !window.confirm("归档这个工程当前全部未确认操作，按核对结果继续？")) return;
      const changes = [{ entry: target.entry, text: editor.value }];
      const input = review ? { id: item.id, strategy, revision: record.revision, remoteToken: record.remoteToken, changes } :
        { ...target, revision: record.revision, changes };
      editor.disabled = true;
      for (const child of actions.children) child.disabled = true;
      try {
        await call(item, review ? "resolve" : "submit", input);
        if (current()) { dirty = false; await list(); }
      } finally {
        editor.disabled = false;
        for (const child of actions.children) child.disabled = false;
      }
    };
    const body = node("div", "work-detail");
    body.append(info);
    if (local?.text !== undefined) body.append(editor);
    else body.append(node("p","", "二进制原件或已删除，请通过工作副本接口核对。"));
    if (review) {
      body.append(node("strong","", "服务端 · " + shortCommit(record.remoteCommit)),
        node("pre", "", record.remote?.text ?? "二进制原件或不存在"),
        node("p", "", "涉及的原件 · " + record.entries.map(e => e || item.name).join("、")));
      if (record.entries.length > 1)
        body.append(node("p","","多文件合并请通过 work resolve 一并提交附件与清单。"));
      if (record.state !== "uncertain" && record.editable)
        actions.append(button("采用服务端版本", run(() => save("remote"))));
    }
    if (!editor.readOnly && record.state !== "uncertain")
      actions.append(button(review ? "保存合并结果" : "保存到本机", run(() => save("merge")), "button"));
    actions.append(button("返回", run(async () => { if (leave()) { dirty = false; await list(); } })));
    replace(dialog, heading, body, actions);
  }

  async function list(offset = 0) {
    const current = valid();
    const data = await action("work-overview", { offset, limit: 20, opened: !offset });
    if (!current()) return;
    const title = node("h2", "", "本机同步 · " + syncLabel(data));
    const items = node("div", "work-items");
    const selected = selection();
    if (selected) items.append(button("打开工作副本 · " + selected.name, run(() => open(selected, selected.entry))));
    for (const item of data.items) {
      const group = node("section");
      group.append(node("strong","", [item.scope,item.name].filter(Boolean).join(" / ")),
        node("p","", [labels[item.state], item.done + "/" + item.total, item.code, item.needs.length ? "等待前序操作" : "",
          item.eventId && "事件 " + item.eventId].filter(Boolean).join(" · ")),
        node("code","",item.id));
      for (const { entry } of item.parts)
        group.append(button(entry || item.name, run(() => open(item, entry, ["conflict","failed","uncertain"].includes(item.state)))));
      items.append(group);
    }
    if (data.opened?.length) {
      const recent = node("details");
      recent.append(node("summary", "", "最近的工作副本"));
      for (const record of data.opened) {
        const title = [record.scope, record.name, record.entry, shortCommit(record.commit)].filter(Boolean).join(" / ");
        recent.append(button(title, run(() => open(record, record.entry))));
      }
      items.append(recent);
    }
    const controls = node("div", "button-group");
    if (offset) controls.append(button("上一页", run(() => list(offset - 20))));
    if (data.nextOffset !== null && data.nextOffset !== undefined) controls.append(button("下一页", run(() => list(data.nextOffset))));
    controls.append(button("刷新", run(() => list(offset))), button("关闭", () => dialog.close()));
    replace(dialog, title, items, controls);
    if (!dialog.open) dialog.showModal();
  }

  indicator.onclick = run(() => list());
  const poll = startPolling(async () => {
    const same = sessionGuard();
    const data = await action("work-overview", { limit: 1 });
    if (!same() || !enabled()) return;
    indicator.textContent = syncLabel(data);
    indicator.classList.toggle("work-warning", !!(data.counts.failed || data.counts.conflict || data.counts.uncertain));
  }, { interval: 3000, enabled, onError: () => { indicator.textContent = "同步状态未知"; } });
  return { wake: poll.wake, dirty: () => dirty, reset() {
    if (!dirty) generation++;
    indicator.textContent = "本机同步";
    if (!dirty && dialog.open) dialog.close();
  } };
}
