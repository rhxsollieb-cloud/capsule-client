// Limit the actual stream even if Content-Length is absent. Keep the socket
// usable for a 413 response and drain the rest without retaining it.
export async function readRequestBody(request, limit) {
  if (!Number.isSafeInteger(limit) || limit <= 0) throw new RangeError("请指定请求字节上限");
  let size = 0;
  const chunks = [];
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    size += bytes.byteLength;
    if (size > limit) {
      request.resume();
      const bound = limit % 1048576 === 0 ? limit / 1048576 + "MiB" : limit + " 字节";
      throw Object.assign(new Error("请求超过" + bound), { status: 413, code: "BODY_TOO_LARGE" });
    }
    chunks.push(bytes);
  }
  return Buffer.concat(chunks, size);
}
