import type { Operation, RequestShape } from "./operation.ts";

export interface BoatApi {
  /** Sends one operation. Never throws for an HTTP error; network failures still reject. */
  call: (
    operation: Operation,
    input: Record<string, unknown>
  ) => Promise<ApiResult>;
}

/**
 * Adds `labels` to every sandbox the API creates, next to the labels the caller sends, so an
 * operator can find the sandboxes one server made.
 */
export function withCreateLabels(
  api: BoatApi,
  labels: Record<string, string>
): BoatApi {
  if (Object.keys(labels).length === 0) {
    return api;
  }
  return {
    call: (operation, input) =>
      operation.id === "create"
        ? api.call(operation, {
            ...input,
            labels: { ...labels, ...(input.labels as object | undefined) },
          })
        : api.call(operation, input),
  };
}

export type ApiResult =
  | { ok: true; status: number; body: ResponseBody }
  | { ok: false; status: number; error: ApiError };

type ResponseBody =
  | { kind: "json"; value: unknown }
  | { kind: "text"; value: string }
  | { kind: "binary"; base64: string; mimeType: string }
  | { kind: "empty" };

interface ApiError {
  code: string;
  message: string;
  retryable?: boolean;
}

/** Supplies bearer tokens that can change: a sign-in that refreshes. */
export interface TokenSource {
  /** A token to send. Rejects when there is none, with a message for the user. */
  get: () => Promise<string>;
  /** boat refused `token`: a fresh token to retry with. Rejects when there is none. */
  rejected: (token: string) => Promise<string>;
}

export interface BoatApiOptions {
  baseUrl: string;
  /** A fixed token, such as an API key, or a source of refreshing tokens. */
  token: string | TokenSource;
  userAgent: string;
  fetch?: typeof fetch;
}

const CONFIRM_DELETE_HEADER = "X-Ascii-Confirm-Delete";

export function createBoatApi(options: BoatApiOptions): BoatApi {
  const send = options.fetch ?? fetch;
  const source = options.token;
  const request = (
    operation: Operation,
    input: Record<string, unknown>,
    token: string
  ) =>
    send(buildUrl(options.baseUrl, operation, input), {
      method: operation.method,
      headers: buildHeaders(token, options.userAgent, operation.request, input),
      body: buildBody(operation.request, input),
    });
  return {
    async call(operation, input) {
      if (typeof source === "string") {
        return toResult(await request(operation, input, source));
      }
      const token = await tokenFrom(() => source.get());
      if (typeof token !== "string") {
        return token;
      }
      const response = await request(operation, input, token);
      if (response.status !== 401) {
        return toResult(response);
      }
      // An expired or revoked sign-in: refresh once and retry.
      const fresh = await tokenFrom(() => source.rejected(token));
      return typeof fresh === "string"
        ? toResult(await request(operation, input, fresh))
        : fresh;
    },
  };
}

/** A token, or the sign-in problem as an API result, so tools report it instead of throwing. */
async function tokenFrom(
  get: () => Promise<string>
): Promise<string | ApiResult> {
  try {
    return await get();
  } catch (error) {
    return {
      ok: false,
      status: 401,
      error: {
        code: "sign_in_required",
        message: error instanceof Error ? error.message : String(error),
      },
    };
  }
}

async function toResult(response: Response): Promise<ApiResult> {
  return response.ok
    ? { ok: true, status: response.status, body: await readBody(response) }
    : {
        ok: false,
        status: response.status,
        error: await readError(response),
      };
}

function buildUrl(
  baseUrl: string,
  operation: Operation,
  input: Record<string, unknown>
): string {
  const path = operation.path.replaceAll(
    /\{(?<name>\w+)\}/gu,
    (_, name: string) => encodeURIComponent(String(input[name]))
  );
  const url = new URL(`${baseUrl}${path}`);
  for (const name of operation.request.query) {
    const value = input[name];
    if (value !== undefined && value !== null) {
      url.searchParams.set(
        name,
        typeof value === "object" ? JSON.stringify(value) : String(value)
      );
    }
  }
  return url.toString();
}

function buildHeaders(
  token: string,
  userAgent: string,
  request: RequestShape,
  input: Record<string, unknown>
): Record<string, string> {
  const headers: Record<string, string> = {
    authorization: `Bearer ${token}`,
    accept: "application/json",
    "user-agent": userAgent,
  };
  if (request.body !== "none") {
    headers["content-type"] = "application/json";
  }
  if (request.confirmDeleteWith) {
    // The tool call is the confirmation: clients ask the user first because the tool is marked destructive.
    headers[CONFIRM_DELETE_HEADER] = String(input[request.confirmDeleteWith]);
  }
  return headers;
}

function buildBody(
  request: RequestShape,
  input: Record<string, unknown>
): string | undefined {
  if (request.body === "none") {
    return undefined;
  }
  if (request.body === "body") {
    return JSON.stringify(input.body ?? {});
  }
  const routed = new Set([...request.path, ...request.query]);
  return JSON.stringify(
    Object.fromEntries(
      Object.entries(input).filter(([key]) => !routed.has(key))
    )
  );
}

async function readBody(response: Response): Promise<ResponseBody> {
  const type = mediaType(response);
  if (
    response.status === 204 ||
    response.headers.get("content-length") === "0"
  ) {
    return { kind: "empty" };
  }
  if (type === "application/json") {
    return { kind: "json", value: await response.json() };
  }
  if (type === "application/x-ndjson") {
    const text = await response.text();
    const lines = text.split("\n").filter(Boolean);
    return {
      kind: "json",
      value: lines.map((line) => JSON.parse(line) as unknown),
    };
  }
  if (type.startsWith("text/")) {
    return { kind: "text", value: await response.text() };
  }
  const buffer = await response.arrayBuffer();
  const bytes = Buffer.from(buffer);
  return bytes.length === 0
    ? { kind: "empty" }
    : {
        kind: "binary",
        base64: bytes.toString("base64"),
        mimeType: type || "application/octet-stream",
      };
}

async function readError(response: Response): Promise<ApiError> {
  const text = await response.text();
  try {
    const envelope = JSON.parse(text) as Partial<ApiError> & {
      error?: Partial<ApiError>;
    };
    const detail = envelope.error ?? envelope;
    return {
      code: detail.code ?? `http_${response.status}`,
      message: detail.message ?? response.statusText,
      ...(typeof detail.retryable === "boolean"
        ? { retryable: detail.retryable }
        : {}),
    };
  } catch {
    return {
      code: `http_${response.status}`,
      message: text.slice(0, 500) || response.statusText,
    };
  }
}

function mediaType(response: Response): string {
  return (
    (response.headers.get("content-type") ?? "")
      .split(";")[0]
      ?.trim()
      .toLowerCase() ?? ""
  );
}
