// A stand-in for the Messages API, so nothing in the tests costs money.
import http from 'node:http';

/** reply(body, n) returns {text} or {tool: {name, input}} or {status, error}. */
export async function startFakeApi(reply) {
  const requests = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      if (!req.url.startsWith('/v1/messages') || req.url.includes('count_tokens')) {
        res.writeHead(req.url.includes('count_tokens') ? 200 : 404, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ input_tokens: 10 }));
      }
      const body = JSON.parse(raw || '{}');
      const main = Array.isArray(body.tools) && body.tools.length > 0;
      requests.push({ key: req.headers['x-api-key'], auth: req.headers.authorization, body, main });
      const r = main ? reply(body, requests.filter((x) => x.main).length) : { text: 'ok' };
      if (r.status) {
        res.writeHead(r.status, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ type: 'error', error: r.error }));
      }
      const usage = { input_tokens: main ? 100000 : 0, output_tokens: main ? 1 : 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
      const block = r.tool
        ? { type: 'tool_use', id: `toolu_${requests.length}`, name: r.tool.name, input: {} }
        : { type: 'text', text: '' };
      const delta = r.tool
        ? { type: 'input_json_delta', partial_json: JSON.stringify(r.tool.input) }
        : { type: 'text_delta', text: r.text };
      const stop = r.tool ? 'tool_use' : 'end_turn';
      const message = { id: `msg_${requests.length}`, type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage };
      if (!body.stream) {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ ...message, content: [r.tool ? { ...block, input: r.tool.input } : { type: 'text', text: r.text }], stop_reason: stop }));
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      send('message_start', { message });
      send('content_block_start', { index: 0, content_block: block });
      send('content_block_delta', { index: 0, delta });
      send('content_block_stop', { index: 0 });
      send('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: main ? 1000 : 0 } });
      send('message_stop', {});
      res.end();
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, requests, close: () => { server.closeAllConnections(); server.close(); } };
}
