// The in-memory model of a Space, as the server holds it after parsing the files (format.ts).
// Paths are repo-relative with "/": a task is its file path without ".yaml", a project its folder.
// The API shapes (shared/types.ts) are built from these in api/shape.ts.
import type { Priority, Role } from '../shared/types.ts';
import type { Space } from './store.ts';
import type { OAuth } from './oauth.ts';

/** A value parsed from YAML. */
export type Yaml = string | number | boolean | null | Yaml[] | { [key: string]: Yaml };
export type YamlMap = { [key: string]: Yaml };

export interface TaskComment {
  author: string;
  /** local stamp "YYYY-MM-DD HH:MM", or '' when unknown */
  at: string;
  text: string;
}

/** What a task file holds, in memory. */
export interface TaskFile {
  path: string;
  title: string;
  /** "YYYY-MM-DD" or "YYYY-MM-DDTHH:MM", local to the Space */
  due: string | null;
  /** the recurrence phrase ("every monday") */
  repeat: string | null;
  priority: Priority;
  section: string | null;
  /** "YYYY-MM-DD" */
  deadline: string | null;
  /** member names (or emails), as written in the file */
  assignee: string[];
  source: string | null;
  /** local stamp when completed; `true` = completed, time unknown */
  done: string | true | null;
  /** `created` / `updated` as written in the file (imports), local stamps */
  createdFile: string | null;
  updatedFile: string | null;
  /** the notes */
  description: string;
  comments: TaskComment[];
  /** keys dodo does not know, kept as they are */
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

/** space.yaml */
export interface SpaceFile {
  name: string;
  color: string;
  timezone: string;
  members: SpaceMember[];
  /** names of top-level project folders, in display order */
  order: string[];
  extra: YamlMap;
}

export interface SpaceData {
  space: SpaceFile;
  projects: Project[];
  tasks: Task[];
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
}

/** Who sent a request: the person, and the agent acting for them (null for a person in the browser). */
export interface Who { email: string; client: string | null }

/** A signed-in member: their name in the first Space they see, and the Spaces they see with their role. */
export interface User { email: string; name: string; client: string | null; visible: { s: Space; role: Role }[] }

/** A parsed JSON request body: unchecked, every route checks the fields it reads. */
export type Body = { [key: string]: unknown };

/** The running server's state, passed to everything that needs it (no module-level globals). */
export interface App {
  config: Config;
  /** the config file: oauth.json and custom.css live next to it */
  configPath: string;
  spaces: Space[];
  oauth: OAuth;
  /** API tokens for local tools by their sha256: config.apiTokens */
  apiTokens: Map<string, Who>;
}
