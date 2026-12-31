// The dodo JSON API: what the server sends and the UI and the MCP read. Shared by all three.
import type { PlanLine, BadLine } from './lines.ts';
import type { Weekday, PeriodKind } from './rhythm.ts';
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
/** How much work the whole thing is, by eye (docs/local/specs/task-size.md); not `effort`, which is one go. */
export type Size = 'S' | 'M' | 'L';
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

/** Who a record concerns: everyone ('all') or members' emails; null = not decided yet (shown as everyone). */
export type People = 'all' | string[];

/** The rhythm of a task or routine, as written in its file (docs/storage-format.md, Routines); shared/rhythm.ts parses it. */
export interface TaskRhythm {
  /** fixed time: "2026-12-03 10:00", "every tue 17:00" */
  at: string | null;
  /** soft interval: "weekly", "4 days" */
  cadence: string | null;
  /** weekly target: "5x/week", "3h/week" */
  aim: string | null;
  /** preferred weekdays: ["mon", "wed"], ["weekdays"] */
  days: string[];
  /** preferred slot (the Space's slots) */
  slot: string | null;
  /** one go: "30m", "1h30m" */
  effort: string | null;
  /** with several people: take turns ("weekly") */
  rotate: string | null;
  /** "YYYY-MM-DD": a repeating item is planned up to this date; Review asks to extend it a week before */
  until: Ymd | null;
}

/** A completed occurrence of a repeating task. */
export interface Tick {
  /** the due date it had */
  due: DueDate;
  /** when it was done: "YYYY-MM-DD HH:MM", local to the Space */
  at: string;
}

