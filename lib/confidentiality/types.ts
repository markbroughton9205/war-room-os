export const HVCL_LAYER_ID = 'higher-vision-confidentiality-layer' as const

export const HVCL_REJECT_MESSAGE = 'Confidentiality boundary rejected the outbound disclosure.'

export const CONFIDENTIALITY_CLASSES = [
  'private_agent_identity',
  'inter_agent_message',
  'orchestration_metadata',
  'development_telemetry',
  'unpublished_research',
  'knowledge_vault',
  'founder_information',
  'credential',
  'raw_debug',
  'infrastructure_detail',
] as const

export type ConfidentialityClass = (typeof CONFIDENTIALITY_CLASSES)[number]

export const CONFIDENTIALITY_AUDIENCES = [
  'internal_council',
  'external_frontier',
  'external_research',
  'external_telemetry',
] as const

export type ConfidentialityAudience = (typeof CONFIDENTIALITY_AUDIENCES)[number]

export type ConfidentialityDecision = 'allow' | 'redact' | 'reject' | 'retain_internal'

export type HvclConfig = {
  layerId: typeof HVCL_LAYER_ID
  version: number
  enabled: boolean
  protectedClasses: ConfidentialityClass[]
  auditMaxRecords: number
  auditRetentionDays: number
}

export type ProtectedAttachment = {
  class: ConfidentialityClass
  key: string
  value: unknown
}

export type WithheldRecord = {
  class: ConfidentialityClass
  key: string
  fingerprint: string
  founderReadable: boolean
}

export type FounderCopy = {
  class: ConfidentialityClass
  key: string
  text: string
}

export type ConfidentialityAuditEvent = {
  eventId: string
  at: string
  layerId: typeof HVCL_LAYER_ID
  layerVersion: number
  boundary: string
  audience: ConfidentialityAudience
  decision: ConfidentialityDecision
  reasons: string[]
  classes: ConfidentialityClass[]
  outbound: {
    present: boolean
    fingerprint: string
    charCount: number
  }
  withheld: WithheldRecord[]
  founderCopies: FounderCopy[]
  persisted: boolean
}

export type CouncilMemberDisclosure = {
  decision: 'allow' | 'redact' | 'reject'
  system: string
  prompt: string
  publicError: string
  event: ConfidentialityAuditEvent
}

export type ResearchDisclosure = {
  decision: 'allow' | 'redact' | 'reject'
  text: string
  publicError: string
  event: ConfidentialityAuditEvent
}

export type TelemetryDisclosure<T> = {
  decision: 'allow' | 'redact' | 'reject'
  value: T | null
  publicError: string
  event: ConfidentialityAuditEvent
}

export type InternalRetention<T> = {
  decision: 'retain_internal'
  payload: T
  event: ConfidentialityAuditEvent
}

export type FounderConfidentialityView = {
  layerId: typeof HVCL_LAYER_ID
  authority: 'commander_only'
  runtimeImpact: 'observational'
  executionAuthority: 'none'
  config: {
    version: number
    enabled: boolean
    protectedClasses: ConfidentialityClass[]
    auditPersistence: 'file' | 'memory'
    auditRecords: number
    auditRetentionDays: number
  }
  events: Array<Omit<ConfidentialityAuditEvent, 'layerId' | 'layerVersion'>>
}
