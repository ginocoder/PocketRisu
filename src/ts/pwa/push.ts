import { forageStorage } from '../globalApi.svelte'

export async function pushRequest(path: string, init: RequestInit = {}) {
    const headers = new Headers(init.headers)
    headers.set('risu-auth', await forageStorage.createAuth())
    headers.set('content-type', 'application/json')
    const response = await fetch('/api/push/' + path, { ...init, headers })
    if (!response.ok) throw Error(`Push settings request failed (${response.status})`)
    return response.json()
}

export function applicationServerKey(key: string): Uint8Array<ArrayBuffer> {
    const bytes = atob(key.replace(/-/g, '+').replace(/_/g, '/'))
    return Uint8Array.from(bytes, char => char.charCodeAt(0))
}

export async function registerAppWorker() {
    if (!window.isSecureContext || !('serviceWorker' in navigator)) return null
    return navigator.serviceWorker.register('/sw.js', { scope: '/' })
}
