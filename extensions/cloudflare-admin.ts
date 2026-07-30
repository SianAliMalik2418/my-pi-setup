import { Type, StringEnum } from "@earendil-works/pi-ai";
import { defineTool, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const API_BASE = "https://api.cloudflare.com/client/v4";
const CONFIG_PATH = join(homedir(), ".pi", "agent", "cloudflare-admin.json");
const CLOUDFLARE_TOKEN_URL = "https://dash.cloudflare.com/profile/api-tokens";

type CloudflareAdminConfig = {
  apiToken?: string;
  connectedAt?: string;
};

function cleanToken(token: string) {
  let cleaned = token.trim();
  if (cleaned.toLowerCase().startsWith("bearer "))
    cleaned = cleaned.slice(7).trim();
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'"))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  return cleaned;
}

function readConfig() {
  try {
    return JSON.parse(
      readFileSync(CONFIG_PATH, "utf8"),
    ) as CloudflareAdminConfig;
  } catch {
    return {};
  }
}

function writeConfig(config: CloudflareAdminConfig) {
  mkdirSync(dirname(CONFIG_PATH), { recursive: true });
  writeFileSync(CONFIG_PATH, `${JSON.stringify(config, null, 2)}\n`, "utf8");
  chmodSync(CONFIG_PATH, 0o600);
}

function getConfiguredToken() {
  const token = readConfig().apiToken;
  return token ? cleanToken(token) : undefined;
}

function getEnvToken() {
  const token =
    process.env.CLOUDFLARE_API_TOKEN ?? process.env.CLOUDFLARE_API_KEY;
  return token ? cleanToken(token) : undefined;
}

function getToken() {
  const token = getEnvToken() ?? getConfiguredToken();
  if (token) return token;

  throw new Error(
    `Missing Cloudflare token. Run /plugins, choose Cloudflare, then Connect; or create ${CONFIG_PATH} with { "apiToken": "..." }.`,
  );
}

function normalizePath(path: string) {
  const trimmed = path.trim();
  if (!trimmed) throw new Error("Cloudflare API path is required");
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
    const url = new URL(trimmed);
    if (url.origin !== API_BASE) {
      throw new Error(`Only ${API_BASE} URLs are allowed`);
    }
    return `${url.pathname}${url.search}`;
  }
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

function stringifyBody(body: unknown) {
  if (body === undefined || body === null || body === "") return undefined;
  if (typeof body === "string") return body;
  return JSON.stringify(body);
}

async function cloudflareFetch(
  path: string,
  init: RequestInit,
  signal?: AbortSignal,
  tokenOverride?: string,
) {
  const response = await fetch(`${API_BASE}${normalizePath(path)}`, {
    ...init,
    signal,
    headers: {
      Authorization: `Bearer ${tokenOverride ?? getToken()}`,
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  });

  const text = await response.text();
  let parsed: unknown = text;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    // Keep non-JSON response text.
  }

  return { status: response.status, ok: response.ok, body: parsed };
}

const cloudflareApiTool = defineTool({
  name: "cloudflare_api",
  label: "Cloudflare API",
  description:
    "Call the Cloudflare v4 API using CLOUDFLARE_API_TOKEN. Use for account, zone, DNS, R2, Workers, Pages, D1, KV, Queues, and other Cloudflare administration tasks.",
  promptSnippet:
    "Call Cloudflare's v4 API for account, zone, DNS, R2, Workers, Pages, D1, KV, Queues, and related administration tasks.",
  promptGuidelines: [
    "Use cloudflare_api for Cloudflare account administration when the user asks to manage Cloudflare resources.",
    "Before destructive Cloudflare changes with cloudflare_api, state the intended endpoint and action unless the user already explicitly approved the specific change.",
    "Use Cloudflare API paths like /accounts, /accounts/{account_id}/r2/buckets, /zones, or /zones/{zone_id}/dns_records.",
  ],
  parameters: Type.Object({
    method: StringEnum(["GET", "POST", "PUT", "PATCH", "DELETE"] as const),
    path: Type.String({
      description:
        "Cloudflare API path under https://api.cloudflare.com/client/v4, e.g. /accounts or /zones/{zone_id}/dns_records",
    }),
    body: Type.Optional(
      Type.Any({ description: "JSON body for POST/PUT/PATCH requests" }),
    ),
  }),
  async execute(_toolCallId, params, signal) {
    const result = await cloudflareFetch(
      params.path,
      {
        method: params.method,
        body: stringifyBody(params.body),
      },
      signal,
    );

    if (!result.ok) {
      throw new Error(
        `Cloudflare API ${params.method} ${normalizePath(params.path)} failed with HTTP ${result.status}: ${JSON.stringify(result.body, null, 2)}`,
      );
    }

    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(result.body, null, 2),
        },
      ],
      details: result,
    };
  },
});

