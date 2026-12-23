(() => {
  "use strict";

  function operationError(info) {
    const error = new Error(info.message);
    for (const key of ["code", "status", "eventId", "uncertain"]) {
      if (info[key] !== undefined) error[key] = info[key];
    }
    return error;
  }

  async function request(operation, name, options = {}) {
    const id = /^\/([a-f0-9]{64})\//u.exec(window.location.pathname)?.[1];
    if (!id || window.parent === window) throw new Error("请在工作台的 HTML 预览中使用 capsule");
    const { port1, port2 } = new MessageChannel();
    let timer;
    try {
      return await new Promise((resolve, reject) => {
        const failed = (message, code) => {
          const uncertain = operation === "write";
          if (uncertain) message += "，写入结果未知，请先核对原事件和版本，不要自动重试";
          reject(operationError({ message, code, uncertain }));
        };
        timer = setTimeout(() => failed("等待工作台响应超时", "HTML_SDK_TIMEOUT"), 120000);
        port1.onmessageerror = () => failed("无法接收工作台响应", "HTML_SDK_INVALID_RESPONSE");
        port1.onmessage = ({ data }) => {
          if (data?.ok === true) resolve(data.value);
          else if (data?.ok === false && typeof data.error?.message === "string") reject(operationError(data.error));
          else failed("工作台响应格式错误", "HTML_SDK_INVALID_RESPONSE");
        };
        try {
          window.parent.postMessage({ type: "capsule:html:request", version: 1, id, operation, name, options }, "*", [port2]);
        } catch (error) {
          port2.close();
          reject(error);
        }
      });
    } finally {
      clearTimeout(timer);
      port1.close();
    }
  }

  window.capsule = Object.freeze({
    read: (name, options) => request("read", name, options),
    entries: (name, options) => request("entries", name, options),
    query: (name, options) => request("query", name, options),
    async media(name, entry) {
      const value = await request("media", name, entry === undefined ? {} : { entry });
      if (!(value instanceof Blob)) throw new Error("工作台未返回媒体原件");
      return URL.createObjectURL(value);
    },
    write: (name, options) => request("write", name, options),
  });
})();
