/**
 * An in-memory Todoist behind a `fetch` function, speaking the v1 wire
 * format the plugin uses: POST /sync (sync tokens, commands with uuids and
 * temp ids), GET /tasks/:id and GET /user. Enough of Todoist's behaviour to
 * exercise the plugin end to end: repeating tasks advance on close, closed
 * and deleted tasks drop out of a full sync but show up in deltas, and a
 * replayed command uuid is skipped.
 */

type Json = Record<string, unknown>;

interface Item {
  id: string;
  project_id: string;
  parent_id: string | null;
  content: string;
  description: string;
  priority: number;
  labels: string[];
  due: { date: string; timezone: string | null; string: string; is_recurring: boolean; lang: string } | null;
  checked: boolean;
  is_deleted: boolean;
  completed_at: string | null;
  updated_at: string;
  seq: number;
}

interface Project {
  id: string;
  name: string;
  color: string;
  inbox_project: boolean;
  is_deleted: boolean;
  is_archived: boolean;
  role?: string;
  seq: number;
}

export class FakeTodoist {
  items = new Map<string, Item>();
  projects = new Map<string, Project>();
  seq = 0;
  private nextId = 100;
  private seenUuids = new Set<string>();
  timeZone = "America/New_York";
  token = "good-token";
  userId = "u1";
  email = "fake@example.com";
  commands: { type: string; uuid: string; args: Json }[] = [];
  requests: string[] = [];
  /** Respond to the next request with this status. */
  failNext: { status: number; body?: Json } | null = null;
  rejectSyncToken = false;

  constructor() {
    this.addProject("Inbox", { inbox_project: true });
  }

  private id(): string {
    return String(this.nextId++);
  }

  addProject(name: string, extra: Partial<Project> = {}): string {
    const id = this.id();
    this.projects.set(id, {
      id,
      name,
      color: "charcoal",
      inbox_project: false,
      is_deleted: false,
      is_archived: false,
      ...extra,
      seq: ++this.seq,
    });
    return id;
  }

  addItem(project_id: string, content: string, extra: Partial<Item> = {}): string {
    const id = this.id();
    this.items.set(id, {
      id,
      project_id,
      parent_id: null,
      content,
      description: "",
      priority: 1,
      labels: [],
      due: null,
      checked: false,
      is_deleted: false,
      completed_at: null,
      updated_at: new Date(0).toISOString(),
      ...extra,
      seq: ++this.seq,
    });
    return id;
  }

  touch(id: string, patch: Partial<Item>): void {
    Object.assign(this.items.get(id)!, patch, { seq: ++this.seq });
  }

  touchProject(id: string, patch: Partial<Project>): void {
    Object.assign(this.projects.get(id)!, patch, { seq: ++this.seq });
  }

  private view(item: Item): Json {
    const { seq: _seq, ...rest } = item;
    return rest;
  }

  private viewProject(project: Project): Json {
    const { seq: _seq, ...rest } = project;
    return rest;
  }

  /** Todoist's due parsing, for the phrasings the plugin writes. */
  private parseDue(due: Json | null): Item["due"] {
    if (due === null) return null;
    if (typeof due.string === "string") {
      const m = /^(every!?) (.+?)(?: at (\d{2}:\d{2}))? starting (\d{4}-\d{2}-\d{2})$/.exec(due.string);
      if (!m) throw Object.assign(new Error("bad due string"), { tag: "INVALID_DATE_FORMAT" });
      const tz = (due.timezone as string | undefined) ?? null;
      const date = m[3] ? this.utcOf(m[4]!, m[3], tz) : m[4]!;
      return { date, timezone: tz, string: due.string, is_recurring: true, lang: "en" };
    }
    return {
      date: due.date as string,
      timezone: (due.timezone as string | undefined) ?? null,
      string: String(due.date),
      is_recurring: false,
      lang: "en",
    };
  }

  private utcOf(date: string, time: string, tz: string | null): string {
    // Tests use UTC for fixed-zone repeats, keeping this arithmetic trivial.
    if (tz && tz !== "UTC") throw new Error("fake supports UTC repeats only");
    return `${date}T${time}:00.000000Z`;
  }

  private advance(item: Item): void {
    const due = item.due!;
    const step = /every!? (\d+ )?days?/.test(due.string) ? Number(/every!? (\d+)/.exec(due.string)?.[1] ?? 1) : 7;
    const datePart = due.date.slice(0, 10);
    const next = new Date(Date.parse(`${datePart}T00:00:00Z`) + step * 86_400_000).toISOString().slice(0, 10);
    item.due = { ...due, date: due.date.length > 10 ? `${next}${due.date.slice(10)}` : next };
  }

