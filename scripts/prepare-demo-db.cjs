const path = require('node:path')
const fs = require('node:fs')
const { demoImei, id, invariant, now } = require('../server/domain.cjs')
const { nextEntityId } = require('../server/entity-ids.cjs')
const { hashPassword } = require('../server/passwords.cjs')
const { writeSnapshot } = require('../server/store.cjs')

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const productFields = ['id', 'legacyIds', 'name', 'brand', 'categoryId', 'image', 'price', 'oldPrice', 'msrp', 'rating', 'reviews', 'screen', 'chip', 'ram', 'storage', 'rom', 'camera', 'battery', 'charge', 'description', 'status', 'memory', 'displayCamera', 'batteryCharge', 'utilities', 'connection', 'design', 'inventoryMode']
const variantFields = ['id', 'legacyIds', 'color', 'storage', 'price', 'oldPrice', 'image', 'status', 'warrantyMonths', 'ram']
const pick = (value, fields) => Object.fromEntries(fields.filter(key => Object.hasOwn(value, key)).map(key => [key, value[key]]))

function prepareDemoDatabase(source, credentials) {
  const { adminUsername, adminEmail, adminPassword } = credentials
  if (source.inventoryMeta?.schemaVersion !== 2) throw new Error('Demo seed yêu cầu db.json đã có inventoryMeta.schemaVersion = 2')
  if (!Array.isArray(source.products) || !Array.isArray(source.devices)) throw new Error('db.json thiếu danh sách products hoặc devices')
  if (typeof adminUsername !== 'string' || !/^[A-Za-z0-9_.]{3,30}$/.test(adminUsername)) throw new Error('DEMO_ADMIN_USERNAME không hợp lệ')
  if (typeof adminEmail !== 'string' || !EMAIL.test(adminEmail)) throw new Error('DEMO_ADMIN_EMAIL cần là địa chỉ email hợp lệ')
  if (typeof adminPassword !== 'string' || adminPassword.length < 8 || adminPassword.length > 128) throw new Error('DEMO_ADMIN_PASSWORD cần từ 8 đến 128 ký tự')

  const timestamp = now(), usedImeis = new Set(source.devices.map(device => device.imei).filter(Boolean))
  const devices = source.devices.filter(device => device.status === 'available').map(device => ({
    id: id(),
    imei: demoImei(usedImeis),
    productId: String(device.productId),
    variantId: String(device.variantId),
    status: 'available',
    assignment: null,
    origin: 'demo_generated',
    receivedAt: timestamp,
    revision: 0,
    simulated: true
  }))
  const db = {
    users: [],
    categories: (source.categories || []).map(category => pick(category, ['id', 'legacyIds', 'name', 'description', 'image'])),
    products: source.products.map(product => ({
      ...pick(product, productFields),
      variants: (product.variants || []).map(variant => pick(variant, variantFields))
    })),
    orders: [],
    reviews: [],
    coupons: (source.coupons || []).map(coupon => pick(coupon, ['id', 'legacyIds', 'code', 'discount', 'discountType', 'status', 'description', 'startDate', 'endDate', 'minOrder'])),
    devices,
    warranties: [],
    warrantyClaims: [],
    inventoryOperations: [],
    inventoryMeta: {
      schemaVersion: 2,
      migratedAt: timestamp,
      imeiPolicy: 'one_per_device',
      generatedImeisAreSimulated: true,
      note: 'Public demo seed. User, order, review and historical inventory data are excluded.'
    },
    suppliers: [],
    purchaseReceipts: []
  }
  const adminUser = {
    id: nextEntityId(db),
    fullName: 'Admin',
    username: adminUsername,
    email: adminEmail.trim().toLowerCase(),
    password: hashPassword(adminPassword),
    phone: '0000000000',
    address: 'Demo',
    role: 'admin',
    status: 'active',
    createdAt: timestamp
  }
  db.users.push(adminUser)
  invariant(db)
  return db
}

if (require.main === module) {
  const root = path.resolve(__dirname, '..')
  const sourceFile = path.resolve(process.env.DEMO_SOURCE_FILE || path.join(root, 'db.json'))
  const outputFile = path.resolve(process.env.DB_FILE || process.env.DEMO_DB_FILE || path.join(root, 'db.demo.json'))
  if (sourceFile.toLowerCase() === outputFile.toLowerCase()) throw new Error('Demo output must not overwrite the source database')
  const credentials = {
    adminUsername: process.env.DEMO_ADMIN_USERNAME || 'admin',
    adminEmail: process.env.DEMO_ADMIN_EMAIL,
    adminPassword: process.env.DEMO_ADMIN_PASSWORD
  }
  const source = JSON.parse(fs.readFileSync(sourceFile, 'utf8'))
  const database = prepareDemoDatabase(source, credentials)
  writeSnapshot(outputFile, database)
  console.log(JSON.stringify({ output: path.basename(outputFile), products: database.products.length, devices: database.devices.length, orders: database.orders.length }))
}

module.exports = { prepareDemoDatabase }
