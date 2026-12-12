import { node } from "./dom.mjs";

let pending = Promise.resolve();

// Compute geometry in an opaque-origin frame, then display only an inert SVG image.
async function layout(source) {
  const frame = node("iframe", "mermaid-layout");
  frame.title = "排版 Mermaid 图表";
  frame.setAttribute("sandbox", "allow-scripts");
  const channel = new MessageChannel();
  let timer;
  try {
    return await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error("图表排版超时")), 30000);
      channel.port1.onmessage = ({ data }) => {
        if (typeof data?.svg === "string") resolve(data);
        else reject(new Error("图表排版失败"));
      };
      frame.addEventListener("load", () => {
        frame.contentWindow.postMessage(source, "*", [channel.port2]);
      }, { once: true });
      frame.addEventListener("error", reject, { once: true });
      frame.src = "/vendor/mermaid-frame.html";
      document.body.append(frame);
    });
  } finally {
    clearTimeout(timer);
    channel.port1.close();
    channel.port2.close();
    frame.remove();
  }
}

async function showDiagram(code) {
  if (!code.isConnected) return;
  const pre = code.parentElement;
  const { svg, width } = await layout(code.textContent);
  if (!code.isConnected) return;
  const image = node("img", "markdown-diagram");
  image.alt = "Mermaid 图表";
  if (Number.isFinite(width) && width > 0) image.width = Math.ceil(width);
  const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
  try {
    image.src = url;
    await image.decode();
    const scroll = node("div", "markdown-diagram-scroll");
    const zoom = node("button", "markdown-diagram-zoom");
    zoom.type = "button";
    zoom.setAttribute("aria-label", "按原尺寸查看图表");
    zoom.setAttribute("aria-pressed", "false");
    zoom.addEventListener("click", () => {
      zoom.setAttribute("aria-pressed", String(zoom.getAttribute("aria-pressed") !== "true"));
    });
    zoom.append(image);
    scroll.append(zoom);
    pre.replaceWith(scroll);
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function renderMermaid(code) {
  pending = pending.then(() => showDiagram(code)).catch(() => {
    code.parentElement?.before(node("p", "error-message", "Mermaid 图表未能渲染，以下为原始代码。"));
  });
}
