import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { readHvclConfig } from './config'
import {
  buildFounderConfidentialityView,
  protectCouncilMemberOutbound,
  protectExternalResearchDisclosure,
  protectExternalTelemetry,
  retainInternalCouncilExchange,
  type AuditRecorder,
} from './disclose'
import type {
  ConfidentialityAuditEvent,
  CouncilMemberDisclosure,
  FounderConfidentialityView,
  HvclConfig,
  InternalRetention,
  ProtectedAttachment,
  ResearchDisclosure,
  TelemetryDisclosure,
} from './types'

export type ConfidentialityRuntime = {
  configPath: string
  auditPath: string
  readConfig: () => HvclConfig
  protectCouncilMember: (input: {
    boundary: string
    family: string
    system: string
    prompt: string
    attachments?: readonly ProtectedAttachment[]
  }) => CouncilMemberDisclosure
  protectExternalResearch: (input: { boundary: string; text: string }) => ResearchDisclosure
  protectExternalTelemetry: <T>(input: { boundary: string; value: T }) => TelemetryDisclosure<T>
  retainInternal: <T>(input: { boundary: string; payload: T }) => InternalRetention<T>
  readFounderView: () => FounderConfidentialityView
}

export function defaultConfigPath(): string {
  return process.env.HVCL_CONFIG_PATH?.trim()
    || path.join(process.cwd(), 'data/confidentiality/hvcl-config.json')
}

export function defaultAuditPath(): string {
  return process.env.HVCL_AUDIT_PATH?.trim()
    || path.join(process.cwd(), 'data/confidentiality/hvcl-audit.jsonl')
}

export function createConfidentialityRuntime(paths?: {
  configPath?: string
  auditPath?: string
}): ConfidentialityRuntime {
  const configPath = paths?.configPath ?? defaultConfigPath()
  const auditPath = paths?.auditPath ?? defaultAuditPath()
  const config = readHvclConfig(configPath)
  let events = readAudit(auditPath, config.auditMaxRecords)
  let fileWritable = true

  const record: AuditRecorder = draft => {
    const event: ConfidentialityAuditEvent = { ...draft, persisted: false }
    events.push(event)
    if (events.length > config.auditMaxRecords) {
      events = events.slice(events.length - config.auditMaxRecords)
    }
    const wrote = persist(auditPath, events, event)
    event.persisted = wrote
    if (!wrote) fileWritable = false
    return event
  }

  return {
    configPath,
    auditPath,
    readConfig: () => config,
    protectCouncilMember: input => protectCouncilMemberOutbound(input, config, record),
    protectExternalResearch: input => protectExternalResearchDisclosure(input, config, record),
    protectExternalTelemetry: input => protectExternalTelemetry(input, config, record),
    retainInternal: input => retainInternalCouncilExchange(input, config, record),
    readFounderView: () => buildFounderConfidentialityView(
      config,
      events,
      fileWritable ? 'file' : 'memory',
    ),
  }
}

let current: ConfidentialityRuntime | null = null

export function getConfidentialityRuntime(): ConfidentialityRuntime {
  if (!current) current = createConfidentialityRuntime()
  return current
}

/** Re-read config and audit from disk. This is what a process restart does. */
export function reloadConfidentialityRuntime(): ConfidentialityRuntime {
  current = createConfidentialityRuntime()
  return current
}

function readAudit(auditPath: string, maxRecords: number): ConfidentialityAuditEvent[] {
  try {
    const raw = readFileSync(auditPath, 'utf8')
    const events: ConfidentialityAuditEvent[] = []
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue
      try {
        const parsed = JSON.parse(line) as ConfidentialityAuditEvent
        if (parsed && typeof parsed.eventId === 'string' && typeof parsed.decision === 'string') {
          events.push(parsed)
        }
      } catch {
        /* Skip a corrupt line rather than failing the layer closed or open. */
      }
    }
    return events.slice(Math.max(0, events.length - maxRecords))
  } catch {
    return []
  }
}

function persist(auditPath: string, events: readonly ConfidentialityAuditEvent[], newest: ConfidentialityAuditEvent): boolean {
  const previous = newest.persisted
  newest.persisted = true
  try {
    mkdirSync(path.dirname(auditPath), { recursive: true })
    writeFileSync(auditPath, events.map(event => JSON.stringify(event)).join('\n') + '\n', 'utf8')
    return true
  } catch {
    newest.persisted = previous
    return false
  }
}
