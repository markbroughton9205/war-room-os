import { readFileSync } from 'node:fs'

import {
  DEFAULT_HVCL_CONFIG,
  isConfidentialityClass,
} from './policy'
import { HVCL_LAYER_ID, type ConfidentialityClass, type HvclConfig } from './types'

export function normalizeHvclConfig(value: unknown): HvclConfig {
  const record = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  const classes = Array.isArray(record.protectedClasses)
    ? record.protectedClasses.filter(isConfidentialityClass)
    : DEFAULT_HVCL_CONFIG.protectedClasses
  const version = typeof record.version === 'number' && Number.isFinite(record.version)
    ? record.version
    : DEFAULT_HVCL_CONFIG.version
  const auditMaxRecords = typeof record.auditMaxRecords === 'number' && record.auditMaxRecords >= 1
    ? Math.floor(record.auditMaxRecords)
    : DEFAULT_HVCL_CONFIG.auditMaxRecords
  const auditRetentionDays = typeof record.auditRetentionDays === 'number' && record.auditRetentionDays >= 1
    ? Math.floor(record.auditRetentionDays)
    : DEFAULT_HVCL_CONFIG.auditRetentionDays
  const enabled = typeof record.enabled === 'boolean' ? record.enabled : true
  const uniqueClasses: ConfidentialityClass[] = []
  for (const name of classes) {
    if (!uniqueClasses.includes(name)) uniqueClasses.push(name)
  }
  return {
    layerId: HVCL_LAYER_ID,
    version,
    enabled,
    protectedClasses: uniqueClasses.length > 0 ? uniqueClasses : [...DEFAULT_HVCL_CONFIG.protectedClasses],
    auditMaxRecords,
    auditRetentionDays,
  }
}

export function readHvclConfig(configPath: string): HvclConfig {
  try {
    const parsed = JSON.parse(readFileSync(configPath, 'utf8')) as unknown
    return normalizeHvclConfig(parsed)
  } catch {
    return { ...DEFAULT_HVCL_CONFIG, protectedClasses: [...DEFAULT_HVCL_CONFIG.protectedClasses] }
  }
}
