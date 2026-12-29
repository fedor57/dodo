// The MCP server speaks JSON-RPC over stdio; tool calls report dodo errors as tool errors.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { ANNOTATE } from '../mcp/tools.ts';

// A JSON-RPC reply, as the test reads it (each has a result or an error).
type Reply = { id?: number; result: { serverInfo: { name: string }; tools: { name: string; inputSchema: { type: string }; annotations?: { title?: string; readOnlyHint?: boolean } }[]; isError?: boolean }; error: { code: number } };

test('mcp: initialize, list tools, tool error without a server', async () => {
  const p = spawn(process.execPath, ['mcp/dodo-mcp.ts'], { env: { ...process.env, DODO_URL: 'http://127.0.0.1:9', DODO_TOKEN: 'x' } });
  const replies: Reply[] = [];
  let buf = '';
  p.stdout.on('data', (c: Buffer) => { buf += c; let i; while ((i = buf.indexOf('\n')) >= 0) { replies.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } });
  const send = (m: object) => p.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
  send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
  send({ method: 'notifications/initialized' });
  send({ id: 2, method: 'tools/list' });
  send({ id: 3, method: 'tools/call', params: { name: 'dodo_create_task', arguments: { title: 'x', priority: 'p9' } } });
  send({ id: 4, method: 'nope' });
  await new Promise<void>(r => { const t = setInterval(() => { if (replies.length >= 4) { clearInterval(t); r(); } }, 20); });
  p.stdin.end();
  const by = (id: number) => replies.find(m => m.id === id)!;
  assert.equal(by(1).result.serverInfo.name, 'dodo');
  assert.ok(by(2).result.tools.some(t => t.name === 'dodo_overview' && t.inputSchema.type === 'object'));
  for (const name of ['dodo_plan_get', 'dodo_plan_apply', 'dodo_messages', 'dodo_goals_get', 'dodo_goals_plan']) assert.ok(by(2).result.tools.some(t => t.name === name), name);
  // every tool has its title and hints (clients that confirm writes rely on them), and no entry is stale
  const tools = by(2).result.tools;
  for (const t of tools) assert.ok(t.annotations?.title && t.annotations.title !== t.name && typeof t.annotations.readOnlyHint === 'boolean', `annotations of ${t.name}`);
  assert.deepEqual(Object.keys(ANNOTATE).sort(), tools.map(t => t.name).sort());
  assert.equal(by(3).result.isError, true);
  assert.equal(by(4).error.code, -32601);
});
