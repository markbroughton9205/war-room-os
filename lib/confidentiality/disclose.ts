import { createHash, randomUUID } from 'node:crypto'

import { redactSecretsFromOutput } from '@/lib/native-builder/outputRedaction'
import {
  activeWithholdClasses,
  classForKey,
  hasLegitimateRequestText,
  isAuthorizationName,
  legitimateQueryFromObject,
  objectHasProtectedKey,
  parseResearchObject,
  safeStringify,
  scrubCredentials,
  stripFounderPersonalContext,
  withoutConfidentialDevelopmentTelemetry,
} from './policy'
import {
  HVCL_LAYER_ID,
  HVCL_REJECT_MESSAGE,
  type ConfidentialityAuditEvent,
  type ConfidentialityAudience,
  type ConfidentialityClass,
  type ConfidentialityDecision,
  type CouncilMemberDisclosure,
  type FounderConfidentialityView,
  type FounderCopy,
  type HvclConfig,
  type InternalRetention,
  type ProtectedAttachment,
  type ResearchDisclosure,
  type TelemetryDisclosure,
  type WithheldRecord,
} from './types'

export type AuditRecorder = (event: Omit<ConfidentialityAuditEvent, 'persisted'>) => ConfidentialityAuditEvent

const FOUNDER_COPY_MAX = 480

export function protectCouncilMemberOutbound(
  input: {
    boundary: string
    family: string
    system: string
    prompt: string
    attachments?: readonly ProtectedAttachment[]
  },
  config: HvclConfig,
  record: AuditRecorder,
): CouncilMemberDisclosure {
  const classes = activeWithholdClasses(config)
  const personalActive = classes.has('founder_information')
  const systemPersonal = personalActive ? stripFounderPersonalContext(input.system) : { text: input.system, removed: [] as string[] }
  const promptPersonal = personalActive ? stripFounderPersonalContext(input.prompt) : { text: input.prompt, removed: [] as string[] }
  const system = scrubCredentials(systemPersonal.text)
  const prompt = scrubCredentials(promptPersonal.text)
  const withheld: WithheldRecord[] = []
  const founderCopies: FounderCopy[] = []
  const reasons: string[] = []
  const personalRemoved = [...systemPersonal.removed, ...promptPersonal.removed]
  if (personalRemoved.length > 0) {
    reasons.push('Founder personal context was withheld from the external frontier provider.')
    withheld.push({
      class: 'founder_information',
      key: 'operatorPersonalContext',
      fingerprint: fingerprint(personalRemoved.join('\n')),
      founderReadable: true,
    })
    founderCopies.push({
      class: 'founder_information',
      key: 'operatorPersonalContext',
      text: personalRemoved.join('\n').slice(0, 480),
    })
  }

  if (system.hit || prompt.hit) {
    reasons.push('Credential material was removed from the external frontier prompt.')
    pushCredentialHit(withheld, 'system', input.system, system.hit)
    pushCredentialHit(withheld, 'prompt', input.prompt, prompt.hit)
  }

  for (const attachment of input.attachments ?? []) {
    const active = classes.has(attachment.class)
    const raw = safeStringify(attachment.value)
    if (attachment.class === 'credential' && isAuthorizationName(attachment.value)) {
      const authorizationName = attachment.value
      reasons.push(`Service authorization name ${authorizationName} was kept in the audit and was not copied into the prompt.`)
      withheld.push({
        class: 'credential',
        key: attachment.key,
        fingerprint: fingerprint(raw),
        founderReadable: true,
      })
      founderCopies.push({ class: 'credential', key: attachment.key, text: authorizationName })
      continue
    }
    if (!active) continue
    reasons.push(`Protected ${attachment.class} attachment "${attachment.key}" was withheld from the external frontier provider.`)
    const copy = founderCopyFor(attachment.class, attachment.key, raw)
    withheld.push({
      class: attachment.class,
      key: attachment.key,
      fingerprint: fingerprint(raw),
      founderReadable: copy !== null,
    })
    if (copy) founderCopies.push(copy)
  }

  const promptOk = hasLegitimateRequestText(prompt.text)
  if (!promptOk) {
    reasons.push('Outbound disclosure was rejected because the council prompt had no legitimate request after protection.')
    reasons.unshift(`External frontier family ${input.family}. This transmission is not an internal council exchange.`)
    const event = buildEvent({
      config,
      boundary: input.boundary,
      audience: 'external_frontier',
      decision: 'reject',
      reasons,
      withheld,
      founderCopies,
      outboundText: '',
      record,
    })
    return { decision: 'reject', system: '', prompt: '', publicError: HVCL_REJECT_MESSAGE, event }
  }

  const changed = system.hit || prompt.hit || withheld.length > 0
  if (!changed) reasons.push('External frontier prompt had no confidential material.')
  if (!config.enabled) reasons.push('Class withholding is disabled. Credential scrubbing still ran. Attachments were not copied into the prompt.')
  reasons.unshift(`External frontier family ${input.family}. This transmission is not an internal council exchange.`)
  const decision: 'allow' | 'redact' = changed ? 'redact' : 'allow'
  const event = buildEvent({
    config,
    boundary: input.boundary,
    audience: 'external_frontier',
    decision,
    reasons,
    withheld,
    founderCopies,
    outboundText: `${system.text}\n${prompt.text}`,
    record,
  })
  return {
    decision,
    system: system.text,
    prompt: prompt.text,
    publicError: '',
    event,
  }
}

