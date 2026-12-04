// The dodo JSON API: what the server sends and the UI and the MCP read. Shared by all three.
// Ids are repo paths: a task is its file path without ".yaml" ("projects/home/fix-the-sink"), a
// project its folder ("projects/home", "inbox"), a section "<project path>#<section name>".

/** "YYYY-MM-DD" */
export type Ymd = string;
/** "YYYY-MM-DD" or "YYYY-MM-DDTHH:MM" (local to the Space) */
export type DueDate = string;
/** ISO UTC, "2026-11-27T17:00:00Z" */
export type IsoTime = string;

/** 1 = p1 (highest) ... 4 = no priority */
export type Priority = 1 | 2 | 3 | 4;
export type Role = 'owner' | 'editor' | 'viewer';

/** A due date; `string` is the phrase it came from ("every monday"), `recurring` when it repeats. */
export interface Due {
  date: DueDate;
  string: string;
  recurring: boolean;
}

/** A URL, or a word naming where a task came from ("Todoist", "dodo:personal/inbox/x"). */
export type Source = { type: 'link'; url: string } | { type: string; url?: undefined };

export interface Comment {
  author: string;
  /** local stamp "YYYY-MM-DD HH:MM", or '' when unknown */
  postedAt: string;
  text: string;
}

export interface Task {
  space: string;
  id: string;
  title: string;
  description: string;
  projectId: string;
  sectionId: string | null;
  parentId: string | null;
  priority: Priority;
  due: Due | null;
  deadline: Ymd | null;
  /** member emails */
  assignee: string[];
  source: Source | null;
  comments: Comment[];
  done: IsoTime | null;
  created: IsoTime | null;
  updated: IsoTime | null;
}

export interface Project {
  space: string;
  id: string;
  name: string;
  color: string;
  parentId: string | null;
  /** position among siblings (1-based); 0 for the Inbox; null = not listed */
  order: number | null;
  favorite: boolean;
  collapsed: boolean;
  inbox?: true;
  description: string;
}

export interface Section {
  space: string;
  id: string;
  name: string;
  projectId: string;
  order: number;
  collapsed: boolean;
}

export interface Member {
  email: string;
  name: string;
  role: Role;
}

/** A file that could not be loaded. */
export interface Problem {
  file: string;
  message: string;
}

export interface SyncState {
  error: string | null;
  pending: boolean;
  /** ms since the epoch; 0 = never */
  lastPull: number;
}

export interface SpaceState {
  id: string;
  role: Role;
  repo: string | null;
  version: number;
  name: string;
  color: string;
  timezone: string;
  members: Member[];
  projects: Project[];
  sections: Section[];
  tasks: Task[];
  sync: SyncState;
  problems: Problem[];
}

/** GET /api/state */
export type StateResponse =
  | { unchanged: true; tag: string }
  | {
    unchanged?: undefined;
    tag: string;
    user: { email: string; name: string };
    auth: string;
    github: boolean;
    today: Ymd;
    spaces: SpaceState[];
  };

/** GET /api/me */
export interface Me {
  email: string;
  name: string;
  github: boolean;
  auth: string;
  spaces: { id: string; name: string; role: Role }[];
}

/** GET /api/spaces */
export interface SpaceInfo {
  id: string;
  name: string;
  color: string;
  timezone: string;
  role: Role;
  repo: string | null;
  members: Member[];
  problems: Problem[];
  conventions: string | null;
}

/** A path change caused by a rename or move: "<space>/<old id>" -> "<space>/<new id>". */
export interface Renamed {
  from: string;
  to: string;
}

/** A task after a change. When it no longer exists (moved away), only space and id.
 * previousDate: a completed recurring task's due date before it moved on (POST .../complete). */
export type TaskResult = (Task & { renamed?: Renamed; previousDate?: DueDate }) | { space: string; id: string; renamed?: undefined; previousDate?: DueDate };

/** Fields a client may send to create or update a task. */
export interface TaskFields {
  title?: string;
  description?: string;
  projectId?: string;
  sectionId?: string | null;
  parentId?: string | null;
  priority?: number;
  due?: { date: string; string?: string; recurring?: boolean } | null;
  deadline?: string | null;
  /** an email, a list of them, or null / [] for nobody */
  assignee?: string | string[] | null;
  source?: string | { url?: string; type?: string } | null;
}

