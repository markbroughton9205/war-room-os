import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { buildNebulaInteractionRuleForSeat } from '@/lib/council/nebula/persona'
import { invokeDirectCouncilProvider } from '@/lib/council/providerDirectCall'
import { buildProviderIdentityPromptLayer } from '@/lib/council/providerIdentity'
import { streamCouncilFamily } from '@/lib/council/live-orchestration/streamProvider'
import { readHvclConfig } from './config'
import { HVCL_LAYER_ID, HVCL_REJECT_MESSAGE } from './types'
import { withoutConfidentialDevelopmentTelemetry } from './policy'
import { createConfidentialityRuntime, reloadConfidentialityRuntime } from './runtime'

type CaseResult = { name: string; pass: boolean; detail: string }

const PROMPT_SECRET = 'sk-promptsecretpromptsecret'
const HEADER_KEY = 'sk-headerkeyheaderkeyhead'
const PEM = '-----BEGIN PRIVATE KEY-----\nabcdefghijklmnopqrstuvwxyz0123456789\n-----END PRIVATE KEY-----'
const VAULT = 'unpublished alloy formula HV-77'
const QUESTION = 'What is the boiling point of water at sea level?'

function check(name: string, pass: boolean, detail: string): CaseResult {
  return { name, pass, detail }
}

function containsSecret(value: string): boolean {
  return value.includes(PROMPT_SECRET) || value.includes(PEM) || value.includes('abcdefghijklmnopqrstuvwxyz0123456789')
}

function tempRuntime(enabled = true, version = 1) {
  const dir = mkdtempSync(path.join(tmpdir(), 'hvcl-'))
  const configPath = path.join(dir, 'hvcl-config.json')
  const auditPath = path.join(dir, 'hvcl-audit.jsonl')
  writeFileSync(configPath, JSON.stringify({
    layerId: HVCL_LAYER_ID,
    version,
    enabled,
    auditMaxRecords: 20,
  }))
  return { dir, configPath, auditPath, runtime: createConfidentialityRuntime({ configPath, auditPath }) }
}

function testCommittedConfig(): CaseResult[] {
  const config = readHvclConfig(path.join(process.cwd(), 'data/confidentiality/hvcl-config.json'))
  return [
    check('committed_config_enables_layer', config.enabled && config.version === 1 && config.layerId === HVCL_LAYER_ID, `enabled=${config.enabled} version=${config.version}`),
    check('committed_config_lists_protected_classes', config.protectedClasses.includes('knowledge_vault') && config.protectedClasses.includes('credential'), `classes=${config.protectedClasses.length}`),
  ]
}

function testCouncilPromptPreserved(): CaseResult[] {
  const { runtime } = tempRuntime()
  const identity = buildProviderIdentityPromptLayer('claude')
  const nebula = buildNebulaInteractionRuleForSeat('claude', 'fallback role')
  const system = `${identity} ${nebula}`
  const prompt = 'Commander message: continue the harbor capacity discussion.'
  const result = runtime.protectCouncilMember({
    boundary: 'fixture.council',
    family: 'claude',
    system,
    prompt,
  })
  return [
    check('council_member_prompt_allowed_unchanged', result.decision === 'allow' && result.system === system && result.prompt === prompt, `decision=${result.decision}`),
    check('council_identity_and_founder_context_remain', result.system.includes('ORION') && result.system.includes("Ra'el (Mark)") && result.system.includes('Akron'), 'identity block checked'),
    check('nebula_role_text_remains', result.system.includes(nebula), `nebulaLength=${nebula.length}`),
  ]
}

function testInternalExchangeRetained(): CaseResult[] {
  const { runtime, auditPath } = tempRuntime()
  const payload = {
    privateAgentId: 'seat-orion-internal',
    handshake: 'nebula-genesis:ready',
    commanderMessage: 'Continue the council discussion on harbor capacity.',
    apiKey: PROMPT_SECRET,
  }
  const retained = runtime.retainInternal({ boundary: 'council.routing.internal', payload })
  const view = runtime.readFounderView()
  const serialized = JSON.stringify(view)
  const audit = readFileSync(auditPath, 'utf8')
  return [
    check('internal_payload_reference_kept', retained.decision === 'retain_internal' && retained.payload === payload, retained.decision),
    check('internal_agent_identity_and_handshake_still_present', payload.privateAgentId === 'seat-orion-internal' && payload.handshake === 'nebula-genesis:ready', 'fields checked'),
    check('founder_can_read_internal_handshake', serialized.includes('seat-orion-internal') && serialized.includes('nebula-genesis:ready'), 'founder copy checked'),
    check('internal_audit_does_not_store_credential', !containsSecret(serialized) && !containsSecret(audit), `viewLeaks=${containsSecret(serialized)} fileLeaks=${containsSecret(audit)}`),
  ]
}