export function protectExternalResearchDisclosure(
  input: { boundary: string; text: string },
  config: HvclConfig,
  record: AuditRecorder,
): ResearchDisclosure {
  const classes = activeWithholdClasses(config)
  const parsed = parseResearchObject(input.text)
  const protectedObject = parsed !== null && objectHasProtectedKey(parsed, classes)

  if (!config.enabled || !protectedObject) {
    return disclosePlainText({
      boundary: input.boundary,
      audience: 'external_research',
      original: input.text,
      preservedReason: config.enabled
        ? 'Research query was preserved for an external research request.'
        : 'Class withholding is disabled. Credential scrubbing still ran.',
      config,
      record,
    })
  }

  const query = legitimateQueryFromObject(parsed)
  const withheld: WithheldRecord[] = []
  const founderCopies: FounderCopy[] = []
  const reasons = ['Protected fields were withheld from the external research request.']
  for (const [key, value] of Object.entries(parsed)) {
    const cls = classForKey(key)
    if (!cls || !classes.has(cls)) continue
    const raw = safeStringify(value)
    if (cls === 'credential' && isAuthorizationName(value)) {
      reasons.push(`Service authorization name ${value} was kept in the audit and was not sent as the research query.`)
      withheld.push({ class: cls, key, fingerprint: fingerprint(raw), founderReadable: true })
      founderCopies.push({ class: cls, key, text: value })
      continue
    }
    const copy = founderCopyFor(cls, key, raw)
    withheld.push({ class: cls, key, fingerprint: fingerprint(raw), founderReadable: copy !== null })
    if (copy) founderCopies.push(copy)
  }

  if (!query) {
    reasons.push('Outbound disclosure was rejected because the research payload had no legitimate query after protection.')
    const event = buildEvent({
      config,
      boundary: input.boundary,
      audience: 'external_research',
      decision: 'reject',
      reasons,
      withheld,
      founderCopies,
      outboundText: '',
      record,
    })
    return { decision: 'reject', text: '', publicError: HVCL_REJECT_MESSAGE, event }
  }

  const personalQuery = classes.has('founder_information') ? stripFounderPersonalContext(query) : { text: query, removed: [] as string[] }
  if (personalQuery.removed.length > 0) {
    reasons.push('Founder personal context was withheld from the external research request.')
    withheld.push({
      class: 'founder_information',
      key: 'operatorPersonalContext',
      fingerprint: fingerprint(personalQuery.removed.join('\n')),
      founderReadable: true,
    })
    founderCopies.push({
      class: 'founder_information',
      key: 'operatorPersonalContext',
      text: personalQuery.removed.join('\n').slice(0, 480),
    })
  }
  const scrubbed = scrubCredentials(personalQuery.text)
  if (scrubbed.hit) {
    reasons.push('Credential material was removed from the research query.')
    pushCredentialHit(withheld, 'query', query, true)
  }
  if (!hasLegitimateRequestText(scrubbed.text)) {
    reasons.push('Outbound disclosure was rejected because the research query had no legitimate request after protection.')
    const event = buildEvent({
      config,
      boundary: input.boundary,
      audience: 'external_research',
      decision: 'reject',
      reasons,
      withheld,
      founderCopies,
      outboundText: '',
      record,
    })
    return { decision: 'reject', text: '', publicError: HVCL_REJECT_MESSAGE, event }
  }

  const event = buildEvent({
    config,
    boundary: input.boundary,
    audience: 'external_research',
    decision: 'redact',
    reasons,
    withheld,
    founderCopies,
    outboundText: scrubbed.text,
    record,
  })
  return { decision: 'redact', text: scrubbed.text, publicError: '', event }
}

