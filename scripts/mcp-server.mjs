#!/usr/bin/env node
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  handleAskAll,
  handleAskModel,
  handleCouncil,
  handleCrossReview,
  handleProviderStatus,
} from './orchestrator.mjs';

const SERVER_INFO = {
  name: 'multi-llm-orchestrator',
  version: '1.0.0',
};

const SUPPORTED_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

const SERVER_INSTRUCTIONS = [
  'This MCP server connects external AI providers (ChatGPT/OpenAI, Claude/Anthropic, and Gemini/Google) for multi-model orchestration.',
  'Call `provider_status` first if you are unsure which API keys are configured.',
  'Use `ask_model` for a targeted second opinion (for example, consulting ChatGPT from an Antigravity Gemini/Claude session).',
  'Use `ask_all`, `cross_review`, or `council` to fan out in parallel across all active providers and compare or debate solutions.',
].join(' ');

export const TOOLS = [
  {
    name: 'provider_status',
    description:
      'Inspect which AI providers (openai, claude, gemini) have API keys configured, their default model IDs, and which .env file is active. Never reveals secret key values.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'ask_model',
    description:
      'Send a prompt to a single configured provider ("openai" for ChatGPT, "claude" for Anthropic, or "gemini" for Google) and return its response.',
    inputSchema: {
      type: 'object',
      required: ['provider', 'prompt'],
      properties: {
        provider: {
          type: 'string',
          enum: ['openai', 'claude', 'gemini'],
          description: 'Target AI provider to query.',
        },
        prompt: {
          type: 'string',
          description: 'Main instruction or question to send to the model.',
        },
        system: {
          type: 'string',
          description: 'Optional system prompt or role instruction.',
        },
        context: {
          type: 'string',
          description: 'Optional supporting context (code snippet, diff, logs, or spec).',
        },
        model: {
          type: 'string',
          description: 'Optional model ID override (for example, gpt-6.3-astra, claude-opus-5-6, gemini-4-carbon).',
        },
        max_tokens: {
          type: 'integer',
          minimum: 1,
          maximum: 65536,
          description: 'Optional maximum output tokens (default: 4096).',
        },
        temperature: {
          type: 'number',
          minimum: 0,
          maximum: 2,
          description: 'Optional sampling temperature. Omit for reasoning/thinking models that disallow custom temperature.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'ask_all',
    description:
      'Send the same prompt in parallel to all configured providers (or a specified subset) and return their responses side-by-side.',
    inputSchema: {
      type: 'object',
      required: ['prompt'],
      properties: {
        prompt: {
          type: 'string',
          description: 'Main instruction or question to send to every target model.',
        },
        system: {
          type: 'string',
          description: 'Optional shared system prompt.',
        },
        context: {
          type: 'string',
          description: 'Optional shared context (code, diff, architecture doc, etc.).',
        },
        providers: {
          type: 'array',
          items: { type: 'string', enum: ['openai', 'claude', 'gemini'] },
          description: 'Optional subset of providers to query. Defaults to all currently configured providers.',
        },
        models: {
          type: 'object',
          description: 'Optional per-provider model ID overrides, e.g. {"openai": "gpt-6.3-astra"}.',
          properties: {
            openai: { type: 'string' },
            claude: { type: 'string' },
            gemini: { type: 'string' },
          },
          additionalProperties: false,
        },
        max_tokens: {
          type: 'integer',
          minimum: 1,
          maximum: 65536,
        },
        temperature: {
          type: 'number',
          minimum: 0,
          maximum: 2,
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'cross_review',
    description:
      'Have configured AI models independently review a code snippet, git diff, implementation plan, or design doc with distinct reviewer perspectives.',
    inputSchema: {
      type: 'object',
      required: ['draft'],
      properties: {
        draft: {
          type: 'string',
          description: 'The code, git diff, plan, or architecture document to review.',
        },
        goal: {
          type: 'string',
          description: 'Optional description of what the draft is supposed to accomplish.',
        },
        criteria: {
          type: 'string',
          description: 'Optional custom review checklist or focus areas.',
        },
        providers: {
          type: 'array',
          items: { type: 'string', enum: ['openai', 'claude', 'gemini'] },
          description: 'Optional subset of reviewer providers. Defaults to all configured providers.',
        },
        roles: {
          type: 'object',
          description: 'Optional custom reviewer focus per provider.',
          properties: {
            openai: { type: 'string' },
            claude: { type: 'string' },
            gemini: { type: 'string' },
          },
          additionalProperties: false,
        },
        models: {
          type: 'object',
          properties: {
            openai: { type: 'string' },
            claude: { type: 'string' },
            gemini: { type: 'string' },
          },
          additionalProperties: false,
        },
        max_tokens: {
          type: 'integer',
          minimum: 1,
          maximum: 65536,
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'council',
    description:
      'Run a structured multi-model council: Round 1 independent proposals in parallel, optional Round 2 cross-critique, and optional Chair synthesis (defaults to "host" so the calling Antigravity agent synthesizes with full workspace context).',
    inputSchema: {
      type: 'object',
      required: ['question'],
      properties: {
        question: {
          type: 'string',
          description: 'Decision, architecture trade-off, or hard debugging question for the council.',
        },
        context: {
          type: 'string',
          description: 'Optional background context, constraints, or relevant code.',
        },
        system: {
          type: 'string',
          description: 'Optional extra framing instructions for council members.',
        },
        providers: {
          type: 'array',
          items: { type: 'string', enum: ['openai', 'claude', 'gemini'] },
          description: 'Optional subset of council members. Defaults to all configured providers.',
        },
        rounds: {
          type: 'integer',
          enum: [1, 2],
          description: 'Number of debate rounds: 1 (independent proposals) or 2 (proposals + cross-critique). Default: 1.',
        },
        chair: {
          type: 'string',
          enum: ['host', 'openai', 'claude', 'gemini'],
          description: 'Who synthesizes the final decision. "host" (default) returns all positions for Antigravity to synthesize.',
        },
        models: {
          type: 'object',
          properties: {
            openai: { type: 'string' },
            claude: { type: 'string' },
            gemini: { type: 'string' },
          },
          additionalProperties: false,
        },
        max_tokens: {
          type: 'integer',
          minimum: 1,
          maximum: 65536,
        },
      },
      additionalProperties: false,
    },
  },
];

async function executeTool(name, args) {
  switch (name) {
    case 'provider_status':
      return handleProviderStatus();
    case 'ask_model':
      return handleAskModel(args);
    case 'ask_all':
      return handleAskAll(args);
    case 'cross_review':
      return handleCrossReview(args);
    case 'council':
      return handleCouncil(args);
    default:
      throw Object.assign(new Error(`Unknown tool: ${name}`), { code: -32602 });
  }
}

export async function handleJsonRpcMessage(message) {
  if (!message || typeof message !== 'object' || message.jsonrpc !== '2.0') {
    return {
      jsonrpc: '2.0',
      id: message?.id ?? null,
      error: { code: -32600, message: 'Invalid Request' },
    };
  }

  const { id, method, params } = message;
  const isNotification = id === undefined;

  if (method === 'notifications/initialized' || method?.startsWith('notifications/')) {
    return null;
  }

  try {
    if (method === 'initialize') {
      const requestedVersion = params?.protocolVersion;
      const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requestedVersion)
        ? requestedVersion
        : SUPPORTED_PROTOCOL_VERSIONS[0];
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion,
          capabilities: {
            tools: { listChanged: false },
          },
          serverInfo: SERVER_INFO,
          instructions: SERVER_INSTRUCTIONS,
        },
      };
    }

    if (method === 'ping') {
      return { jsonrpc: '2.0', id, result: {} };
    }

    if (method === 'tools/list') {
      return { jsonrpc: '2.0', id, result: { tools: TOOLS } };
    }

    if (method === 'tools/call') {
      const toolName = params?.name;
      const toolArgs = params?.arguments ?? {};
      try {
        const outcome = await executeTool(toolName, toolArgs);
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: outcome.text }],
            ...(outcome.isError ? { isError: true } : {}),
          },
        };
      } catch (toolErr) {
        if (toolErr.code === -32602) {
          return {
            jsonrpc: '2.0',
            id,
            error: { code: -32602, message: toolErr.message },
          };
        }
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: `Error: ${toolErr.message || String(toolErr)}` }],
            isError: true,
          },
        };
      }
    }

    if (isNotification) return null;
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    };
  } catch (err) {
    if (isNotification) return null;
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32603, message: err.message || 'Internal error' },
    };
  }
}

