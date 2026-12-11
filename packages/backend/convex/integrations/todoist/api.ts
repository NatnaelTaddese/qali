/**
 * A thin Todoist API v1 transport: the /sync endpoint (reads and idempotent
 * command writes) plus the two REST reads the plugin needs. Every failure
 * leaves as a `ProviderError` with the kind the sync engine acts on.
 *
 * https://developer.todoist.com/api/v1/
 */

import { ProviderError, type ProviderErrorKind } from "../calendar/errors";

export const TODOIST_API = "https://api.todoist.com/api/v1";
const TIMEOUT_MS = 20_000;

/** A Todoist task as /sync and the REST endpoints return it (the fields the
 * plugin reads). */
export interface TodoistItem {
  readonly id: string;
  readonly project_id: string;
  readonly parent_id?: string | null;
  readonly content: string;
  readonly description?: string;
  readonly priority?: number;
  readonly labels?: readonly string[];
  readonly due?: TodoistDue | null;
  readonly checked?: boolean;
  readonly is_deleted?: boolean;
  readonly completed_at?: string | null;
  readonly updated_at?: string | null;
}

export interface TodoistDue {
  /** "YYYY-MM-DD" (all-day), "YYYY-MM-DDTHH:MM:SS[.ffffff]" (floating local
   * time) or "…Z" (UTC, with `timezone` set). */
  readonly date: string;
  readonly timezone?: string | null;
  readonly string?: string;
  readonly lang?: string;
  readonly is_recurring?: boolean;
}

export interface TodoistProject {
  readonly id: string;
  readonly name: string;
  readonly color?: string;
  readonly inbox_project?: boolean;
  readonly is_deleted?: boolean;
  readonly is_archived?: boolean;
  readonly role?: string | null;
}

export interface TodoistUser {
  readonly id: string;
  readonly email?: string;
  readonly full_name?: string;
  readonly tz_info?: { readonly timezone?: string } | null;
}

export interface TodoistSyncResponse {
  readonly sync_token?: string;
  readonly full_sync?: boolean;
  readonly items?: readonly TodoistItem[];
  readonly projects?: readonly TodoistProject[];
  readonly user?: TodoistUser;
  readonly sync_status?: Record<string, "ok" | TodoistCommandError>;
  readonly temp_id_mapping?: Record<string, string>;
}

interface TodoistCommandError {
  readonly error?: string;
  readonly error_tag?: string;
  readonly error_code?: number;
  readonly http_code?: number;
  readonly error_extra?: { readonly retry_after?: number };
}

export interface TodoistCommand {
  readonly type: string;
  readonly uuid: string;
  readonly temp_id?: string;
  readonly args: Record<string, unknown>;
}

function kindForStatus(status: number, tag?: string): ProviderErrorKind {
  if (tag && /SYNC_TOKEN/i.test(tag)) return "cursor-expired";
  if (status === 401) return "authentication";
  if (status === 403) return "permission";
  if (status === 404) return "not-found";
  if (status === 409) return "conflict";
  if (status === 429) return "rate-limited";
  if (status >= 500) return "transient";
  return "validation";
}

function errorFrom(
  status: number,
  body: TodoistCommandError | null,
  context: string,
  retryAfterHeader?: string | null,
): ProviderError {
  const retrySeconds = body?.error_extra?.retry_after ?? Number(retryAfterHeader ?? NaN);
  const kind = kindForStatus(status, body?.error_tag);
  return new ProviderError(
    kind,
    `Todoist ${context} failed (${status}${body?.error_tag ? ` ${body.error_tag}` : ""}): ${body?.error ?? "no detail"}`,
    Number.isFinite(retrySeconds) ? { retryAfterMs: retrySeconds * 1000 } : {},
  );
}

export class TodoistApi {
  constructor(
    private readonly accessToken: string,
    private readonly fetchImpl: typeof fetch = (...args) => fetch(...args),
  ) {}

  private async request(
    path: string,
    init: { method: string; form?: Record<string, string> },
    context: string,
  ): Promise<Response> {
    const headers: Record<string, string> = { Authorization: `Bearer ${this.accessToken}` };
    let body: string | undefined;
    if (init.form) {
      headers["Content-Type"] = "application/x-www-form-urlencoded";
      body = new URLSearchParams(init.form).toString();
    }
    let response: Response;
    try {
      response = await this.fetchImpl(`${TODOIST_API}${path}`, {
        method: init.method,
        headers,
        body,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (cause) {
      // No answer: the write may or may not have landed. Sync commands are
      // safe to resend under the same uuid, so this retries like a 5xx.
      throw new ProviderError("transient", `Todoist ${context}: network error`, { cause });
    }
    if (!response.ok) {
      let detail: TodoistCommandError | null = null;
      try {
        detail = (await response.json()) as TodoistCommandError;
      } catch {
        detail = null;
      }
      throw errorFrom(response.status, detail, context, response.headers.get("Retry-After"));
    }
    return response;
  }

  /** One /sync round trip: reads from `syncToken` ("*" = everything) and
   * runs `commands`, each checked by its uuid. */
  async sync(args: {
    readonly syncToken?: string;
    readonly resourceTypes?: readonly string[];
    readonly commands?: readonly TodoistCommand[];
  }): Promise<TodoistSyncResponse> {
    const form: Record<string, string> = {};
    if (args.syncToken !== undefined) form.sync_token = args.syncToken;
    if (args.resourceTypes) form.resource_types = JSON.stringify(args.resourceTypes);
    if (args.commands) form.commands = JSON.stringify(args.commands);
    const response = await this.request("/sync", { method: "POST", form }, "sync");
    const result = (await response.json()) as TodoistSyncResponse;
    for (const command of args.commands ?? []) {
      const status = result.sync_status?.[command.uuid];
      if (status === undefined || status === "ok") continue;
      throw errorFrom(status.http_code ?? 400, status, command.type);
    }
    return result;
  }

  /** An active task, or null when Todoist no longer serves it (completed or
   * deleted). */
  async getTask(id: string): Promise<TodoistItem | null> {
    try {
      const response = await this.request(`/tasks/${encodeURIComponent(id)}`, { method: "GET" }, "get task");
      return (await response.json()) as TodoistItem;
    } catch (error) {
      if (error instanceof ProviderError && error.kind === "not-found") return null;
      throw error;
    }
  }

  async getUser(): Promise<TodoistUser> {
    const response = await this.request("/user", { method: "GET" }, "get user");
    return (await response.json()) as TodoistUser;
  }
}

/** A uuid-shaped command id derived from the engine's idempotency key, so a
 * retried write reuses its uuid and Todoist runs it once. */
export async function commandUuid(key: string, salt = ""): Promise<string> {
  const bytes = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${key}#${salt}`)),
  ).slice(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
