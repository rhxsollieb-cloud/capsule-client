import { clientUpdateStatus } from "./api.mjs";
import { button, node } from "./dom.mjs";

export function subscribeUpdates(receive, { read = clientUpdateStatus, schedule = setTimeout, cancel = clearTimeout } = {}) {
  const controller = new AbortController();
  const { signal } = controller;
  let after, timer, backoff = 2000;
  async function poll() {
    try {
      const result = await read({ after, signal });
      if (signal.aborted || result.state === "disabled") return;
      if (!result.latest) throw new Error("缺少版本标识");
      if (after !== result.latest) receive(result);
      after = result.latest;
      backoff = 2000;
      timer = schedule(poll, 500);
    } catch (error) {
      if (signal.aborted || [401, 403].includes(error.status)) return;
      // An earlier server may not have the endpoint yet. Do not disrupt work.
      if (error.status === 404) backoff = 300000;
      timer = schedule(poll, backoff);
      backoff = Math.min(backoff * 2, 300000);
    }
  }
  void poll();
  return () => { controller.abort(); cancel(timer); };
}

export function updateNotices({ dialogs, notify, hasDrafts, onError }) {
  const banner = document.getElementById("client-update");
  let latest, unsubscribe, dismissed;
  const display = (state) => {
    latest = state;
    const show = state.state === "available" && state.latest !== dismissed;
    banner.classList.toggle("hidden", !show);
    if (show) {
      banner.textContent = "客户端有更新 · 查看";
      banner.title = "查看主分支 " + state.latest.slice(0, 12) + " 的更新方式";
      if (banner.closest(".library-collapsed")) notify("客户端有更新，可在知识库菜单中查看");
    }
  };
  function details(state) {
    if (dialogs.element.open) return;
    const available = state.state === "available";
    const title = available ? "客户端有更新" : state.state === "current" ? "已是最新版本"
      : state.state === "ahead" ? "本机已包含通知中的版本" : "无法识别本机版本";
    const { fields, actions, form } = dialogs.form(title);
    form.addEventListener("submit", event => event.preventDefault());
    fields.append(node("p", "property-note", "本机 " + (state.current?.slice(0, 12) || "未知") +
      "　·　官方主分支 " + state.latest.slice(0, 12)));
    if (hasDrafts()) fields.append(node("p", "error-message", "当前有未保存的内容，请先保存再退出工作台。"));
    if (available || state.state === "unknown") {
      if (state.channel === "git") {
        fields.append(node("p", "", state.automatic
          ? "保存工作，在启动终端按 Ctrl+C 停止工作台，再运行 npm run ui。启动时会检查官方主分支并尝试更新。"
          : "自动更新已停用。保存并停止工作台后，运行 capsule self-update，再运行 npm run ui。"),
        node("p", "property-note", "本机有冲突或无法快进时会暂缓更新。可用 capsule self-update --check 查看版本。"));
      } else {
        fields.append(node("p", "", state.channel === "zip"
          ? "请核对最新发行包和校验值，解压到新目录。保留原目录和本机数据。"
          : "当前安装未启用官方主分支自动更新。请保留本机改动并联系维护者。"));
        const link = node("a", "", "查看官方发行包");
        link.href = "https://github.com/rhxsollieb-cloud/capsule-client/releases/latest";
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        fields.append(link);
      }
    }
    actions.replaceChildren(button("知道了", () => dialogs.element.close()));
    if (available) actions.prepend(button("此版本不再提醒", () => {
      dismissed = state.latest;
      if (latest) display(latest);
      dialogs.element.close();
    }));
    dialogs.show();
  }
  banner.addEventListener("click", () => { if (latest) details(latest); });
  return {
    start() { unsubscribe?.(); unsubscribe = subscribeUpdates(display); },
    stop() { unsubscribe?.(); latest = null; banner.classList.add("hidden"); },
    async check() {
      try {
        const state = await clientUpdateStatus({ manual: true });
        display(state);
        details(state);
      } catch (error) {
        if (error.status === 404) notify("当前服务端暂不支持版本通知，可运行 capsule self-update --check", true);
        else onError(error);
      }
    },
  };
}
