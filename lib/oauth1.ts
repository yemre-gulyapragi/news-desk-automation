import { createHmac, randomBytes } from "node:crypto";

function percent(value: string) {
  return encodeURIComponent(value).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
}

export function oauth1Header(input: {
  method: string;
  url: string;
  consumerKey: string;
  consumerSecret: string;
  token?: string;
  tokenSecret?: string;
  extra?: Record<string, string>;
}) {
  const nonce = randomBytes(16).toString("hex");
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const params: Record<string, string> = {
    oauth_consumer_key: input.consumerKey,
    oauth_nonce: nonce,
    oauth_signature_method: "HMAC-SHA1",
    oauth_timestamp: timestamp,
    oauth_version: "1.0",
    ...input.extra,
  };
  if (input.token) params.oauth_token = input.token;
  const baseParams = Object.keys(params)
    .sort()
    .map((key) => `${percent(key)}=${percent(params[key])}`)
    .join("&");
  const base = `${input.method.toUpperCase()}&${percent(input.url)}&${percent(baseParams)}`;
  const signingKey = `${percent(input.consumerSecret)}&${percent(input.tokenSecret || "")}`;
  params.oauth_signature = createHmac("sha1", signingKey).update(base).digest("base64");
  return `OAuth ${Object.keys(params)
    .sort()
    .map((key) => `${percent(key)}="${percent(params[key])}"`)
    .join(", ")}`;
}
