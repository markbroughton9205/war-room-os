# Higher Vision Confidentiality Layer

The Higher Vision Confidentiality Layer (HVCL) is the disclosure decision point for War Room. It protects proprietary material at external boundaries and leaves authorized Council participation in place.

## What this repository already had

Inspection of this repository found no module named Founder-Controlled Redaction Layer, no `withoutConfidentialDevelopmentTelemetry`, no Higher Vision MCP server, and no Nebula-Genesis or SuperNova transport. Confidentiality behavior was already split across local scrubbers:

- `lib/native-builder/outputRedaction.ts` scrubs credential-shaped text in command and diff output. HVCL calls this scrubber for outbound text.
- `lib/research-engine/security/redact.ts` scrubs provider URLs and error text. It stays on the research error path. It is `server-only` and also removes stack frames, so HVCL does not replace it.
- `lib/council/runtimeTrace.ts` sanitizes Commander runtime traces. That diagnostic stays observational and unchanged.
- `lib/providers/publicError.ts` and `lib/providers/secretPresence.ts` keep provider failures and key-presence checks from echoing credentials.
- `lib/security/sensitiveEnv.ts`, `lib/security/debugRouteGuard.ts`, and `lib/security/commanderSession.ts` keep server secrets and Commander-only routes on their existing gates.
- `lib/internet/redact.ts`, `lib/recursive-learning/ingestion/redact.ts`, and `lib/agents/ops/engineering/redact.ts` still scrub their own stores.
- Council routing (`lib/council/routing`), Nebula persona prompts (`lib/council/nebula`), and stable-group prompts stay the internal Council record. HVCL does not rewrite those in-process records.

`withoutConfidentialDevelopmentTelemetry` is implemented in `lib/confidentiality/policy.ts` as the shared object scrubber. It is not a second redaction subsystem. Credential patterns still come from `redactSecretsFromOutput`.

## This repository and the running installation

This git repository (`markbroughton9205/war-room-os`) is the War Room source tree. Its application title is "War Room — Higher Vision Inc". The package homepage is `https://war-room-os.vercel.app`.

Checked on 2026-12-18:

- `https://war-room-os.vercel.app/` returned HTTP 200 and a sign-in page titled "Sign in | DynamicOS". The string DynamicOS does not appear in this repository. `GET /api/deploy/status` and `GET /api/runtime/canonical-status` on that host returned 404 HTML for that same app.
- GitHub's last recorded Production deployment for this repository is commit `fbccd3438b3e27c4c6670ac62dd9d6cfc32c7132` (2026-08-25). That commit is an ancestor of current `main` and is 70 commits behind it. Its layout title is still "War Room — Higher Vision Inc".
- `https://warroomos.com` and `https://www.warroomos.com` returned Cloudflare tunnel error 530. `lib/sovereign-runtime/constants.ts` names `warroomos.com` as the public domain and forbids the desktop app from navigating there. The local sovereign runtime is `127.0.0.1:3847` (core) and `:3848` (UI), plus an NSSM-managed `next start` that reads `.next/build-meta.json`. That machine is not reachable from this cloud workspace.

The previously reported Founder-Controlled Redaction Layer, a Higher Vision MCP server, and a second copy of this confidentiality module are not in this tree. MCP mentions here are notes about third-party research sources.

The desktop runtime this repository builds is loopback `127.0.0.1:3847` (core) and `:3848` (UI), identified by the install stamp and `.next/build-meta.json`. The Founder operates two physical workstations, SuperNova and Nebula-Genesis. Neither name is a host, process, or install id in this repository. A cloud workspace cannot inspect those machines unless a self-hosted worker is connected. The public website is not either workstation.

Production promotion is a merge and a host deploy. This candidate does not change the installation that is running now.

## Audiences

| Audience | What leaves the process |
| --- | --- |
| `internal_council` | The original payload, including founder personal context. Nothing is prepared for an external provider. |
| `external_frontier` | OpenAI, Anthropic, xAI, Gemini, and Moonshot calls. Role, mission, and the legitimate user request remain. The standing founder personal lines (operator name, base area, business) are removed. Structured attachments are not copied into the prompt. |
| `external_research` | A legitimate research query, with those same personal lines removed. Protected JSON fields are removed. A payload that is only protected material is rejected. |
| `external_telemetry` | Operational fields such as route and counts. Development telemetry, founder personal lines inside remaining strings, and credential values are removed. A payload with nothing left is rejected. |

