import http from 'node:http';
import { createInterface } from 'node:readline';

// AGY's stdio child knows only its local capability, never how to find a Rubato session.
const url = new URL(process.env.RUBATO_SESSION_MCP_URL || '');
const authorization = process.env.RUBATO_SESSION_MCP_BEARER || '';
if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.pathname !== '/mcp' ||
    !authorization.startsWith('Bearer ')) throw new Error('Missing local Rubato MCP capability');

// Use node:http with timeout: 0 instead of fetch (undici's 300s headersTimeout would abort
// long-running tools or open user-input/approval dialogs).
function postJson(body) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, {
      method: 'POST',
      timeout: 0,
      headers: {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(body),
        authorization,
      },
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 500, body: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end(body);
  });
}

const lines = createInterface({ input: process.stdin });
for await (const line of lines) {
  let id;
  try {
    id = JSON.parse(line)?.id;
    const response = await postJson(line);
    if (response.status === 202) continue;
    if (response.status < 200 || response.status >= 300) throw new Error('Rubato session MCP is unavailable');
    process.stdout.write(`${JSON.stringify(JSON.parse(response.body))}\n`);
  } catch {
    if (id !== undefined) process.stdout.write(`${JSON.stringify({
      jsonrpc: '2.0', id, error: { code: -32000, message: 'Rubato session MCP is unavailable' },
    })}\n`);
  }
}