/** The operations of POST /api/batch, in the order they are documented. */
export const BATCH_OPS = ['create', 'update', 'complete', 'reopen', 'delete', 'comment'] as const;
export type BatchOpName = typeof BATCH_OPS[number];

export interface BatchOp {
  op: BatchOpName;
  id?: string;
  /** a name for a created task; later operations refer to it as "$name" */
  as?: string;
  text?: string;
  fields?: TaskFields;
}

/** One operation's result: a deleted task's paths, or the task's path (`from`: its path before an update). */
export type BatchStep =
  | { op: 'delete'; id: string; deleted: string[] }
  | { op: Exclude<BatchOpName, 'delete'>; id: string; from?: string };

/** A result of POST /api/batch: a step and, when it was saved (not a dry run), the task after it. */
export type BatchResult =
  | { op: 'delete'; id: string; deleted: string[] }
  | { op: Exclude<BatchOpName, 'delete'>; id: string; from?: string; task?: TaskResult };

/** POST /api/batch; a dry run's results have no `task`. */
export interface BatchResponse {
  dry_run?: true;
  ok: true;
  results: BatchResult[];
}

// ---------- requests (GitHub issues of a Space) ----------
/** Labels a request moves through while open. */
export const ISSUE_LABELS = ['new', 'in-progress', 'needs-you'] as const;
export type IssueLabel = typeof ISSUE_LABELS[number];
/** An open request's label ('open' = none of ours), or 'closed'. */
export type IssueState = IssueLabel | 'open' | 'closed';
/** Whose turn it is in a request thread. */
export type Next = 'secretary' | 'you' | 'none';

/** A request in the list (GET /api/issues). */
export interface Issue {
  space: string;
  number: number;
  title: string;
  url: string;
  state: IssueState;
  createdAt: IsoTime;
  updatedAt: IsoTime;
  comments?: number;
  next: Next;
  /** a person answered the secretary's question */
  answered?: true;
}

export interface MessageAuthor {
  name?: string;
  email?: string;
  role?: Role;
  client?: string;
  login?: string;
}

/** A post in a request thread, attributed: by a person, by the secretary (an agent for a person), or a bare bot post. */
export interface Message {
  as: 'person' | 'secretary' | 'bot';
  from: MessageAuthor;
  /** written by a member who can change the Space: their words may ask for things */
  trusted: boolean;
  /** the author is known for sure (our own marker, or a member's githubLogin) */
  verified: boolean;
  at: IsoTime;
  url: string;
  text: string;
}

/** GET /api/issues/:space/:number */
export interface IssueDetail {
  space: string;
  number: number;
  title: string;
  url: string;
  state: IssueState;
  next: Next;
  createdAt: IsoTime;
  updatedAt: IsoTime;
  messages: Message[];
  attachments: string[];
  tasks: { id: string; title: string; done: boolean }[];
  commits: { sha: string; subject: string }[];
  conventions: string | null;
}

// ---------- the endpoints ----------
/** The issue number a change is made for (its commit gets "Refs #N"): 12 or "#12". */
export interface RequestRef {
  request?: number | string;
}

/** Fields a client may send to create or edit a project. */
export interface ProjectFields {
  name?: string;
  color?: string;
  parentId?: string | null;
  favorite?: boolean;
  collapsed?: boolean;
  description?: string;
}

/** Every route of the API ("METHOD /path", as registered in server/api/routes): the body a client
 * sends and the JSON it gets back. Query parameters are not described here. */
