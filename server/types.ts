// The in-memory model of a Space, as the server holds it after parsing the files (format.ts).
// Paths are repo-relative with "/": a task is its file path without ".yaml", a project its folder.
// The API shapes (shared/types.ts) are built from these in api/shape.ts.
import type { Priority, Role, PlanEntry, BoardView } from '../shared/types.ts';
import type { PeriodKind, Weekday } from '../shared/rhythm.ts';
import type { Space } from './store.ts';
import type { OAuth } from './oauth.ts';
import type { Google, OwnGoogle } from './google.ts';
import type { OwnReminders, Reminders } from './reminders.ts';
import type { Weather } from './weather.ts';
import type { Events } from './events.ts';
import type { Assistant, Assistants } from './assistants.ts';

/** A value parsed from YAML. */
export type Yaml = string | number | boolean | null | Yaml[] | { [key: string]: Yaml };
export type YamlMap = { [key: string]: Yaml };

export interface TaskComment {
  author: string;
  /** local stamp "YYYY-MM-DD HH:MM", or '' when unknown */
  at: string;
  text: string;
}

/** A completed occurrence of a repeating task. */
export interface Tick {
  /** the `due` it had: "YYYY-MM-DD" or "YYYY-MM-DDTHH:MM" */
  due: string;
  /** when it was done: a local stamp */
  at: string;
}

/** Who a record concerns: everyone in the Space ('all'), or members' names as written. */
export type People = 'all' | string[];

/** What a task file holds, in memory. The rhythm fields keep the text as written (kinds/task.ts). */
export interface TaskFile {
  path: string;
  title: string;
  /** what the family calls it ("Кифер"): shown on boxes and in small print in place of the title */
  name: string | null;
  /** who it concerns; null = not decided yet (shown as everyone) */
  who: People | null;
  /** fixed time: "2026-12-03 10:00" or "every tue 17:00" */
  at: string | null;
  /** "YYYY-MM-DD" or "YYYY-MM-DDTHH:MM", local to the Space */
  due: string | null;
  /** the recurrence phrase ("every monday") */
  repeat: string | null;
  /** soft interval: "weekly", "4 days" */
  cadence: string | null;
  /** weekly target: "5x/week", "3h/week" */
  aim: string | null;
  /** preferred weekdays, as written: ["mon", "wed"] or ["weekdays"] */
  days: string[];
  /** preferred slot (space.yaml slots) */
  slot: string | null;
  /** duration of one go: "30m", "1h30m" */
  effort: string | null;
  /** with several people in who: take turns ("weekly") */
  rotate: string | null;
  /** "YYYY-MM-DD": a repeating item is planned up to this date (then reviewed: extend or let end) */
  until: string | null;
  priority: Priority;
  /** t-shirt size as written ("S", "M", "L"); shared/model.ts parseSize reads it */
  size: string | null;
  section: string | null;
  /** "YYYY-MM-DD" */
  deadline: string | null;
  /** members (names as written) who get a push through Google Tasks (server/reminders.ts) */
  remind: string[];
  /** when the push comes: "HH:MM" (on the planned day) or "YYYY-MM-DD HH:MM"; null = the default */
  remindAt: string | null;
  source: string | null;
  /** the Google Tasks mirrors: member name -> Google task id; written only by the sync */
  google: Record<string, string>;
  /** local stamp when completed; `true` = completed, time unknown */
  done: string | true | null;
  /** a repeating task's completed occurrences, by occurrence, oldest first */
  ticks: Tick[];
  /** `created` / `updated` as written in the file (imports), local stamps */
  createdFile: string | null;
  updatedFile: string | null;
  /** the notes */
  description: string;
  comments: TaskComment[];
  /** keys dodo does not know, kept as they are */
  extra: YamlMap;
}

/** A plan file: plan/<period>.yaml (docs/storage-format.md): the goals in focus in a period; a week
 * may have day lines. Lines dodo cannot read are kept as written (BadLine) and moved into `comments`
 * the next time dodo writes the file. */
export interface PlanFile {
  path: string;
  /** "2026-12-W1", "2026-12", "2027-winter", "2026", "life" (shared/rhythm.ts) */
  period: string;
  status: string | null;
  note: string | null;
  days: Partial<Record<Weekday, PlanEntry[]>>;
  /** the date a person finished choosing the goals */
  planned: string | null;
  /** goals in focus, by file name, in display order */
  goals: string[];
  review: string | null;
  comments: TaskComment[];
  extra: YamlMap;
}

/** Something done for a goal (✓), or a result: reached (★) or named in advance (☆, open, no date). */
export interface GoalItem {
  /** "YYYY-MM-DD" or "YYYY-MM-DD HH:MM"; '' when open, or not known */
  at: string;
  kind: 'progress' | 'result';
  open: boolean;
  /** stands for the own mark of this task or calendar event of the same day (a raised one) */
  task: string | null;
  text: string;
}

