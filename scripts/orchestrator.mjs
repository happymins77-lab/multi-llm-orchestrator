import {
  PROVIDER_IDS,
  PROVIDER_LABELS,
  getProviderConfigs,
  invokeProvider,
} from './providers.mjs';

const DEFAULT_REVIEW_ROLES = {
  openai: 'Focus on edge cases, security/reliability risks, subtle logic bugs, and alternative approaches.',
  claude: 'Focus on architecture, maintainability, clarity, interface design, and hidden assumptions.',
  gemini: 'Focus on scalability, performance, cross-file/system impact, and missing test coverage.',
};

function formatUsage(usage, latencyMs) {
  const parts = [];
  if (typeof latencyMs === 'number') parts.push(`${(latencyMs / 1000).toFixed(2)}s`);
  if (usage?.inputTokens != null || usage?.outputTokens != null) {
    parts.push(`tokens: in=${usage.inputTokens ?? '?'} / out=${usage.outputTokens ?? '?'}`);
  }
  return parts.length ? ` (${parts.join(', ')})` : '';
}

function resolveTargetProviders(requestedProviders, baseEnv = process.env) {
  const { providers, candidatePaths } = getProviderConfigs(baseEnv);
  const activeIds = PROVIDER_IDS.filter((id) => providers[id].enabled);

  if (Array.isArray(requestedProviders) && requestedProviders.length > 0) {
    const normalized = [
      ...new Set(requestedProviders.map((p) => String(p).toLowerCase().trim())),
    ];
    const invalid = normalized.filter((id) => !PROVIDER_IDS.includes(id));
    if (invalid.length > 0) {
      throw new Error(`Unknown provider(s): ${invalid.join(', ')}. Valid values: ${PROVIDER_IDS.join(', ')}.`);
    }
    const disabled = normalized.filter((id) => !providers[id].enabled);
    if (disabled.length > 0) {
      const missingVars = disabled.map((id) => providers[id].envVar).join(', ');
      throw new Error(
        `Requested provider(s) not configured: ${disabled.join(', ')} (missing ${missingVars}). ` +
          `Save keys in ${candidatePaths[0]} or set OS environment variables.`
      );
    }
    return normalized;
  }

  if (activeIds.length === 0) {
    throw new Error(
      `No AI providers are configured yet. Set at least one of OPENAI_API_KEY, ANTHROPIC_API_KEY, ` +
        `or GEMINI_API_KEY in your OS environment or in ${candidatePaths[0]}.`
    );
  }
  return activeIds;
}

export function handleProviderStatus(baseEnv = process.env) {
  const { providers, loadedFiles, candidatePaths, timeoutMs } = getProviderConfigs(baseEnv);
  const lines = ['# Multi-LLM Orchestrator Status', ''];

  for (const id of PROVIDER_IDS) {
    const p = providers[id];
    const status = p.enabled ? 'ACTIVE' : 'NOT CONFIGURED';
    const modeInfo = id === 'openai' ? `, mode: ${p.apiMode}` : '';
    lines.push(`- **${p.label}** (\`${id}\`): **${status}** — default model: \`${p.model}\`${modeInfo}`);
    if (!p.enabled) {
      lines.push(`  - To enable: set \`${p.envVar}\``);
    }
  }

  lines.push('');
  lines.push(`- Request timeout: ${Math.round(timeoutMs / 1000)}s`);
  lines.push(
    `- Loaded .env file(s): ${loadedFiles.length ? loadedFiles.map((f) => `\`${f}\``).join(', ') : '(none — using OS env only)'}`
  );
  lines.push(`- Recommended local key file: \`${candidatePaths[0]}\``);

  return { text: lines.join('\n'), isError: false };
}

export async function handleAskModel(args, baseEnv = process.env) {
  const provider = String(args?.provider || '').toLowerCase().trim();
  const prompt = String(args?.prompt || '').trim();
  if (!provider) throw new Error('`provider` is required ("openai", "claude", or "gemini").');
  if (!prompt) throw new Error('`prompt` is required.');

  const res = await invokeProvider(
    provider,
    {
      prompt,
      system: args.system,
      context: args.context,
      model: args.model,
      maxTokens: args.max_tokens,
      temperature: args.temperature,
    },
    baseEnv
  );

  const header = `## ${res.label} — \`${res.model}\`${formatUsage(res.usage, res.latencyMs)}`;
  return { text: `${header}\n\n${res.text}`, isError: false };
}