  private run(command: { type: string; uuid: string; temp_id?: string; args: Json }, temp: Record<string, string>): void {
    const a = command.args;
    const ref = (value: unknown) => (typeof value === "string" && temp[value] ? temp[value] : (value as string));
    const item = () => {
      const found = this.items.get(ref(a.id));
      if (!found || found.is_deleted) throw Object.assign(new Error("not found"), { http: 404, tag: "ITEM_NOT_FOUND" });
      return found;
    };
    switch (command.type) {
      case "item_add": {
        const id = this.addItem(ref(a.project_id) ?? this.inboxId(), String(a.content), {
          parent_id: a.parent_id ? ref(a.parent_id) : null,
          description: (a.description as string) ?? "",
          priority: (a.priority as number) ?? 1,
          labels: (a.labels as string[]) ?? [],
          due: a.due === undefined ? null : this.parseDue(a.due as Json | null),
        });
        if (command.temp_id) temp[command.temp_id] = id;
        return;
      }
      case "item_update": {
        const it = item();
        if (a.content !== undefined) it.content = String(a.content);
        if (a.description !== undefined) it.description = String(a.description);
        if (a.priority !== undefined) it.priority = a.priority as number;
        if (a.labels !== undefined) it.labels = a.labels as string[];
        if (a.due !== undefined) it.due = this.parseDue(a.due as Json | null);
        it.seq = ++this.seq;
        return;
      }
      case "item_move": {
        const it = item();
        it.project_id = ref(a.project_id);
        it.parent_id = null;
        it.seq = ++this.seq;
        for (const child of this.items.values()) {
          if (child.parent_id === it.id) {
            child.project_id = it.project_id;
            child.seq = ++this.seq;
          }
        }
        return;
      }
      case "item_close": {
        const it = item();
        if (it.due?.is_recurring) this.advance(it);
        else {
          it.checked = true;
          it.completed_at = new Date().toISOString();
        }
        it.seq = ++this.seq;
        return;
      }
      case "item_uncomplete": {
        const it = item();
        it.checked = false;
        it.completed_at = null;
        it.seq = ++this.seq;
        return;
      }
      case "item_delete": {
        const it = item();
        it.is_deleted = true;
        it.seq = ++this.seq;
        return;
      }
      case "project_add": {
        const id = this.addProject(String(a.name), { color: (a.color as string) ?? "charcoal" });
        if (command.temp_id) temp[command.temp_id] = id;
        return;
      }
      case "project_update": {
        const p = this.projects.get(ref(a.id))!;
        if (a.name !== undefined) p.name = String(a.name);
        if (a.color !== undefined) p.color = String(a.color);
        p.seq = ++this.seq;
        return;
      }
      case "project_delete": {
        const p = this.projects.get(ref(a.id))!;
        p.is_deleted = true;
        p.seq = ++this.seq;
        return;
      }
    }
    throw new Error(`unknown command ${command.type}`);
  }

  inboxId(): string {
    return [...this.projects.values()].find((p) => p.inbox_project)!.id;
  }

  private sync(form: URLSearchParams): Json {
    const out: Json = {};
    if (form.has("commands")) {
      const commands = JSON.parse(form.get("commands")!) as {
        type: string;
        uuid: string;
        temp_id?: string;
        args: Json;
      }[];
      const status: Record<string, unknown> = {};
      const temp: Record<string, string> = {};
      for (const command of commands) {
        this.commands.push(command);
        if (this.seenUuids.has(command.uuid)) {
          status[command.uuid] = "ok";
          continue;
        }
        try {
          this.run(command, temp);
          this.seenUuids.add(command.uuid);
          status[command.uuid] = "ok";
        } catch (error) {
          const e = error as { message: string; http?: number; tag?: string };
          status[command.uuid] = {
            error: e.message,
            error_tag: e.tag ?? "INVALID_ARGUMENT",
            error_code: 20,
            http_code: e.http ?? 400,
          };
        }
      }
      out.sync_status = status;
      out.temp_id_mapping = temp;
    }
    if (form.has("sync_token")) {
      const token = form.get("sync_token")!;
      if (token !== "*" && this.rejectSyncToken) {
        this.rejectSyncToken = false;
        throw Object.assign(new Error("Invalid sync token"), { http: 400, tag: "INVALID_SYNC_TOKEN" });
      }
      const since = token === "*" ? -1 : Number(token);
      const full = token === "*";
      out.full_sync = full;
      out.sync_token = String(this.seq);
      out.items = [...this.items.values()]
        .filter((i) => (full ? !i.is_deleted && !i.checked : i.seq > since))
        .map((i) => this.view(i));
      out.projects = [...this.projects.values()]
        .filter((p) => (full ? !p.is_deleted : p.seq > since))
        .map((p) => this.viewProject(p));
      out.user = { id: this.userId, email: this.email, tz_info: { timezone: this.timeZone } };
    }
    return out;
  }

  /** The `fetch` the plugin is given. */
  fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const path = url.pathname.replace(/^\/api\/v1/, "");
    this.requests.push(`${init?.method ?? "GET"} ${path}`);
    const json = (status: number, body: unknown) =>
      new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    if (this.failNext) {
      const fail = this.failNext;
      this.failNext = null;
      return json(fail.status, fail.body ?? { error: "failed" });
    }
    const auth = new Headers(init?.headers).get("Authorization");
    if (auth !== `Bearer ${this.token}`) {
      return json(401, { error: "Unauthorized", error_tag: "UNAUTHORIZED", error_code: 477, http_code: 401 });
    }
    if (path === "/sync" && init?.method === "POST") {
      try {
        return json(200, this.sync(new URLSearchParams(String(init.body))));
      } catch (error) {
        const e = error as { message: string; http?: number; tag?: string };
        return json(e.http ?? 500, { error: e.message, error_tag: e.tag, http_code: e.http ?? 500 });
      }
    }
    const task = /^\/tasks\/([^/]+)$/.exec(path);
    if (task && (init?.method ?? "GET") === "GET") {
      const item = this.items.get(decodeURIComponent(task[1]!));
      if (!item || item.is_deleted || item.checked) return json(404, { error: "Task not found" });
      return json(200, this.view(item));
    }
    if (path === "/user") {
      return json(200, { id: this.userId, email: this.email, full_name: "Fake", tz_info: { timezone: this.timeZone } });
    }
    return json(404, { error: `no route ${path}` });
  };
}