/** goals/<name>.yaml: what a goal is (which period it is in focus in: the plan files) */
export interface GoalFile {
  /** "goals/<name>" */
  path: string;
  title: string;
  /** the goals this one serves, by file name */
  for: string[];
  /** paths of the tasks and projects whose completions are its progress; "<space>:<path>" in another Space */
  links: string[];
  /** link to another Space -> the title it had when last seen */
  titles: Record<string, string>;
  /** what it looks like when it is so */
  vision: string | null;
  /** `results` and `progress`: what happened, by time, then the results not reached yet */
  items: GoalItem[];
  /** thoughts; they never count */
  comments: TaskComment[];
  extra: YamlMap;
}

/** sources/calendar/<calendar>/<name>.yaml: one event, or a recurring series (written by the sync) */
export interface EventFile {
  path: string;
  /** "ical:<UID>", "ical:<UID>#<date>" for a moved occurrence */
  id: string;
  calendar: string;
  title: string;
  name: string | null;
  who: People | null;
  start: string;
  end: string | null;
  repeat: string | null;
  except: string[];
  location: string | null;
  url: string | null;
  extra: YamlMap;
}

/** A calendar the server reads (data/config.json: the URL is a secret, so it stays out of the repo). */
export interface CalendarConfig {
  /** the Space it is synced into */
  space: string;
  /** folder name under sources/calendar/ */
  id: string;
  /** read with a connected Google account (google.ts): the account's email and the calendar's id */
  google?: { account: string; calendar: string };
  /** or the calendar's secret iCal (.ics) address */
  url?: string;
  /** who events are for when the title and attendees name nobody: "All", a member, or absent */
  who?: string | string[];
}

/** messages/<name>.yaml: a message for the board (shared/messages.ts) */
export interface MessageFile {
  /** repo-relative without ".yaml" */
  path: string;
  title: string;
  who: People | null;
  at: string | null;
  until: string | null;
  alert: string | null;
  by: string | null;
  notes: string | null;
  extra: YamlMap;
}

/** A loaded task: the file plus where it sits and its dates (from the file or git). */
export interface Task extends TaskFile {
  /** the project folder */
  project: string;
  /** the parent task's path, for a sub-task */
  parent: string | null;
  /** ISO UTC */
  created: string;
  updated: string;
}

/** What a project.yaml (and the README.md next to it) holds, in memory. */
export interface ProjectFile {
  path: string;
  title: string;
  color: string;
  favorite: boolean;
  collapsed: boolean;
  sections: string[];
  collapsed_sections: string[];
  /** names of sub-project folders, in display order */
  order: string[];
  /** local stamp, for archived projects */
  deleted: string | null;
  /** README.md without trailing whitespace */
  description: string;
  /** README.md as read, to keep it byte for byte when the description does not change */
  _readme: string;
  extra: YamlMap;
}

export interface Project extends ProjectFile {
  /** the parent project's path, for a sub-project */
  parent: string | null;
  inbox?: true;
}

export interface SpaceMember {
  email: string;
  name: string;
  role: Role;
  /** matches the member to posts on GitHub */
  githubLogin?: string;
  [key: string]: Yaml | undefined;
}

/** Day planning in a Space: off, or week files with day lines (docs/storage-format.md, space.yaml). */
export type PlanMode = 'off' | 'week';

/** space.yaml */
export interface SpaceFile {
  name: string;
  color: string;
  timezone: string;
  plan: PlanMode;
  /** the scales of goals in use, small to large; empty: no goals (life needs no entry) */
  goals: PeriodKind[];
  /** the boards its member uses, in order: "name" (boards/<name>.yaml here) or "space/name" */
  boards: string[];
  /** slot name -> "HH:MM-HH:MM", in display order; slots_weekend for Saturday and Sunday */
  slots: Record<string, string>;
  slots_weekend: Record<string, string>;
  members: SpaceMember[];
  /** names of top-level project folders, in display order */
  order: string[];
  extra: YamlMap;
}

export type { PlanEntry };

export interface SpaceData {
  space: SpaceFile;
  projects: Project[];
  tasks: Task[];
  /** plan files by period */
  plans: Map<string, PlanFile>;
  /** goals by path */
  goals: Map<string, GoalFile>;
  /** messages by path */
  messages: Map<string, MessageFile>;
  /** calendar events by path */
  events: Map<string, EventFile>;
  /** board definitions by name (boards/<name>.yaml) */
  boards: Map<string, BoardFile>;
}

/** boards/<name>.yaml (docs/storage-format.md, Boards); unset fields take the defaults there. */
export interface BoardFile {
  name: string;
  title: string | null;
  view: BoardView | null;
  spaces: string[] | 'all' | null;
  extra: YamlMap;
}

/** Who a change is made for: the person, the agent acting for them, the request it belongs to. */
export interface Actor {
  email: string;
  name: string;
  client: string | null;
  request: number | null;
}

