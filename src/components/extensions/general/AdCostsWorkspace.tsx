'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { Button } from '@/components/ui/button'
import { PageHeader } from '@/components/ui/page-header'
import { useToast } from '@/components/ui/use-toast'

type Platform = 'google' | 'meta'
interface Account { id: string; name: string; currency: string }
interface PlatformStatus { platform: Platform; configured: boolean; connected: boolean; account: Account | null; expires_at: string | null }
interface Cost { platform: Platform; accountName: string; currency: string; campaign: string; amount: number }

const BASE = '/api/extensions/ext/ad-costs'
const LABEL: Record<Platform, string> = { google: 'Google Ads', meta: 'Meta (Facebook och Instagram)' }
const ERRORS: Record<string, string> = {
  not_configured: 'Kopplingen är inte uppsatt på den här servern än.',
  provider_failed: 'Annonskontot svarade inte. Försök igen om en stund.',
  nothing_to_propose: 'Det finns ingen kostnad i kronor för månaden.',
  no_fiscal_period: 'Det finns inget räkenskapsår för månaden.',
  unknown_account: 'Kontot hittades inte.',
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${path}`, { ...init, headers: { 'Content-Type': 'application/json' } })
  const json = (await res.json().catch(() => ({}))) as { data?: T; error?: { code?: string } | string }
  if (!res.ok || json.data === undefined) {
    const code = typeof json.error === 'string' ? json.error : json.error?.code
    throw new Error(ERRORS[code ?? ''] ?? 'Något gick fel.')
  }
  return json.data
}

const lastMonth = () => {
  const d = new Date()
  d.setDate(1)
  d.setMonth(d.getMonth() - 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}
const kr = (n: number, currency: string) =>
  new Intl.NumberFormat('sv-SE', { style: 'currency', currency, maximumFractionDigits: 2 }).format(n)

export default function AdCostsWorkspace() {
  const { toast } = useToast()
  const [status, setStatus] = useState<PlatformStatus[] | null>(null)
  const [accounts, setAccounts] = useState<Partial<Record<Platform, Account[]>>>({})
  const [month, setMonth] = useState(lastMonth)
  const [costs, setCosts] = useState<Cost[] | null>(null)
  const [busy, setBusy] = useState(false)

  const fail = useCallback((err: unknown) => toast({ title: err instanceof Error ? err.message : 'Något gick fel.', variant: 'destructive' }), [toast])

  const load = useCallback(async () => {
    try {
      const { platforms } = await call<{ platforms: PlatformStatus[] }>('/status')
      setStatus(platforms)
      for (const p of platforms) {
        if (p.connected && !p.account) {
          const { accounts: list } = await call<{ accounts: Account[] }>(`/accounts?platform=${p.platform}`)
          setAccounts((a) => ({ ...a, [p.platform]: list }))
        }
      }
    } catch (err) {
      fail(err)
    }
  }, [fail])

  useEffect(() => {
    void load()
  }, [load])

  const connect = async (p: Platform) => {
    try {
      const { url } = await call<{ url: string }>(`/connect?platform=${p}`, { method: 'POST' })
      window.location.href = url
    } catch (err) {
      fail(err)
    }
  }
  const choose = async (p: Platform, id: string) => {
    try {
      await call(`/account?platform=${p}`, { method: 'POST', body: JSON.stringify({ id }) })
      await load()
    } catch (err) {
      fail(err)
    }
  }
  const disconnect = async (p: Platform) => {
    await call(`/disconnect?platform=${p}`, { method: 'POST' }).catch(fail)
    setAccounts((a) => ({ ...a, [p]: undefined }))
    await load()
  }
  const fetchCosts = async () => {
    setBusy(true)
    try {
      const data = await call<{ costs: Cost[]; failed: Platform[] }>(`/costs?month=${month}`)
      setCosts(data.costs)
      if (data.failed.length) toast({ title: `${data.failed.map((p) => LABEL[p]).join(' och ')} svarade inte.`, variant: 'destructive' })
    } catch (err) {
      fail(err)
    } finally {
      setBusy(false)
    }
  }
  const propose = async () => {
    setBusy(true)
    try {
      const r = await call<{ total: number; skipped_currencies: string[] }>('/propose', { method: 'POST', body: JSON.stringify({ month }) })
      const skipped = r.skipped_currencies.length ? ` Konton i ${r.skipped_currencies.join(', ')} är inte med.` : ''
      toast({ title: `Utkast skapat på ${kr(r.total, 'SEK')}. Granska det under Bokföring innan det bokförs.${skipped}` })
    } catch (err) {
      fail(err)
    } finally {
      setBusy(false)
    }
  }

  const anyAccount = status?.some((s) => s.account)
  const total = (costs ?? []).filter((c) => c.currency === 'SEK').reduce((s, c) => s + c.amount, 0)

  return (
    <div className="mx-auto w-full max-w-4xl space-y-8 p-4 sm:p-6">
      <PageHeader title="Annonskostnader" description="Kostnaden i Google Ads och Meta per kampanj och månad. Läsbehörighet, inget ändras i annonskontona." />

      <section aria-labelledby="ad-accounts" className="space-y-3">
        <h2 id="ad-accounts" className="text-sm font-medium text-muted-foreground">Annonskonton</h2>
        <ul className="divide-y rounded-lg border">
          {(status ?? []).map((s) => (
            <li key={s.platform} className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <p className="font-medium">{LABEL[s.platform]}</p>
                <p className="text-sm text-muted-foreground">
                  {!s.configured
                    ? 'Inte uppsatt på servern än.'
                    : s.account
                      ? `${s.account.name} (${s.account.currency})`
                      : s.connected
                        ? 'Välj vilket annonskonto som hör till bolaget.'
                        : 'Inte kopplat.'}
                  {s.expires_at && ` Kopplingen gäller till ${new Date(s.expires_at).toLocaleDateString('sv-SE')}.`}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                {s.connected && !s.account && (accounts[s.platform] ?? []).length > 0 && (
                  <select
                    aria-label={`Annonskonto i ${LABEL[s.platform]}`}
                    className="h-9 rounded-md border bg-control px-2 text-sm"
                    defaultValue=""
                    onChange={(e) => e.target.value && void choose(s.platform, e.target.value)}
                  >
                    <option value="" disabled>Välj konto</option>
                    {(accounts[s.platform] ?? []).map((a) => (
                      <option key={a.id} value={a.id}>{a.name} ({a.currency})</option>
                    ))}
                  </select>
                )}
                {s.connected ? (
                  <Button variant="ghost" size="sm" onClick={() => void disconnect(s.platform)}>Koppla från</Button>
                ) : (
                  <Button size="sm" disabled={!s.configured} onClick={() => void connect(s.platform)}>Koppla</Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      </section>

      {anyAccount && (
        <section aria-labelledby="ad-month" className="space-y-4">
          <div className="flex flex-wrap items-end gap-3">
            <div className="flex flex-col gap-1">
              <label id="ad-month" htmlFor="ad-month-input" className="text-sm font-medium text-muted-foreground">Månad</label>
              <input id="ad-month-input" type="month" value={month} onChange={(e) => setMonth(e.target.value)} className="h-9 rounded-md border bg-control px-2 text-sm" />
            </div>
            <Button variant="outline" disabled={busy} onClick={() => void fetchCosts()}>Hämta kostnader</Button>
            <Button disabled={busy || !costs?.length} onClick={() => void propose()}>Skapa utkast till verifikat</Button>
          </div>
          {costs && (
            costs.length === 0 ? (
              <p className="text-sm text-muted-foreground">Ingen annonskostnad för månaden.</p>
            ) : (
              <div className="overflow-x-auto rounded-lg border">
                <table className="w-full text-sm">
                  <thead className="text-left text-muted-foreground">
                    <tr><th className="p-3 font-medium">Kampanj</th><th className="p-3 font-medium">Kanal</th><th className="p-3 text-right font-medium">Kostnad</th></tr>
                  </thead>
                  <tbody className="divide-y">
                    {costs.map((c, i) => (
                      <tr key={`${c.platform}-${c.campaign}-${i}`}>
                        <td className="p-3">{c.campaign}</td>
                        <td className="p-3 text-muted-foreground">{c.platform === 'google' ? 'Google Ads' : 'Meta'}</td>
                        <td className="p-3 text-right tabular-nums">{kr(c.amount, c.currency)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t font-medium"><td className="p-3" colSpan={2}>Summa i kronor</td><td className="p-3 text-right tabular-nums">{kr(total, 'SEK')}</td></tr>
                  </tfoot>
                </table>
              </div>
            )
          )}
          <p className="text-sm text-muted-foreground">
            Utkastet bokar kostnaden på 5910 Annonsering mot 2990 Upplupna kostnader på månadens sista dag. Det bokförs först när du godkänner det under{' '}
            <Link href="/bookkeeping" className="underline">Bokföring</Link>.
          </p>
        </section>
      )}
    </div>
  )
}
