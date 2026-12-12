import mermaid from "mermaid";

mermaid.initialize({ startOnLoad: false, securityLevel: "strict", htmlLabels: false, suppressErrorRendering: true });

window.addEventListener("message", async (event) => {
  if (event.source !== parent || event.origin !== new URL(location.href).origin) return;
  const port = event.ports[0];
  if (!port || typeof event.data !== "string") return;
  try {
    const { svg } = await mermaid.render("capsule-diagram", event.data, document.querySelector("main"));
    const diagram = new DOMParser().parseFromString(svg, "image/svg+xml").documentElement;
    port.postMessage({ svg, width: diagram.viewBox?.baseVal.width });
  } catch {
    port.postMessage({ error: true });
  } finally {
    port.close();
  }
});
