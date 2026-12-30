export function tooLarge() { return Object.assign(new Error("原件超过本机缓冲上限，请流式下载查看"), { status: 413, code: "CONTENT_TOO_LARGE" }); }
export function declaredSize(response) {
  const value = response.headers.get("Content-Length");
  if (value === null) return undefined;
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw Object.assign(new Error("原件长度响应无效"), { status: 502, code: "INVALID_RESPONSE" });
  return Number(value);
}

export async function boundedBytes(response, maximum, signal) {
  if (!response.body) throw Object.assign(new Error("服务端未返回原件内容"), { status: 502 });
  if (Number(response.headers.get("Content-Length")) > maximum) {
    await response.body.cancel();
    throw tooLarge();
  }
  const reader = response.body.getReader(), chunks = [];
  const cancel = () => { reader.cancel(signal.reason).catch(() => {}); };
  signal?.addEventListener("abort", cancel, { once: true });
  let size = 0;
  try {
    while (true) {
      signal?.throwIfAborted();
      const { value, done } = await reader.read();
      signal?.throwIfAborted();
      if (done) break;
      size += value.byteLength;
      if (size > maximum) { await reader.cancel(); throw tooLarge(); }
      chunks.push(Buffer.from(value));
    }
  } finally { signal?.removeEventListener("abort", cancel); reader.releaseLock(); }
  return Buffer.concat(chunks, size);
}
