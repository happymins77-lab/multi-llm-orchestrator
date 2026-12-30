# Multi-LLM Orchestrator (Antigravity Plugin & Local MCP Server)

**ChatGPT (OpenAI)**, **Claude (Anthropic)**, **Gemini (Google)** 3사 모델을 Google Antigravity에서 함께 오케스트레이션할 수 있는 **무의존성(Zero-dependency) Node.js 로컬 MCP 서버 + Antigravity 플러그인**입니다.

- **외부 npm 패키지 설치 불필요**: Node.js 18+ 내장 `fetch`만으로 동작 (`npm install` 없이 바로 실행)
- **키가 있는 모델만 자동 활성화**: 예를 들어 `OPENAI_API_KEY`만 넣으면 Antigravity 기본 모델(Gemini/Claude) + ChatGPT 조합으로 바로 동작하며, 3사 키를 모두 넣으면 3자 병렬 질의·교차 리뷰·토론(`council`)까지 가능합니다.
- **회사 PC / 집 PC 동기화**: Antigravity 플러그인 설치 명령 1줄로 양쪽 PC에 동일하게 설치하고, 각 PC의 로컬 `.env` 파일(Git 외부)에만 API 키를 1회 저장합니다.

---

## 제공되는 MCP 툴

| 툴 이름 | 설명 |
| :--- | :--- |
| `provider_status` | 현재 PC에서 활성화된 모델(`openai`, `claude`, `gemini`), 기본 모델 ID, 로드된 `.env` 경로 확인 (키는 절대 출력하지 않음) |
| `ask_model` | 특정 모델 1개(`openai` / `claude` / `gemini`)에 질문·검토 요청 |
| `ask_all` | 활성화된 모든 모델(또는 지정한 모델들)에 **병렬**로 같은 프롬프트를 보내고 결과 비교 |
| `cross_review` | 코드·git diff·설계 문서를 각 모델에게 역할별(엣지케이스·보안 / 아키텍처 / 성능·확장성)로 **병렬 교차 리뷰** 요청 |
| `council` | **1라운드(독립 제안) → 선택적 2라운드(상호 반론·보완) → 최종 종합** 멀티 모델 협의체 실행 (`chair: "host"` 기본값으로 Antigravity가 현재 워크스페이스 맥락에 맞춰 최종 정리) |

---

## 회사 PC · 집 PC 설치 방법

### 방법 1: Antigravity 플러그인으로 설치 (추천 — 모든 프로젝트 공통 적용)

회사 PC와 집 PC 터미널에서 각각 아래 **2단계**만 실행하면 끝납니다.

#### 1) 플러그인 설치 (Antigravity App · CLI · IDE 자동 연동)
```bash
agy plugin install https://github.com/happymins77-lab/multi-llm-orchestrator
```
> CLI(`agy`)가 없는 환경이라면 GitHub 레포를 아래 경로에 직접 clone 해도 동일하게 동작합니다.
> - macOS / Linux: `git clone https://github.com/happymins77-lab/multi-llm-orchestrator.git ~/.gemini/config/plugins/multi-llm-orchestrator`
> - Windows (PowerShell): `git clone https://github.com/happymins77-lab/multi-llm-orchestrator.git "$HOME\.gemini\config\plugins\multi-llm-orchestrator"`

#### 2) 각 PC에 로컬 API 키 저장 (Git에 올라가지 않음)
원하는 모델의 키만 입력하면 됩니다 (빈칸이면 자동 비활성화).

**대화형 스크립트로 저장 (추천):**
- macOS / Linux:
  ```bash
  node ~/.gemini/config/plugins/multi-llm-orchestrator/scripts/setup-keys.mjs
  ```
- Windows (PowerShell):
  ```powershell
  node "$HOME\.gemini\config\plugins\multi-llm-orchestrator\scripts\setup-keys.mjs"
  ```

또는 직접 `~/.config/multi-llm-orchestrator/.env` 파일을 만들어 아래처럼 작성해도 됩니다.
```env
OPENAI_API_KEY=sk-...
# 필요 시 추가 (비워두면 자동 생략)
# ANTHROPIC_API_KEY=sk-ant-...
# GEMINI_API_KEY=AIza...
```

> **업데이트 방법**: 나중에 레포가 업데이트되면 `agy plugin install https://github.com/happymins77-lab/multi-llm-orchestrator` (또는 플러그인 폴더에서 `git pull`)만 하면 되며, 키 파일(`~/.config/multi-llm-orchestrator/.env`)은 그대로 유지됩니다.

