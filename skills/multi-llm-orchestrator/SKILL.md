---
name: multi-llm-orchestrator
description: >-
  Orchestrate ChatGPT (OpenAI), Claude (Anthropic), and Gemini together using
  the bundled MCP server (`ask_model`, `ask_all`, `cross_review`, `council`).
  Use when the user asks for multi-model orchestration, a second opinion from
  ChatGPT/Claude/Gemini, cross-model code review, or a multi-AI debate/council.
---

# Multi-LLM Orchestrator Workflow

Use the MCP tools exposed by this plugin's `orchestrator` server (`multi-llm-orchestrator_orchestrator` when installed as a plugin, or `orchestrator` / `multi-llm` when registered manually).

## 1. Check Active Providers First
If you have not checked yet in this conversation, call `provider_status` to see which of `openai`, `claude`, and `gemini` currently have API keys configured on this machine.
- Any provider without a key is skipped gracefully.
- Never ask the user to paste secret API keys into chat; direct them to `~/.config/multi-llm-orchestrator/.env` (or `node scripts/setup-keys.mjs`).

## 2. Choose the Right Orchestration Pattern

| User Goal | Recommended Tool | Pattern |
| :--- | :--- | :--- |
| Get ChatGPT's opinion while working in Antigravity (Gemini/Claude) | `ask_model` (`provider: "openai"`) | Fast targeted second opinion |
| Compare how ChatGPT, Claude, and Gemini solve the same prompt | `ask_all` | Parallel fan-out across all active providers |
| Review code, git diff, PR, or architecture plan for bugs & edge cases | `cross_review` | Parallel specialized peer reviewers (edge cases / architecture / scalability) |
| Resolve a hard architecture trade-off or ambiguous design decision | `council` (`rounds: 1` or `2`, `chair: "host"`) | Structured proposals -> optional cross-critique -> Antigravity synthesizes with full workspace context |

## 3. Keep Context Tight and Grounded
- Before calling `cross_review` or `council`, gather only the relevant files, diffs, or constraints from the workspace so external models have accurate facts without wasting tokens.
- Keep `chair: "host"` (the default) on `council` so you synthesize all external responses directly against the user's real codebase and present:
  1. **Consensus** (what all models agree on)
  2. **Key Disagreements & Trade-offs** (where models diverge and why)
  3. **Recommended Action** (concrete next step tailored to this repository)