Internal Council exchange uses `retainInternal` and audience `internal_council`. Frontier transmission uses `protectExternalFrontier` and audience `external_frontier`. Those are different decisions. A frontier call is not recorded as an internal council exchange.

Service authorization stays in the provider header built by the existing adapters. HVCL does not read, log, or rewrite those headers. An `authorizationRef` whose value is an environment-variable name is preserved. A credential value is not.

Role instructions that address the operator by call sign stay in the frontier system prompt. They are council behavior rules. The standing personal facts in `OPERATOR_CONTEXT_FACTS` that name the person, the home area, and the business do not.

## Founder record

Every disclosure decision is appended to the runtime audit. The Commander reads the in-process view at `GET /api/council/confidentiality` after `requireCommanderSession`. An anonymous caller does not receive the view. The live process view includes the decision, the reasons, the classes touched, fingerprints, and founder-readable copies of withheld non-credential text. Credential values are fingerprinted and are not stored.

The audit file is `data/confidentiality/hvcl-audit.jsonl` unless `HVCL_AUDIT_PATH` is set. It is gitignored. Writes use mode `0600` and the directory uses mode `0700`. The file stores decisions and fingerprints. `founderCopies` are cleared before the write, and the standing personal lines are replaced if they appear in the serialized row. On load, any leftover copies are dropped and the file is rewritten. Rows older than `auditRetentionDays` (default 14) are dropped. The in-memory cap remains `auditMaxRecords` (500).

Policy lives in the committed file `data/confidentiality/hvcl-config.json` (version 2) unless `HVCL_CONFIG_PATH` is set. A process reads that file when the runtime is created. A running process keeps the config it loaded until restart. A new process rereads the file. After restart, the Commander still sees event ids, decisions, classes, and reasons. The withheld private text from the previous process is not reloaded.

`enabled: false` stops class withholding, including founder personal lines, for frontier text, research JSON, and telemetry objects. Credential scrubbing and credential-only rejection still run. Attachments are still not copied into prompts.

## Wiring

- `streamCouncilFamily` in `lib/council/live-orchestration/streamProvider.ts` calls `protectExternalFrontier` before any provider fetch. Boundary: `external.frontier.streamProvider`.
- `invokeDirectCouncilProvider` in `lib/council/providerDirectCall.ts` calls `protectExternalFrontier` before any provider fetch. Boundary: `external.frontier.providerDirectCall`.
- `POST /api/research/search` discloses the query before `executeResearch`. A rejection returns HTTP 422 and does not call providers. The research audit records `confidentiality_rejected` and does not record the raw query.

A rejection uses the fixed message `Confidentiality boundary rejected the outbound disclosure.` The provider call is not retried (`REQUEST`, HTTP 400) on the stream path.

## Limits

- Standing personal facts are matched as the exact sentences in `OPERATOR_CONTEXT_FACTS` that start with `Operator:`, `Base:`, or `Business:`. A question that itself mentions a place or a business is not rewritten.
- Role prompts that address the operator by call sign still go to frontier providers. They are behavior rules, not the standing personal-fact block.
- Ordinary prose is not inferred. A private detail written as a normal sentence stays in the outbound prompt. An exact standing fact sentence is removed even when it sits inside a longer prompt.
- When research JSON contains a protected key, only the legitimate query is sent. When it does not, the whole text is sent, including unclassified fields.
- `protectExternalTelemetry` has no production caller. Live Council traces stay on their existing local paths. External telemetry protection runs only when a caller uses it.
- This repository has no Knowledge Vault store, no Research Command module, and no Higher Vision MCP server. Research protection is on `POST /api/research/search`. Vault, handshake, and telemetry values are protected when they arrive as known keys or attachments.
- Older local scrubbers remain at their existing call sites.
- On a read-only serverless disk the audit stays in memory for that process. The committed config still loads. File modes `0600` and `0700` apply only where the filesystem accepts them.
- The in-process founder copies exist until that process exits. They are not written to the audit file.
- `@playwright/test` is a devDependency because existing browser-broker and foundry modules import its types. Browser binaries are not required for `pnpm run build`. Install with `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1`.
- This layer does not add an MCP relay, a Supabase table, or a new Council routing path.