function startStdioServer() {
  let buffer = Buffer.alloc(0);
  let framingMode = 'ndjson'; // Automatically switches to 'lsp' if Content-Length header is seen.

  function sendResponse(payload) {
    const json = JSON.stringify(payload);
    if (framingMode === 'lsp') {
      const byteLength = Buffer.byteLength(json, 'utf8');
      process.stdout.write(`Content-Length: ${byteLength}\r\n\r\n${json}`);
    } else {
      process.stdout.write(`${json}\n`);
    }
  }

  function dispatchRawJson(rawJson) {
    let parsed;
    try {
      parsed = JSON.parse(rawJson);
    } catch {
      sendResponse({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error' },
      });
      return;
    }

    Promise.resolve(handleJsonRpcMessage(parsed))
      .then((response) => {
        if (response !== null && response !== undefined) {
          sendResponse(response);
        }
      })
      .catch((err) => {
        process.stderr.write(`[multi-llm-orchestrator] Unhandled error: ${err?.stack || err}\n`);
      });
  }

  function drainBuffer() {
    while (buffer.length > 0) {
      // Skip leading CR/LF whitespace between messages.
      let trimStart = 0;
      while (trimStart < buffer.length && (buffer[trimStart] === 0x0d || buffer[trimStart] === 0x0a)) {
        trimStart += 1;
      }
      if (trimStart > 0) {
        buffer = buffer.subarray(trimStart);
        if (buffer.length === 0) break;
      }

      // Detect optional Content-Length framed input.
      const prefix = buffer.subarray(0, Math.min(buffer.length, 32)).toString('ascii');
      if (/^content-length:/i.test(prefix)) {
        framingMode = 'lsp';
        const headerEnd = buffer.indexOf('\r\n\r\n');
        const altHeaderEnd = headerEnd === -1 ? buffer.indexOf('\n\n') : headerEnd;
        const sepLen = headerEnd !== -1 ? 4 : 2;
        if (altHeaderEnd === -1) break;

        const headerText = buffer.subarray(0, altHeaderEnd).toString('ascii');
        const match = headerText.match(/content-length:\s*(\d+)/i);
        if (!match) {
          buffer = buffer.subarray(altHeaderEnd + sepLen);
          continue;
        }
        const contentLength = Number(match[1]);
        const bodyStart = altHeaderEnd + sepLen;
        if (buffer.length < bodyStart + contentLength) break;

        const body = buffer.subarray(bodyStart, bodyStart + contentLength).toString('utf8');
        buffer = buffer.subarray(bodyStart + contentLength);
        dispatchRawJson(body);
        continue;
      }

      // Standard MCP stdio newline-delimited JSON.
      const newlineIdx = buffer.indexOf(0x0a);
      if (newlineIdx === -1) break;
      const line = buffer.subarray(0, newlineIdx).toString('utf8').trim();
      buffer = buffer.subarray(newlineIdx + 1);
      if (line) dispatchRawJson(line);
    }
  }

  process.stdin.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    drainBuffer();
  });

  process.stdin.on('end', () => {
    const trailing = buffer.toString('utf8').trim();
    if (trailing && !/^content-length:/i.test(trailing)) {
      dispatchRawJson(trailing);
    }
  });
}

// Only start stdio transport when invoked directly as a CLI script.
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  startStdioServer();
}
