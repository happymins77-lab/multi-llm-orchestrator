import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SERVER_PATH = path.resolve(__dirname, '..', 'scripts', 'mcp-server.mjs');

function startMockApiServer({ bearerOnly = false } = {}) {
  const requests = [];
  let failProvider = null;

  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const rawBody = Buffer.concat(chunks).toString('utf8');
    const body = rawBody ? JSON.parse(rawBody) : {};

    requests.push({
      method: req.method,
      url: req.url,
      headers: req.headers,
      body,
    });

    res.setHeader('Content-Type', 'application/json');

    if (req.url === '/v1/responses') {
      if (failProvider === 'openai') {
        res.statusCode = 500;
        res.end(JSON.stringify({ error: { message: 'Simulated OpenAI outage' } }));
        return;
      }
      assert.equal(req.headers.authorization, 'Bearer test-openai-key');
      res.end(
        JSON.stringify({
          model: body.model,
          output_text: `OpenAI responses reply for: ${String(body.input).slice(0, 60)}`,
          usage: { input_tokens: 12, output_tokens: 24 },
        })
      );
      return;
    }

    if (req.url === '/v1/chat/completions') {
      assert.equal(req.headers.authorization, 'Bearer test-openai-key');
      const lastMsg = body.messages?.[body.messages.length - 1]?.content || '';
      res.end(
        JSON.stringify({
          model: body.model,
          choices: [{ message: { content: `OpenAI chat reply for: ${lastMsg.slice(0, 60)}` } }],
          usage: { prompt_tokens: 10, completion_tokens: 15 },
        })
      );
      return;
    }

    if (req.url === '/v1/messages') {
      if (failProvider === 'claude') {
        res.statusCode = 503;
        res.end(JSON.stringify({ error: { message: 'Simulated Claude overload' } }));
        return;
      }
      assert.equal(req.headers['anthropic-version'], '2023-06-01');
      if (bearerOnly) {
        if (req.headers.authorization !== 'Bearer test-claude-key') {
          res.statusCode = 401;
          res.end(JSON.stringify({ error: { message: 'invalid x-api-key' } }));
          return;
        }
      } else {
        assert.equal(req.headers['x-api-key'], 'test-claude-key');
      }
      const userText = body.messages?.[0]?.content || '';
      res.end(
        JSON.stringify({
          model: body.model,
          content: [{ type: 'text', text: `Claude reply for: ${userText.slice(0, 60)}` }],
          usage: { input_tokens: 14, output_tokens: 28 },
        })
      );
      return;
    }

    if (req.url?.startsWith('/v1beta/models/') && req.url.endsWith(':generateContent')) {
      if (failProvider === 'gemini') {
        res.statusCode = 500;
        res.end(JSON.stringify({ error: { message: 'Simulated Gemini error' } }));
        return;
      }
      if (bearerOnly) {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: { message: 'API key not valid. Please pass a valid API key.' } }));
        return;
      }
      assert.equal(req.headers['x-goog-api-key'], 'test-gemini-key');
      const userText = body.contents?.[0]?.parts?.[0]?.text || '';
      res.end(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  { text: 'internal reasoning', thought: true },
                  { text: `Gemini reply for: ${userText.slice(0, 60)}` },
                ],
              },
            },
          ],
          usageMetadata: { promptTokenCount: 16, candidatesTokenCount: 32 },
        })
      );
      return;
    }

    if (req.url === '/v1beta/openai/chat/completions') {
      assert.equal(req.headers.authorization, 'Bearer test-gemini-key');
      const lastMsg = body.messages?.[body.messages.length - 1]?.content || '';
      res.end(
        JSON.stringify({
          model: body.model,
          choices: [{ message: { content: `Gemini bearer reply for: ${lastMsg.slice(0, 60)}` } }],
          usage: { prompt_tokens: 18, completion_tokens: 36 },
        })
      );
      return;
    }

    res.statusCode = 404;
    res.end(JSON.stringify({ error: `Unexpected path: ${req.url}` }));
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        requests,
        setFailProvider(p) {
          failProvider = p;
        },
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