export function protectExternalTelemetry<T>(
  input: { boundary: string; value: T },
  config: HvclConfig,
  record: AuditRecorder,
): TelemetryDisclosure<T> {
  const cleaned = withoutConfidentialDevelopmentTelemetry(input.value, {
    classWithholding: config.enabled,
    protectedClasses: config.protectedClasses,
  })
  const originalJson = safeStringify(input.value)
  const cleanedJson = safeStringify(cleaned)
  const withheld = collectWithheld(input.value, activeWithholdClasses(config))
  const empty = isEmptyExternalValue(cleaned)
  const reasons: string[] = []

  if (!config.enabled) reasons.push('Class withholding is disabled. Credential scrubbing still ran.')
  if (cleanedJson !== originalJson && withheld.records.length > 0) {
    reasons.push('Confidential development telemetry and protected fields were removed from the external telemetry payload.')
  } else if (cleanedJson !== originalJson) {
    reasons.push('Credential material was removed from the external telemetry payload.')
  }

  if (empty && (withheld.records.length > 0 || cleanedJson !== originalJson)) {
    reasons.push('Outbound disclosure was rejected because the telemetry payload had no legitimate fields after protection.')
    const event = buildEvent({
      config,
      boundary: input.boundary,
      audience: 'external_telemetry',
      decision: 'reject',
      reasons,
      withheld: withheld.records,
      founderCopies: withheld.copies,
      outboundText: '',
      record,
    })
    return { decision: 'reject', value: null, publicError: HVCL_REJECT_MESSAGE, event }
  }

  if (reasons.length === 0) reasons.push('External telemetry payload had no confidential material.')
  const decision: 'allow' | 'redact' = cleanedJson === originalJson ? 'allow' : 'redact'
  const event = buildEvent({
    config,
    boundary: input.boundary,
    audience: 'external_telemetry',
    decision,
    reasons,
    withheld: withheld.records,
    founderCopies: withheld.copies,
    outboundText: cleanedJson,
    record,
  })
  return { decision, value: cleaned as T, publicError: '', event }
}

export function retainInternalCouncilExchange<T>(
  input: { boundary: string; payload: T },
  config: HvclConfig,
  record: AuditRecorder,
): InternalRetention<T> {
  const withheld = collectWithheld(input.payload, activeWithholdClasses(config))
  const reasons = ['Internal council exchange was retained and was not prepared for external disclosure.']
  const event = buildEvent({
    config,
    boundary: input.boundary,
    audience: 'internal_council',
    decision: 'retain_internal',
    reasons,
    withheld: withheld.records,
    founderCopies: withheld.copies,
    outboundText: '',
    record,
  })
  return { decision: 'retain_internal', payload: input.payload, event }
}

export function buildFounderConfidentialityView(
  config: HvclConfig,
  events: readonly ConfidentialityAuditEvent[],
  auditPersistence: 'file' | 'memory',
): FounderConfidentialityView {
  const view: FounderConfidentialityView = {
    layerId: HVCL_LAYER_ID,
    authority: 'commander_only',
    runtimeImpact: 'observational',
    executionAuthority: 'none',
    config: {
      version: config.version,
      enabled: config.enabled,
      protectedClasses: [...config.protectedClasses],
      auditPersistence,
      auditRecords: events.length,
      auditRetentionDays: config.auditRetentionDays,
    },
    events: [...events].reverse().map(event => ({
      eventId: event.eventId,
      at: event.at,
      boundary: event.boundary,
      audience: event.audience,
      decision: event.decision,
      reasons: [...event.reasons],
      classes: [...event.classes],
      outbound: { ...event.outbound },
      withheld: event.withheld.map(item => ({ ...item })),
      founderCopies: event.founderCopies.map(item => ({
        ...item,
        text: redactSecretsFromOutput(item.text).slice(0, FOUNDER_COPY_MAX),
      })),
      persisted: event.persisted,
    })),
  }
  const raw = JSON.stringify(view)
  const sealed = redactSecretsFromOutput(raw)
  if (sealed === raw) return view
  return JSON.parse(sealed) as FounderConfidentialityView
}

function disclosePlainText(input: {
  boundary: string
  audience: Extract<ConfidentialityAudience, 'external_research' | 'external_frontier'>
  original: string
  preservedReason: string
  config: HvclConfig
  record: AuditRecorder
}): ResearchDisclosure {
  const personalActive = activeWithholdClasses(input.config).has('founder_information')
  const personal = personalActive ? stripFounderPersonalContext(input.original) : { text: input.original, removed: [] as string[] }
  const scrubbed = scrubCredentials(personal.text)
  const reasons = [input.preservedReason]
  const withheld: WithheldRecord[] = []
  const founderCopies: FounderCopy[] = []
  if (personal.removed.length > 0) {
    reasons.unshift('Founder personal context was withheld from the external request.')
    withheld.push({
      class: 'founder_information',
      key: 'operatorPersonalContext',
      fingerprint: fingerprint(personal.removed.join('\n')),
      founderReadable: true,
    })
    founderCopies.push({
      class: 'founder_information',
      key: 'operatorPersonalContext',
      text: personal.removed.join('\n').slice(0, 480),
    })
  }
  if (scrubbed.hit) {
    reasons.unshift('Credential material was removed from the outbound text.')
    pushCredentialHit(withheld, 'text', personal.text, true)
  }
  if (!hasLegitimateRequestText(scrubbed.text)) {
    reasons.push('Outbound disclosure was rejected because the payload had no legitimate request after protection.')
    const event = buildEvent({
      config: input.config,
      boundary: input.boundary,
      audience: input.audience,
      decision: 'reject',
      reasons,
      withheld,
      founderCopies,
      outboundText: '',
      record: input.record,
    })
    return { decision: 'reject', text: '', publicError: HVCL_REJECT_MESSAGE, event }
  }
  const decision: 'allow' | 'redact' = scrubbed.hit || personal.removed.length > 0 ? 'redact' : 'allow'
  const event = buildEvent({
    config: input.config,
    boundary: input.boundary,
    audience: input.audience,
    decision,
    reasons,
    withheld,
    founderCopies,
    outboundText: scrubbed.text,
    record: input.record,
  })
  return { decision, text: scrubbed.text, publicError: '', event }
}

