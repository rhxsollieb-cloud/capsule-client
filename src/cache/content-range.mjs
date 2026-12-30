import { storedBody } from "./content-stream.mjs";

const invalidRange = () => Object.assign(new Error("原件读取范围无效"), { status: 416 });

export function rangeBounds(range, size) {
  const parts = typeof range === "string" && /^bytes=(\d*)-(\d*)$/.exec(range);
  if (!parts || (!parts[1] && !parts[2]) || !parts.slice(1).every(value => Number.isSafeInteger(Number(value))))
    throw invalidRange();
  const start = parts[1] ? Number(parts[1]) : Math.max(size - Number(parts[2]), 0);
  const end = parts[1] && parts[2] ? Math.min(Number(parts[2]), size - 1) : size - 1;
  if (start > end) throw invalidRange();
  return { start, end };
}

export async function localRange(hit, range, sourceHeaders) {
  const size = hit.bytes?.length ?? hit.size;
  const { start, end } = rangeBounds(range, size);
  const body = await storedBody(hit);
  const headers = new Headers(sourceHeaders);
  headers.set("ETag", hit.etag);
  headers.set("Accept-Ranges", "bytes");
  headers.set("Content-Length", String(end - start + 1));
  headers.set("Content-Range", "bytes " + start + "-" + end + "/" + size);
  headers.delete("Content-Encoding");
  return new Response(body.slice(start, end + 1), { status: 206, headers });
}