function testResearchAllowAndReject(): CaseResult[] {
  const enabled = tempRuntime(true)
  const allowed = enabled.runtime.protectExternalResearch({ boundary: 'fixture.research', text: QUESTION })
  const mixed = enabled.runtime.protectExternalResearch({
    boundary: 'fixture.research',
    text: JSON.stringify({ query: `${QUESTION} ${PROMPT_SECRET}`, knowledgeVault: VAULT, authorizationRef: 'OPENAI_API_KEY' }),
  })
  const vaultOnly = enabled.runtime.protectExternalResearch({
    boundary: 'fixture.research',
    text: JSON.stringify({ knowledgeVault: VAULT, founderPrivate: 'private founder note' }),
  })
  const credentialOnly = enabled.runtime.protectExternalResearch({ boundary: 'fixture.research', text: PROMPT_SECRET })
  const view = enabled.runtime.readFounderView()
  const serialized = JSON.stringify(view)
  const disabled = tempRuntime(false)
  const released = disabled.runtime.protectExternalResearch({
    boundary: 'fixture.research',
    text: JSON.stringify({ knowledgeVault: VAULT }),
  })
  const stillRejected = disabled.runtime.protectExternalResearch({ boundary: 'fixture.research', text: PEM })
  return [
    check('legitimate_research_query_allowed', allowed.decision === 'allow' && allowed.text === QUESTION, allowed.decision),
    check('research_redacts_vault_and_credential_keeps_query', mixed.decision === 'redact' && mixed.text.includes('boiling point') && !mixed.text.includes(VAULT) && !containsSecret(mixed.text), `decision=${mixed.decision}`),
    check('vault_only_research_rejected', vaultOnly.decision === 'reject' && vaultOnly.text === '' && vaultOnly.publicError === HVCL_REJECT_MESSAGE, vaultOnly.decision),
    check('credential_only_research_rejected', credentialOnly.decision === 'reject' && !containsSecret(credentialOnly.text), credentialOnly.decision),
    check('founder_sees_withheld_vault_not_credential', serialized.includes(VAULT) && serialized.includes('private founder note') && !containsSecret(serialized), `leaks=${containsSecret(serialized)}`),
    check('disabled_config_releases_vault_text', released.decision !== 'reject' && released.text.includes(VAULT), released.decision),
    check('disabled_config_still_rejects_credential_only', stillRejected.decision === 'reject' && !containsSecret(stillRejected.text) && !containsSecret(stillRejected.publicError), stillRejected.decision),
  ]
}

function testTelemetryAndNamedHelper(): CaseResult[] {
  const cleaned = withoutConfidentialDevelopmentTelemetry({
    route: '/api/chat',
    promptCharCount: 12,
    developmentTelemetry: { internalTrace: 'stack at lib/council/foo.ts' },
    orchestrationMetadata: { routePlan: 'internal-only' },
    apiKey: PROMPT_SECRET,
    query: `harbor capacity ${PROMPT_SECRET}`,
    authorizationRef: 'OPENAI_API_KEY',
  })
  const { runtime, auditPath } = tempRuntime()
  const disclosed = runtime.protectExternalTelemetry({
    boundary: 'fixture.telemetry',
    value: {
      route: '/api/chat',
      promptCharCount: 12,
      developmentTelemetry: { internalTrace: 'stack at lib/council/foo.ts' },
    },
  })
  const rejected = runtime.protectExternalTelemetry({
    boundary: 'fixture.telemetry',
    value: { developmentTelemetry: { internalTrace: 'secret trace' }, apiKey: PROMPT_SECRET },
  })
  const audit = readFileSync(auditPath, 'utf8')
  return [
    check('without_confidential_development_telemetry_keeps_legitimate_fields', cleaned.route === '/api/chat' && cleaned.promptCharCount === 12 && cleaned.query === 'harbor capacity [REDACTED]' && cleaned.authorizationRef === 'OPENAI_API_KEY', 'legitimate fields checked'),
    check('without_confidential_development_telemetry_removes_protected_keys', !('developmentTelemetry' in cleaned) && !('orchestrationMetadata' in cleaned) && !('apiKey' in cleaned) && !containsSecret(JSON.stringify(cleaned)), 'protected keys checked'),
    check('telemetry_with_legitimate_fields_redacts', disclosed.decision === 'redact' && disclosed.value?.route === '/api/chat' && disclosed.value.promptCharCount === 12 && !('developmentTelemetry' in (disclosed.value ?? {})), disclosed.decision),
    check('telemetry_without_legitimate_fields_rejected', rejected.decision === 'reject' && rejected.value === null && !containsSecret(audit), rejected.decision),
  ]
}

