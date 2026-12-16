const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { migrate } = require('../scripts/migrate-imei.cjs')
const { createStore } = require('../server/store.cjs')
const { createApp } = require('../server/index.cjs')

test('combined server serves SPA routes and mounts API under /api', async t => {
  const staticDir = fs.mkdtempSync(path.join(os.tmpdir(), 'techmobile-static-'))
  const html = '<!doctype html><title>TechMobile fixture</title>'
  fs.writeFileSync(path.join(staticDir, 'index.html'), html)
  const { db } = migrate({ users: [], categories: [], products: [], orders: [], reviews: [], coupons: [] })
  const server = createApp(createStore(db), { staticDir }).listen(0, '127.0.0.1')
  await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject) })
  t.after(async () => {
    await new Promise(resolve => server.close(resolve))
    fs.rmSync(staticDir, { recursive: true, force: true })
  })
  const base = `http://127.0.0.1:${server.address().port}`

  const page = await fetch(`${base}/products`, { headers: { Accept: 'text/html' } })
  assert.equal(page.status, 200)
  assert.equal(await page.text(), html)

  const products = await fetch(`${base}/api/products`, { headers: { Accept: 'application/json' } })
  assert.equal(products.status, 200)
  assert.deepEqual(await products.json(), [])

  const health = await fetch(`${base}/api/health`)
  assert.equal(health.status, 200)
  assert.deepEqual(await health.json(), { status: 'ok' })
})
