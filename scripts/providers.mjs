import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

export const DEFAULT_MODELS = {
  openai: 'gpt-6.2-sol',
  claude: 'claude-sonnet-5-6',
  gemini: 'gemini-helium',
};

export const DEFAULT_MAX_TOKENS = 8192;

export const PROVIDER_LABELS = {
  openai: 'ChatGPT (OpenAI)',
  claude: 'Claude (Anthropic)',
  gemini: 'Gemini (Google)',
};

export const PROVIDER_IDS = ['openai', 'claude', 'gemini'];

/**
 * Parse a .env file into key-value pairs without external dependencies.
 * Supports comments (#), optional `export ` prefix, and single/double quotes.
 */
export function parseDotEnv(raw) {
  const result = {};
  if (!raw) return result;
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const cleaned = line.startsWith('export ') ? line.slice(7).trim() : line;
    const eqIdx = cleaned.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = cleaned.slice(0, eqIdx).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let value = cleaned.slice(eqIdx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }
    result[key] = value;
  }
  return result;
}

/**
 * Return candidate .env file paths ordered from highest to lowest priority
 * (after explicit process.env variables).
 */
export function getEnvCandidatePaths(env = process.env) {
  const candidates = [];
  if (env.MULTI_LLM_ENV_FILE) {
    candidates.push(path.resolve(env.MULTI_LLM_ENV_FILE));
  }
  if (env.PLUGIN_DATA) {
    candidates.push(path.join(env.PLUGIN_DATA, '.env'));
  }
  const home = os.homedir();
  if (home) {
    candidates.push(path.join(home, '.config', 'multi-llm-orchestrator', '.env'));
  }
  candidates.push(path.join(REPO_ROOT, '.env'));
  return [...new Set(candidates)];
}

/**
 * Load effective configuration by merging process.env over discovered .env files.
 * Re-reads disk on each call so adding a key takes effect without restarting MCP.
 */
export function loadEffectiveEnv(baseEnv = process.env) {
  const merged = {};
  const loadedFiles = [];
  const candidates = getEnvCandidatePaths(baseEnv);

  // Apply lowest-priority files first so higher-priority files win.
  for (const filePath of [...candidates].reverse()) {
    try {
      if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        const parsed = parseDotEnv(fs.readFileSync(filePath, 'utf8'));
        for (const [k, v] of Object.entries(parsed)) {
          if (v !== '') merged[k] = v;
        }
        loadedFiles.push(filePath);
      }
    } catch {
      // Ignore unreadable candidate paths.
    }
  }

  // Explicit process environment variables always take highest precedence.
  for (const [k, v] of Object.entries(baseEnv)) {
    if (typeof v === 'string' && v.trim() !== '') {
      merged[k] = v.trim();
    }
  }

  return {
    env: merged,
    loadedFiles: loadedFiles.reverse(),
    candidatePaths: candidates,
  };
}

