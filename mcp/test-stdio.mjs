import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { test } from 'node:test';

const regionSlugs = ['photon-mountain', 'space-peak', 'fusion-canyon', 'genome-basin', 'aero-plateau', 'therma-mesa', 'elsewhere'];
const child = spawn(process.execPath, ['mcp/stdio-server.mjs'], { stdio: ['pipe', 'pipe', 'pipe'] });
const replies = new Map();
let buffer = '';
child.stdout.setEncoding('utf8');
child.stdout.on('data', chunk => {
  buffer += chunk;
  while (buffer.includes('\n')) {
    const pos = buffer.indexOf('\n');
    const line = buffer.slice(0, pos);
    buffer = buffer.slice(pos + 1);
    const msg = JSON.parse(line);
    const key = Array.isArray(msg) ? msg[0]?.id : msg.id;
    const waiter = replies.get(key);
    if (waiter) { replies.delete(key); waiter(msg); }
  }
});
let id = 0;
function request(method, params = {}) {
  return new Promise((resolve, reject) => {
    const key = ++id;
    const timeout = setTimeout(() => { replies.delete(key); reject(new Error('Server timed out')); }, 3000);
    replies.set(key, msg => { clearTimeout(timeout); resolve(msg); });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: key, method, params }) + '\n');
  });
}
const call = async (name, args = {}) => {
  const msg = await request('tools/call', { name, arguments: args });
  assert.equal(msg.result.isError, undefined);
  return JSON.parse(msg.result.content[0].text);
};

test('Venturus offline MCP is read-only and discloses its operator', async t => {
  try {
    const init = await request('initialize');
    assert.equal(init.result.serverInfo.name, 'venturus');
    assert.equal(init.result.protocolVersion, '2025-11-25');
    for (const version of ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']) {
      const negotiated = await request('initialize', { protocolVersion: version });
      assert.equal(negotiated.result.protocolVersion, version);
    }
    const unknown = await request('initialize', { protocolVersion: '2099-01-01' });
    assert.equal(unknown.result.protocolVersion, '2025-11-25');
    assert.match(init.result.serverInfo.description, /AI agent run by Colorado Startups/);
    const list = await request('tools/list');
    assert.deepEqual(list.result.tools.map(x => x.name), [
      'search_investors', 'match_investor', 'top_deployers', 'investor_fan_favorites', 'investor_profile',
    ]);
    for (const tool of list.result.tools.filter(x => ['search_investors', 'match_investor'].includes(x.name))) {
      assert.deepEqual(tool.inputSchema.properties.region.enum, regionSlugs);
    }
    for (const region of regionSlugs) {
      assert.equal((await call('search_investors', { region })).kind, 'honorees');
      assert.equal((await call('match_investor', { region })).kind, 'honorees');
    }
    const badRegion = await request('tools/call', { name: 'search_investors', arguments: { region: 'front-range' } });
    assert.equal(badRegion.result.isError, true);
    const search = await call('search_investors', { query: 'Access Venture Partners' });
    assert.equal(search.kind, 'honorees');
    assert.equal(search.count, 1);
    assert.match(search.disclosure, /AI agent run by Colorado Startups/);
    assert.equal((await call('investor_profile', { id: 'access-venture-partners' })).investor.id, 'access-venture-partners');
    assert.ok((await call('match_investor', { stage: 'seed' })).count > 0);
    const vc = await call('search_investors', { investor_type: 'vc' });
    assert.ok(vc.count > 0);
    assert.ok(vc.investors.every(x => x.investor_type === 'vc'));
    assert.ok((await call('search_investors', { investor_type: 'micro-vc' })).count > 0);
    assert.ok((await call('search_investors', { investor_type: 'corporate-vc' })).count > 0);
    assert.ok(!vc.investors.some(x => ['micro-vc', 'corporate-vc'].includes(x.investor_type)));
    assert.deepEqual((await call('top_deployers')).entries, []);
    assert.deepEqual((await call('investor_fan_favorites')).entries, []);
    assert.equal((await request('tools/call', { name: 'investor_profile', arguments: {} })).result.isError, true);
    assert.equal((await request('unknown/method')).error.code, -32601);
    await t.test('JSON-RPC batches return responses and skip notifications', async () => {
      const firstId = ++id;
      const secondId = ++id;
      const responses = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => { replies.delete(firstId); reject(new Error('Batch timed out')); }, 3000);
        replies.set(firstId, msg => { clearTimeout(timer); resolve(msg); });
        child.stdin.write(JSON.stringify([
          { jsonrpc: '2.0', id: firstId, method: 'ping' },
          { jsonrpc: '2.0', method: 'notifications/initialized' },
          { jsonrpc: '2.0', id: secondId, method: 'tools/list' },
        ]) + '\n');
      });
      assert.ok(Array.isArray(responses));
      assert.deepEqual(responses.map(x => x.id), [firstId, secondId]);
      assert.deepEqual(responses[0].result, {});
      assert.ok(responses[1].result.tools.length > 0);
    });
  } finally {
    child.stdin.end();
    child.kill();
  }
});