async function runParallelQueries(targets, buildOpts, baseEnv) {
  return Promise.all(
    targets.map(async (providerId) => {
      try {
        const opts = buildOpts(providerId);
        const result = await invokeProvider(providerId, opts, baseEnv);
        return { ok: true, provider: providerId, result };
      } catch (err) {
        return {
          ok: false,
          provider: providerId,
          label: PROVIDER_LABELS[providerId] || providerId,
          error: err.message || String(err),
        };
      }
    })
  );
}

export async function handleAskAll(args, baseEnv = process.env) {
  const prompt = String(args?.prompt || '').trim();
  if (!prompt) throw new Error('`prompt` is required.');

  const targets = resolveTargetProviders(args.providers, baseEnv);
  const modelOverrides = args.models && typeof args.models === 'object' ? args.models : {};

  const outcomes = await runParallelQueries(
    targets,
    (id) => ({
      prompt,
      system: args.system,
      context: args.context,
      model: modelOverrides[id],
      maxTokens: args.max_tokens,
      temperature: args.temperature,
    }),
    baseEnv
  );

  const sections = [`# Multi-Model Responses (${targets.join(', ')})`, ''];
  let successCount = 0;

  for (const item of outcomes) {
    if (item.ok) {
      successCount += 1;
      const r = item.result;
      sections.push(`## ${r.label} — \`${r.model}\`${formatUsage(r.usage, r.latencyMs)}`);
      sections.push('');
      sections.push(r.text);
      sections.push('');
    } else {
      sections.push(`## ${item.label} — ERROR`);
      sections.push('');
      sections.push(`> Failed: ${item.error}`);
      sections.push('');
    }
  }

  return {
    text: sections.join('\n').trim(),
    isError: successCount === 0,
  };
}

export async function handleCrossReview(args, baseEnv = process.env) {
  const draft = String(args?.draft || '').trim();
  if (!draft) throw new Error('`draft` is required (code, diff, architecture doc, or plan to review).');

  const targets = resolveTargetProviders(args.providers, baseEnv);
  const customRoles = args.roles && typeof args.roles === 'object' ? args.roles : {};
  const modelOverrides = args.models && typeof args.models === 'object' ? args.models : {};
  const goal = args.goal ? String(args.goal).trim() : '';
  const criteria = args.criteria ? String(args.criteria).trim() : '';

  const outcomes = await runParallelQueries(
    targets,
    (id) => {
      const roleFocus = customRoles[id] || DEFAULT_REVIEW_ROLES[id] || 'Provide a thorough technical review.';
      const system = [
        'You are an independent senior engineer performing a critical peer review.',
        roleFocus,
        'Be concrete, concise, and prioritize actionable issues by severity (Critical / Major / Minor).',
        'Avoid generic praise; point out real bugs, edge cases, risks, or simpler alternatives.',
      ].join(' ');

      const promptParts = ['Please review the following draft.'];
      if (goal) promptParts.push(`Goal / Context:\n${goal}`);
      if (criteria) promptParts.push(`Specific Review Criteria:\n${criteria}`);
      promptParts.push(
        'Output structure:\n1. Top Findings (by severity)\n2. Missed Edge Cases / Risks\n3. Concrete Suggested Changes'
      );

      return {
        system,
        prompt: promptParts.join('\n\n'),
        context: draft,
        model: modelOverrides[id],
        maxTokens: args.max_tokens || 4096,
      };
    },
    baseEnv
  );

  const sections = [`# Multi-Model Cross Review (${targets.join(', ')})`, ''];
  let successCount = 0;

  for (const item of outcomes) {
    if (item.ok) {
      successCount += 1;
      const r = item.result;
      sections.push(`## Reviewer: ${r.label} — \`${r.model}\`${formatUsage(r.usage, r.latencyMs)}`);
      sections.push('');
      sections.push(r.text);
      sections.push('');
    } else {
      sections.push(`## Reviewer: ${item.label} — ERROR`);
      sections.push('');
      sections.push(`> Failed: ${item.error}`);
      sections.push('');
    }
  }

  return {
    text: sections.join('\n').trim(),
    isError: successCount === 0,
  };
}

