// FatSecret Platform API client (server only).
//
// Two ways to authenticate, chosen by the env vars that are set:
//   OAuth 1.0  FATSECRET_CLIENT_ID + FATSECRET_CONSUMER_SECRET. Each request is
//              signed (HMAC-SHA1). FatSecret applies NO IP restriction to it,
//              so it works from Vercel, whose outgoing IPs change.
//   OAuth 2.0  FATSECRET_CLIENT_ID + FATSECRET_CLIENT_SECRET. A bearer token,
//              but every request must come from an IP whitelisted in the
//              FatSecret console; otherwise FatSecret answers HTTP 200 with
//              {"error": {"code": 21, "message": "Invalid IP address detected"}}.
//
// On 2026-12-09 every food lookup failed with code 21 (the home IP had
// changed) and the route reported it as "Food not found".

import crypto from "node:crypto"

const enc = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase())

export class FatSecretError extends Error {
  constructor(public code: number | null, message: string) {
    super(message)
  }
}

export function fatsecretAuthMode(): "oauth1" | "oauth2" | null {
  if (!process.env.FATSECRET_CLIENT_ID) return null
  if (process.env.FATSECRET_CONSUMER_SECRET) return "oauth1"
  if (process.env.FATSECRET_CLIENT_SECRET) return "oauth2"
  return null
}

/** OAuth 1.0 signed URL for a GET request (RFC 5849, HMAC-SHA1, no token). */
export function signOAuth1(url: string, params: Record<string, string>, key: string, secret: string, now = Date.now(), nonce = crypto.randomBytes(8).toString("hex")) {
  const all: Record<string, string> = {
    ...params,
    oauth_consumer_key: key,
    oauth_nonce: nonce,
    oauth_signature_method: "HMAC-SHA1",
    oauth_timestamp: String(Math.floor(now / 1000)),
    oauth_version: "1.0",
  }
  const normalized = Object.keys(all)
    .sort()
    .map((k) => `${enc(k)}=${enc(all[k])}`)
    .join("&")
  const base = ["GET", enc(url), enc(normalized)].join("&")
  all.oauth_signature = crypto.createHmac("sha1", `${enc(secret)}&`).update(base).digest("base64")
  return `${url}?${Object.keys(all).map((k) => `${enc(k)}=${enc(all[k])}`).join("&")}`
}

async function oauth2Token(): Promise<string> {
  const res = await fetch("https://oauth.fatsecret.com/connect/token", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization:
        "Basic " + Buffer.from(`${process.env.FATSECRET_CLIENT_ID}:${process.env.FATSECRET_CLIENT_SECRET}`).toString("base64"),
    },
    body: "grant_type=client_credentials&scope=basic",
  })
  const data = await res.json().catch(() => null)
  if (!data?.access_token) throw new FatSecretError(null, `token request failed (${res.status}): ${data?.error ?? "no token"}`)
  return data.access_token as string
}

/**
 * GET a FatSecret REST endpoint ("foods/search/v1", "food/v5") with
 * format=json. Throws FatSecretError for API errors reported in the body.
 */
export async function fatsecretGet(path: string, params: Record<string, string>): Promise<any> {
  const mode = fatsecretAuthMode()
  if (!mode) throw new FatSecretError(null, "FatSecret credentials are not set")
  const url = `https://platform.fatsecret.com/rest/${path}`
  const query = { ...params, format: "json" }
  let res: Response
  if (mode === "oauth1") {
    res = await fetch(signOAuth1(url, query, process.env.FATSECRET_CLIENT_ID!, process.env.FATSECRET_CONSUMER_SECRET!))
  } else {
    const token = await oauth2Token()
    res = await fetch(`${url}?${new URLSearchParams(query)}`, { headers: { Authorization: `Bearer ${token}` } })
  }
  const data = await res.json().catch(() => null)
  if (!data) throw new FatSecretError(null, `bad response (${res.status})`)
  if (data.error) throw new FatSecretError(Number(data.error.code) || null, `FatSecret error ${data.error.code}: ${data.error.message}`)
  return data
}
