import type { CreateJournalEntryLineInput } from '@/types'

/** One campaign's cost for one month, in the ad account's own currency. */
export interface CampaignCost {
  platform: 'google' | 'meta'
  accountId: string
  accountName: string
  currency: string
  campaign: string
  amount: number
}

/** Account 5910 Annonsering, 2990 Övriga upplupna kostnader (BAS). */
export const AD_COST_ACCOUNT = '5910'
export const ACCRUED_COST_ACCOUNT = '2990'

const PLATFORM_LABEL = { google: 'Google Ads', meta: 'Meta' } as const

/** "2026-11" → { first: "2026-11-01", last: "2026-11-30" }. Throws on anything else. */
export function monthRange(month: string): { first: string; last: string } {
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month)
  if (!m) throw new Error('invalid_month')
  const year = Number(m[1])
  const mon = Number(m[2])
  const lastDay = new Date(Date.UTC(year, mon, 0)).getUTCDate()
  return { first: `${month}-01`, last: `${month}-${String(lastDay).padStart(2, '0')}` }
}

const round2 = (n: number) => Math.round(n * 100) / 100

/**
 * The lines of the accrual proposal: one debit on 5910 per campaign, one
 * credit on 2990 for the total. Only kronor: a foreign-currency account would
 * need a rate the books can defend, so it is left out and named instead.
 */
export function buildAccrualLines(costs: CampaignCost[]): {
  lines: CreateJournalEntryLineInput[]
  total: number
  skippedCurrencies: string[]
} {
  const sek = costs.filter((c) => c.currency === 'SEK' && round2(c.amount) > 0)
  const skippedCurrencies = [...new Set(costs.filter((c) => c.currency !== 'SEK').map((c) => c.currency))]
  const lines: CreateJournalEntryLineInput[] = sek.map((c) => ({
    account_number: AD_COST_ACCOUNT,
    debit_amount: round2(c.amount),
    credit_amount: 0,
    line_description: `${PLATFORM_LABEL[c.platform]}: ${c.campaign}`.slice(0, 200),
  }))
  const total = round2(lines.reduce((sum, l) => sum + l.debit_amount, 0))
  if (total > 0) {
    lines.push({
      account_number: ACCRUED_COST_ACCOUNT,
      debit_amount: 0,
      credit_amount: total,
      line_description: 'Upplupen annonskostnad',
    })
  }
  return { lines, total, skippedCurrencies }
}
