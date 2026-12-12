import { describe, expect, it } from 'vitest'
import { buildAccrualLines, monthRange, type CampaignCost } from '../lib/costs'

const cost = (over: Partial<CampaignCost>): CampaignCost => ({
  platform: 'google',
  accountId: '1',
  accountName: 'Konto',
  currency: 'SEK',
  campaign: 'Sök',
  amount: 100,
  ...over,
})

describe('monthRange', () => {
  it('gives the first and last day, leap years included', () => {
    expect(monthRange('2026-11')).toEqual({ first: '2026-11-01', last: '2026-11-30' })
    expect(monthRange('2028-02')).toEqual({ first: '2028-02-01', last: '2028-02-29' })
  })
  it('refuses anything that is not YYYY-MM', () => {
    expect(() => monthRange('2026-13')).toThrow('invalid_month')
    expect(() => monthRange("2026-11' OR 1=1")).toThrow('invalid_month')
  })
})

describe('buildAccrualLines', () => {
  it('debits 5910 per campaign and credits 2990 with the total, balanced', () => {
    const { lines, total } = buildAccrualLines([
      cost({ campaign: 'Sök', amount: 1234.565 }),
      cost({ platform: 'meta', campaign: 'Reels', amount: 500 }),
    ])
    expect(total).toBe(1734.57)
    expect(lines.map((l) => l.account_number)).toEqual(['5910', '5910', '2990'])
    const debit = lines.reduce((s, l) => s + l.debit_amount, 0)
    const credit = lines.reduce((s, l) => s + l.credit_amount, 0)
    expect(Math.round(debit * 100)).toBe(Math.round(credit * 100))
    expect(lines[1].line_description).toBe('Meta: Reels')
  })
  it('leaves out other currencies and zero costs, and names the currencies', () => {
    const { lines, skippedCurrencies } = buildAccrualLines([
      cost({ currency: 'EUR', amount: 50 }),
      cost({ amount: 0 }),
    ])
    expect(lines).toEqual([])
    expect(skippedCurrencies).toEqual(['EUR'])
  })
})
