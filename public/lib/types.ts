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

/** A task after a change. When it no longer exists (moved away), only space and id. */
export type TaskResult = (Task & { renamed?: Renamed; previousDate?: DueDate }) | { space: string; id: string; renamed?: undefined; previousDate?: undefined };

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

export type BatchOpName = 'create' | 'update' | 'complete' | 'reopen' | 'delete' | 'comment';

export interface BatchOp {
  op: BatchOpName;
  id?: string;
  /** a name for a created task; later operations refer to it as "$name" */
  as?: string;
  text?: string;
  fields?: TaskFields;
}

export type BatchResult =
  | { op: 'delete'; id: string; deleted: string[] }
  | { op: Exclude<BatchOpName, 'delete'>; id: string; from?: string; task?: TaskResult };

// ---------- requests (GitHub issues of a Space) ----------
/** Labels a request moves through while open. */
export type IssueLabel = 'new' | 'in-progress' | 'needs-you';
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