function createMcpClient(env, framing = 'ndjson') {
  const child = spawn(process.execPath, [SERVER_PATH], {
    env: { ...process.env, ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let stdoutBuf = Buffer.alloc(0);
  let stderrText = '';
  const pending = new Map();
  let nextId = 1;

  child.stderr.on('data', (chunk) => {
    stderrText += chunk.toString('utf8');
  });

  function resolveMessage(rawJson) {
    const msg = JSON.parse(rawJson);
    const handler = pending.get(msg.id);
    if (handler) {
      pending.delete(msg.id);
      handler.resolve(msg);
    }
  }

  child.stdout.on('data', (chunk) => {
    stdoutBuf = Buffer.concat([stdoutBuf, chunk]);
    while (stdoutBuf.length > 0) {
      if (framing === 'lsp') {
        const sep = stdoutBuf.indexOf('\r\n\r\n');
        if (sep === -1) break;
        const header = stdoutBuf.subarray(0, sep).toString('ascii');
        const m = header.match(/Content-Length:\s*(\d+)/i);
        assert.ok(m, `Missing Content-Length header: ${header}`);
        const len = Number(m[1]);
        if (stdoutBuf.length < sep + 4 + len) break;
        const body = stdoutBuf.subarray(sep + 4, sep + 4 + len).toString('utf8');
        stdoutBuf = stdoutBuf.subarray(sep + 4 + len);
        resolveMessage(body);
      } else {
        const nl = stdoutBuf.indexOf(0x0a);
        if (nl === -1) break;
        const line = stdoutBuf.subarray(0, nl).toString('utf8').trim();
        stdoutBuf = stdoutBuf.subarray(nl + 1);
        if (line) resolveMessage(line);
      }
    }
  });

  function writeRaw(obj) {
    const json = JSON.stringify(obj);
    if (framing === 'lsp') {
      child.stdin.write(`Content-Length: ${Buffer.byteLength(json, 'utf8')}\r\n\r\n${json}`);
    } else {
      child.stdin.write(`${json}\n`);
    }
  }

  function request(method, params) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Timed out waiting for ${method} (stderr: ${stderrText})`));
      }, 5000);
      pending.set(id, {
        resolve: (msg) => {
          clearTimeout(timer);
          resolve(msg);
        },
      });
      writeRaw({ jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) });
    });
  }

  function notify(method, params) {
    writeRaw({ jsonrpc: '2.0', method, ...(params !== undefined ? { params } : {}) });
  }

  async function close() {
    child.stdin.end();
    await new Promise((resolve) => child.once('exit', resolve));
    return stderrText;
  }

  return { request, notify, close };
}

test('MCP stdio protocol, all 3 providers, cross_review, council, partial failures, and .env hot-reload', async () => {
  const mock = await startMockApiServer();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'multi-llm-test-'));
  const envFile = path.join(tmpDir, '.env');

  // Initially only OpenAI is configured via .env file.
  fs.writeFileSync(
    envFile,
    [
      'OPENAI_API_KEY=test-openai-key',
      `OPENAI_BASE_URL=${mock.baseUrl}/v1`,
      'OPENAI_API_MODE=responses',
      `ANTHROPIC_BASE_URL=${mock.baseUrl}`,
      `GEMINI_BASE_URL=${mock.baseUrl}`,
    ].join('\n'),
    'utf8'
  );

  const cleanBaseEnv = {
    OPENAI_API_KEY: '',
    ANTHROPIC_API_KEY: '',
    GEMINI_API_KEY: '',
    GOOGLE_API_KEY: '',
    MULTI_LLM_ENV_FILE: envFile,
  };

  const client = createMcpClient(cleanBaseEnv, 'ndjson');
  try {
    // 1. Handshake & tool discovery
    const init = await client.request('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'test-client', version: '0.1.0' },
    });
    assert.equal(init.result.protocolVersion, '2025-03-26');
    assert.equal(init.result.serverInfo.name, 'multi-llm-orchestrator');
    client.notify('notifications/initialized');

    const pingRes = await client.request('ping');
    assert.deepEqual(pingRes.result, {});

    const listRes = await client.request('tools/list');
    const toolNames = listRes.result.tools.map((t) => t.name);
    assert.deepEqual(toolNames, ['provider_status', 'ask_model', 'ask_all', 'cross_review', 'council']);

    // 2. Status check: only OpenAI active, never leaks secret
    const status1 = await client.request('tools/call', { name: 'provider_status', arguments: {} });
    const status1Text = status1.result.content[0].text;
    assert.match(status1Text, /ChatGPT \(OpenAI\).*ACTIVE/);
    assert.match(status1Text, /Claude \(Anthropic\).*NOT CONFIGURED/);
    assert.match(status1Text, /Gemini \(Google\).*NOT CONFIGURED/);
    assert.ok(!status1Text.includes('test-openai-key'), 'Must never leak secret keys');

    // 3. Hot-reload: add Claude + Gemini keys to .env without restarting MCP server
    fs.appendFileSync(
      envFile,
      '\nANTHROPIC_API_KEY=test-claude-key\nGEMINI_API_KEY=test-gemini-key\n',
      'utf8'
    );
    const status2 = await client.request('tools/call', { name: 'provider_status', arguments: {} });
    const status2Text = status2.result.content[0].text;
    assert.match(status2Text, /Claude \(Anthropic\).*ACTIVE/);
    assert.match(status2Text, /Gemini \(Google\).*ACTIVE/);

    // 4. ask_model on OpenAI (responses mode) & verify temperature is omitted by default
    const askOpenAI = await client.request('tools/call', {
      name: 'ask_model',
      arguments: { provider: 'openai', prompt: 'Explain event loops' },
    });
    assert.equal(askOpenAI.result.isError, undefined);
    assert.match(askOpenAI.result.content[0].text, /OpenAI responses reply for: Explain event loops/);
    const lastOpenAIReq = mock.requests[mock.requests.length - 1];
    assert.equal(lastOpenAIReq.body.temperature, undefined);

    // 5. ask_all across all 3 providers (including Gemini thought filtering)
    const askAll = await client.request('tools/call', {
      name: 'ask_all',
      arguments: { prompt: 'Compare Redis vs Memcached' },
    });
    const askAllText = askAll.result.content[0].text;
    assert.match(askAllText, /OpenAI responses reply/);
    assert.match(askAllText, /Claude reply/);
    assert.match(askAllText, /Gemini reply/);
    assert.ok(!askAllText.includes('internal reasoning'), 'Thought parts from Gemini must be filtered out');

    // 6. Partial failure resilience: Claude 503 should not block OpenAI & Gemini
    mock.setFailProvider('claude');
    const review = await client.request('tools/call', {
      name: 'cross_review',
      arguments: { draft: 'function add(a, b) { return a + b; }', goal: 'Safe addition' },
    });
    assert.equal(review.result.isError, undefined);
    const reviewText = review.result.content[0].text;
    assert.match(reviewText, /Reviewer: ChatGPT \(OpenAI\)/);
    assert.match(reviewText, /Reviewer: Gemini \(Google\)/);
    assert.match(reviewText, /Reviewer: Claude \(Anthropic\) — ERROR/);
    mock.setFailProvider(null);

    // 7. 2-round council with Claude as Chair
    const council = await client.request('tools/call', {
      name: 'council',
      arguments: {
        question: 'Monorepo vs polyrepo?',
        rounds: 2,
        chair: 'claude',
      },
    });
    const councilText = council.result.content[0].text;
    assert.match(councilText, /Round 1 — Independent Proposals/);
    assert.match(councilText, /Round 2 — Cross-Critique & Refinement/);
    assert.match(councilText, /Chair Synthesis \(Claude \(Anthropic\)/);
  } finally {
    const stderr = await client.close();
    assert.equal(stderr, '', `Unexpected stderr output: ${stderr}`);
    await mock.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Supports Content-Length LSP framing and OpenAI chat_completions mode', async () => {
  const mock = await startMockApiServer();
  const client = createMcpClient(
    {
      OPENAI_API_KEY: 'test-openai-key',
      OPENAI_BASE_URL: `${mock.baseUrl}/v1`,
      OPENAI_API_MODE: 'chat_completions',
      ANTHROPIC_API_KEY: '',
      GEMINI_API_KEY: '',
      GOOGLE_API_KEY: '',
      MULTI_LLM_ENV_FILE: path.join(os.tmpdir(), 'non-existent-multi-llm-file.env'),
    },
    'lsp'
  );

  try {
    const init = await client.request('initialize', { protocolVersion: '2024-11-05' });
    assert.equal(init.result.protocolVersion, '2024-11-05');

    const res = await client.request('tools/call', {
      name: 'ask_model',
      arguments: { provider: 'openai', prompt: 'Hello chat completions' },
    });
    assert.match(res.result.content[0].text, /OpenAI chat reply for: Hello chat completions/);
  } finally {
    await client.close();
    await mock.close();
  }
});

test('Auto-falls back to Bearer auth for Claude and Gemini and defaults max_tokens to 8192', async () => {
  const mock = await startMockApiServer({ bearerOnly: true });
  const client = createMcpClient(
    {
      OPENAI_API_KEY: '',
      ANTHROPIC_API_KEY: 'test-claude-key',
      ANTHROPIC_BASE_URL: mock.baseUrl,
      GEMINI_API_KEY: 'test-gemini-key',
      GEMINI_BASE_URL: mock.baseUrl,
      GOOGLE_API_KEY: '',
      MULTI_LLM_ENV_FILE: path.join(os.tmpdir(), 'non-existent-multi-llm-file.env'),
    },
    'ndjson'
  );

  try {
    await client.request('initialize', { protocolVersion: '2025-03-26' });
    client.notify('notifications/initialized');

    const res = await client.request('tools/call', {
      name: 'ask_all',
      arguments: { prompt: 'Test proxy bearer fallback' },
    });
    assert.equal(res.result.isError, undefined);
    const text = res.result.content[0].text;
    assert.match(text, /Claude reply for: Test proxy bearer fallback/);
    assert.match(text, /Gemini bearer reply for: Test proxy bearer fallback/);

    const claudeBearerReq = mock.requests.find(
      (r) => r.url === '/v1/messages' && r.headers.authorization === 'Bearer test-claude-key'
    );
    const geminiBearerReq = mock.requests.find((r) => r.url === '/v1beta/openai/chat/completions');
    assert.ok(claudeBearerReq, 'Expected Claude to retry with Authorization: Bearer');
    assert.ok(geminiBearerReq, 'Expected Gemini to fall back to OpenAI-compatible Bearer endpoint');
    assert.equal(claudeBearerReq.body.max_tokens, 8192);
    assert.equal(geminiBearerReq.body.max_tokens, 8192);
  } finally {
    await client.close();
    await mock.close();
  }
});
