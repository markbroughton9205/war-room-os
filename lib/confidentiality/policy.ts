import { OPERATOR_CONTEXT_FACTS } from '@/lib/council/providerIdentity'
import { redactSecretsFromOutput } from '@/lib/native-builder/outputRedaction'
import {
  CONFIDENTIALITY_CLASSES,
  HVCL_LAYER_ID,
  type ConfidentialityClass,
  type HvclConfig,
} from './types'

export const DEFAULT_HVCL_CONFIG: HvclConfig = {
  layerId: HVCL_LAYER_ID,
  version: 2,
  enabled: true,
  protectedClasses: [...CONFIDENTIALITY_CLASSES],
  auditMaxRecords: 500,
  auditRetentionDays: 14,
}

/** Standing operator facts that identify the Founder. These stay in internal Council records and are removed from external payloads. */
export const FOUNDER_PERSONAL_CONTEXT_LINES = OPERATOR_CONTEXT_FACTS.filter(line =>
  line.startsWith('Operator:') || line.startsWith('Base:') || line.startsWith('Business:'),
)

const KEY_CLASSES: Record<string, ConfidentialityClass> = {
  privateagentid: 'private_agent_identity',
  internalagentid: 'private_agent_identity',
  internalrole: 'private_agent_identity',
  internalroleassignment: 'private_agent_identity',
  handshake: 'inter_agent_message',
  interagentmessage: 'inter_agent_message',
  interagentmessages: 'inter_agent_message',
  orchestrationmetadata: 'orchestration_metadata',
  routingmetadata: 'orchestration_metadata',
  routeplan: 'orchestration_metadata',
  developmenttelemetry: 'development_telemetry',
  devtelemetry: 'development_telemetry',
  internaltrace: 'development_telemetry',
  unpublishedresearch: 'unpublished_research',
  knowledgevault: 'knowledge_vault',
  vaultcontents: 'knowledge_vault',
  founderprivate: 'founder_information',
  founderinformation: 'founder_information',
  commanderprivate: 'founder_information',
  apikey: 'credential',
  apikeyvalue: 'credential',
  accesstoken: 'credential',
  authtoken: 'credential',
  token: 'credential',
  secret: 'credential',
  password: 'credential',
  authorization: 'credential',
  authorizationref: 'credential',
  servicerolekey: 'credential',
  credential: 'credential',
  rawdebug: 'raw_debug',
  stacktrace: 'raw_debug',
  debugtrace: 'raw_debug',
  infrastructuredetail: 'infrastructure_detail',
  internalhost: 'infrastructure_detail',
}

const LEGITIMATE_QUERY_KEYS = new Set(['text', 'query', 'q', 'question', 'request', 'message'])

export function classForKey(key: string): ConfidentialityClass | null {
  const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, '')
  return KEY_CLASSES[normalized] ?? null
}

export function isConfidentialityClass(value: unknown): value is ConfidentialityClass {
  return typeof value === 'string' && (CONFIDENTIALITY_CLASSES as readonly string[]).includes(value)
}

export function activeWithholdClasses(config: HvclConfig): Set<ConfidentialityClass> {
  const classes = new Set<ConfidentialityClass>(['credential'])
  if (!config.enabled) return classes
  for (const name of config.protectedClasses) {
    if (isConfidentialityClass(name)) classes.add(name)
  }
  return classes
}

export function stripFounderPersonalContext(text: string): { text: string; removed: string[] } {
  let next = text
  const removed: string[] = []
  for (const line of FOUNDER_PERSONAL_CONTEXT_LINES) {
    if (!next.includes(line)) continue
    removed.push(line)
    next = next.split(line).join('')
  }
  next = next.replace(/[ \t]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n').trim()
  return { text: next, removed }
}

export function scrubCredentials(text: string): { text: string; hit: boolean } {
  const next = redactSecretsFromOutput(text)
  return { text: next, hit: next !== text }
}

/** True when protected markers are not the only remaining content. */
export function hasLegitimateRequestText(text: string): boolean {
  const stripped = text.replace(/\[REDACTED(?:-PRIVATE-KEY-BLOCK)?\]/g, '').replace(/\s+/g, '')
  return stripped.length > 0
}

export function isAuthorizationName(value: unknown): value is string {
  return typeof value === 'string'
    && /^[A-Z][A-Z0-9_]{2,80}$/.test(value)
    && redactSecretsFromOutput(value) === value
}

export function safeStringify(value: unknown): string {
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value) ?? ''
  } catch {
    return '[unserializable]'
  }
}

export function parseResearchObject(text: string): Record<string, unknown> | null {
  const trimmed = text.trim()
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return null
  try {
    const value = JSON.parse(trimmed) as unknown
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null
    return value as Record<string, unknown>
  } catch {
    return null
  }
}

export function legitimateQueryFromObject(value: Record<string, unknown>): string | null {
  for (const key of Object.keys(value)) {
    if (!LEGITIMATE_QUERY_KEYS.has(key.toLowerCase().replace(/[^a-z0-9]/g, ''))) continue
    const item = value[key]
    if (typeof item === 'string' && item.trim()) return item
  }
  return null
}

export function objectHasProtectedKey(value: Record<string, unknown>, classes: Set<ConfidentialityClass>): boolean {
  return Object.keys(value).some(key => {
    const cls = classForKey(key)
    return cls !== null && classes.has(cls)
  })
}

/**
 * Removes confidential development telemetry, credentials, and the other protected
 * key classes from a value before it crosses an external boundary.
 * Credential keys and credential-shaped strings are always removed.
 * Other classes are removed only while class withholding is enabled.
 */
export function withoutConfidentialDevelopmentTelemetry<T>(
  value: T,
  options?: { classWithholding?: boolean; protectedClasses?: readonly ConfidentialityClass[] },
): T {
  const classes = new Set<ConfidentialityClass>(['credential'])
  const withholding = options?.classWithholding !== false
  if (withholding) {
    const names = options?.protectedClasses ?? CONFIDENTIALITY_CLASSES
    for (const name of names) classes.add(name)
  }
  return walk(value, classes, 0, new WeakSet()) as T
}

function walk(value: unknown, classes: Set<ConfidentialityClass>, depth: number, seen: WeakSet<object>): unknown {
  if (typeof value === 'string') {
    const personal = classes.has('founder_information') ? stripFounderPersonalContext(value).text : value
    return redactSecretsFromOutput(personal)
  }
  if (value == null || typeof value === 'number' || typeof value === 'boolean') return value
  if (typeof value === 'bigint') return value.toString()
  if (typeof value !== 'object') return null
  if (seen.has(value)) return '[circular]'
  if (depth > 8) return '[depth-limited]'
  seen.add(value)
  if (Array.isArray(value)) return value.map(item => walk(item, classes, depth + 1, seen))
  const out: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    const cls = classForKey(key)
    if (cls === 'credential' && isAuthorizationName(item)) {
      out[key] = item
      continue
    }
    if (cls && classes.has(cls)) continue
    out[key] = walk(item, classes, depth + 1, seen)
  }
  return out
}