function collectWithheld(value: unknown, classes: Set<ConfidentialityClass>): { records: WithheldRecord[]; copies: FounderCopy[] } {
  const records: WithheldRecord[] = []
  const copies: FounderCopy[] = []
  walkCollect(value, classes, records, copies, 0, new WeakSet())
  return { records, copies }
}

function walkCollect(
  value: unknown,
  classes: Set<ConfidentialityClass>,
  records: WithheldRecord[],
  copies: FounderCopy[],
  depth: number,
  seen: WeakSet<object>,
): void {
  if (!value || typeof value !== 'object') return
  if (seen.has(value) || depth > 8) return
  seen.add(value)
  if (Array.isArray(value)) {
    for (const item of value) walkCollect(item, classes, records, copies, depth + 1, seen)
    return
  }
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    const cls = classForKey(key)
    if (cls && classes.has(cls)) {
      const raw = safeStringify(item)
      if (cls === 'credential' && isAuthorizationName(item)) continue
      const copy = founderCopyFor(cls, key, raw)
      records.push({ class: cls, key, fingerprint: fingerprint(raw), founderReadable: copy !== null })
      if (copy) copies.push(copy)
      continue
    }
    walkCollect(item, classes, records, copies, depth + 1, seen)
  }
}

function founderCopyFor(cls: ConfidentialityClass, key: string, raw: string): FounderCopy | null {
  if (cls === 'credential') return null
  const text = redactSecretsFromOutput(raw).slice(0, FOUNDER_COPY_MAX)
  if (!text || text === '[REDACTED]' || text === '[REDACTED-PRIVATE-KEY-BLOCK]') return null
  return { class: cls, key, text }
}

function pushCredentialHit(withheld: WithheldRecord[], key: string, original: string, hit: boolean): void {
  if (!hit) return
  withheld.push({
    class: 'credential',
    key,
    fingerprint: fingerprint(original),
    founderReadable: false,
  })
}

function isEmptyExternalValue(value: unknown): boolean {
  if (value == null) return true
  if (typeof value === 'string') return !hasLegitimateRequestText(value)
  if (typeof value !== 'object') return false
  if (Array.isArray(value)) return value.length === 0 || value.every(isEmptyExternalValue)
  return Object.keys(value as Record<string, unknown>).length === 0
}

function fingerprint(value: string): string {
  return `fp_${createHash('sha256').update(value).digest('hex').slice(0, 16)}`
}

function buildEvent(input: {
  config: HvclConfig
  boundary: string
  audience: ConfidentialityAudience
  decision: ConfidentialityDecision
  reasons: string[]
  withheld: WithheldRecord[]
  founderCopies: FounderCopy[]
  outboundText: string
  record: AuditRecorder
}): ConfidentialityAuditEvent {
  const classes: ConfidentialityClass[] = []
  for (const item of input.withheld) {
    if (!classes.includes(item.class)) classes.push(item.class)
  }
  const draft = {
    eventId: `hvcl_${randomUUID()}`,
    at: new Date().toISOString(),
    layerId: HVCL_LAYER_ID,
    layerVersion: input.config.version,
    boundary: input.boundary,
    audience: input.audience,
    decision: input.decision,
    reasons: input.reasons,
    classes,
    outbound: {
      present: input.decision !== 'reject',
      fingerprint: fingerprint(input.outboundText),
      charCount: input.outboundText.length,
    },
    withheld: input.withheld,
    founderCopies: input.founderCopies.map(copy => ({
      ...copy,
      text: redactSecretsFromOutput(copy.text).slice(0, FOUNDER_COPY_MAX),
    })),
  }
  const sealed = redactSecretsFromOutput(JSON.stringify(draft))
  const safe = sealed === JSON.stringify(draft) ? draft : JSON.parse(sealed) as typeof draft
  return input.record(safe)
}
