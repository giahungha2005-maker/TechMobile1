const configuredUrl = import.meta.env.VITE_API_URL
const localUrl = import.meta.env.DEV ? 'http://127.0.0.1:3000' : ''

export const apiBaseUrl = (configuredUrl || localUrl).replace(/\/+$/, '')

if (!apiBaseUrl) {
  throw new Error('Production build is missing VITE_API_URL')
}
