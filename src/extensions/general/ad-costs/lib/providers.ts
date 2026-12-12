import { buildGoogleConsentUrl, exchangeGoogleCode, refreshGoogleAccessToken } from '@/lib/auth/google-oauth'
import { fetchWithTimeout, OAUTH_TIMEOUT_MS } from '@/lib/http/fetch-with-timeout'
import type { CampaignCost } from './costs'

export type Platform = 'google' | 'meta'

export interface AdAccount {
  id: string
  name: string
  currency: string
}

const API_TIMEOUT = { timeoutMs: 20_000 }
const GOOGLE_ADS_API = 'https://googleads.googleapis.com/v23'
const GRAPH = 'https://graph.facebook.com/v23.0'

export function callbackUrl(origin: string, platform: Platform): string {
  return `${origin}/api/extensions/ext/ad-costs/${platform}/callback`
}

export function isConfigured(platform: Platform): boolean {
  return platform === 'google'
    ? Boolean(process.env.GOOGLE_ADS_CLIENT_ID && process.env.GOOGLE_ADS_CLIENT_SECRET && process.env.GOOGLE_ADS_DEVELOPER_TOKEN)
    : Boolean(process.env.META_APP_ID && process.env.META_APP_SECRET)
}

function googleClient(origin: string) {
  return {
    clientId: process.env.GOOGLE_ADS_CLIENT_ID ?? '',
    clientSecret: process.env.GOOGLE_ADS_CLIENT_SECRET ?? '',
    redirectUri: callbackUrl(origin, 'google'),
  }
}

export function consentUrl(platform: Platform, origin: string, state: string): string {
  if (platform === 'google') {
    return buildGoogleConsentUrl(googleClient(origin), { scope: 'https://www.googleapis.com/auth/adwords', state })
  }
  const params = new URLSearchParams({
    client_id: process.env.META_APP_ID ?? '',
    redirect_uri: callbackUrl(origin, 'meta'),
    state,
    scope: 'ads_read',
    response_type: 'code',
  })
  return `https://www.facebook.com/v23.0/dialog/oauth?${params.toString()}`
}

/** The long-lived secret to store: Google's refresh token, or Meta's 60-day user token. */
export async function exchangeCode(
  platform: Platform,
  origin: string,
  code: string,
): Promise<{ secret: string; expiresAt: string | null }> {
  if (platform === 'google') {
    const res = await exchangeGoogleCode(googleClient(origin), code, { timeoutMs: OAUTH_TIMEOUT_MS, description: 'Google Ads token exchange' })
    const json = (await res.json()) as { refresh_token?: string; error?: string }
    if (!res.ok || !json.refresh_token) throw new Error(`google_exchange_failed: ${json.error ?? res.status}`)
    return { secret: json.refresh_token, expiresAt: null }
  }
  const short = await metaGet<{ access_token: string }>('/oauth/access_token', {
    client_id: process.env.META_APP_ID ?? '',
    client_secret: process.env.META_APP_SECRET ?? '',
    redirect_uri: callbackUrl(origin, 'meta'),
    code,
  })
  const long = await metaGet<{ access_token: string; expires_in?: number }>('/oauth/access_token', {
    grant_type: 'fb_exchange_token',
    client_id: process.env.META_APP_ID ?? '',
    client_secret: process.env.META_APP_SECRET ?? '',
    fb_exchange_token: short.access_token,
  })
  const expiresAt = long.expires_in ? new Date(Date.now() + long.expires_in * 1000).toISOString() : null
  return { secret: long.access_token, expiresAt }
}

async function metaGet<T>(path: string, params: Record<string, string>): Promise<T> {
  const res = await fetchWithTimeout(`${GRAPH}${path}?${new URLSearchParams(params).toString()}`, { method: 'GET' }, { ...API_TIMEOUT, description: 'Meta Graph' })
  const json = (await res.json()) as T & { error?: { message?: string } }
  if (!res.ok) throw new Error(`meta_failed: ${json.error?.message ?? res.status}`)
  return json
}

async function googleAccessToken(refreshToken: string): Promise<string> {
  // The refresh leg sends no redirect_uri, so the origin is irrelevant here.
  const res = await refreshGoogleAccessToken(googleClient(''), refreshToken, { timeoutMs: OAUTH_TIMEOUT_MS, description: 'Google Ads token refresh' })
  const json = (await res.json()) as { access_token?: string; error?: string }
  if (!res.ok || !json.access_token) throw new Error(`google_refresh_failed: ${json.error ?? res.status}`)
  return json.access_token
}

