import { isIconPreset } from "./icons.mjs";

const protocol = "capsule:internal:";
const responseTimeout = 30_000;

function loopbackOrigin(source) {
  let url;
  try { url = new URL(source); }
  catch { return null; }
  if (url.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(url.hostname) ||
      !url.port || url.username || url.password) return null;
  return url.origin;
}

export function isInternalItem(item) {
  return !!item && typeof item === "object" && !Array.isArray(item)
    && typeof item.id === "string" && !!item.id && typeof item.name === "string" && !!item.name
    && typeof item.path === "string" && item.path.startsWith("/") && typeof item.kind === "string" && !!item.kind;
}

export function connectSkillCapsules(frame, { onDeclare, onRefresh, onDrop, onState } = {}) {
  const host = frame.ownerDocument?.defaultView ?? globalThis.window;
  const pending = new Map();
  let origin = null, declared = false, closed = false;

  function settle(id, finish) {
    const request = pending.get(id);
    if (!request) return;
    pending.delete(id);
    clearTimeout(request.timer);
    finish(request);
  }

  function reset(reason) {
    origin = null;
    for (const id of pending.keys()) settle(id, ({ reject }) => reject(new Error(reason)));
    if (declared) {
      declared = false;
      onDeclare?.(false);
    }
  }

  function load() {
    reset("Skill 页面已重新载入，请先核对未确认的操作结果");
    if (closed) return;
    origin = loopbackOrigin(frame.src);
    if (origin) frame.contentWindow?.postMessage({ type: protocol + "connect", version: 1, supportsLocateOnly: true }, origin);
  }

  function receive(event) {
    if (closed || !origin || event.origin !== origin || !event.source || event.source !== frame.contentWindow) return;
    const message = event.data;
    if (!message || typeof message !== "object") return;
    if (message.type === protocol + "declare" && message.version === 1) {
      if (!declared) {
        declared = true;
        const methods = Array.isArray(message.methods)
          ? [...new Set(message.methods.filter((method) => typeof method === "string" && /^[a-z][a-z0-9-]{0,39}$/u.test(method)).slice(0, 40))]
          : undefined;
        const views = methods?.includes("list") && Array.isArray(message.views)
          ? message.views.slice(0, 12).filter((view) => view && typeof view.kind === "string" && /^[a-z][a-z0-9-]{0,39}$/u.test(view.kind)
              && typeof view.label === "string" && view.label.trim() && view.label.length <= 60)
            .map(({ kind, label, icon }) => ({ kind, label, ...(isIconPreset(icon) && { icon }) }))
          : [];
        onDeclare?.(true, { methods, ...(views.length && { views }) });
      }
      return;
    }
    if (!declared) return;
    if (message.type === protocol + "response") {
      if (typeof message.error === "string")
        settle(message.id, ({ reject }) => reject(new Error(message.error || "Skill 操作失败")));
      else if (Object.hasOwn(message, "result"))
        settle(message.id, ({ resolve }) => resolve(message.result));
    } else if (message.type === protocol + "state" && typeof message.dirty === "boolean") {
      const { dirty, active } = message;
      onState?.({ dirty, ...(active === null || isInternalItem(active) ? { active } : {}) });
    } else if (message.type === protocol + "refresh") onRefresh?.();
    else if (message.type === protocol + "drop" && Object.hasOwn(message, "ticket") && Object.hasOwn(message, "target"))
      onDrop?.(message.ticket, message.target);
  }

  frame.addEventListener("load", load);
  host?.addEventListener("message", receive);
  return {
    request(method, params) {
      if (!declared || closed || !frame.contentWindow)
        return Promise.reject(new Error("Skill 页面暂未提供内部胶囊"));
      if (typeof method !== "string" || !method)
        return Promise.reject(new Error("内部胶囊操作缺少方法名称"));
      const id = globalThis.crypto.randomUUID();
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          settle(id, ({ reject }) => reject(new Error("Skill 操作等待超时，请先核对实际结果")));
        }, responseTimeout);
        pending.set(id, { resolve, reject, timer });
        // Browser structured cloning preserves file and blob values in either direction.
        try { frame.contentWindow.postMessage({ type: protocol + "request", id, method, params }, origin); }
        catch (error) { settle(id, ({ reject }) => reject(error)); }
      });
    },
    close() {
      if (closed) return;
      closed = true;
      frame.removeEventListener("load", load);
      host?.removeEventListener("message", receive);
      reset("Skill 页面已关闭，请先核对未确认的操作结果");
    },
  };
}