export interface Task extends TaskRhythm {
  space: string;
  id: string;
  title: string;
  /** what the family calls it ("Кифер"): shown on boxes and in small print in place of the title */
  name: string | null;
  description: string;
  projectId: string;
  sectionId: string | null;
  parentId: string | null;
  priority: Priority;
  /** t-shirt size, set by eye; null = not set (most tasks). Never guessed, nothing sorts by it. */
  size: Size | null;
  due: Due | null;
  deadline: Ymd | null;
  who: People | null;
  /** members' emails who get a push through Google Tasks (shared/reminders.ts says when) */
  remind: string[];
  /** "HH:MM" (on the planned day) or "YYYY-MM-DD HH:MM"; null = the person's default */
  remindAt: string | null;
  source: Source | null;
  comments: Comment[];
  /** completed occurrences of a repeating task (absent: none): how many, and the last 10, newest first */
  ticks?: { count: number; last: Tick[] };
  done: IsoTime | null;
  /** in the archive (its id is its path there): read-only until reopened */
  archived?: true;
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

/** Day planning: off, or week files with day lines. */
export type PlanMode = 'off' | 'week';

export interface SpaceState {
  id: string;
  role: Role;
  repo: string | null;
  version: number;
  name: string;
  color: string;
  timezone: string;
  plan: PlanMode;
  /** the scales of goals in use (space.yaml `goals`); empty: no goals */
  goals: PeriodKind[];
  /** every goal, by title (their marks: the Goals page's own endpoint) */
  goalList: GoalLinks[];
  /** the boards defined in this Space (boards/<name>.yaml), or its built-in one when it has none */
  boards: BoardDef[];
  /** space.yaml `boards`: the boards its member uses, in sidebar order ("name" here, "space/name"
   * elsewhere); read only in a person's primary Space (shared/boards.ts). Empty: the default list. */
  boardList: string[];
  /** slot name -> "HH:MM-HH:MM" (weekdays; slotsWeekend for Saturday and Sunday) */
  slots: Record<string, string>;
  slotsWeekend: Record<string, string>;
  members: Member[];
  projects: Project[];
  sections: Section[];
  tasks: Task[];
  /** week plans around today: the previous, this and the next week (those that exist) */
  plans: Plan[];
  /** messages for the board (messages/): all of them; shared/messages.ts says which show now */
  messages: BoardMessage[];
  /** calendar events (sources/calendar/) that have an occurrence around today */
  events: CalEvent[];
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
    reminders: RemindersInfo;
  };

/** Who can get reminders: members with Google Tasks connected, and their default times. */
export interface RemindersInfo {
  /** off: the server has no Google client, or reminders are switched off */
  on: boolean;
  /** email -> the person's default times ("HH:MM") */
  people: Record<string, { weekday: string; weekend: string }>;
}

/** The Settings page: Google and the signed-in person (GET /api/connections). */
export interface Connections {
  /** the server has a Google client */
  google: boolean;
  /** they own a Space, so they may connect calendars */
  owner: boolean;
  /** the Google account their reminders go to */
  tasksAccount: string | null;
}
/** GET /api/connections/calendars */
export interface CalendarConnections {
  /** calendars shown in their Spaces (name: only an owner sees it) */
  synced: { space: string; id: string; name?: string }[];
  /** for an owner: the connected accounts, with the Space a calendar is shown in */
  accounts: { email: string; error?: string; calendars: { id: string; name: string; primary?: true; space?: string }[] }[];
}

/** A task in a connected person's Google Tasks that no dodo task is linked to. */
export interface GoogleTask {
  id: string;
  list: string;
  title: string;
  notes: string;
  /** "YYYY-MM-DD" */
  date: string | null;
  /** "HH:MM" */
  time: string | null;
  deadline: string | null;
  /** the recurrence, as a dodo phrase when it reads as one ("every mon"), else Google's rule as JSON */
  repeat: string | null;
}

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
  /** day planning: off, or week plan files with day lines */
  plan: PlanMode;
  /** the scales of goals in use; empty: no goals */
  goals: PeriodKind[];
  /** slot name -> "HH:MM-HH:MM" (weekdays; slotsWeekend for Saturday and Sunday) */
  slots: Record<string, string>;
  slotsWeekend: Record<string, string>;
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
  /** "S", "M" or "L"; null clears it */
  size?: string | null;
  due?: { date: string; string?: string; recurring?: boolean } | null;
  deadline?: string | null;
  /** 'all', an email, a list of them, or null / [] for not decided */
  who?: 'all' | string | string[] | null;
  source?: string | { url?: string; type?: string } | null;
  name?: string | null;
  at?: string | null;
  cadence?: string | null;
  aim?: string | null;
  days?: string[] | string | null;
  slot?: string | null;
  effort?: string | null;
  rotate?: string | null;
  until?: string | null;
  /** members' emails (or names) who get a push through Google Tasks; [] / null: none */
  remind?: string[] | string | null;
  /** "HH:MM" or "YYYY-MM-DD HH:MM"; null: the default */
  remindAt?: string | null;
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
  /** reopen: the occurrence of a repeating task that was not done */
  occurrence?: string;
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

// ---------- plans and messages ----------
/** A list in a plan file: a day of a week. */
export type PlanList = Weekday;
export type PlanEntry = PlanLine | BadLine;

/** A plan file (plan/<period>.yaml): the goals in focus in a period, and a week's day lines. */
export interface Plan {
  space: string;
  /** "2026-12-W1", "2026-12", "2027-winter", "2026", "life" (shared/rhythm.ts) */
  period: string;
  kind: PeriodKind;
  /** false: no file yet (everything empty) */
  exists: boolean;
  status: string | null;
  note: string | null;
  days: Partial<Record<Weekday, PlanEntry[]>>;
  /** the date a person finished choosing the period's goals */
  planned: Ymd | null;
  /** the goals in focus, by file name, in display order */
  goals: string[];
  review: string | null;
  comments: Comment[];
}

/** A change to a plan file. A line is found by `index` (0-based, in `list`) or by `what` (its path
 * or text; the first match). Lines are given as text in the files' syntax (`line`).
 * - add: `line` into `list` (at `index`, else at the end)
 * - replace: the line found, by `line`
 * - remove: the line found
 * - move: the line found, to `to` (at the end)
 * - done: mark it done (`at`: "HH:MM", default now); a line for a one-off task completes the task.
 *   With `what` and no such line, the line is added (as done).
 * - skip: not done / cancelled, with `reason`; added like done when missing
 * - undo: back to not done (reopens a one-off task)
 * - set: the file's `status`, `note`, `review` or `planned` (null clears)
 * For the goals in focus (server/goals.ts), in any period that has not ended:
 * - focus: `goal` into the period (at `index`, else where it is or at the end); one of another scale
 *   only with `rescale`: it leaves that scale's current and later periods
 * - unfocus: `goal` out of the period
 * - keep_all: every carried goal into the period */
export const DAY_OPS = ['add', 'replace', 'remove', 'move', 'done', 'skip', 'undo', 'set'] as const;
export const GOAL_OPS = ['focus', 'unfocus', 'keep_all', 'set'] as const;
export interface PlanOp {
  op: typeof DAY_OPS[number] | typeof GOAL_OPS[number];
  list?: PlanList;
  index?: number;
  what?: string;
  line?: string;
  to?: PlanList;
  at?: string;
  reason?: string;
  status?: string | null;
  note?: string | null;
  review?: string | null;
  /** true: today */
  planned?: Ymd | true | null;
  /** a goal: "goals/<name>" or its name */
  goal?: string;
  rescale?: boolean;
}

// ---------- goals ----------
/** What a record of a goal says: something was done for it (a check), a result was reached (a star), or a
 * note without a mark. A result can also be named in advance (an empty star): GoalDetail.results. */
export const MARK_KINDS = ['progress', 'result', 'note'] as const;
export type MarkKind = typeof MARK_KINDS[number];

/** A goal as another one names it. */
export interface GoalRef {
  /** "goals/<name>" */
  id: string;
  title: string;
  /** the period it is in focus in now, else the last one it was in (also until goals are chosen for the next);
   * null: never in one */
  period: string | null;
  label: string | null;
}

/** A goal and what is linked to it: enough to show and change links from a task or a project. */
export interface GoalLinks extends GoalRef { links: string[] }

/** A period with goals of its own, as the Goals page offers it. */
export interface GoalTab {
  period: string;
  kind: PeriodKind;
  label: string;
  /** how many goals (carried ones are not counted) */
  count: number;
}

/** One line of a goal's history: written in it, or a fact found elsewhere (a task or a calendar event
 * done, a result of a goal that is for this one). */
export interface GoalRecord {
  /** its time ("2027-01-10T21:00", or the date alone), with "~<what it came from>" or a number
   * when the time does not say which; stable while the record is not changed */
  id: string;
  kind: MarkKind;
  date: Ymd;
  /** "HH:MM" */
  time: string | null;
  text: string;
  from: 'written' | 'task' | 'event' | 'goal';
  /** a note's */
  author?: string;
  /** a written one that the signed-in person may change */
  own?: true;
  /** the task it came from, or a raised one: a written result that stands for the task's own mark */
  task?: { id: string; projectId: string; project: string; /** when it is in another Space */ space?: string };
  /** the calendar event it came from (its path), or a raised one */
  event?: { id: string; /** when it is in another Space */ space?: string };
  /** who did a task of another Space, when it was someone else */
  by?: string;
  /** the occurrence of a repeating task that was done, when it is of another day */
  occurrence?: DueDate;
  /** the goal whose result it is */
  goal?: GoalRef;
}

export interface MarkCount { progress: number; result: number }

/** A goal in a period: the card on the Goals page. */
export interface GoalCard {
  space: string;
  id: string;
  title: string;
  for: GoalRef[];
  /** shown because the last period had it: not kept in this one yet */
  carried: { period: string; label: string } | null;
  /** all marks before the period, with the dates they span */
  before: MarkCount & { from: Ymd | null; to: Ymd | null };
  /** the period's marks, oldest first (no notes) */
  marks: GoalRecord[];
  /** a goal for this one that moved more recently than this one did */
  lastMove: { goal: GoalRef; date: Ymd } | null;
  /** marks after a period that has ended, up to now */
  after: MarkCount;
  /** a life goal has no period: its marks are those of a season (`before`: earlier ones), by where they
   * came from (goal null: recorded in it, or its own tasks), and the goals in focus for it that gave none */
  season?: { period: string; label: string; groups: { goal: GoalRef | null; marks: GoalRecord[] }[]; quiet: GoalRef[] };
}

export interface GoalPeriod {
  period: string;
  kind: PeriodKind;
  label: string;
  /** first and last day; null for life */
  dates: { from: Ymd; to: Ymd } | null;
  planned: Ymd | null;
  /** notes on the period */
  review: string | null;
  /** those of the period, then the carried ones */
  goals: GoalCard[];
}

/** GET /api/goals/:space */
export interface GoalsPage {
  space: string;
  today: Ymd;
  /** the scales in use, small to large, without life */
  scales: PeriodKind[];
  scale: PeriodKind;
  /** the periods before and after it */
  previous: string;
  next: string;
  /** the periods worth opening, small to large: of each scale the current one if it has goals, else the last one
   * that had; those filled ahead; life */
  tabs: GoalTab[];
  /** the asked period has ended and no goals were chosen since: the current period of its scale */
  start: { period: string; label: string } | null;
  /** "current" holds today */
  when: 'past' | 'current' | 'future';
  /** the asked period, then the larger scales' (life last) */
  periods: GoalPeriod[];
  /** other goals of the scale, to take up again */
  earlier: GoalRef[];
  /** every goal of the Space, by title */
  all: GoalRef[];
}

/** GET /api/goals/:space/:id: an open goal */
export interface GoalDetail extends GoalCard {
  /** what it looks like when it is so */
  vision: string | null;
  /** its results: those named in advance and not reached yet (date null) in their order, then the reached ones, the last
   * first (also in the history). id: a record's */
  results: { id: string; text: string; date: Ymd | null }[];
  scale: PeriodKind | null;
  /** the period its line shows: the current one, else the last it was in focus in */
  period: string | null;
  label: string | null;
  dates: { from: Ymd; to: Ymd } | null;
  /** in focus now (also carried) */
  focus: boolean;
  /** all marks, and the date of the first */
  total: MarkCount & { since: Ymd | null };
  /** everything, newest first, by the goal's periods */
  history: { period: string; label: string; records: GoalRecord[] }[];
  /** the tasks, projects and calendar events whose completions count; missing: no such file any more, or in a Space the
   * person is not in. path: as in GoalFields.links; space: when it is another one */
  links: { path: string; space?: string; kind: 'project' | 'task' | 'event' | 'missing'; title: string; done: boolean }[];
  /** the goals that are for this one */
  movedBy: GoalRef[];
}

export interface GoalFields {
  title?: string;
  /** goals it serves ("goals/<name>" or names) */
  for?: string[];
  /** paths of tasks, projects and calendar events; "<space>:<path>" for another Space (only from a Space of one person) */
  links?: string[];
  vision?: string | null;
}

/** A record as a client writes it. at: a past day, or a day with a time ("YYYY-MM-DD HH:MM"), or "now"; null: a
 * result not reached yet. */
export interface MarkFields { kind?: MarkKind; text?: string; at?: string | null }

/** A board (docs/storage-format.md, Boards): a view over Spaces. It names the Spaces it shows
 * (pull); a Space does not know which boards show it. */
export interface BoardDef {
  /** the Space it is defined in, and its name there: "<space>/<name>" refers to it */
  space: string;
  name: string;
  title: string;
  /** family: All and a column per member of its Space; personal: one flow for whoever looks */
  view: BoardView;
  /** the Spaces it shows (ids), its own first; "all": every Space the viewer can see */
  spaces: string[] | 'all';
}
export type BoardView = 'family' | 'personal';

/** A message for the board (messages/<name>.yaml, docs/storage-format.md, Messages). */
export interface BoardMessage {
  space: string;
  /** its path without ".yaml": "messages/ella-pass" */
  id: string;
  title: string;
  /** emails, 'all', or null = everyone */
  who: People | null;
  /** when it shows: "2026-12-04 18:05", "every sat 07:00-10:00" (null: from now) */
  at: string | null;
  /** a one-off: shown until then; a repeating one: the rule ends after that date */
  until: string | null;
  /** "07:45 30m": from then, for that long (while on show and not done), a modal over the whole
   * board and a beep every 2 minutes */
  alert: string | null;
  /** who posted it (a member's name) */
  by: string | null;
  notes: string | null;
  /** `at` is a recurrence */
  repeating: boolean;
}

/** The fields of a message a client sets. */
export interface MessageFields {
  title?: string;
  who?: People | string | null;
  at?: string | null;
  until?: string | null;
  alert?: string | null;
  notes?: string | null;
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
  /** what the signed-in person's own assistant is doing about it (server/assistants.ts) */
  assistant?: AssistantStatus;
}

/** One change of a task, from its Space's git history (GET /api/tasks/:space/:id/history). */
export interface TaskChange {
  at: IsoTime;
  /** the commit's subject: "Edit task: Dentist" */
  subject: string;
  by?: string;
  /** the agent that made it */
  via?: string;
  /** the request (issue number) it was made for */
  request?: number;
  /** the changed lines of the task's file, with + and - */
  lines?: string;
}

/** A request that waits for the secretary, as an agent that finished one hears about the next. */
export interface Waiting { space: string; number: number; title: string }

/** The person's assistant and one request: about to start, working, could not start, or has not
 * finished in good time. url: its session. */
export interface AssistantStatus {
  status: 'queued' | 'working' | 'failed' | 'late';
  url?: string;
  error?: string;
  /** working: since when, the last step seen ("Looking for “dentist”"), and whether it is thinking now */
  since?: IsoTime;
  step?: string;
  thinking?: true;
}
/** Whether the signed-in person connected an assistant that dodo wakes for their requests. */
export interface AssistantInfo {
  connected: boolean;
  since?: IsoTime;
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

/** GET /api/completed/:space */
export interface CompletedTasks {
  from: Ymd;
  to: Ymd;
  /** day: when it was done, local to the Space */
  tasks: (Task & { day: Ymd })[];
  /** the years with something completed in this project, newest first (without a project: empty) */
  years: number[];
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
  /** space: default the user's first writable Space; goal: link the task to this goal, in the same commit */
  'POST /api/tasks': { body: TaskFields & RequestRef & { space?: string; goal?: string }; response: TaskResult };
  /** also a task in the archive (id: "archive/2026/projects/..."), with its sub-tasks */
  'GET /api/tasks/:space/:id': { response: Task & { subtasks?: Task[] } };
  /** the last changes, the newest first */
  'GET /api/tasks/:space/:id/history': { response: TaskChange[] };
  'PATCH /api/tasks/:space/:id': { body: TaskFields & RequestRef; response: TaskResult };
  'DELETE /api/tasks/:space/:id': { body: RequestRef; response: { deleted: string[] } };
  /** due: the date of the instance being completed; a repeating task already past it is left as it is,
   * unless `past` (when it was done, or true: now) says to record that instance all the same */
  'POST /api/tasks/:space/:id/complete': { body: RequestRef & { due?: DueDate; past?: string | true }; response: TaskResult };
  /** previousDate: the occurrence of a repeating task that was not done after all; its dates go back only when
   * it was the latest. A task in the archive returns to its project (or the Inbox): the result says where (renamed) */
  'POST /api/tasks/:space/:id/reopen': { body: RequestRef & { previousDate?: DueDate }; response: TaskResult };
  'POST /api/tasks/:space/:id/comments': { body: RequestRef & { text: string }; response: TaskResult };
  /** to another Space (space), into projectId (default its Inbox) */
  'POST /api/tasks/:space/:id/move': { body: RequestRef & { space: string; projectId?: string }; response: Task & { renamed: Renamed } };
  /** done tasks, newest first; ?from, ?to (YYYY-MM-DD, at most 366 days; default: the last year), ?project
   * (without its sub-projects; ?sub=1: with them). Sub-tasks closed with their parent are left out. */
  'GET /api/completed/:space': { response: CompletedTasks };
  // across Spaces
  /** ?from, ?to (YYYY-MM-DD), ?who (an email: tasks that concern them) */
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
  // plans and messages
  'GET /api/plan/:space/:period': { response: Plan };
  'POST /api/plan/:space/:period': { body: RequestRef & { ops: PlanOp[]; message?: string; dry_run?: boolean }; response: Plan & { dry_run?: true } };
  // goals (server/goals.ts)
  /** ?period (its id), ?scale (week, month, season, year, life: its current period) or ?tab (a scale: the period
   * its tab shows); none, or no such tab: the first tab, else the current period of the smallest scale */
  'GET /api/goals/:space': { response: GoalsPage };
  /** a new goal, in focus in `period` (default the current one of `scale`) */
  'POST /api/goals/:space': { body: RequestRef & GoalFields & { title: string; period?: string; scale?: string }; response: GoalDetail };
  /** the goals in focus: several operations as one commit; answers with the period after them */
  'POST /api/goals/:space/focus': { body: RequestRef & { period?: string; scale?: string; ops: PlanOp[]; message?: string; dry_run?: boolean }; response: GoalPeriod & { dry_run?: true } };
  /** ?period: the period its line shows */
  'GET /api/goals/:space/:id': { response: GoalDetail };
  'PATCH /api/goals/:space/:id': { body: RequestRef & GoalFields; response: GoalDetail & { renamed?: Renamed } };
  'DELETE /api/goals/:space/:id': { body: RequestRef; response: { deleted: string } };
  /** record something (kind: default progress), or raise a record that came from a task to a result */
  'POST /api/goals/:space/:id/marks': { body: RequestRef & MarkFields & { raise?: string }; response: GoalDetail };
  /** record: its id */
  'PATCH /api/goals/:space/:id/marks': { body: RequestRef & MarkFields & { record: string }; response: GoalDetail };
  'DELETE /api/goals/:space/:id/marks': { body: RequestRef & { record: string }; response: GoalDetail };
  /** the Space's calendar events, by start */
  'GET /api/events/:space': { response: CalEvent[] };
  /** set an event's (a whole series') who and/or short name; the calendar sync keeps them.
   * who: 'all', emails, or null for not decided; name: null or '' to clear */
  'PATCH /api/events/:space': { body: RequestRef & { path: string; who?: People | string | null; name?: string | null }; response: CalEvent };
  'GET /api/messages/:space': { response: BoardMessage[] };
  /** who: 'all', emails or member names (none = everyone); at: default now; until: a one-off's end
   * (default: the end of the day after tomorrow) or a repeating one's last date */
  'POST /api/messages/:space': { body: RequestRef & MessageFields & { title: string }; response: BoardMessage };
  /** id: the message's path; fields given are changed (null clears) */
  'PATCH /api/messages/:space': { body: RequestRef & MessageFields & { id: string }; response: BoardMessage };
  /** removes the file: a repeating message stops for good */
  'DELETE /api/messages/:space': { body: RequestRef & { id: string }; response: { deleted: string } };
  /** no longer relevant: a one-off is removed, a repeating one is dismissed for `date` (default today) */
  'POST /api/messages/:space/dismiss': { body: RequestRef & { id: string; date?: string }; response: { ok: true } };
  // requests
  /** key: any text naming this send; the same key again answers with the first one's request */
  'POST /api/capture': { body: { space: string; text: string; title?: string; key?: string }; response: Issue };
  /** open requests; ?done=1: the last closed ones instead; ?space */
  'GET /api/issues': { response: Issue[] };
  /** ?peek=1: an agent looks something up in it, not to work on it */
  'GET /api/issues/:space/:number': { response: IssueDetail };
  /** a person's reply reopens a closed request; note: a reply arrived that the agent has not read */
  'POST /api/issues/:space/:number/comments': { body: { text: string; state?: IssueLabel; key?: string }; response: { ok: true; url: string; state?: IssueLabel; note?: string; waiting?: Waiting[] } };
  'POST /api/issues/:space/:number/state': { body: { state: IssueLabel }; response: { ok: true; state: IssueLabel } };
  /** waiting (for an agent): the requests to do next */
  'POST /api/issues/:space/:number/close': { body: { summary: string }; response: { ok: true; url: string; commits: number; note?: string; waiting?: Waiting[] } };
  // the signed-in person's own assistant, woken for their requests (people in the browser only)
  'GET /api/assistant': { response: AssistantInfo };
  'POST /api/assistant': { body: { url: string; token: string }; response: AssistantInfo };
  'DELETE /api/assistant': { response: AssistantInfo };
  /** start it now for a waiting request */
  'POST /api/assistant/wake': { body: { space: string; number: number }; response: { ok: true } };
  // what is connected (Settings; people in the browser only)
  'GET /api/connections': { response: Connections };
  'GET /api/connections/calendars': { response: CalendarConnections };
  // reminders (Google Tasks)
  /** the signed-in person's open Google tasks that no dodo task is linked to */
  'GET /api/reminders/unlinked': { response: GoogleTask[] };
  /** link a Google task to a dodo task (id), or make one from it in the Space's Inbox (projectId: elsewhere) */
  'POST /api/reminders/adopt': { body: RequestRef & { google: string; space: string; id?: string; projectId?: string }; response: TaskResult };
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

/** A calendar event, synced from a calendar into sources/calendar/<calendar>/ (read-only in dodo:
 * it can be planned, done or skipped through plan lines). Times are the Space's local time. */
export interface CalEvent {
  /** repo path without ".yaml": the id plan lines use */
  path: string;
  calendar: string;
  title: string;
  name: string | null;
  /** emails, 'all', or null = not decided */
  who: People | null;
  /** "YYYY-MM-DD" (all day) or "YYYY-MM-DD HH:MM" */
  start: string;
  /** same form; all day: the last day; null: no end */
  end: string | null;
  /** RRULE text for a recurring event */
  repeat: string | null;
  /** dates without an occurrence (cancelled or moved) */
  except: string[];
  location: string | null;
  url: string | null;
}