export interface Endpoints {
  // state
  'GET /api/me': { response: Me };
  'GET /api/spaces': { response: SpaceInfo[] };
  /** ?space, ?since=<tag> */
  'GET /api/state': { response: StateResponse };
  /** ?space */
  'POST /api/sync': { response: { ok: true } };
  // tasks
  /** ?space, ?projectId: open tasks */
  'GET /api/tasks': { response: Task[] };
  /** space: default the user's first writable Space */
  'POST /api/tasks': { body: TaskFields & RequestRef & { space?: string }; response: TaskResult };
  'GET /api/tasks/:space/:id': { response: Task };
  'PATCH /api/tasks/:space/:id': { body: TaskFields & RequestRef; response: TaskResult };
  'DELETE /api/tasks/:space/:id': { body: RequestRef; response: { deleted: string[] } };
  'POST /api/tasks/:space/:id/complete': { body: RequestRef; response: TaskResult };
  'POST /api/tasks/:space/:id/reopen': { body: RequestRef & { previousDate?: DueDate }; response: TaskResult };
  'POST /api/tasks/:space/:id/comments': { body: RequestRef & { text: string }; response: TaskResult };
  /** to another Space (space), into projectId (default its Inbox) */
  'POST /api/tasks/:space/:id/move': { body: RequestRef & { space: string; projectId?: string }; response: Task & { renamed: Renamed } };
  // across Spaces
  /** ?from, ?to (YYYY-MM-DD), ?assignee */
  'GET /api/due': { response: Task[] };
  'POST /api/quick-add': { body: RequestRef & { text: string; space?: string; projectId?: string }; response: TaskResult };
  // projects
  /** ?space */
  'GET /api/projects': { response: Project[] };
  'POST /api/projects': { body: ProjectFields & RequestRef & { space: string; name: string }; response: Project };
  'PATCH /api/projects/:space/:id': { body: ProjectFields & RequestRef; response: Project & { renamed?: Renamed } };
  /** archived: the path the project was moved to */
  'DELETE /api/projects/:space/:id': { body: RequestRef; response: { deleted: string[]; archived: string } };
  'POST /api/reorder': { body: RequestRef & { space: string; kind: 'projects' | 'sections'; ids: string[] }; response: { ok: true } };
  // sections
  /** ?space, ?projectId */
  'GET /api/sections': { response: Section[] };
  /** the section, looked up again after the change */
  'POST /api/sections': { body: RequestRef & { space: string; projectId: string; name: string }; response: Section | undefined };
  'PATCH /api/sections/:space/:id': { body: RequestRef & { name?: string; collapsed?: boolean }; response: Section | undefined };
  'DELETE /api/sections/:space/:id': { body: RequestRef; response: { deleted: string[] } };
  // several changes as one commit
  'POST /api/batch': { body: RequestRef & { space: string; message?: string; ops: BatchOp[]; dry_run?: boolean }; response: BatchResponse };
  // requests
  'POST /api/capture': { body: { space: string; text: string; title?: string }; response: Issue };
  /** ?space */
  'GET /api/issues': { response: Issue[] };
  'GET /api/issues/:space/:number': { response: IssueDetail };
  'POST /api/issues/:space/:number/comments': { body: { text: string; state?: IssueLabel }; response: { ok: true; url: string; state?: IssueLabel } };
  'POST /api/issues/:space/:number/state': { body: { state: IssueLabel }; response: { ok: true; state: IssueLabel } };
  'POST /api/issues/:space/:number/close': { body: { summary: string }; response: { ok: true; url: string; commits: number } };
}

export type Endpoint = keyof Endpoints;
export type HttpMethod = Endpoint extends `${infer M} ${string}` ? M : never;
/** The route patterns registered for a method. */
export type PathOf<M extends string> = Endpoint extends infer K ? K extends `${M} ${infer P}` ? P : never : never;
/** The body an endpoint takes (undefined: none). */
export type BodyOf<K extends string> = K extends Endpoint ? Endpoints[K] extends { body: infer B } ? B : undefined : never;
/** The JSON an endpoint answers with (never for a route that is not in Endpoints). */
export type ResponseOf<K extends string> = K extends Endpoint ? Endpoints[K]['response'] : never;
// A pattern's URLs: every ":param" is one path segment; a query string may follow.
type Fill<P extends string> = P extends `${infer A}:${string}/${infer B}` ? `${A}${string}/${Fill<B>}` : P extends `${infer A}:${string}` ? `${A}${string}` : P;
export type UrlOf<K extends Endpoint> = K extends `${string} ${infer P}` ? Fill<P> | `${Fill<P>}?${string}` : never;
