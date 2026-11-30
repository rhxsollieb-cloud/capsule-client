const loopbackHosts = new Set(["127.0.0.1", "[::1]", "localhost"]);

export function secureServiceUrl(url) {
  return url.protocol === "https:" || (url.protocol === "http:" && loopbackHosts.has(url.hostname));
}

export function assertCredentialTransport(url) {
  if (secureServiceUrl(url)) return;
  throw Object.assign(new Error("远程账户操作和凭据传输需要 HTTPS，本机开发可使用回环 HTTP"), {
    status: 400, code: "HTTPS_REQUIRED",
  });
}
