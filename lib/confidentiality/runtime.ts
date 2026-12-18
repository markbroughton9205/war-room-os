import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { readHvclConfig } from './config'
import { FOUNDER_PERSONAL_CONTEXT_LINES } from './policy'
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
  protectExternalFrontier: (input: {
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
  const loaded = readAudit(auditPath, config)
  let events = loaded.events
  let fileWritable = true
  if (loaded.rewritten) fileWritable = writeSealedAudit(auditPath, events)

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
    protectExternalFrontier: input => protectCouncilMemberOutbound(input, config, record),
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

function readAudit(auditPath: string, config: HvclConfig): { events: ConfidentialityAuditEvent[]; rewritten: boolean } {
  try {
    const raw = readFileSync(auditPath, 'utf8')
    const events: ConfidentialityAuditEvent[] = []
    let droppedPrivate = false
    let droppedExpired = false
    const now = Date.now()
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue
      try {
        const parsed = JSON.parse(line) as ConfidentialityAuditEvent
        if (!parsed || typeof parsed.eventId !== 'string' || typeof parsed.decision !== 'string') continue
        if (!withinRetention(parsed, config.auditRetentionDays, now)) {
          droppedExpired = true
          continue
        }
        if (Array.isArray(parsed.founderCopies) && parsed.founderCopies.length > 0) droppedPrivate = true
        parsed.founderCopies = []
        events.push(parsed)
      } catch {
        /* Skip a corrupt line rather than failing the layer closed or open. */
      }
    }
    const capped = events.slice(Math.max(0, events.length - config.auditMaxRecords))
    return {
      events: capped,
      rewritten: droppedPrivate || droppedExpired || capped.length !== events.length,
    }
  } catch {
    return { events: [], rewritten: false }
  }
}

function withinRetention(event: ConfidentialityAuditEvent, days: number, now: number): boolean {
  const at = Date.parse(event.at)
  if (!Number.isFinite(at)) return false
  return now - at <= days * 24 * 60 * 60 * 1000
}

function sealForDisk(event: ConfidentialityAuditEvent): string {
  const stored = { ...event, founderCopies: [] }
  let json = JSON.stringify(stored)
  for (const line of FOUNDER_PERSONAL_CONTEXT_LINES) {
    json = json.split(line).join('[withheld]')
  }
  return json
}

function writeSealedAudit(auditPath: string, events: readonly ConfidentialityAuditEvent[]): boolean {
  try {
    const directory = path.dirname(auditPath)
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    chmodSync(directory, 0o700)
    const body = events.length ? `${events.map(sealForDisk).join('\n')}\n` : ''
    writeFileSync(auditPath, body, { encoding: 'utf8', mode: 0o600 })
    chmodSync(auditPath, 0o600)
    return true
  } catch {
    return false
  }
}

function persist(auditPath: string, events: readonly ConfidentialityAuditEvent[], newest: ConfidentialityAuditEvent): boolean {
  const previous = newest.persisted
  newest.persisted = true
  const wrote = writeSealedAudit(auditPath, events)
  if (!wrote) newest.persisted = previous
  return wrote
}