---

### 방법 2: 단독 MCP 서버로 등록 (`agy mcp add` 또는 `mcp_config.json`)

플러그인 대신 MCP 서버만 직접 등록하고 싶다면 레포를 원하는 경로에 clone 한 뒤 등록하세요.

```bash
git clone https://github.com/happymins77-lab/multi-llm-orchestrator.git ~/tools/multi-llm-orchestrator
agy mcp add multi-llm -- node ~/tools/multi-llm-orchestrator/scripts/mcp-server.mjs
```

또는 `~/.gemini/config/mcp_config.json`에 추가:
```json
{
  "mcpServers": {
    "multi-llm": {
      "command": "node",
      "args": ["/절대경로/multi-llm-orchestrator/scripts/mcp-server.mjs"],
      "timeoutSeconds": 300
    }
  }
}
```

---

## 기본 모델 및 커스터마이징

`~/.config/multi-llm-orchestrator/.env` (또는 OS 환경변수)에서 언제든 모델과 엔드포인트를 바꿀 수 있습니다. (MCP 서버 재시작 없이 다음 호출부터 즉시 반영)

| 환경변수 | 기본값 | 설명 |
| :--- | :--- | :--- |
| `OPENAI_API_KEY` | (없음) | OpenAI API 키 |
| `OPENAI_MODEL` | `gpt-6.2-sol` | 기본 OpenAI 모델 (예: `gpt-6.3-astra`, `gpt-6.1-terra`, `gpt-6-luna`) |
| `OPENAI_BASE_URL` | `https://api.openai.com/v1` | OpenRouter, LiteLLM, 로컬 Ollama 등 OpenAI 호환 서버 주소로 변경 가능 |
| `OPENAI_API_MODE` | 자동 (`responses` / `chat_completions`) | 공식 OpenAI는 `responses`, 커스텀 Base URL은 `chat_completions` 자동 선택 |
| `ANTHROPIC_API_KEY` | (없음) | Anthropic Claude API 키 |
| `ANTHROPIC_MODEL` | `claude-sonnet-5-6` | 기본 Claude 모델 (예: `claude-opus-5-6`, `claude-haiku-5-5`) |
| `ANTHROPIC_AUTH_MODE` | `auto` | 인증 헤더 모드 (`auto`: `x-api-key` 실패 시 `Authorization: Bearer` 자동 폴백 / `x-api-key` / `bearer`) |
| `GEMINI_API_KEY` | (없음) | Google AI Studio Gemini API 키 (`GOOGLE_API_KEY`도 인식) |
| `GEMINI_MODEL` | `gemini-helium` | 기본 Gemini 모델 (예: `gemini-4-carbon`, `gemini-3.8-flash`) |
| `GEMINI_API_MODE` | `auto` | API 호출 모드 (`auto`: 네이티브 `x-goog-api-key` 실패 시 OpenAI 호환 `Bearer` 자동 폴백 / `native` / `openai_compat`) |
| `DEFAULT_MAX_TOKENS` | `8192` | 기본 최대 출력 토큰 (추론/Thinking 모델 출력 잘림 방지) |
| `REQUEST_TIMEOUT_MS` | `120000` | 개별 모델 요청 타임아웃 (밀리초) |

---

## Antigravity에서 활용 예시

설치 후 채팅창에 자연어로 말하거나 `/multi-llm-orchestrator`를 호출하세요.

- `"활성화된 AI 모델 상태 확인해줘"` → `provider_status` 실행
- `"이 API 설계안 ChatGPT한테 엣지케이스랑 보안 관점으로 리뷰 받아줘"` → `ask_model(provider="openai")`
- `"방금 수정한 git diff를 ChatGPT, Claude, Gemini에게 교차 리뷰 받고 핵심만 정리해줘"` → `cross_review`
- `"상태 관리 라이브러리 선택에 대해 3사 모델 2라운드 토론(council) 돌리고 최종 결론 내줘"` → `council(rounds=2)`

---

## 로컬 테스트

```bash
npm test
```
실제 외부 API 키 없이 로컬 mock HTTP 서버로 MCP 프로토콜(`initialize`, `tools/list`, `tools/call`)과 3사 어댑터·오케스트레이션(`ask_model`, `ask_all`, `cross_review`, `council`) 전체를 검증합니다.
