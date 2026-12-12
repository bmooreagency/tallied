import { NextResponse } from 'next/server'
import type { Extension, ExtensionContext } from '@/lib/extensions/types'
import { openAesGcm, sealAesGcm, sha256Key } from '@/lib/crypto/aes-gcm'
import { resolveCallbackOrigin } from '@/lib/auth/callback-origin'
import { createDraftEntry, findFiscalPeriod } from '@/lib/bookkeeping/engine'
import { buildAccrualLines, monthRange, type CampaignCost } from './lib/costs'
import {
  consentUrl,
  exchangeCode,
  fetchCampaignCosts,
  isConfigured,
  listAccounts,
  type AdAccount,
  type Platform,
} from './lib/providers'

const PLATFORMS: Platform[] = ['google', 'meta']
const WORKSPACE = '/e/general/ad-costs'
const STATE_TTL_MS = 10 * 60 * 1000

/** What is stored per company and platform in extension_data. The secret is sealed. */
interface Connection {
  secret_encrypted: string
  expires_at: string | null
  account: AdAccount | null
  connected_at: string
}

// Same trust boundary as cloud-backup: derived from the service key, scoped by purpose.
const key = () => sha256Key('ad-costs:v1:' + (process.env.SUPABASE_SERVICE_ROLE_KEY ?? ''))
const seal = (text: string) => sealAesGcm(key(), text).toString('base64url')
const open = (text: string) => openAesGcm(key(), Buffer.from(text, 'base64url'))

const settingsKey = (p: Platform) => `${p}:connection`
const platformOf = (request: Request): Platform | null => {
  const p = new URL(request.url).searchParams.get('platform')
  return p === 'google' || p === 'meta' ? p : null
}
const error = (code: string, status = 400) => NextResponse.json({ error: { code } }, { status })
const origin = (request: Request) => resolveCallbackOrigin(new URL(request.url).origin)

async function readConnection(ctx: ExtensionContext, p: Platform): Promise<Connection | null> {
  return (await ctx.settings.get<Connection>(settingsKey(p))) ?? null
}

function callbackRoute(p: Platform) {
  return {
    method: 'GET' as const,
    path: `/${p}/callback`,
    requireWrite: true,
    handler: async (request: Request, ctx: ExtensionContext) => {
      const url = new URL(request.url)
      const back = (result: string) => NextResponse.redirect(new URL(`${WORKSPACE}?${p}=${result}`, origin(request)))
      const code = url.searchParams.get('code')
      const state = url.searchParams.get('state')
      if (!code || !state) return back('avbrutet')
      try {
        const s = JSON.parse(open(state)) as { u: string; c: string; p: Platform; e: number }
        if (s.u !== ctx.userId || s.c !== ctx.companyId || s.p !== p || Date.now() > s.e) return back('ogiltigt')
      } catch {
        return back('ogiltigt')
      }
      try {
        const { secret, expiresAt } = await exchangeCode(p, origin(request), code)
        const connection: Connection = {
          secret_encrypted: seal(secret),
          expires_at: expiresAt,
          account: null,
          connected_at: new Date().toISOString(),
        }
        await ctx.settings.set(settingsKey(p), connection)
        return back('kopplat')
      } catch (err) {
        ctx.log.error(`${p} connect failed`, err)
        return back('fel')
      }
    },
  }
}

