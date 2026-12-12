'use client'

import { useEffect } from 'react'

/**
 * Loads public/arstid.js (season photo + falling snow/leaves, the Bmoore login standard shared with
 * MoodDo, OuiWill and the CRM). Inserted from a nonced chunk, so the strict CSP ('strict-dynamic') trusts it.
 */
export function Arstid() {
  useEffect(() => {
    if (document.querySelector('script[data-arstid-js]')) return
    const script = document.createElement('script')
    script.src = '/arstid.js'
    script.async = true
    script.dataset.arstidJs = ''
    document.head.appendChild(script)
  }, [])
  return null
}