/** One entry of config.spaces. */
export interface SpaceConfig {
  id: string;
  path: string;
  /** "owner/name" on GitHub */
  repo?: string;
}

/** data/config.json */
export interface Config {
  spaces: SpaceConfig[];
  port?: number;
  host?: string;
  publicUrl?: string;
  gitAuthor?: { name: string; email: string };
  github?: { appId: number | string; privateKeyPath: string };
  auth?: { mode?: 'cloudflare' | 'dev'; teamDomain?: string; aud?: string; devEmail?: string };
  apiTokens?: { name?: string; client?: string; email: string; sha256: string }[];
  calendars?: CalendarConfig[];
  /** the Google OAuth client (a downloaded client JSON file), for connecting Google accounts */
  google?: { clientFile: string };
  /** reminders through Google Tasks (server/reminders.ts): their state file, default data/reminders.json */
  reminders?: { stateFile?: string; off?: boolean };
  /** wall boards (server/board.md, deploy/board.md): each opened with its own device token */
  boards?: BoardConfig[];
  /** the boards' frontlights, set over ADB on the local network (server/light.ts) */
  lights?: LightConfig[];
}

/** A wall board: a device with a token, showing one board of a Space (only its shared Spaces). */
export interface BoardConfig {
  /** names the device in commits ("Via: Board kitchen") and in the token file */
  name: string;
  /** the board it shows: "space/name", or "space" for that Space's first board */
  board?: string;
  /** older configs: the Space, as `board: <space>` */
  space?: string;
  /** SHA-256 of the device token (scripts/board-token.ts makes one) */
  sha256: string;
  /** the kind pattern of a Space's boxes; default: the family Space "home", others "personal" */
  kinds?: Record<string, BoardKind>;
  /** where the weather is for (Open-Meteo); none: no weather */
  weather?: { latitude: number; longitude: number };
  /** the quiet hours, "22:00-06:30" (the default) */
  night?: string;
  /** the family day's layout: "columns" (the default: All and a column per member, side by side)
   * or "split" (no header; All the full height, the members in two columns of cells, text larger) */
  layout?: BoardLayout;
  /** "split": how much larger the cells' text is (default 1.33; 1-1.6) */
  scale?: number;
}
/** A Boox frontlight (server/light.ts): on at a touch on its board, off a few minutes after the
 * last. Levels are 0-32. */
export interface LightConfig {
  /** the board's name (boards[].name) */
  board: string;
  /** the device for `adb -s`: its wireless-debugging mDNS name, e.g. "adb-XXXX-yyyy._adb-tls-connect._tcp" */
  device: string;
  /** default 20 */
  brightness?: number;
  /** colour temperature, 0 cold to 32 warm; default 22 */
  warmth?: number;
  /** how long after the last touch it stays on; default 5 */
  minutes?: number;
}
export type BoardLayout = 'columns' | 'split';
export type BoardKind = 'home' | 'school' | 'personal';

/** Who sent a request: the person, and the agent acting for them (null for a person in the browser). */
export interface Who { email: string; client: string | null }

/** A signed-in member, with everything a request of theirs can reach: identity.ts makes one from the
 * sign-in for each request, and the API routes get this and nothing else (never the App). So what is
 * not here (another person's Space, its name, repo and tokens, another person's assistant or Google
 * account) can't be reached by a mistake in a route. */
export interface User {
  email: string;
  /** their name in the first Space they see */
  name: string;
  /** the agent acting for them; null for the person in the browser */
  client: string | null;
  /** the Spaces they see, with their role */
  visible: { s: Space; role: Role }[];
  /** their own assistant */
  assistant: Assistant;
  /** their own Google accounts */
  google: OwnGoogle;
  reminders: OwnReminders;
  /** the calendars synced into Spaces they see (an iCal address is a secret, so only that it is one) */
  calendars: Omit<CalendarConfig, 'url'>[];
  syncCalendars(spaceIds: string[]): Promise<void>;
  /** the same for everyone */
  server: { publicUrl: string; auth: 'cloudflare' | 'dev'; github: boolean };
}

/** A parsed JSON request body: unchecked, every route checks the fields it reads. */
export type Body = { [key: string]: unknown };

/** The running server's state, everyone's: for sign-in, background work and the boards. The API's
 * routes don't get it (see User). */
export interface App {
  config: Config;
  /** the config file: oauth.json and custom.css live next to it */
  configPath: string;
  spaces: Space[];
  oauth: OAuth;
  /** connected Google accounts (calendars, Google Tasks) */
  google: Google;
  /** the Google Tasks reminders sync */
  reminders: Reminders;
  /** API tokens for local tools by their sha256: config.apiTokens */
  apiTokens: Map<string, Who>;
  /** weather for the wall boards */
  weather: Weather;
  /** events between parts of the server that do not import each other (server/events.ts) */
  events: Events;
  /** people's own assistants, woken for their requests */
  assistants: Assistants;
}
