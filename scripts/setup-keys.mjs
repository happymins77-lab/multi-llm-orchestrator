#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { DEFAULT_MODELS, parseDotEnv } from './providers.mjs';

const targetPath = process.env.MULTI_LLM_ENV_FILE
  ? path.resolve(process.env.MULTI_LLM_ENV_FILE)
  : path.join(os.homedir(), '.config', 'multi-llm-orchestrator', '.env');

function mask(val) {
  if (!val) return '(unset)';
  if (val.length <= 8) return '****';
  return `${val.slice(0, 4)}...${val.slice(-4)}`;
}

async function main() {
  const existing = fs.existsSync(targetPath)
    ? parseDotEnv(fs.readFileSync(targetPath, 'utf8'))
    : {};

  console.log('\n=== Multi-LLM Orchestrator Local Key Setup ===');
  console.log(`Target file: ${targetPath}`);
  console.log('Press Enter to keep the current value. Type "-" to clear a key.\n');

  const rl = readline.createInterface({ input, output });
  try {
    const fields = [
      { key: 'OPENAI_API_KEY', label: 'OpenAI (ChatGPT) API Key', secret: true },
      { key: 'OPENAI_MODEL', label: `OpenAI Model [default: ${DEFAULT_MODELS.openai}]`, secret: false },
      { key: 'ANTHROPIC_API_KEY', label: 'Anthropic (Claude) API Key', secret: true },
      { key: 'ANTHROPIC_MODEL', label: `Claude Model [default: ${DEFAULT_MODELS.claude}]`, secret: false },
      { key: 'GEMINI_API_KEY', label: 'Google (Gemini) API Key', secret: true },
      { key: 'GEMINI_MODEL', label: `Gemini Model [default: ${DEFAULT_MODELS.gemini}]`, secret: false },
    ];

    const updated = { ...existing };

    for (const field of fields) {
      const currentDisplay = field.secret ? mask(existing[field.key]) : existing[field.key] || '(default)';
      const answer = (await rl.question(`${field.label} [current: ${currentDisplay}]: `)).trim();
      if (answer === '-') {
        delete updated[field.key];
      } else if (answer !== '') {
        updated[field.key] = answer;
      }
    }

    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    const lines = [
      '# Local credentials for multi-llm-orchestrator (never commit this file)',
      ...Object.entries(updated).map(([k, v]) => `${k}=${v}`),
      '',
    ];
    fs.writeFileSync(targetPath, lines.join('\n'), { encoding: 'utf8', mode: 0o600 });
    try {
      fs.chmodSync(targetPath, 0o600);
    } catch {
      // chmod may be a no-op on Windows.
    }

    console.log(`\nSaved to ${targetPath}`);
    console.log('No MCP server restart is needed — the server reloads keys automatically on the next tool call.\n');
  } finally {
    rl.close();
  }
}

main().catch((err) => {
  console.error('Setup failed:', err.message || err);
  process.exit(1);
});