export async function handleCouncil(args, baseEnv = process.env) {
  const question = String(args?.question || '').trim();
  if (!question) throw new Error('`question` is required.');

  const targets = resolveTargetProviders(args.providers, baseEnv);
  const rounds = Math.min(Math.max(Number(args.rounds) || 1, 1), 2);
  const chair = String(args.chair || 'host').toLowerCase().trim();
  const modelOverrides = args.models && typeof args.models === 'object' ? args.models : {};

  if (chair !== 'host' && !PROVIDER_IDS.includes(chair)) {
    throw new Error(`Invalid \`chair\` value "${chair}". Use "host", "openai", "claude", or "gemini".`);
  }

  const round1System = [
    args.system ? String(args.system).trim() : '',
    'You are participating in a multi-model engineering council.',
    'Give your clearest recommendation, key trade-offs, and assumptions concisely.',
  ]
    .filter(Boolean)
    .join(' ');

  const round1 = await runParallelQueries(
    targets,
    (id) => ({
      system: round1System,
      prompt: question,
      context: args.context,
      model: modelOverrides[id],
      maxTokens: args.max_tokens || 3072,
    }),
    baseEnv
  );

  const succeededR1 = round1.filter((o) => o.ok);
  if (succeededR1.length === 0) {
    const errors = round1.map((o) => `- ${o.label}: ${o.error}`).join('\n');
    return { text: `# Council Failed\n\nAll providers failed in Round 1:\n${errors}`, isError: true };
  }

  const sections = [`# Multi-LLM Council (${targets.join(', ')})`, ''];
  sections.push('## Round 1 — Independent Proposals', '');
  for (const item of round1) {
    if (item.ok) {
      const r = item.result;
      sections.push(`### ${r.label} — \`${r.model}\`${formatUsage(r.usage, r.latencyMs)}`, '', r.text, '');
    } else {
      sections.push(`### ${item.label} — ERROR`, '', `> Failed: ${item.error}`, '');
    }
  }

  let latestResults = succeededR1;

  if (rounds >= 2 && succeededR1.length >= 2) {
    const peerDigest = succeededR1
      .map((o) => `[${o.result.label} (${o.result.model})]\n${o.result.text}`)
      .join('\n\n====================\n\n');

    const round2Targets = succeededR1.map((o) => o.provider);
    const round2 = await runParallelQueries(
      round2Targets,
      (id) => ({
        system:
          'You are in Round 2 of a multi-model engineering council. Critique the other models honestly, call out blind spots or disagreements, adopt better ideas where warranted, and state your refined final recommendation.',
        prompt: `Original question:\n${question}\n\nBelow are all Round 1 proposals (including yours). Review them and give your refined final position.`,
        context: peerDigest,
        model: modelOverrides[id],
        maxTokens: args.max_tokens || 3072,
      }),
      baseEnv
    );

    sections.push('## Round 2 — Cross-Critique & Refinement', '');
    for (const item of round2) {
      if (item.ok) {
        const r = item.result;
        sections.push(`### ${r.label} — \`${r.model}\`${formatUsage(r.usage, r.latencyMs)}`, '', r.text, '');
      } else {
        sections.push(`### ${item.label} — ERROR`, '', `> Failed: ${item.error}`, '');
      }
    }

    const succeededR2 = round2.filter((o) => o.ok);
    if (succeededR2.length > 0) latestResults = succeededR2;
  }

  if (chair === 'host') {
    sections.push(
      '## Synthesis Guidance (Host Agent as Chair)',
      '',
      'All council positions are returned above. Synthesize consensus points, highlight unresolved trade-offs, and present a single actionable recommendation grounded in the current workspace.'
    );
    return { text: sections.join('\n').trim(), isError: false };
  }

  const finalDigest = latestResults
    .map((o) => `[${o.result.label} (${o.result.model})]\n${o.result.text}`)
    .join('\n\n====================\n\n');

  try {
    const synthesis = await invokeProvider(
      chair,
      {
        system:
          'You are the Chair of a multi-model engineering council. Synthesize the proposals into: (1) Consensus, (2) Key Disagreements & Trade-offs, (3) Recommended Decision & Next Steps.',
        prompt: `Original question:\n${question}\n\nSynthesize the council responses below into one decisive recommendation.`,
        context: finalDigest,
        model: modelOverrides[chair],
        maxTokens: args.max_tokens || 3072,
      },
      baseEnv
    );
    sections.push(
      `## Chair Synthesis (${synthesis.label} — \`${synthesis.model}\`)${formatUsage(synthesis.usage, synthesis.latencyMs)}`,
      '',
      synthesis.text
    );
  } catch (err) {
    sections.push(`## Chair Synthesis (${chair}) — ERROR`, '', `> Failed: ${err.message || String(err)}`);
  }

  return { text: sections.join('\n').trim(), isError: false };
}