const cloudflareContextTool = defineTool({
  name: "cloudflare_context",
  label: "Cloudflare Context",
  description:
    "Verify the Cloudflare token and list accessible accounts and zones. Use this before making Cloudflare changes.",
  promptSnippet:
    "Verify Cloudflare credentials and list accessible accounts and zones.",
  parameters: Type.Object({}),
  async execute(_toolCallId, _params, signal) {
    const [token, accounts, zones] = await Promise.all([
      cloudflareFetch("/user/tokens/verify", { method: "GET" }, signal),
      cloudflareFetch("/accounts", { method: "GET" }, signal),
      cloudflareFetch("/zones", { method: "GET" }, signal),
    ]);

    const result = { token, accounts, zones };
    return {
      content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      details: result,
    };
  },
});

async function openUrl(pi: ExtensionAPI, url: string) {
  if (process.platform === "darwin") {
    await pi.exec("open", [url]);
    return;
  }
  if (process.platform === "win32") {
    await pi.exec("cmd", ["/c", "start", "", url]);
    return;
  }
  await pi.exec("xdg-open", [url]);
}

async function getConnectionStatus() {
  const envToken = getEnvToken();
  const configuredToken = getConfiguredToken();
  const token = envToken ?? configuredToken;
  if (!token) {
    return { connected: false, detail: "No token configured" };
  }

  try {
    const verify = await cloudflareFetch(
      "/user/tokens/verify",
      { method: "GET" },
      undefined,
      token,
    );
    if (!verify.ok) {
      return {
        connected: false,
        detail: `Token configured but verification failed (HTTP ${verify.status})`,
      };
    }

    return {
      connected: true,
      detail: envToken
        ? "Connected via environment token"
        : `Connected via ${CONFIG_PATH}`,
    };
  } catch (error) {
    return {
      connected: false,
      detail: `Could not verify token: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

export default function (pi: ExtensionAPI) {
  pi.registerTool(cloudflareContextTool);
  pi.registerTool(cloudflareApiTool);

  pi.registerCommand("plugins", {
    description: "Connect and manage Pi plugins",
    handler: async (_args, ctx) => {
      const status = await getConnectionStatus();
      const cloudflareLabel = `Cloudflare — ${status.connected ? "connected" : "not connected"}`;
      const plugin = await ctx.ui.select("Plugins", [cloudflareLabel]);
      if (!plugin) return;

      const action = await ctx.ui.select("Cloudflare", [
        `Status: ${status.connected ? "connected" : "not connected"}`,
        "Connect / reconnect in browser",
        "Disconnect saved token",
      ]);
      if (!action) return;

      if (action.startsWith("Status:")) {
        ctx.ui.notify(
          `Cloudflare: ${status.detail}`,
          status.connected ? "info" : "warning",
        );
        return;
      }

      if (action === "Disconnect saved token") {
        if (getEnvToken()) {
          ctx.ui.notify(
            "Cloudflare is connected through CLOUDFLARE_API_TOKEN/CLOUDFLARE_API_KEY. Remove it from your shell environment to disconnect.",
            "warning",
          );
          return;
        }
        writeConfig({});
        ctx.ui.notify("Cloudflare saved token removed", "info");
        return;
      }

      try {
        await openUrl(pi, CLOUDFLARE_TOKEN_URL);
      } catch {
        ctx.ui.notify(
          `Open this URL to create a Cloudflare API token: ${CLOUDFLARE_TOKEN_URL}`,
          "warning",
        );
      }

      const token = await ctx.ui.input(
        "Paste Cloudflare API token after creating it in your browser:",
        "cf_api_token",
      );
      if (!token || token === "cf_api_token") {
        ctx.ui.notify("Cloudflare connect cancelled", "warning");
        return;
      }

      const cleanedToken = cleanToken(token);
      const verify = await cloudflareFetch(
        "/user/tokens/verify",
        { method: "GET" },
        undefined,
        cleanedToken,
      );
      if (!verify.ok) {
        ctx.ui.notify(
          `Cloudflare token verification failed (HTTP ${verify.status}). Make sure you pasted the API Token value, not the token name/id.`,
          "error",
        );
        return;
      }

      writeConfig({
        apiToken: cleanedToken,
        connectedAt: new Date().toISOString(),
      });
      ctx.ui.notify("Cloudflare connected", "info");
    },
  });
}