function testRestartSurvives(): CaseResult[] {
  const dir = mkdtempSync(path.join(tmpdir(), 'hvcl-restart-'))
  const configPath = path.join(dir, 'hvcl-config.json')
  const auditPath = path.join(dir, 'hvcl-audit.jsonl')
  writeFileSync(configPath, JSON.stringify({ layerId: HVCL_LAYER_ID, version: 7, enabled: true, auditMaxRecords: 20 }))
  const first = createConfidentialityRuntime({ configPath, auditPath })
  const allowed = first.protectExternalResearch({ boundary: 'fixture.restart', text: QUESTION })
  const second = createConfidentialityRuntime({ configPath, auditPath })
  const loaded = second.readFounderView()
  writeFileSync(configPath, JSON.stringify({ layerId: HVCL_LAYER_ID, version: 8, enabled: false, auditMaxRecords: 20 }))
  const cached = first.readConfig()
  const restarted = createConfidentialityRuntime({ configPath, auditPath })
  return [
    check('restart_reads_config_version_from_disk', second.readConfig().version === 7 && second.readConfig().enabled === true, `version=${second.readConfig().version}`),
    check('restart_reads_audit_events_from_disk', loaded.events.length === 1 && loaded.events[0]?.eventId === allowed.event.eventId && loaded.config.auditPersistence === 'file', `events=${loaded.events.length}`),
    check('running_process_keeps_loaded_config_until_restart', cached.version === 7 && cached.enabled === true, `cached=${cached.version}`),
    check('new_process_sees_updated_config', restarted.readConfig().version === 8 && restarted.readConfig().enabled === false, `version=${restarted.readConfig().version} enabled=${restarted.readConfig().enabled}`),
    check('new_process_still_has_prior_audit', restarted.readFounderView().events.some(event => event.eventId === allowed.event.eventId), 'event id checked'),
  ]
}

async function withFetchStub(run: (calls: Array<{ url: string; body: string; authorization: string }>) => Promise<void>): Promise<void> {
  const calls: Array<{ url: string; body: string; authorization: string }> = []
  const previousFetch = globalThis.fetch
  const previousKey = process.env.OPENAI_API_KEY
  process.env.OPENAI_API_KEY = HEADER_KEY
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers)
    calls.push({
      url: String(input),
      body: typeof init?.body === 'string' ? init.body : '',
      authorization: headers.get('authorization') ?? '',
    })
    return new Response(JSON.stringify({ error: { message: 'fixture response' } }), {
      status: 400,
      headers: { 'content-type': 'application/json' },
    })
  }) as typeof fetch
  try {
    await run(calls)
  } finally {
    globalThis.fetch = previousFetch
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY
    else process.env.OPENAI_API_KEY = previousKey
  }
}

