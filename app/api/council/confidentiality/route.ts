import { NextResponse } from 'next/server'

import { getConfidentialityRuntime } from '@/lib/confidentiality'
import { requireCommanderSession } from '@/lib/security/commanderSession'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Commander-only read of confidentiality decisions. Does not change Council execution. */
export async function GET(): Promise<Response> {
  const commander = await requireCommanderSession('Higher Vision confidentiality audit')
  if (!commander.ok) return commander.response
  return NextResponse.json(getConfidentialityRuntime().readFounderView(), {
    headers: { 'cache-control': 'no-store' },
  })
}
