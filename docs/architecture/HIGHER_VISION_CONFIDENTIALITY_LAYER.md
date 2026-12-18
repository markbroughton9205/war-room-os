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
- Council routing (`lib/council/routing`), Nebula persona prompts (`lib/council/nebula`), and stable-group prompts stay the internal Council record. HVCL does not rewrite them when they are the authorized prompt for a Council member.

`withoutConfidentialDevelopmentTelemetry` is now implemented in `lib/confidentiality/policy.ts` as the shared object scrubber. It is not a second redaction subsystem. Credential patterns still come from `redactSecretsFromOutput`.

## Audiences

| Audience | What leaves the process |
| --- | --- |
| `internal_council` | The original payload. Nothing is prepared for an external provider. |
| `council_member` | The authorized system prompt and user prompt, after credential scrubbing. Structured attachments (vault, telemetry, handshake, founder private fields) are not copied into the prompt. |
| `external_research` | A legitimate research query. Protected JSON fields are removed. A payload that is only protected material is rejected. |
| `external_telemetry` | Operational fields such as route and counts. Development telemetry and credential values are removed. A payload with nothing left is rejected. |

Council member models still receive the existing role and operator-context prompt. That text is the Council conversation, including the committed operator facts in `lib/council/providerIdentity.ts`. HVCL does not strip those authorized lines. It also does not invent a different request than the one War Room decided to send.

Service authorization stays in the provider header built by the existing adapters. HVCL does not read, log, or rewrite those headers. An `authorizationRef` whose value is an environment-variable name is preserved. A credential value is not.

## Founder record

Every disclosure decision is appended to the runtime audit. The Commander reads it at `GET /api/council/confidentiality` after the existing Commander session gate. The view includes the decision, the reasons, the classes touched, fingerprints, and founder-readable copies of withheld non-credential text. Credential values are fingerprinted and are not stored.

The audit file is `data/confidentiality/hvcl-audit.jsonl` unless `HVCL_AUDIT_PATH` is set. It is gitignored. Policy lives in the committed file `data/confidentiality/hvcl-config.json` unless `HVCL_CONFIG_PATH` is set. A process reads that file when the runtime is created. A running process keeps the config it loaded until restart.

`enabled: false` stops class withholding for research JSON and telemetry objects. Credential scrubbing and credential-only rejection still run. Council prompts still do not gain attachment bodies.

## Wiring

- `streamCouncilFamily` in `lib/council/live-orchestration/streamProvider.ts` discloses before any provider fetch.
- `invokeDirectCouncilProvider` in `lib/council/providerDirectCall.ts` discloses before any provider fetch.
- `POST /api/research/search` discloses the query before `executeResearch`. A rejection returns HTTP 422 and does not call providers. The research audit records `confidentiality_rejected` and does not record the raw query.

A rejection uses the fixed message `Confidentiality boundary rejected the outbound disclosure.` The provider call is not retried (`REQUEST`, HTTP 400) on the stream path.

## Limits

- Free-text founder details inside an authorized Council prompt are not inferred and removed. Only credential-shaped text and structured protected fields are.
- Older local scrubbers remain at their existing call sites.
- On a read-only serverless disk the audit stays in memory for that process. The committed config still loads.
- This layer does not add an MCP relay, a Supabase table, or a new Council routing path.