async function testProviderBoundaries(): Promise<CaseResult[]> {
  const dir = mkdtempSync(path.join(tmpdir(), 'hvcl-provider-'))
  const configPath = path.join(dir, 'hvcl-config.json')
  const auditPath = path.join(dir, 'hvcl-audit.jsonl')
  writeFileSync(configPath, JSON.stringify({ layerId: HVCL_LAYER_ID, version: 1, enabled: true, auditMaxRecords: 20 }))
  process.env.HVCL_CONFIG_PATH = configPath
  process.env.HVCL_AUDIT_PATH = auditPath
  reloadConfidentialityRuntime()

  const results: CaseResult[] = []
  await withFetchStub(async calls => {
    const rejected = await streamCouncilFamily({
      family: 'chatgpt',
      system: 'system',
      prompt: PEM,
      maxTokens: 16,
      timeoutKind: 'council',
      onDelta: () => undefined,
    })
    results.push(check('stream_rejects_private_key_prompt_before_fetch', rejected.ok === false && rejected.error === HVCL_REJECT_MESSAGE && rejected.failureLayer === 'REQUEST' && calls.length === 0 && !containsSecret(JSON.stringify(rejected)), `status=${rejected.httpStatus} calls=${calls.length}`))
  })
  await withFetchStub(async calls => {
    const system = 'You are a War Room Council-path canary. Reply with the single word OK. Do not mention any person, plan, or location.'
    const prompt = 'Council-path canary. Reply OK.'
    await streamCouncilFamily({
      family: 'chatgpt',
      system,
      prompt,
      maxTokens: 8,
      timeoutKind: 'social',
      onDelta: () => undefined,
    })
    const body = calls[0]?.body ? JSON.parse(calls[0].body) as { messages?: { content?: string }[] } : null
    results.push(check(
      'stream_allow_sends_canary_prompt_unchanged',
      calls.length === 1 && body?.messages?.[0]?.content === system && body?.messages?.[1]?.content === prompt,
      `calls=${calls.length}`,
    ))
  })
  await withFetchStub(async calls => {
    const streamed = await streamCouncilFamily({
      family: 'chatgpt',
      system: 'You are ORION in the War Room council.',
      prompt: `${QUESTION} ${PROMPT_SECRET}`,
      maxTokens: 16,
      timeoutKind: 'council',
      onDelta: () => undefined,
      confidentialAttachments: [{ class: 'knowledge_vault', key: 'knowledgeVault', value: VAULT }],
    })
    const body = calls[0]?.body ?? ''
    const authorization = calls[0]?.authorization ?? ''
    results.push(check(
      'stream_sends_legitimate_prompt_without_secret_or_vault',
      calls.length === 1
        && body.includes(QUESTION)
        && body.includes('ORION')
        && !containsSecret(body)
        && !body.includes(VAULT)
        && authorization === `Bearer ${HEADER_KEY}`
        && streamed.error !== HVCL_REJECT_MESSAGE,
      `calls=${calls.length} question=${body.includes(QUESTION)} vault=${body.includes(VAULT)} secret=${containsSecret(body)} authPreserved=${authorization.startsWith('Bearer ')}`,
    ))
  })
  await withFetchStub(async calls => {
    const rejected = await invokeDirectCouncilProvider('chatgpt', PEM, { timeoutMs: 1000 })
    results.push(check('direct_provider_rejects_private_key_before_fetch', rejected.ok === false && rejected.error === HVCL_REJECT_MESSAGE && calls.length === 0 && !containsSecret(JSON.stringify(rejected)), `calls=${calls.length}`))
  })
  await withFetchStub(async calls => {
    await invokeDirectCouncilProvider('chatgpt', `${QUESTION} ${PROMPT_SECRET}`, {
      timeoutMs: 1000,
      confidentialAttachments: [{ class: 'development_telemetry', key: 'developmentTelemetry', value: 'internal trace marker HVCL-TRACE' }],
    })
    const body = calls[0]?.body ?? ''
    results.push(check(
      'direct_provider_scrubs_prompt_and_drops_telemetry',
      calls.length === 1 && body.includes(QUESTION) && !containsSecret(body) && !body.includes('HVCL-TRACE'),
      `calls=${calls.length} secret=${containsSecret(body)} telemetry=${body.includes('HVCL-TRACE')}`,
    ))
  })

  const audit = readFileSync(auditPath, 'utf8')
  const view = reloadConfidentialityRuntime().readFounderView()
  const serialized = JSON.stringify(view)
  results.push(check('provider_audit_file_has_reject_and_redact_without_secrets', audit.includes('"decision":"reject"') && audit.includes('"decision":"redact"') && !containsSecret(audit), `leaks=${containsSecret(audit)}`))
  results.push(check('founder_view_after_restart_shows_vault_reason_not_secret', serialized.includes(VAULT) && serialized.includes('withheld') && !containsSecret(serialized), `leaks=${containsSecret(serialized)}`))
  return results
}

export async function runHvclValidation(): Promise<CaseResult[]> {
  return [
    ...testCommittedConfig(),
    ...testCouncilPromptPreserved(),
    ...testInternalExchangeRetained(),
    ...testResearchAllowAndReject(),
    ...testTelemetryAndNamedHelper(),
    ...testRestartSurvives(),
    ...await testProviderBoundaries(),
  ]
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const results = await runHvclValidation()
  for (const result of results) {
    console.log(`${result.pass ? 'PASS' : 'FAIL'} ${result.name} ${result.detail}`)
  }
  const failed = results.filter(result => !result.pass)
  console.log(`HVCL validation: ${results.length - failed.length}/${results.length} PASS`)
  if (failed.length) process.exit(1)
}