export function getProviderConfigs(baseEnv = process.env) {
  const { env, loadedFiles, candidatePaths } = loadEffectiveEnv(baseEnv);
  const timeoutMs = Number(env.REQUEST_TIMEOUT_MS) > 0 ? Number(env.REQUEST_TIMEOUT_MS) : 120000;
  const defaultMaxTokens =
    Number(env.DEFAULT_MAX_TOKENS) > 0 ? Number(env.DEFAULT_MAX_TOKENS) : DEFAULT_MAX_TOKENS;

  const openaiBaseUrl = (env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const isOfficialOpenAI = /^https:\/\/api\.openai\.com(\/|$)/i.test(openaiBaseUrl);
  const openaiApiMode = (env.OPENAI_API_MODE || (isOfficialOpenAI ? 'responses' : 'chat_completions')).toLowerCase();

  const claudeAuthMode = (env.ANTHROPIC_AUTH_MODE || 'auto').toLowerCase();
  const geminiApiMode = (env.GEMINI_API_MODE || 'auto').toLowerCase();

  const providers = {
    openai: {
      id: 'openai',
      label: PROVIDER_LABELS.openai,
      enabled: Boolean(env.OPENAI_API_KEY),
      apiKey: env.OPENAI_API_KEY || '',
      model: env.OPENAI_MODEL || DEFAULT_MODELS.openai,
      baseUrl: openaiBaseUrl,
      apiMode: openaiApiMode,
      envVar: 'OPENAI_API_KEY',
    },
    claude: {
      id: 'claude',
      label: PROVIDER_LABELS.claude,
      enabled: Boolean(env.ANTHROPIC_API_KEY),
      apiKey: env.ANTHROPIC_API_KEY || '',
      model: env.ANTHROPIC_MODEL || DEFAULT_MODELS.claude,
      baseUrl: (env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com').replace(/\/+$/, ''),
      authMode: claudeAuthMode,
      envVar: 'ANTHROPIC_API_KEY',
    },
    gemini: {
      id: 'gemini',
      label: PROVIDER_LABELS.gemini,
      enabled: Boolean(env.GEMINI_API_KEY || env.GOOGLE_API_KEY),
      apiKey: env.GEMINI_API_KEY || env.GOOGLE_API_KEY || '',
      model: env.GEMINI_MODEL || DEFAULT_MODELS.gemini,
      baseUrl: (env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com').replace(/\/+$/, ''),
      apiMode: geminiApiMode,
      envVar: 'GEMINI_API_KEY',
    },
  };

  return { providers, timeoutMs, defaultMaxTokens, loadedFiles, candidatePaths };
}

function buildUserContent(prompt, context) {
  if (!context || !String(context).trim()) return String(prompt);
  return `${String(prompt).trim()}\n\n--- Context ---\n${String(context).trim()}`;
}

async function fetchJsonWithTimeout(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    const rawText = await res.text();
    let data = null;
    try {
      data = rawText ? JSON.parse(rawText) : {};
    } catch {
      data = { rawText };
    }
    if (!res.ok) {
      const apiMsg =
        data?.error?.message ||
        data?.message ||
        (typeof data?.error === 'string' ? data.error : null) ||
        rawText.slice(0, 400);
      const err = new Error(`HTTP ${res.status}: ${apiMsg}`);
      err.status = res.status;
      throw err;
    }
    return data;
  } catch (err) {
    if (err.name === 'AbortError') {
      throw new Error(`Request timed out after ${Math.round(timeoutMs / 1000)}s`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function extractOpenAIResponsesText(data) {
  if (typeof data?.output_text === 'string' && data.output_text.trim()) {
    return data.output_text.trim();
  }
  const chunks = [];
  if (Array.isArray(data?.output)) {
    for (const item of data.output) {
      if (item?.type === 'message' && Array.isArray(item.content)) {
        for (const part of item.content) {
          if (typeof part?.text === 'string') chunks.push(part.text);
        }
      }
    }
  }
  return chunks.join('\n').trim();
}

async function callOpenAI(cfg, opts, timeoutMs, defaultMaxTokens) {
  const model = opts.model || cfg.model;
  const userText = buildUserContent(opts.prompt, opts.context);
  const maxTokens = opts.maxTokens || defaultMaxTokens;

  if (cfg.apiMode === 'responses') {
    const body = {
      model,
      input: userText,
      max_output_tokens: maxTokens,
    };
    if (opts.system) body.instructions = opts.system;
    if (typeof opts.temperature === 'number') body.temperature = opts.temperature;

    const data = await fetchJsonWithTimeout(
      `${cfg.baseUrl}/responses`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cfg.apiKey}`,
        },
        body: JSON.stringify(body),
      },
      timeoutMs
    );

    const text = extractOpenAIResponsesText(data);
    return {
      provider: 'openai',
      label: cfg.label,
      model: data.model || model,
      text: text || '(empty response)',
      usage: data.usage
        ? {
            inputTokens: data.usage.input_tokens ?? null,
            outputTokens: data.usage.output_tokens ?? null,
          }
        : null,
    };
  }

  // OpenAI-compatible Chat Completions mode (also works with OpenRouter / LiteLLM / Ollama)
  const messages = [];
  if (opts.system) messages.push({ role: 'system', content: opts.system });
  messages.push({ role: 'user', content: userText });

  const body = {
    model,
    messages,
    max_completion_tokens: maxTokens,
  };
  if (typeof opts.temperature === 'number') body.temperature = opts.temperature;

  const data = await fetchJsonWithTimeout(
    `${cfg.baseUrl}/chat/completions`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cfg.apiKey}`,
      },
      body: JSON.stringify(body),
    },
    timeoutMs
  );

  const text = data?.choices?.[0]?.message?.content?.trim?.() || '';
  return {
    provider: 'openai',
    label: cfg.label,
    model: data.model || model,
    text: text || '(empty response)',
    usage: data.usage
      ? {
          inputTokens: data.usage.prompt_tokens ?? null,
          outputTokens: data.usage.completion_tokens ?? null,
        }
      : null,
  };
}

async function callClaude(cfg, opts, timeoutMs, defaultMaxTokens) {
  const model = opts.model || cfg.model;
  const userText = buildUserContent(opts.prompt, opts.context);
  const body = {
    model,
    max_tokens: opts.maxTokens || defaultMaxTokens,
    messages: [{ role: 'user', content: userText }],
  };
  if (opts.system) body.system = opts.system;
  if (typeof opts.temperature === 'number') body.temperature = opts.temperature;

  const serializedBody = JSON.stringify(body);
  const postClaude = (useBearer) => {
    const headers = {
      'Content-Type': 'application/json',
      'anthropic-version': '2023-06-01',
    };
    if (useBearer) {
      headers.Authorization = `Bearer ${cfg.apiKey}`;
    } else {
      headers['x-api-key'] = cfg.apiKey;
    }
    return fetchJsonWithTimeout(
      `${cfg.baseUrl}/v1/messages`,
      {
        method: 'POST',
        headers,
        body: serializedBody,
      },
      timeoutMs
    );
  };

  let data;
  if (cfg.authMode === 'bearer') {
    data = await postClaude(true);
  } else if (cfg.authMode === 'x-api-key') {
    data = await postClaude(false);
  } else {
    try {
      data = await postClaude(false);
    } catch (err) {
      if (err.status === 401) {
        data = await postClaude(true);
      } else {
        throw err;
      }
    }
  }

  const text = Array.isArray(data?.content)
    ? data.content
        .filter((part) => part?.type === 'text' && typeof part.text === 'string')
        .map((part) => part.text)
        .join('\n')
        .trim()
    : '';

  return {
    provider: 'claude',
    label: cfg.label,
    model: data.model || model,
    text: text || '(empty response)',
    usage: data.usage
      ? {
          inputTokens: data.usage.input_tokens ?? null,
          outputTokens: data.usage.output_tokens ?? null,
        }
      : null,
  };
}

async function callGemini(cfg, opts, timeoutMs, defaultMaxTokens) {
  const model = opts.model || cfg.model;
  const userText = buildUserContent(opts.prompt, opts.context);
  const maxTokens = opts.maxTokens || defaultMaxTokens;

  const callNative = async () => {
    const body = {
      contents: [{ role: 'user', parts: [{ text: userText }] }],
      generationConfig: {
        maxOutputTokens: maxTokens,
      },
    };
    if (opts.system) {
      body.systemInstruction = { parts: [{ text: opts.system }] };
    }
    if (typeof opts.temperature === 'number') {
      body.generationConfig.temperature = opts.temperature;
    }

    const encodedModel = encodeURIComponent(model);
    const data = await fetchJsonWithTimeout(
      `${cfg.baseUrl}/v1beta/models/${encodedModel}:generateContent`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': cfg.apiKey,
        },
        body: JSON.stringify(body),
      },
      timeoutMs
    );

    const parts = data?.candidates?.[0]?.content?.parts || [];
    const text = parts
      .filter((part) => typeof part?.text === 'string' && !part.thought)
      .map((part) => part.text)
      .join('\n')
      .trim();

    return {
      provider: 'gemini',
      label: cfg.label,
      model,
      text: text || '(empty response)',
      usage: data.usageMetadata
        ? {
            inputTokens: data.usageMetadata.promptTokenCount ?? null,
            outputTokens: data.usageMetadata.candidatesTokenCount ?? null,
          }
        : null,
    };
  };

  const callOpenAICompat = async () => {
    const messages = [];
    if (opts.system) messages.push({ role: 'system', content: opts.system });
    messages.push({ role: 'user', content: userText });

    const body = {
      model,
      messages,
      max_tokens: maxTokens,
    };
    if (typeof opts.temperature === 'number') body.temperature = opts.temperature;

    const data = await fetchJsonWithTimeout(
      `${cfg.baseUrl}/v1beta/openai/chat/completions`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cfg.apiKey}`,
        },
        body: JSON.stringify(body),
      },
      timeoutMs
    );

    const text = data?.choices?.[0]?.message?.content?.trim?.() || '';
    return {
      provider: 'gemini',
      label: cfg.label,
      model: data.model || model,
      text: text || '(empty response)',
      usage: data.usage
        ? {
            inputTokens: data.usage.prompt_tokens ?? null,
            outputTokens: data.usage.completion_tokens ?? null,
          }
        : null,
    };
  };

  if (cfg.apiMode === 'openai_compat') {
    return callOpenAICompat();
  }
  if (cfg.apiMode === 'native') {
    return callNative();
  }

  try {
    return await callNative();
  } catch (err) {
    const isAuthOrKeyError =
      err.status === 401 ||
      err.status === 403 ||
      (err.status === 400 && /api key/i.test(err.message));
    if (isAuthOrKeyError) {
      return callOpenAICompat();
    }
    throw err;
  }
}

export async function invokeProvider(providerId, opts, baseEnv = process.env) {
  const normalized = String(providerId || '').toLowerCase().trim();
  if (!PROVIDER_IDS.includes(normalized)) {
    throw new Error(`Unknown provider "${providerId}". Use one of: ${PROVIDER_IDS.join(', ')}.`);
  }

  const { providers, timeoutMs, defaultMaxTokens, candidatePaths } = getProviderConfigs(baseEnv);
  const cfg = providers[normalized];
  if (!cfg.enabled) {
    throw new Error(
      `${cfg.label} is not configured (${cfg.envVar} is missing). ` +
        `Set ${cfg.envVar} in your OS environment or save it in ${candidatePaths[0]}.`
    );
  }

  const startedAt = Date.now();
  let result;
  if (normalized === 'openai') {
    result = await callOpenAI(cfg, opts, timeoutMs, defaultMaxTokens);
  } else if (normalized === 'claude') {
    result = await callClaude(cfg, opts, timeoutMs, defaultMaxTokens);
  } else {
    result = await callGemini(cfg, opts, timeoutMs, defaultMaxTokens);
  }

  return {
    ...result,
    latencyMs: Date.now() - startedAt,
  };
}