async function googleSearch<T>(token: string, customerId: string, query: string): Promise<T[]> {
  const rows: T[] = []
  let pageToken: string | undefined
  do {
    const res = await fetchWithTimeout(
      `${GOOGLE_ADS_API}/customers/${customerId}/googleAds:search`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'developer-token': process.env.GOOGLE_ADS_DEVELOPER_TOKEN ?? '',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(pageToken ? { query, pageToken } : { query }),
      },
      { ...API_TIMEOUT, description: 'Google Ads search' },
    )
    const json = (await res.json()) as { results?: T[]; nextPageToken?: string; error?: { message?: string } }
    if (!res.ok) throw new Error(`google_ads_failed: ${json.error?.message ?? res.status}`)
    rows.push(...(json.results ?? []))
    pageToken = json.nextPageToken
  } while (pageToken)
  return rows
}

const onlyDigits = (id: string) => {
  if (!/^\d{6,12}$/.test(id)) throw new Error('invalid_account_id')
  return id
}

export async function listAccounts(platform: Platform, secret: string): Promise<AdAccount[]> {
  if (platform === 'meta') {
    const json = await metaGet<{ data: { account_id: string; name: string; currency: string }[] }>('/me/adaccounts', {
      access_token: secret,
      fields: 'account_id,name,currency',
      limit: '200',
    })
    return json.data.map((a) => ({ id: a.account_id, name: a.name, currency: a.currency }))
  }
  const token = await googleAccessToken(secret)
  const res = await fetchWithTimeout(
    `${GOOGLE_ADS_API}/customers:listAccessibleCustomers`,
    { method: 'GET', headers: { Authorization: `Bearer ${token}`, 'developer-token': process.env.GOOGLE_ADS_DEVELOPER_TOKEN ?? '' } },
    { ...API_TIMEOUT, description: 'Google Ads customers' },
  )
  const json = (await res.json()) as { resourceNames?: string[]; error?: { message?: string } }
  if (!res.ok) throw new Error(`google_ads_failed: ${json.error?.message ?? res.status}`)
  const accounts: AdAccount[] = []
  for (const name of json.resourceNames ?? []) {
    const id = name.replace('customers/', '')
    try {
      const [row] = await googleSearch<{ customer: { descriptiveName?: string; currencyCode: string; manager?: boolean } }>(
        token,
        onlyDigits(id),
        'SELECT customer.descriptive_name, customer.currency_code, customer.manager FROM customer',
      )
      // shortcut: manager (MCC) accounts carry no cost of their own and are skipped; reaching their clients needs login-customer-id, add when a byrå asks.
      if (row && !row.customer.manager) accounts.push({ id, name: row.customer.descriptiveName || id, currency: row.customer.currencyCode })
    } catch {
      // An account the grant can list but not read (cancelled, no access): leave it out.
    }
  }
  return accounts
}

export async function fetchCampaignCosts(
  platform: Platform,
  secret: string,
  account: AdAccount,
  range: { first: string; last: string },
): Promise<CampaignCost[]> {
  const id = onlyDigits(account.id)
  if (platform === 'meta') {
    const json = await metaGet<{ data: { campaign_name: string; spend: string }[] }>(`/act_${id}/insights`, {
      access_token: secret,
      level: 'campaign',
      fields: 'campaign_name,spend',
      time_range: JSON.stringify({ since: range.first, until: range.last }),
      limit: '500',
    })
    return json.data.map((r) => ({
      platform,
      accountId: id,
      accountName: account.name,
      currency: account.currency,
      campaign: r.campaign_name,
      amount: Number(r.spend),
    }))
  }
  const token = await googleAccessToken(secret)
  // range.first is built by monthRange and is always YYYY-MM-01, so it is safe inside the query.
  const rows = await googleSearch<{ campaign: { name: string }; metrics: { costMicros?: string } }>(
    token,
    id,
    `SELECT campaign.name, metrics.cost_micros FROM campaign WHERE segments.month = '${range.first}' AND metrics.cost_micros > 0`,
  )
  return rows.map((r) => ({
    platform,
    accountId: id,
    accountName: account.name,
    currency: account.currency,
    campaign: r.campaign.name,
    amount: Number(r.metrics.costMicros ?? 0) / 1_000_000,
  }))
}
