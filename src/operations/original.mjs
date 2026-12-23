import { assertContentVersion, revalidatedContent } from "../cache/content.mjs";

// Range and browser validators go directly to the authority, without a full-file prefetch.
export async function readOriginal(api, request, { name, entry, expectedToken, signal }) {
  const conditionals = Object.fromEntries(["range", "if-range", "if-match", "if-none-match"]
    .filter((header) => request.headers[header] !== undefined).map((header) => [header, request.headers[header]]));
  const source = request.method === "HEAD" || Object.keys(conditionals).length
    ? await api.response(api.path(name, "content", { entry }), {
      method: request.method, headers: conditionals, signal,
    }, { allowNotModified: Boolean(request.headers["if-none-match"]) })
    : (await revalidatedContent(api, name, entry, { allowStreaming: true, signal, expectedToken })).response;
  await assertContentVersion(source, expectedToken);
  if (!source.body && source.status !== 304 && request.method !== "HEAD") throw Object.assign(new Error("原件内容为空"), { status: 502 });
  return source;
}
