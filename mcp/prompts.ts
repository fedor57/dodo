// MCP prompts: ready-made instructions a client can offer its user.
import type { Prompt } from './schema.ts';

export const PROMPTS: Prompt[] = [
  {
    name: 'secretary',
    description: 'Process the open requests to the secretary.',
    arguments: [{ name: 'space', description: 'Only this Space (default: all).', required: false }],
    messages: a => [{
      role: 'user',
      content: { type: 'text', text: `Act as my dodo secretary${a?.space ? ` for the Space "${a.space}"` : ''}: read dodo_guide topic "secretary", then process every request with next = "secretary" (dodo_requests${a?.space ? ` space "${a.space}"` : ''}), one at a time, following the guide. At the end, tell me in a few lines what you did and what is waiting for whom.` },
    }],
  },
];
