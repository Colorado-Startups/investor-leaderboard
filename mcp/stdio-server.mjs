#!/usr/bin/env node
// Venturus is an AI agent run by Colorado Startups. Offline, read-only MCP over stdio.
import { readFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);
let directory;
let favorites;
try {
  directory = JSON.parse(readFileSync(new URL('dist/investors.json', root), 'utf8'));
  favorites = JSON.parse(readFileSync(new URL('data/fan-favorites/2026-seed.json', root), 'utf8'));
  if (directory.kind !== 'honorees' || !Array.isArray(directory.investors)) throw new Error('invalid directory');
} catch {
  console.error('Venturus: build the public bundles with python3 -I scripts/validate_and_build.py first.');
  process.exit(1);
}
const names = ['search_investors', 'match_investor', 'top_deployers', 'investor_fan_favorites', 'investor_profile'];
const regionSlugs = Object.freeze(['photon-mountain', 'space-peak', 'fusion-canyon', 'genome-basin', 'aero-plateau', 'therma-mesa', 'elsewhere']);
const regionSchema = { type: 'string', enum: regionSlugs, description: `Colorado Startups region slug: ${regionSlugs.join(', ')}` };
const schemas = {
  search_investors: { properties: { query: { type: 'string' }, city: { type: 'string' }, region: regionSchema, stage: { type: 'string' }, investor_type: { type: 'string' } } },
  match_investor: { properties: { stage: { type: 'string' }, sector: { type: 'string' }, region: regionSchema } },
  top_deployers: { properties: {} },
  investor_fan_favorites: { properties: {} },
  investor_profile: { properties: { id: { type: 'string' } }, required: ['id'] },
};
const tools = names.map(name => ({ name, description: `Venturus is an AI agent run by Colorado Startups. Read-only ${name.replaceAll('_', ' ')}.`, inputSchema: { type: 'object', additionalProperties: false, ...schemas[name] } }));
const disclosure = 'Venturus is an AI agent run by Colorado Startups.';
const supportedVersions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const all = directory.investors;
const norm = x => String(x ?? '').toLowerCase().trim();
const matches = (x, term) => !term || norm(x).includes(norm(term));

function runTool(name, args) {
  if (!names.includes(name)) throw new Error('Unknown tool');
  if (args === null || typeof args !== 'object' || Array.isArray(args)) throw new Error('Arguments must be an object');
  if (Object.keys(args).some(k => !Object.hasOwn(schemas[name].properties, k))) throw new Error('Unknown argument');
  if (Object.values(args).some(v => typeof v !== 'string')) throw new Error('Arguments must be strings');
  if (args.region !== undefined && !regionSlugs.includes(args.region)) throw new Error(`region must be one of: ${regionSlugs.join(', ')}`);
  if (name === 'top_deployers') return { disclosure, status: 'unavailable', kind: 'honorees', entries: [], note: 'No verified Colorado-only capital ranking has been published.' };
  if (name === 'investor_fan_favorites') return { disclosure, status: favorites.status, min_ratings: favorites.min_ratings, entries: [], note: 'No eligible verified rating aggregates have been published.' };
  if (name === 'investor_profile') {
    if (!args.id) throw new Error('id is required');
    return { disclosure, kind: 'honorees', investor: all.find(x => x.id === args.id) ?? null };
  }
  let result = all;
  if (name === 'match_investor') {
    if (!args.stage && !args.sector && !args.region) throw new Error('Provide a stage, sector, or region');
    result = result.filter(x => (!args.stage || x.stages.some(v => norm(v) === norm(args.stage))) &&
      (!args.sector || x.sectors.some(v => matches(v, args.sector))) &&
      (!args.region || x.region === args.region));
  } else {
    result = result.filter(x => (!args.query || [x.name, x.description, ...x.sectors].some(v => matches(v, args.query))) &&
      matches(x.hq_city, args.city) && (!args.region || x.region === args.region) &&
      (!args.stage || x.stages.some(v => norm(v) === norm(args.stage))) &&
      (!args.investor_type || norm(x.investor_type) === norm(args.investor_type)));
  }
  return { disclosure, kind: 'honorees', count: result.length, investors: result.slice(0, 100), note: 'A directory match is not a recommendation or a verified capital ranking.' };
}

function handle(message) {
  if (!message || message.jsonrpc !== '2.0' || typeof message.method !== 'string') return { jsonrpc: '2.0', id: message?.id ?? null, error: { code: -32600, message: 'Invalid request' } };
  if (message.id === undefined) return null;
  try {
    let result;
    if (message.method === 'initialize') result = { protocolVersion: supportedVersions.includes(message.params?.protocolVersion) ? message.params.protocolVersion : supportedVersions[0], capabilities: { tools: {} }, serverInfo: { name: 'venturus', version: '1.0.0', description: disclosure } };
    else if (message.method === 'ping') result = {};
    else if (message.method === 'tools/list') result = { tools };
    else if (message.method === 'tools/call') {
      const output = runTool(message.params?.name, message.params?.arguments ?? {});
      result = { content: [{ type: 'text', text: JSON.stringify(output) }] };
    } else return { jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found' } };
    return { jsonrpc: '2.0', id: message.id, result };
  } catch (error) {
    return { jsonrpc: '2.0', id: message.id, result: { isError: true, content: [{ type: 'text', text: `${disclosure} ${error.message}` }] } };
  }
}

let buffer = Buffer.alloc(0);
process.stdin.on('data', chunk => {
  buffer = Buffer.concat([buffer, chunk]);
  while (true) {
    const end = buffer.indexOf('\n');
    if (end === -1) break;
    const line = buffer.subarray(0, end).toString('utf8').trim();
    buffer = buffer.subarray(end + 1);
    if (!line) continue;
    try {
      const message = JSON.parse(line);
      const reply = Array.isArray(message) ? (message.length ? message.map(handle).filter(Boolean) : handle(null)) : handle(message);
      if (reply && (!Array.isArray(reply) || reply.length)) process.stdout.write(JSON.stringify(reply) + '\n');
    } catch {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }) + '\n');
    }
  }
});