export const adCostsExtension: Extension = {
  id: 'ad-costs',
  name: 'Annonskostnader',
  version: '0.1.0',
  sector: 'general',
  apiRoutes: [
    {
      method: 'GET',
      path: '/status',
      handler: async (_request, ctx) => {
        const platforms = []
        for (const p of PLATFORMS) {
          const c = await readConnection(ctx, p)
          platforms.push({
            platform: p,
            configured: isConfigured(p),
            connected: Boolean(c),
            account: c?.account ?? null,
            expires_at: c?.expires_at ?? null,
          })
        }
        return NextResponse.json({ data: { platforms } })
      },
    },
    {
      method: 'POST',
      path: '/connect',
      requireWrite: true,
      handler: async (request, ctx) => {
        const p = platformOf(request)
        if (!p) return error('unknown_platform')
        if (!isConfigured(p)) return error('not_configured', 503)
        const state = seal(JSON.stringify({ u: ctx.userId, c: ctx.companyId, p, e: Date.now() + STATE_TTL_MS }))
        return NextResponse.json({ data: { url: consentUrl(p, origin(request), state) } })
      },
    },
    callbackRoute('google'),
    callbackRoute('meta'),
    {
      method: 'GET',
      path: '/accounts',
      handler: async (request, ctx) => {
        const p = platformOf(request)
        if (!p) return error('unknown_platform')
        const c = await readConnection(ctx, p)
        if (!c) return error('not_connected', 409)
        try {
          return NextResponse.json({ data: { accounts: await listAccounts(p, open(c.secret_encrypted)) } })
        } catch (err) {
          ctx.log.warn(`${p} accounts failed`, err)
          return error('provider_failed', 502)
        }
      },
    },
    {
      method: 'POST',
      path: '/account',
      requireWrite: true,
      handler: async (request, ctx) => {
        const p = platformOf(request)
        if (!p) return error('unknown_platform')
        const c = await readConnection(ctx, p)
        if (!c) return error('not_connected', 409)
        const body = (await request.json().catch(() => ({}))) as { id?: unknown }
        try {
          // Only an account the grant itself can see may be chosen.
          const account = (await listAccounts(p, open(c.secret_encrypted))).find((a) => a.id === body.id)
          if (!account) return error('unknown_account')
          await ctx.settings.set(settingsKey(p), { ...c, account })
          return NextResponse.json({ data: { account } })
        } catch (err) {
          ctx.log.warn(`${p} account choice failed`, err)
          return error('provider_failed', 502)
        }
      },
    },
    {
      method: 'POST',
      path: '/disconnect',
      requireWrite: true,
      handler: async (request, ctx) => {
        const p = platformOf(request)
        if (!p) return error('unknown_platform')
        await ctx.settings.clear(settingsKey(p))
        return NextResponse.json({ data: { ok: true } })
      },
    },
    {
      method: 'GET',
      path: '/costs',
      handler: async (request, ctx) => {
        let range
        try {
          range = monthRange(new URL(request.url).searchParams.get('month') ?? '')
        } catch {
          return error('invalid_month')
        }
        const costs: CampaignCost[] = []
        const failed: Platform[] = []
        for (const p of PLATFORMS) {
          const c = await readConnection(ctx, p)
          if (!c?.account) continue
          try {
            costs.push(...(await fetchCampaignCosts(p, open(c.secret_encrypted), c.account, range)))
          } catch (err) {
            ctx.log.warn(`${p} costs failed`, err)
            failed.push(p)
          }
        }
        return NextResponse.json({ data: { costs, failed } })
      },
    },
    {
      method: 'POST',
      path: '/propose',
      requireWrite: true,
      handler: async (request, ctx) => {
        const body = (await request.json().catch(() => ({}))) as { month?: unknown }
        let range
        try {
          range = monthRange(typeof body.month === 'string' ? body.month : '')
        } catch {
          return error('invalid_month')
        }
        const costs: CampaignCost[] = []
        for (const p of PLATFORMS) {
          const c = await readConnection(ctx, p)
          if (!c?.account) continue
          try {
            costs.push(...(await fetchCampaignCosts(p, open(c.secret_encrypted), c.account, range)))
          } catch (err) {
            ctx.log.warn(`${p} costs failed`, err)
            return error('provider_failed', 502)
          }
        }
        const { lines, total, skippedCurrencies } = buildAccrualLines(costs)
        if (total <= 0) return error('nothing_to_propose', 409)
        const periodId = await findFiscalPeriod(ctx.supabase, ctx.companyId, range.last)
        if (!periodId) return error('no_fiscal_period', 409)
        try {
          const entry = await createDraftEntry(ctx.supabase, ctx.companyId, ctx.userId, {
            fiscal_period_id: periodId,
            entry_date: range.last,
            description: `Upplupen annonskostnad ${range.first.slice(0, 7)}`,
            source_type: 'manual',
            notes: 'Förslag från Annonskostnader. Återförs när fakturan bokförs.',
            lines,
          })
          return NextResponse.json({ data: { id: entry.id, total, skipped_currencies: skippedCurrencies } })
        } catch (err) {
          ctx.log.error('propose failed', err)
          return error('propose_failed', 500)
        }
      },
    },
  ],
}
