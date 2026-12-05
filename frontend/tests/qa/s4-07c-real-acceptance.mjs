/**
 * S4-07-C Reusable QA-Only Real Full-Stack Acceptance Driver.
 *
 * Speaks Backend Private Protocol v1 over stdin/stdout (newline-delimited JSON).
 * NEVER imported by frontend/src/, NEVER bundled into production builds.
 * NEVER logs credentials, JWTs, bootstrap frames, or auth responses.
 */

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const FRONTEND_DIR = path.resolve(__dirname, '..', '..')
const VITE_BIN = path.join(
  FRONTEND_DIR,
  'node_modules',
  'vite',
  'bin',
  'vite.js',
)

// Restore Windows env vars stripped by JVM ProcessBuilder so Playwright finds Chromium cleanly.
if (process.platform === 'win32') {
  const userProfile = process.env.USERPROFILE || process.env.HOME || ''
  if (!process.env.LOCALAPPDATA && userProfile) {
    process.env.LOCALAPPDATA = path.join(userProfile, 'AppData', 'Local')
  }
  if (!process.env.APPDATA && userProfile) {
    process.env.APPDATA = path.join(userProfile, 'AppData', 'Roaming')
  }
  if (!process.env.ComSpec && process.env.SystemRoot) {
    process.env.ComSpec = path.join(
      process.env.SystemRoot,
      'System32',
      'cmd.exe',
    )
  }
}

const require = createRequire(path.join(FRONTEND_DIR, 'package.json'))
const { chromium } = require('playwright')

function parseArgs(argv) {
  let scenario = 's1'
  let reportPath = ''
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--scenario' && argv[i + 1]) {
      scenario = argv[i + 1]
      i += 1
    } else if (argv[i] === '--report' && argv[i + 1]) {
      reportPath = argv[i + 1]
      i += 1
    }
  }
  return { scenario, reportPath }
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(`ASSERTION_FAILED: ${message}`)
  }
}

function sanitizeErrorMessage(err) {
  const raw = err instanceof Error ? err.message : String(err)
  return raw
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+/g, '[REDACTED_EMAIL]')
    .slice(0, 1000)
}

function toVnDate(isoUtc) {
  const ms = Date.parse(isoUtc) + 7 * 3600_000
  return new Date(ms).toISOString().slice(0, 10)
}

function toVnTimeLabel(isoUtc) {
  const startMs = Date.parse(isoUtc) + 7 * 3600_000
  const endMs = startMs + 30 * 60_000
  const s = new Date(startMs).toISOString().slice(11, 16)
  const e = new Date(endMs).toISOString().slice(11, 16)
  return `${s} - ${e}`
}

async function sleep(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms))
}

class ProtocolClient {
  constructor() {
    this.rl = readline.createInterface({
      input: process.stdin,
      crlfDelay: Infinity,
    })
    this.queue = []
    this.waiters = []
    this.closed = false
    this.seq = 0
    this.rl.on('line', (line) => {
      if (this.waiters.length > 0) {
        const resolve = this.waiters.shift()
        resolve(line)
      } else {
        this.queue.push(line)
      }
    })
    this.rl.on('close', () => {
      this.closed = true
      while (this.waiters.length > 0) {
        const resolve = this.waiters.shift()
        resolve(null)
      }
    })
  }

  async nextLine() {
    if (this.queue.length > 0) return this.queue.shift()
    if (this.closed) return null
    return await new Promise((resolve) => this.waiters.push(resolve))
  }

  async readBootstrap() {
    const raw = await this.nextLine()
    assert(raw !== null, 'Missing bootstrap frame on stdin')
    const data = JSON.parse(raw)
    assert(data.protocol === 1, `Expected protocol=1, got ${data.protocol}`)
    return data
  }

  async send(op, payload = {}) {
    this.seq += 1
    const id = String(this.seq)
    const frame = JSON.stringify({ id, op, ...payload })
    assert(
      Buffer.byteLength(frame, 'utf8') < 16384,
      `Frame ${id} exceeds 16 KiB limit`,
    )
    process.stdout.write(`${frame}\n`)
    const raw = await this.nextLine()
    assert(raw !== null, `No reply received for command ${id} (${op})`)
    const reply = JSON.parse(raw)
    assert(
      reply.id === id && reply.ok === true,
      `Command ${op} (#${id}) failed`,
    )
    return reply.data
  }

  close() {
    this.rl.close()
  }
}

class ViteManager {
  constructor(baseUrl) {
    this.baseUrl = baseUrl
    this.proc = null
  }

  async start(flags = {}) {
    await this.stop()
    const env = {
      ...process.env,
      VITE_API_BASE_URL: this.baseUrl,
      VITE_CHECKOUT_ENABLED: String(flags.checkout ?? true),
      VITE_PAYMENT_ENABLED: String(flags.payment ?? true),
      VITE_FINANCE_ENABLED: String(flags.finance ?? true),
      VITE_AUTH_MOCK: 'false',
      VITE_CHECKOUT_MOCK: 'false',
      VITE_PAYMENT_MOCK: 'false',
      VITE_FINANCE_MOCK: 'false',
      VITE_SERVICE_CATALOG_MOCK: 'false',
      VITE_DIRECTORY_MOCK: 'false',
      VITE_BOOKING_MOCK: 'false',
      VITE_SCHEDULE_MOCK: 'false',
      VITE_PATIENT_MOCK: 'false',
      VITE_PRESCRIPTION_MOCK: 'false',
      VITE_HISTORY_MOCK: 'false',
      VITE_GOOGLE_CLIENT_ID: '',
    }
    this.proc = spawn(
      process.execPath,
      [VITE_BIN, '--host', 'localhost', '--port', '5173', '--strictPort'],
      {
        cwd: FRONTEND_DIR,
        env,
        stdio: 'ignore',
        windowsHide: true,
      },
    )
    const deadline = Date.now() + 30_000
    while (Date.now() < deadline) {
      if (this.proc.exitCode !== null) {
        throw new Error(
          `Vite exited prematurely with code ${this.proc.exitCode}`,
        )
      }
      try {
        const res = await fetch('http://localhost:5173/login')
        if (res.status === 200) return
      } catch {
        // Still booting
      }
      await sleep(250)
    }
    throw new Error('Timed out waiting for Vite at http://localhost:5173')
  }

  async stop() {
    if (!this.proc) return
    const proc = this.proc
    this.proc = null
    if (proc.exitCode === null) {
      proc.kill('SIGTERM')
      const deadline = Date.now() + 5000
      while (proc.exitCode === null && Date.now() < deadline) {
        await sleep(100)
      }
      if (proc.exitCode === null) {
        try {
          proc.kill('SIGKILL')
        } catch {
          // Already terminated
        }
      }
    }
  }
}

class ApiClient {
  constructor(bootstrap) {
    this.baseUrl = bootstrap.baseUrl
    this.accounts = bootstrap.accounts
    this.tokens = {}
    this.loginCount = 0
  }

  async loginRoles(roles) {
    for (const role of roles) {
      const account = this.accounts[role]
      assert(Boolean(account), `Missing bootstrap account for role ${role}`)
      const data = await this.req('POST', '/auth/login', account, null, 200)
      this.tokens[role] = data.accessToken
      this.loginCount += 1
    }
  }

  setToken(alias, token) {
    this.tokens[alias] = token
  }

  async req(
    method,
    apiPath,
    body = null,
    role = 'PATIENT',
    expectedStatus = 200,
    expectedCode = null,
  ) {
    const headers = { Accept: 'application/json' }
    if (body !== null) headers['Content-Type'] = 'application/json'
    if (role) {
      const tok = this.tokens[role]
      assert(Boolean(tok), `No in-memory JWT cached for role ${role}`)
      headers.Authorization = `Bearer ${tok}`
    }
    const res = await fetch(`${this.baseUrl}/api/v1${apiPath}`, {
      method,
      headers,
      body: body === null ? undefined : JSON.stringify(body),
    })
    const text = await res.text()
    const json = text ? JSON.parse(text) : {}
    if (expectedStatus !== null) {
      assert(
        res.status === expectedStatus,
        `HTTP ${method} ${apiPath} (role=${role ?? 'ANON'}): expected ${expectedStatus}, got ${res.status} (code=${json.code ?? 'none'})`,
      )
    }
    if (expectedCode) {
      assert(
        json.code === expectedCode,
        `HTTP ${method} ${apiPath}: expected code ${expectedCode}, got ${json.code ?? 'none'}`,
      )
    }
    return expectedStatus !== null && expectedStatus >= 400
      ? { status: res.status, code: json.code ?? null }
      : json.data
  }
}

async function openBrowserContext(browser) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
  })
  const page = await context.newPage()
  const pageErrors = []
  const consoleErrors = []
  const failedRequests = []
  page.on('pageerror', (err) => pageErrors.push(sanitizeErrorMessage(err)))
  page.on('console', (msg) => {
    if (
      msg.type() === 'error' &&
      !/^Failed to load resource:/.test(msg.text())
    ) {
      consoleErrors.push(sanitizeErrorMessage(msg.text()))
    }
  })
  page.on('requestfailed', (req) => {
    failedRequests.push(
      `${req.method()} ${new URL(req.url()).pathname} -> ${req.failure()?.errorText ?? 'failed'}`,
    )
  })
  page.on('response', (res) => {
    if (res.status() >= 400 && !res.url().includes('/auth/')) {
      failedRequests.push(
        `${res.request().method()} ${new URL(res.url()).pathname} -> ${res.status()}`,
      )
    }
  })
  return { context, page, pageErrors, consoleErrors, failedRequests }
}

async function capturePageDiagnostic(page, extras = {}) {
  try {
    const diag = await page.evaluate(() => ({
      url: window.location.pathname,
      h1: document.querySelector('h1')?.textContent?.trim() ?? '',
      alerts: Array.from(document.querySelectorAll('[role="alert"]')).map(
        (el) => el.textContent?.trim()?.slice(0, 200),
      ),
      listItemsCount: document.querySelectorAll('li').length,
      bodySnippet:
        document.querySelector('main')?.textContent?.trim()?.slice(0, 300) ??
        '',
    }))
    return { ...diag, ...extras }
  } catch {
    return extras
  }
}

async function loginInBrowser(page, account) {
  await page.goto('http://localhost:5173/login', { waitUntil: 'networkidle' })
  await page
    .getByRole('heading', { name: 'Chào mừng trở lại', level: 1 })
    .waitFor({ timeout: 15_000 })
  await page.getByLabel('Email').fill(account.email)
  await page.locator('input[type="password"]').fill(account.password)
  await page.getByRole('button', { name: 'Đăng nhập' }).click()
  await page.waitForURL((url) => !url.pathname.endsWith('/login'), {
    timeout: 15_000,
  })
}

async function navigateSpa(page, targetPath) {
  await page.evaluate((p) => {
    window.history.pushState(null, '', p)
    window.dispatchEvent(new PopStateEvent('popstate'))
  }, targetPath)
}

async function assertCleanStorage(page) {
  const keys = await page.evaluate(() => ({
    local: Object.keys(window.localStorage),
    session: Object.keys(window.sessionStorage),
  }))
  assert(
    keys.session.length === 0,
    `Expected empty sessionStorage, got ${keys.session.join(',')}`,
  )
  assert(
    keys.local.every((k) => k === 'clinic-theme'),
    `Unexpected localStorage keys: ${keys.local.join(',')}`,
  )
  return keys
}

async function selectWizardToStep4(page, serviceCode, slotIsoUtc) {
  await navigateSpa(page, '/booking')
  const card = page
    .getByRole('listitem')
    .filter({ has: page.getByText(serviceCode, { exact: true }) })
  await card.waitFor({ state: 'visible', timeout: 15_000 })
  await card.getByRole('button', { name: 'Chọn dịch vụ này' }).click()

  const doctorBtn = page.getByRole('button', { name: 'Chọn bác sĩ' }).first()
  await doctorBtn.waitFor({ state: 'visible', timeout: 15_000 })
  await doctorBtn.click()

  const dateInput = page.locator('#checkout-date')
  await dateInput.waitFor({ state: 'visible', timeout: 15_000 })
  await dateInput.fill(toVnDate(slotIsoUtc))

  const slotLabel = toVnTimeLabel(slotIsoUtc)
  const slotBtn = page.getByRole('button', { name: slotLabel, exact: true })
  await slotBtn.waitFor({ state: 'visible', timeout: 15_000 })
  await slotBtn.click()
  await page
    .getByRole('heading', { name: 'Xác nhận lịch khám' })
    .waitFor({ state: 'visible', timeout: 15_000 })
}

async function patchService(api, serviceId, patch) {
  const current = await api.req(
    'GET',
    `/medical-services/${serviceId}`,
    null,
    'ADMIN',
    200,
  )
  return await api.req(
    'PATCH',
    `/medical-services/${serviceId}`,
    { expectedVersion: current.version, ...patch },
    'ADMIN',
    200,
  )
}

// ============================================================================
// SESSION 1: FINAL-INT01, FINAL-INT02 (Durable Price), FINAL-INT03 (Idempotency), FINAL-INT04 (Exact Settlement)
// ============================================================================
async function runScenarioS1({
  bootstrap,
  proto,
  vite,
  browser,
  api,
  evidence,
}) {
  await vite.start({ checkout: true, payment: true, finance: true })
  await api.loginRoles(['ADMIN', 'PATIENT'])

  const { context, page, pageErrors, consoleErrors, failedRequests } =
    await openBrowserContext(browser)
  try {
    await loginInBrowser(page, bootstrap.accounts.PATIENT)

    // --- FINAL-INT02.1: Stale price + decline (no appointment/order created) ---
    await selectWizardToStep4(page, 'CO_SVC_1', bootstrap.slots[0].startAt)
    const beforeList1 = await api.req(
      'GET',
      '/appointments?page=0&size=20',
      null,
      'PATIENT',
      200,
    )
    await patchService(api, bootstrap.medicalServiceId, {
      priceVnd: '350000',
      depositVnd: '70000',
    })
    await page
      .getByRole('button', { name: 'Tạo phiên giữ chỗ & Tiếp tục' })
      .click()
    const pricePanel = page.getByTestId('checkout-price-changed-panel')
    await pricePanel.waitFor({ state: 'visible', timeout: 15_000 })
    const panelText1 = await pricePanel.innerText()
    assert(
      panelText1.includes('300.000') &&
        panelText1.includes('350.000') &&
        panelText1.includes('50.000') &&
        panelText1.includes('70.000'),
      'Price comparison panel missing old/new price or deposit values',
    )
    const after409List = await api.req(
      'GET',
      '/appointments?page=0&size=20',
      null,
      'PATIENT',
      200,
    )
    assert(
      after409List.totalElements === beforeList1.totalElements,
      '409 CHECKOUT_PRICE_CHANGED must not create any appointment',
    )
    await pricePanel
      .getByRole('button', { name: 'Hủy & chọn dịch vụ khác' })
      .click()
    await page
      .locator('#checkout-service-search')
      .waitFor({ state: 'visible', timeout: 15_000 })
    const afterDeclineList = await api.req(
      'GET',
      '/appointments?page=0&size=20',
      null,
      'PATIENT',
      200,
    )
    assert(
      afterDeclineList.totalElements === beforeList1.totalElements,
      'Declining updated price must not create any appointment',
    )

    // --- FINAL-INT02.2: Price-only change (350k/70k -> 380k/70k) + explicit reconfirmation ---
    evidence.milestone = 'FINAL-INT02.2'
    await selectWizardToStep4(page, 'CO_SVC_1', bootstrap.slots[0].startAt)
    await patchService(api, bootstrap.medicalServiceId, { priceVnd: '380000' })
    await page
      .getByRole('button', { name: 'Tạo phiên giữ chỗ & Tiếp tục' })
      .click()
    await pricePanel.waitFor({ state: 'visible', timeout: 15_000 })
    const priceOnlyText = await pricePanel.innerText()
    assert(
      priceOnlyText.includes('350.000') && priceOnlyText.includes('380.000'),
      'Price-only diff missing',
    )
    await pricePanel.locator('#checkout-price-reconfirm').check()
    await pricePanel
      .getByRole('button', { name: 'Xác nhận giá mới & tiếp tục đặt lịch' })
      .click()
    await page.waitForURL(/\/booking\/checkout\/\d+$/, { timeout: 15_000 })
    await page
      .getByRole('heading', { name: 'Đang giữ chỗ — Thanh toán đặt cọc' })
      .waitFor({ state: 'visible', timeout: 15_000 })
    const priceOnlyApptId = page.url().split('/').pop()
    const priceOnlySnap = await api.req(
      'GET',
      `/appointment-checkouts/${priceOnlyApptId}`,
      null,
      'PATIENT',
      200,
    )
    assert(
      priceOnlySnap.priceVnd === '380000' &&
        priceOnlySnap.depositVnd === '70000' &&
        priceOnlySnap.status === 'AWAITING_PAYMENT',
      'Reconfirmed price-only snapshot mismatch',
    )

    // --- FINAL-INT02.3: Deposit-only change (380k/70k -> 380k/90k) via real browser ---
    evidence.milestone = 'FINAL-INT02.3'
    await selectWizardToStep4(page, 'CO_SVC_1', bootstrap.slots[1].startAt)
    await patchService(api, bootstrap.medicalServiceId, { depositVnd: '90000' })
    await page
      .getByRole('button', { name: 'Tạo phiên giữ chỗ & Tiếp tục' })
      .click()
    await pricePanel.waitFor({ state: 'visible', timeout: 15_000 })
    await pricePanel.locator('#checkout-price-reconfirm').check()
    await pricePanel
      .getByRole('button', { name: 'Xác nhận giá mới & tiếp tục đặt lịch' })
      .click()
    await page.waitForURL(/\/booking\/checkout\/\d+$/, { timeout: 15_000 })
    await page
      .getByRole('heading', { name: 'Đang giữ chỗ — Thanh toán đặt cọc' })
      .waitFor({ state: 'visible', timeout: 15_000 })
    const depositOnlyApptId = page.url().split('/').pop()
    const depositOnlySnap = await api.req(
      'GET',
      `/appointment-checkouts/${depositOnlyApptId}`,
      null,
      'PATIENT',
      200,
    )
    assert(
      depositOnlySnap.priceVnd === '380000' &&
        depositOnlySnap.depositVnd === '90000',
      'Reconfirmed deposit-only snapshot mismatch',
    )

    // --- FINAL-INT02.4: Zero -> Positive deposit (CO_SVC_2: 300k/0 -> 300k/40k) ---
    evidence.milestone = 'FINAL-INT02.4'
    await selectWizardToStep4(page, 'CO_SVC_2', bootstrap.slots[2].startAt)
    await patchService(api, bootstrap.zeroDepositServiceId, {
      depositVnd: '40000',
    })
    await page.getByRole('button', { name: 'Xác nhận đặt lịch khám' }).click()
    await pricePanel.waitFor({ state: 'visible', timeout: 15_000 })
    const zeroToPosText = await pricePanel.innerText()
    assert(
      zeroToPosText.includes('40.000') &&
        zeroToPosText.includes('Chờ thanh toán'),
      'Zero->positive transition banner missing',
    )
    await pricePanel.locator('#checkout-price-reconfirm').check()
    await pricePanel
      .getByRole('button', { name: 'Xác nhận giá mới & tiếp tục đặt lịch' })
      .click()
    await page.waitForURL(/\/booking\/checkout\/\d+$/, { timeout: 15_000 })
    await page
      .getByRole('heading', { name: 'Đang giữ chỗ — Thanh toán đặt cọc' })
      .waitFor({ state: 'visible', timeout: 15_000 })
    const zeroToPosApptId = page.url().split('/').pop()
    const zeroToPosSnap = await api.req(
      'GET',
      `/appointment-checkouts/${zeroToPosApptId}`,
      null,
      'PATIENT',
      200,
    )
    assert(
      zeroToPosSnap.depositVnd === '40000' &&
        zeroToPosSnap.status === 'AWAITING_PAYMENT',
      'Zero->positive must create AWAITING_PAYMENT checkout',
    )

    // --- FINAL-INT02.5: Positive -> Zero deposit (CO_SVC_2: 300k/40k -> 300k/0) ---
    evidence.milestone = 'FINAL-INT02.5'
    await selectWizardToStep4(page, 'CO_SVC_2', bootstrap.slots[3].startAt)
    await patchService(api, bootstrap.zeroDepositServiceId, { depositVnd: '0' })
    await page
      .getByRole('button', { name: 'Tạo phiên giữ chỗ & Tiếp tục' })
      .click()
    await pricePanel.waitFor({ state: 'visible', timeout: 15_000 })
    const posToZeroText = await pricePanel.innerText()
    assert(
      posToZeroText.includes('Chờ xác nhận'),
      'Positive->zero transition notice missing',
    )
    await pricePanel.locator('#checkout-price-reconfirm').check()
    await pricePanel
      .getByRole('button', { name: 'Xác nhận giá mới & tiếp tục đặt lịch' })
      .click()
    await page.waitForURL(/\/booking\/checkout\/\d+$/, { timeout: 15_000 })
    await page
      .getByRole('heading', { name: 'Đặt lịch thành công' })
      .waitFor({ state: 'visible', timeout: 15_000 })
    const posToZeroApptId = page.url().split('/').pop()
    const posToZeroSnap = await api.req(
      'GET',
      `/appointment-checkouts/${posToZeroApptId}`,
      null,
      'PATIENT',
      200,
    )
    assert(
      posToZeroSnap.depositVnd === '0' &&
        posToZeroSnap.status === 'PENDING' &&
        posToZeroSnap.holdExpiresAt === null,
      'Positive->zero must create PENDING appointment with null holdExpiresAt',
    )

    // Restore CO_SVC_1 to 300000/50000 for FINAL-INT04 Exact Settlement & FINAL-INT03 Idempotency
    await patchService(api, bootstrap.medicalServiceId, {
      priceVnd: '300000',
      depositVnd: '50000',
    })

    // --- FINAL-INT04: Exact Payment Settlement via Real Browser Polling ---
    await selectWizardToStep4(page, 'CO_SVC_1', bootstrap.slots[4].startAt)
    await page
      .getByRole('button', { name: 'Tạo phiên giữ chỗ & Tiếp tục' })
      .click()
    await page.waitForURL(/\/booking\/checkout\/\d+$/, { timeout: 15_000 })
    const settleApptId = page.url().split('/').pop()
    await page
      .getByRole('heading', { name: 'Đang giữ chỗ — Thanh toán đặt cọc' })
      .waitFor({ state: 'visible', timeout: 15_000 })

    // Drive PaymentWorker to prepare MOCK QR link -> UI polling displays MOCK QR!
    const prepared = await proto.send('prepare', {
      appointmentId: settleApptId,
    })
    assert(
      prepared.paymentStatus === 'PENDING' &&
        prepared.appointmentStatus === 'AWAITING_PAYMENT',
      'Prepare must keep PENDING / AWAITING_PAYMENT',
    )
    await page
      .getByTestId('payment-qr-surface')
      .waitFor({ state: 'visible', timeout: 20_000 })
    await page
      .getByText('Thanh toán mô phỏng', { exact: true })
      .first()
      .waitFor({ state: 'visible', timeout: 10_000 })

    // Credit exact 50000 VND via Private Protocol -> await authoritative PAID/PENDING -> FE polling auto-updates!
    const settled = await proto.send('transfer', {
      appointmentId: settleApptId,
      amountVnd: '50000',
      reference: 'synthetic-s1-exact-50k',
    })
    const awaited = await proto.send('await', {
      appointmentId: settleApptId,
      paymentStatus: 'PAID',
      appointmentStatus: 'PENDING',
    })
    assert(
      awaited.paymentStatus === 'PAID' &&
        awaited.appointmentStatus === 'PENDING' &&
        awaited.appliedCount === 1 &&
        awaited.receiptIds.length === 1,
      'Exact settlement authoritative state mismatch',
    )

    // WITHOUT reload, real FE polling must show PAID, hide QR, and show PENDING (not CONFIRMED)
    await page
      .getByRole('heading', { name: 'Đã thanh toán tiền đặt cọc' })
      .waitFor({ state: 'visible', timeout: 20_000 })
    assert(
      (await page.getByTestId('payment-qr-surface').count()) === 0,
      'QR must disappear after PAID',
    )
    const checkoutBodyText = await page.locator('main').innerText()
    assert(
      checkoutBodyText.includes('Chờ xác nhận') &&
        !checkoutBodyText.includes('Đã xác nhận lịch khám'),
      'Appointment after deposit PAID must be PENDING, not CONFIRMED',
    )

    // Verify PAYMENT_RECEIVED notification + clean storage
    const notifs = await api.req(
      'GET',
      '/notifications?page=0&size=20',
      null,
      'PATIENT',
      200,
    )
    const hasPayNotif = (notifs.items ?? []).some(
      (n) =>
        n.eventType === 'PAYMENT_RECEIVED' &&
        String(n.appointmentId) === settleApptId,
    )
    assert(
      hasPayNotif,
      'Expected PAYMENT_RECEIVED notification for settled appointment',
    )
    await assertCleanStorage(page)

    // --- FINAL-INT03: Idempotency & Replay after Catalog Change + Creation Gate OFF ---
    const idemBody = {
      medicalServiceId: bootstrap.medicalServiceId,
      scheduleId: bootstrap.slots[5].scheduleId,
      startAt: bootstrap.slots[5].startAt,
      requestKey: 's1-idem-key-01',
      reason: 'Synthetic idempotency verification',
      expectedPriceVnd: '300000',
      expectedDepositVnd: '50000',
    }
    const createdIdem = await api.req(
      'POST',
      '/appointment-checkouts',
      idemBody,
      'PATIENT',
      201,
    )
    await proto.send('advance', { seconds: 120 })
    const replaySame = await api.req(
      'POST',
      '/appointment-checkouts',
      idemBody,
      'PATIENT',
      200,
    )
    assert(
      replaySame.appointmentId === createdIdem.appointmentId &&
        replaySame.holdExpiresAt === createdIdem.holdExpiresAt,
      'Idempotent replay must preserve appointmentId and holdExpiresAt',
    )

    // Mutate catalog AFTER checkout succeeded -> replay with original quote keeps original snapshot!
    await patchService(api, bootstrap.medicalServiceId, {
      priceVnd: '340000',
      depositVnd: '60000',
    })
    const replayAfterCatalog = await api.req(
      'POST',
      '/appointment-checkouts',
      idemBody,
      'PATIENT',
      200,
    )
    assert(
      replayAfterCatalog.appointmentId === createdIdem.appointmentId &&
        replayAfterCatalog.priceVnd === '300000' &&
        replayAfterCatalog.depositVnd === '50000',
      'Replay after catalog update must return original immutable snapshot',
    )

    // Same key + changed quote -> 409 IDEMPOTENCY_CONFLICT
    await api.req(
      'POST',
      '/appointment-checkouts',
      { ...idemBody, expectedPriceVnd: '340000', expectedDepositVnd: '60000' },
      'PATIENT',
      409,
      'IDEMPOTENCY_CONFLICT',
    )

    // Creation gate OFF -> new checkout rejected (503), existing replay preserved (200)
    await proto.send('gate', { enabled: false })
    await api.req(
      'POST',
      '/appointment-checkouts',
      {
        ...idemBody,
        scheduleId: bootstrap.slots[6].scheduleId,
        startAt: bootstrap.slots[6].startAt,
        requestKey: 's1-gate-off-new',
        expectedPriceVnd: '340000',
        expectedDepositVnd: '60000',
      },
      'PATIENT',
      503,
      'CHECKOUT_NOT_AVAILABLE',
    )
    const replayGateOff = await api.req(
      'POST',
      '/appointment-checkouts',
      idemBody,
      'PATIENT',
      200,
    )
    assert(
      replayGateOff.appointmentId === createdIdem.appointmentId,
      'Authorized replay must succeed even when creation gate is OFF',
    )
    await proto.send('gate', { enabled: true })

    assert(
      pageErrors.length === 0,
      `Browser pageErrors: ${pageErrors.join('; ')}`,
    )
    assert(
      consoleErrors.length === 0,
      `Browser consoleErrors: ${consoleErrors.join('; ')}`,
    )

    evidence.details = {
      FINAL_INT01: 'PASS (REAL BROWSER)',
      FINAL_INT02: {
        status: 'PASS (REAL BROWSER)',
        decline409AppointmentCountDelta: 0,
        priceOnlyApptId,
        priceOnlySnapshot: {
          priceVnd: priceOnlySnap.priceVnd,
          depositVnd: priceOnlySnap.depositVnd,
        },
        depositOnlyApptId,
        depositOnlySnapshot: {
          priceVnd: depositOnlySnap.priceVnd,
          depositVnd: depositOnlySnap.depositVnd,
        },
        zeroToPosApptId,
        zeroToPosStatus: zeroToPosSnap.status,
        posToZeroApptId,
        posToZeroStatus: posToZeroSnap.status,
      },
      FINAL_INT03: {
        status: 'PASS (REAL HTTP)',
        idemApptId: createdIdem.appointmentId,
        holdExpiresAtUnchanged:
          replaySame.holdExpiresAt === createdIdem.holdExpiresAt,
        replayAfterCatalogPreserved300k50k: true,
        changedQuoteConflict409: 'IDEMPOTENCY_CONFLICT',
        gateOffNewCheckout503: 'CHECKOUT_NOT_AVAILABLE',
        gateOffReplay200: true,
      },
      FINAL_INT04: {
        status: 'PASS (REAL BROWSER)',
        appointmentId: settleApptId,
        paymentId: settled.paymentId,
        paymentStatus: awaited.paymentStatus,
        appointmentStatus: awaited.appointmentStatus,
        receiptIds: awaited.receiptIds,
        appliedCount: awaited.appliedCount,
        paymentReceivedNotification: hasPayNotif,
      },
    }
  } catch (err) {
    evidence.diagnostic = await capturePageDiagnostic(page, {
      pageErrors,
      consoleErrors,
      failedRequests: failedRequests.slice(-10),
    })
    throw err
  } finally {
    await context.close()
  }
}

// ============================================================================
// SESSION 2: FINAL-INT05 (Exceptions), FINAL-INT06 (100% Refund), FINAL-INT08 (Manual Eligibility), FINAL-INT09 (Refund Lifecycle)
// ============================================================================
async function runScenarioS2({
  bootstrap,
  proto,
  vite,
  browser,
  api,
  evidence,
}) {
  await vite.start({ checkout: true, payment: true, finance: true })
  await api.loginRoles(['ADMIN', 'PATIENT', 'DOCTOR'])

  const createCheckout = (slotIdx, key) =>
    api.req(
      'POST',
      '/appointment-checkouts',
      {
        medicalServiceId: bootstrap.medicalServiceId,
        scheduleId: bootstrap.slots[slotIdx].scheduleId,
        startAt: bootstrap.slots[slotIdx].startAt,
        requestKey: key,
        reason: 'Synthetic S2 acceptance',
        expectedPriceVnd: '300000',
        expectedDepositVnd: '50000',
      },
      'PATIENT',
      201,
    )

  // 1) Exact settle Appt 1 + duplicate reference + extra payment (PAID stays PAID, REVIEW receipt created)
  const appt1 = await createCheckout(0, 's2-appt1-exact')
  const settle1 = await proto.send('transfer', {
    appointmentId: appt1.appointmentId,
    amountVnd: '50000',
    reference: 'synthetic-s2-exact-1',
  })
  assert(
    settle1.paymentStatus === 'PAID' &&
      settle1.appointmentStatus === 'PENDING' &&
      settle1.appliedCount === 1,
    'Appt1 exact settlement failed',
  )
  const dup1 = await proto.send('transfer', {
    appointmentId: appt1.appointmentId,
    amountVnd: '50000',
    reference: 'synthetic-s2-exact-1',
  })
  assert(
    dup1.receiptIds.length === 1 && dup1.paymentStatus === 'PAID',
    'Duplicate reference must not create extra receipt',
  )
  const extra1 = await proto.send('transfer', {
    appointmentId: appt1.appointmentId,
    amountVnd: '15000',
    reference: 'synthetic-s2-extra-15k',
  })
  assert(
    extra1.paymentStatus === 'PAID' &&
      extra1.appliedCount === 1 &&
      extra1.reviewCount === 1,
    'Extra payment must keep PAID and create REVIEW receipt',
  )
  const appliedDepositReceiptId = settle1.receiptIds[0]
  const extraReviewReceiptId = extra1.receiptIds[extra1.receiptIds.length - 1]

  // 2) Late payment Appt 2: checkout -> prepare -> advance 601s -> CANCELLED -> transfer -> REVIEW, no revive!
  const appt2 = await createCheckout(1, 's2-appt2-late')
  await proto.send('prepare', { appointmentId: appt2.appointmentId })
  await proto.send('advance', { seconds: 601 })
  const lateState = await proto.send('transfer', {
    appointmentId: appt2.appointmentId,
    amountVnd: '50000',
    reference: 'synthetic-s2-late-50k',
  })
  assert(
    lateState.paymentStatus === 'PENDING' &&
      lateState.appointmentStatus === 'CANCELLED' &&
      lateState.reviewCount === 1 &&
      lateState.appliedCount === 0,
    'Late payment must create REVIEW receipt and never revive CANCELLED appointment',
  )
  const lateReviewReceiptId = lateState.receiptIds[0]

  // 3) Partial/wrong payments Appt 3: 25000 + 25000 must stay PENDING (never summed to settle!)
  const appt3 = await createCheckout(2, 's2-appt3-partial')
  await proto.send('transfer', {
    appointmentId: appt3.appointmentId,
    amountVnd: '25000',
    reference: 'synthetic-s2-part-1',
  })
  const partial2 = await proto.send('transfer', {
    appointmentId: appt3.appointmentId,
    amountVnd: '25000',
    reference: 'synthetic-s2-part-2',
  })
  assert(
    partial2.paymentStatus === 'PENDING' &&
      partial2.appointmentStatus === 'AWAITING_PAYMENT' &&
      partial2.reviewCount === 2 &&
      partial2.appliedCount === 0,
    'Partial payments must not auto-sum to PAID',
  )

  // --- FINAL-INT06: Real Browser PATIENT 100% Refund Cancellation (>= 24h) ---
  const patCtx = await openBrowserContext(browser)
  let refund100Id = ''
  try {
    await loginInBrowser(patCtx.page, bootstrap.accounts.PATIENT)
    await navigateSpa(patCtx.page, '/appointments')
    await patCtx.page
      .getByRole('button', { name: 'Hủy lịch' })
      .first()
      .waitFor({ state: 'visible', timeout: 15_000 })
    // Find the card for appt1 (status Chờ xác nhận)
    const appt1Detail = await api.req(
      'GET',
      `/appointments/${appt1.appointmentId}`,
      null,
      'PATIENT',
      200,
    )
    const appt1Card = patCtx.page
      .locator('div.rounded-xl, div[data-slot="card"]')
      .filter({ hasText: appt1Detail.appointmentCode })
      .first()
    await appt1Card.getByRole('button', { name: 'Hủy lịch' }).click()
    await patCtx.page
      .getByText('100%', { exact: true })
      .waitFor({ state: 'visible', timeout: 15_000 })
    const dialogText = await patCtx.page.getByRole('dialog').innerText()
    assert(
      dialogText.includes('50.000') && dialogText.includes('100%'),
      '100% cancellation preview missing expected 50.000 VND',
    )
    await patCtx.page.locator('#cancel-reason').fill('Synthetic S2 cancel 100%')
    await patCtx.page.getByRole('button', { name: 'Xác nhận hủy lịch' }).click()
    await patCtx.page
      .getByText(/Chờ duyệt hoàn tiền/)
      .waitFor({ state: 'visible', timeout: 15_000 })

    const appt1Refunds = await api.req(
      'GET',
      `/appointments/${appt1.appointmentId}/refunds`,
      null,
      'PATIENT',
      200,
    )
    assert(
      appt1Refunds.length === 1 &&
        appt1Refunds[0].amountVnd === '50000' &&
        appt1Refunds[0].status === 'REQUESTED',
      'Expected 1 REQUESTED 50000 refund after 100% cancellation',
    )
    refund100Id = appt1Refunds[0].id
    const appt1PayAfter = await api.req(
      'GET',
      `/payments/${settle1.paymentId}`,
      null,
      'PATIENT',
      200,
    )
    assert(
      appt1PayAfter.status === 'PAID',
      'Payment PAID must remain PAID after refund',
    )
    assert(
      patCtx.pageErrors.length === 0,
      `Patient pageErrors: ${patCtx.pageErrors.join('; ')}`,
    )
  } catch (err) {
    evidence.diagnostic = await capturePageDiagnostic(patCtx.page, {
      stage: 's2-patient',
      pageErrors: patCtx.pageErrors,
      consoleErrors: patCtx.consoleErrors,
      failedRequests: patCtx.failedRequests.slice(-10),
    })
    throw err
  } finally {
    await patCtx.context.close()
  }

  // --- FINAL-INT08 HTTP Contract checks: 8-field eligibility, APPLIED deposit non-refundable, RBAC ---
  const lateReceiptDto = await api.req(
    'GET',
    `/receipts/${lateReviewReceiptId}`,
    null,
    'ADMIN',
    200,
  )
  assert(
    Object.keys(lateReceiptDto).length === 10,
    'ReceiptDto must have exact 10 fields',
  )
  const lateElig = await api.req(
    'GET',
    `/receipts/${lateReviewReceiptId}/refund-eligibility`,
    null,
    'ADMIN',
    200,
  )
  assert(
    Object.keys(lateElig).length === 8 &&
      lateElig.canRefund === true &&
      lateElig.refundableVnd === '50000' &&
      lateElig.blockedReason === null,
    'Late receipt eligibility contract mismatch',
  )
  await api.req(
    'GET',
    `/receipts/${lateReviewReceiptId}/refund-eligibility`,
    null,
    'DOCTOR',
    403,
    'ACCESS_DENIED',
  )
  const appliedElig = await api.req(
    'GET',
    `/receipts/${appliedDepositReceiptId}/refund-eligibility`,
    null,
    'ADMIN',
    200,
  )
  assert(
    appliedElig.canRefund === false && appliedElig.refundableVnd === '0',
    'APPLIED deposit with active refund reservation must not be manually refundable',
  )

  // --- FINAL-INT06 / INT08 / INT09: Real Browser ADMIN Refund Approve/Complete + Reconciliation Queue Manual Refund + Stale 409 + REVIEW->COMPLETED ---
  const admCtx = await openBrowserContext(browser)
  let manualRefundId = ''
  try {
    await loginInBrowser(admCtx.page, bootstrap.accounts.ADMIN)

    // 1) Approve & Complete 100% refund via real UI (/refunds/:id)
    await navigateSpa(admCtx.page, `/refunds/${refund100Id}`)
    await admCtx.page
      .getByRole('button', { name: 'Duyệt hoàn tiền' })
      .waitFor({ state: 'visible', timeout: 15_000 })
    await admCtx.page.getByRole('button', { name: 'Duyệt hoàn tiền' }).click()
    await admCtx.page.getByRole('button', { name: 'Xác nhận duyệt' }).click()
    await admCtx.page
      .getByRole('button', { name: 'Ghi nhận đã chuyển tiền' })
      .waitFor({ state: 'visible', timeout: 15_000 })
    await admCtx.page
      .getByRole('button', { name: 'Ghi nhận đã chuyển tiền' })
      .click()
    await admCtx.page
      .locator('#refund-transfer-ref')
      .fill('SYNTH-S2-REFUND-100')
    await admCtx.page
      .getByRole('checkbox', {
        name: /Tôi xác nhận giao dịch chuyển tiền hoàn trả/,
      })
      .check()
    await admCtx.page
      .getByRole('button', { name: 'Xác nhận đã hoàn tiền' })
      .click()
    await admCtx.page
      .getByText('Đã hoàn tiền', { exact: true })
      .first()
      .waitFor({ state: 'visible', timeout: 15_000 })

    // 2) Open /payments -> Admin Reconciliation Queue -> inspect lateReviewReceiptId -> create REQUESTED manual refund (20000) -> test stale eligibility 409!
    await navigateSpa(admCtx.page, '/payments')
    const reconRow = admCtx.page
      .getByRole('list', { name: 'Hàng đợi đối soát quản trị' })
      .getByRole('listitem')
      .filter({ hasText: 'Biên nhận đã xác minh' })
      .filter({
        has: admCtx.page.getByText(`#${lateReviewReceiptId}`, { exact: true }),
      })
    await reconRow.waitFor({ state: 'visible', timeout: 15_000 })
    await reconRow
      .getByRole('button', { name: 'Kiểm tra & Hoàn tiền biên nhận' })
      .click()
    await admCtx.page
      .locator('#recon-refund-amount')
      .waitFor({ state: 'visible', timeout: 15_000 })
    assert(
      (await admCtx.page.locator('#recon-refund-amount').inputValue()) ===
        '50000',
      'Expected authoritative 50000 in manual refund form',
    )
    await admCtx.page.locator('#recon-refund-amount').fill('20000')
    await admCtx.page
      .getByRole('button', { name: 'Tạo yêu cầu hoàn tiền' })
      .click()
    const createdBanner = admCtx.page
      .getByText(/Đã tạo yêu cầu hoàn tiền #\d+/)
      .first()
    await createdBanner.waitFor({ state: 'visible', timeout: 15_000 })
    const createdMatch = (await createdBanner.innerText()).match(/#(\d+)/)
    assert(Boolean(createdMatch), 'Could not parse created manual refund ID')
    manualRefundId = createdMatch[1]
    // Eligibility dropped from 50000 -> 30000 automatically!
    await admCtx.page.waitForFunction(
      () => document.querySelector('#recon-refund-amount')?.value === '30000',
      null,
      { timeout: 15_000 },
    )

    // Stale eligibility 409: concurrent valid ADMIN request consumes 20000 (leaving 10000), while browser submits stale 30000!
    await api.req(
      'POST',
      `/receipts/${lateReviewReceiptId}/refunds`,
      {
        amountVnd: '20000',
        reason: 'LATE_PAYMENT',
        requestKey: 's2-concurrent-consume',
      },
      'ADMIN',
      201,
    )
    await admCtx.page
      .getByRole('button', { name: 'Tạo yêu cầu hoàn tiền' })
      .click()
    await admCtx.page
      .getByText(
        /Số tiền đủ điều kiện hoàn trên máy chủ đã cập nhật thành 10\.000/,
      )
      .waitFor({ state: 'visible', timeout: 15_000 })
    // Must NOT auto-reduce amount and must require explicit reconfirmation!
    assert(
      (await admCtx.page.locator('#recon-refund-amount').inputValue()) ===
        '30000',
      'UI must not auto-reduce amount on stale eligibility 409',
    )
    assert(
      await admCtx.page
        .getByRole('button', { name: 'Tạo yêu cầu hoàn tiền' })
        .isDisabled(),
      'Submit must stay disabled until reconfirmed',
    )
    await admCtx.page.getByRole('button', { name: 'Đóng', exact: true }).click()

    // 3) FINAL-INT09: APPROVED -> REVIEW -> COMPLETED via real UI on manualRefundId!
    await navigateSpa(admCtx.page, `/refunds/${manualRefundId}`)
    await admCtx.page
      .getByRole('button', { name: 'Duyệt hoàn tiền' })
      .waitFor({ state: 'visible', timeout: 15_000 })
    await admCtx.page.getByRole('button', { name: 'Duyệt hoàn tiền' }).click()
    await admCtx.page.getByRole('button', { name: 'Xác nhận duyệt' }).click()
    await admCtx.page
      .getByRole('button', { name: 'Chuyển đối soát (REVIEW)' })
      .waitFor({ state: 'visible', timeout: 15_000 })
    await admCtx.page
      .getByRole('button', { name: 'Chuyển đối soát (REVIEW)' })
      .click()
    await admCtx.page
      .getByRole('button', { name: 'Xác nhận chuyển REVIEW' })
      .click()
    await admCtx.page
      .getByText(/không lặp lại lệnh chuyển tiền/i)
      .waitFor({ state: 'visible', timeout: 15_000 })

    // Verify reservation still held while in REVIEW
    const eligDuringReview = await api.req(
      'GET',
      `/receipts/${lateReviewReceiptId}/refund-eligibility`,
      null,
      'ADMIN',
      200,
    )
    assert(
      eligDuringReview.reservedRefundVnd === '40000' &&
        eligDuringReview.refundableVnd === '10000',
      'REVIEW must keep refund reservation intact',
    )

    // Duplicate transfer reference protection (reusing SYNTH-S2-REFUND-100 must fail 409 REFUND_REFERENCE_EXISTS)
    await api.req(
      'POST',
      `/refunds/${manualRefundId}/completion`,
      {
        expectedVersion: 2,
        transferReference: 'SYNTH-S2-REFUND-100',
        requestKey: 's2-dup-ref-attempt',
      },
      'ADMIN',
      409,
      'REFUND_REFERENCE_EXISTS',
    )

    // Complete from REVIEW via real UI
    await admCtx.page
      .getByRole('button', { name: 'Ghi nhận đã chuyển tiền' })
      .click()
    await admCtx.page
      .locator('#refund-transfer-ref')
      .fill('SYNTH-S2-REFUND-REV')
    await admCtx.page
      .getByRole('checkbox', {
        name: /Tôi xác nhận giao dịch chuyển tiền hoàn trả/,
      })
      .check()
    await admCtx.page
      .getByRole('button', { name: 'Xác nhận đã hoàn tiền' })
      .click()
    await admCtx.page
      .getByText('Đã hoàn tiền', { exact: true })
      .first()
      .waitFor({ state: 'visible', timeout: 15_000 })

    // Verify idempotent completion replay on extraReviewReceiptId refund via real HTTP
    const extraRefund = await api.req(
      'POST',
      `/receipts/${extraReviewReceiptId}/refunds`,
      {
        amountVnd: '15000',
        reason: 'OVERPAYMENT',
        requestKey: 's2-extra-refund',
      },
      'ADMIN',
      201,
    )
    await api.req(
      'POST',
      `/refunds/${extraRefund.id}/approval`,
      { expectedVersion: 0 },
      'ADMIN',
      200,
    )
    const compBody = {
      expectedVersion: 1,
      transferReference: 'SYNTH-S2-EXTRA-COMP',
      requestKey: 's2-extra-comp-idem',
    }
    const comp1 = await api.req(
      'POST',
      `/refunds/${extraRefund.id}/completion`,
      compBody,
      'ADMIN',
      200,
    )
    const comp2 = await api.req(
      'POST',
      `/refunds/${extraRefund.id}/completion`,
      compBody,
      'ADMIN',
      200,
    )
    assert(
      comp1.id === comp2.id && comp2.status === 'COMPLETED',
      'Idempotent refund completion replay failed',
    )

    assert(
      admCtx.pageErrors.length === 0,
      `Admin pageErrors: ${admCtx.pageErrors.join('; ')}`,
    )
    assert(
      admCtx.consoleErrors.length === 0,
      `Admin consoleErrors: ${admCtx.consoleErrors.join('; ')}`,
    )
  } catch (err) {
    evidence.diagnostic = await capturePageDiagnostic(admCtx.page, {
      stage: 's2-admin',
      pageErrors: admCtx.pageErrors,
      consoleErrors: admCtx.consoleErrors,
      failedRequests: admCtx.failedRequests.slice(-10),
    })
    throw err
  } finally {
    await admCtx.context.close()
  }

  evidence.details = {
    FINAL_INT05: {
      status: 'PASS (REAL BROWSER + REAL HTTP)',
      duplicateRefReceiptCount: dup1.receiptIds.length,
      extraPaymentReviewReceiptId: extraReviewReceiptId,
      latePaymentAppointmentId: appt2.appointmentId,
      latePaymentStatus: lateState.paymentStatus,
      lateAppointmentStatus: lateState.appointmentStatus,
      lateReviewReceiptId,
      partialPaymentStatus: partial2.paymentStatus,
      partialReviewCount: partial2.reviewCount,
    },
    FINAL_INT06: {
      status: 'PASS (REAL BROWSER)',
      appointmentId: appt1.appointmentId,
      refundId: refund100Id,
      amountVnd: '50000',
      finalStatus: 'COMPLETED',
    },
    FINAL_INT08: {
      status: 'PASS (REAL BROWSER)',
      receiptId: lateReviewReceiptId,
      eligibilityKeysCount: Object.keys(lateElig).length,
      initialRefundableVnd: lateElig.refundableVnd,
      manualRefundId,
      stale409ReloadedTo: '10000',
      appliedReceiptCanRefund: appliedElig.canRefund,
    },
    FINAL_INT09: {
      status: 'PASS (REAL BROWSER)',
      standardLifecycleRefundId: refund100Id,
      reviewLifecycleRefundId: manualRefundId,
      duplicateReference409: 'REFUND_REFERENCE_EXISTS',
      idempotentCompletionReplay200: true,
    },
  }
}

// ============================================================================
// SESSION 3A: FINAL-INT07 (< 2h 0% refund + NO_SHOW policy + fee bills)
// ============================================================================
async function runScenarioS3a({
  bootstrap,
  proto,
  vite,
  browser,
  api,
  evidence,
}) {
  await vite.start({ checkout: true, payment: true, finance: true })
  await api.loginRoles(['PATIENT', 'RECEPTIONIST', 'ADMIN'])

  const apptZero = await api.req(
    'POST',
    '/appointment-checkouts',
    {
      medicalServiceId: bootstrap.medicalServiceId,
      scheduleId: bootstrap.slots[0].scheduleId,
      startAt: bootstrap.slots[0].startAt,
      requestKey: 's3a-zero-refund',
      reason: 'Synthetic <2h cancel',
      expectedPriceVnd: '300000',
      expectedDepositVnd: '50000',
    },
    'PATIENT',
    201,
  )
  await proto.send('transfer', {
    appointmentId: apptZero.appointmentId,
    amountVnd: '50000',
    reference: 'synthetic-s3a-dep-1',
  })
  const apptZeroRec = await api.req(
    'GET',
    `/appointments/${apptZero.appointmentId}`,
    null,
    'RECEPTIONIST',
    200,
  )
  await api.req(
    'POST',
    `/appointments/${apptZero.appointmentId}/confirmation`,
    { expectedVersion: apptZeroRec.version },
    'RECEPTIONIST',
    200,
  )

  const apptNoShow = await api.req(
    'POST',
    '/appointment-checkouts',
    {
      medicalServiceId: bootstrap.medicalServiceId,
      scheduleId: bootstrap.slots[1].scheduleId,
      startAt: bootstrap.slots[1].startAt,
      requestKey: 's3a-noshow',
      reason: 'Synthetic NO_SHOW',
      expectedPriceVnd: '300000',
      expectedDepositVnd: '50000',
    },
    'PATIENT',
    201,
  )
  await proto.send('transfer', {
    appointmentId: apptNoShow.appointmentId,
    amountVnd: '50000',
    reference: 'synthetic-s3a-dep-2',
  })
  const apptNoShowRec = await api.req(
    'GET',
    `/appointments/${apptNoShow.appointmentId}`,
    null,
    'RECEPTIONIST',
    200,
  )
  await api.req(
    'POST',
    `/appointments/${apptNoShow.appointmentId}/confirmation`,
    { expectedVersion: apptNoShowRec.version },
    'RECEPTIONIST',
    200,
  )

  // Advance clock to ~1 hour before slots[0] (< 2h -> 0% refund, 50000 retained)
  const nowMs = Date.parse(bootstrap.serverNow)
  const slot0Ms = Date.parse(bootstrap.slots[0].startAt)
  const secTo1h = Math.max(0, Math.floor((slot0Ms - 3600_000 - nowMs) / 1000))
  const t1 = await proto.send('advance', { seconds: secTo1h })
  await api.loginRoles(['RECEPTIONIST', 'ADMIN'])

  const patCtx = await openBrowserContext(browser)
  try {
    await loginInBrowser(patCtx.page, bootstrap.accounts.PATIENT)
    await navigateSpa(patCtx.page, '/appointments')
    const cardZero = patCtx.page
      .locator('div.rounded-xl, div[data-slot="card"]')
      .filter({ hasText: apptZeroRec.appointmentCode })
      .first()
    await cardZero.waitFor({ state: 'visible', timeout: 15_000 })
    await cardZero.getByRole('button', { name: 'Hủy lịch' }).click()
    await patCtx.page
      .getByText('0%', { exact: true })
      .waitFor({ state: 'visible', timeout: 15_000 })
    await patCtx.page.locator('#cancel-reason').fill('Synthetic <2h cancel 0%')
    await patCtx.page.getByRole('button', { name: 'Xác nhận hủy lịch' }).click()
    await patCtx.page
      .getByText(/Đã hủy cuộc hẹn/)
      .waitFor({ state: 'visible', timeout: 15_000 })
    assert(
      patCtx.pageErrors.length === 0,
      `S3a patient pageErrors: ${patCtx.pageErrors.join('; ')}`,
    )
  } finally {
    await patCtx.context.close()
  }

  const zeroRefunds = await api.req(
    'GET',
    `/appointments/${apptZero.appointmentId}/refunds`,
    null,
    'ADMIN',
    200,
  )
  assert(
    zeroRefunds.length === 0,
    '<2h cancellation must create zero refund records',
  )
  const cancelFeeBillDraft = await api.req(
    'POST',
    `/appointments/${apptZero.appointmentId}/bill`,
    { requestKey: 's3a-cancel-fee-bill' },
    'RECEPTIONIST',
    201,
  )
  const cancelFeeBill = await api.req(
    'POST',
    `/appointments/${apptZero.appointmentId}/bill/issuance`,
    { expectedVersion: cancelFeeBillDraft.version },
    'RECEPTIONIST',
    200,
  )
  assert(
    cancelFeeBill.chargeType === 'CANCELLATION_FEE' &&
      cancelFeeBill.amountVnd === '50000' &&
      cancelFeeBill.allocatedVnd === '50000' &&
      cancelFeeBill.outstandingVnd === '0' &&
      cancelFeeBill.settlementStatus === 'PAID',
    'Expected 50000 PAID CANCELLATION_FEE bill',
  )

  // Advance clock past slots[1].endAt (+95m from 1h before slots[0]) -> mark NO_SHOW -> NO_SHOW_FEE bill 50000!
  const slot1Ms = Date.parse(bootstrap.slots[1].startAt)
  const secToNoShow = Math.max(
    0,
    Math.floor((slot1Ms + 35 * 60_000 - Date.parse(t1.serverNow)) / 1000),
  )
  await proto.send('advance', { seconds: secToNoShow })
  await api.loginRoles(['RECEPTIONIST', 'ADMIN'])

  const nsCur = await api.req(
    'GET',
    `/appointments/${apptNoShow.appointmentId}`,
    null,
    'RECEPTIONIST',
    200,
  )
  await api.req(
    'POST',
    `/appointments/${apptNoShow.appointmentId}/no-show`,
    { expectedVersion: nsCur.version },
    'RECEPTIONIST',
    200,
  )
  const nsRefunds = await api.req(
    'GET',
    `/appointments/${apptNoShow.appointmentId}/refunds`,
    null,
    'ADMIN',
    200,
  )
  assert(nsRefunds.length === 0, 'NO_SHOW must create zero refund records')
  const nsBillDraft = await api.req(
    'POST',
    `/appointments/${apptNoShow.appointmentId}/bill`,
    { requestKey: 's3a-noshow-fee-bill' },
    'RECEPTIONIST',
    201,
  )
  const nsBill = await api.req(
    'POST',
    `/appointments/${apptNoShow.appointmentId}/bill/issuance`,
    { expectedVersion: nsBillDraft.version },
    'RECEPTIONIST',
    200,
  )
  assert(
    nsBill.chargeType === 'NO_SHOW_FEE' &&
      nsBill.amountVnd === '50000' &&
      nsBill.allocatedVnd === '50000' &&
      nsBill.settlementStatus === 'PAID',
    'Expected 50000 PAID NO_SHOW_FEE bill',
  )

  const report = await api.req(
    'GET',
    `/reports/financial?from=${toVnDate(bootstrap.serverNow)}&to=${toVnDate(bootstrap.slots[1].startAt)}`,
    null,
    'ADMIN',
    200,
  )
  assert(
    report.summary.grossReceivedVnd === '100000' &&
      report.summary.completedRefundVnd === '0' &&
      report.summary.netCashFlowVnd === '100000' &&
      report.summary.cancellationFeeVnd === '50000' &&
      report.summary.noShowFeeVnd === '50000' &&
      report.summary.heldDepositVnd === '0' &&
      report.summary.outstandingVnd === '0',
    'S3a financial report summary mismatch',
  )

  evidence.details = {
    FINAL_INT07_zero_and_noshow: {
      status: 'PASS (REAL BROWSER + REAL HTTP)',
      zeroRefundApptId: apptZero.appointmentId,
      cancellationFeeBillId: cancelFeeBill.id,
      cancellationFeeVnd: cancelFeeBill.amountVnd,
      noShowApptId: apptNoShow.appointmentId,
      noShowFeeBillId: nsBill.id,
      noShowFeeVnd: nsBill.amountVnd,
      reportSummary: report.summary,
    },
  }
}

// ============================================================================
// SESSION 3B: FINAL-INT07 (50% + Reschedule Anchor + Clinic 100%), FINAL-INT10 (Clinical + Bill), FINAL-INT11 (Split Collection), FINAL-INT12 (Full 11-Field Report Reconciliation + Negative Daily Net Cash Flow)
// ============================================================================
async function runScenarioS3b({
  bootstrap,
  proto,
  vite,
  browser,
  api,
  evidence,
}) {
  await vite.start({ checkout: true, payment: true, finance: true })
  await api.loginRoles(['PATIENT', 'RECEPTIONIST'])

  const checkoutAndPay = async (slotIdx, key, ref) => {
    const c = await api.req(
      'POST',
      '/appointment-checkouts',
      {
        medicalServiceId: bootstrap.medicalServiceId,
        scheduleId: bootstrap.slots[slotIdx].scheduleId,
        startAt: bootstrap.slots[slotIdx].startAt,
        requestKey: key,
        reason: 'Synthetic S3b',
        expectedPriceVnd: '300000',
        expectedDepositVnd: '50000',
      },
      'PATIENT',
      201,
    )
    const st = await proto.send('transfer', {
      appointmentId: c.appointmentId,
      amountVnd: '50000',
      reference: ref,
    })
    assert(st.paymentStatus === 'PAID', `Deposit settlement failed for ${key}`)
    return c
  }

  // Day T0: Book & settle Appt A (clinical+bill), Appt B (reschedule + 50% refund), Appt C (clinic 100% left APPROVED)
  const apptA = await checkoutAndPay(0, 's3b-appt-a', 'synthetic-s3b-dep-a')
  const apptB = await checkoutAndPay(1, 's3b-appt-b', 'synthetic-s3b-dep-b')
  const apptC = await checkoutAndPay(3, 's3b-appt-c', 'synthetic-s3b-dep-c')

  // Confirm Appt A and Appt B
  const aCur = await api.req(
    'GET',
    `/appointments/${apptA.appointmentId}`,
    null,
    'RECEPTIONIST',
    200,
  )
  await api.req(
    'POST',
    `/appointments/${apptA.appointmentId}/confirmation`,
    { expectedVersion: aCur.version },
    'RECEPTIONIST',
    200,
  )
  const bCur = await api.req(
    'GET',
    `/appointments/${apptB.appointmentId}`,
    null,
    'RECEPTIONIST',
    200,
  )
  await api.req(
    'POST',
    `/appointments/${apptB.appointmentId}/confirmation`,
    { expectedVersion: bCur.version },
    'RECEPTIONIST',
    200,
  )

  // Reschedule Appt B to LATER slot (slots[1] -> slots[2]) -> verify refundAnchorStartAt does NOT increase!
  const bBeforePrev = await api.req(
    'GET',
    `/appointments/${apptB.appointmentId}/cancellation-preview`,
    null,
    'PATIENT',
    200,
  )
  const bAfterConf = await api.req(
    'GET',
    `/appointments/${apptB.appointmentId}`,
    null,
    'PATIENT',
    200,
  )
  await api.req(
    'PATCH',
    `/appointments/${apptB.appointmentId}/slot`,
    {
      scheduleId: bootstrap.slots[2].scheduleId,
      startAt: bootstrap.slots[2].startAt,
      expectedVersion: bAfterConf.version,
    },
    'PATIENT',
    200,
  )
  const bAfterPrev = await api.req(
    'GET',
    `/appointments/${apptB.appointmentId}/cancellation-preview`,
    null,
    'PATIENT',
    200,
  )
  assert(
    bAfterPrev.refundAnchorStartAt === bBeforePrev.refundAnchorStartAt,
    `Reschedule must preserve earliest refundAnchorStartAt (${bBeforePrev.refundAnchorStartAt} vs ${bAfterPrev.refundAnchorStartAt})`,
  )

  // Advance clock to ~12h before Appt B anchor (crosses into next calendar day so refund completion creates a real negative netCashFlowVnd day!)
  const anchorBMs = Date.parse(bBeforePrev.refundAnchorStartAt)
  const secTo12h = Math.max(
    0,
    Math.floor(
      (anchorBMs - 12 * 3600_000 - Date.parse(bootstrap.serverNow)) / 1000,
    ),
  )
  const t12h = await proto.send('advance', { seconds: secTo12h })
  const refundDayVn = toVnDate(t12h.serverNow)
  await api.loginRoles(['RECEPTIONIST', 'ADMIN'])

  // Real Browser PATIENT cancels Appt B -> 50% refund (25000) + retained (25000)!
  const patCtx = await openBrowserContext(browser)
  try {
    await loginInBrowser(patCtx.page, bootstrap.accounts.PATIENT)
    await navigateSpa(patCtx.page, '/appointments')
    const cardB = patCtx.page
      .locator('div.rounded-xl, div[data-slot="card"]')
      .filter({ hasText: bCur.appointmentCode })
      .first()
    await cardB.waitFor({ state: 'visible', timeout: 15_000 })
    await cardB.getByRole('button', { name: 'Hủy lịch' }).click()
    await patCtx.page
      .getByText('50%', { exact: true })
      .waitFor({ state: 'visible', timeout: 15_000 })
    const prevTxt = await patCtx.page.getByRole('dialog').innerText()
    assert(
      prevTxt.includes('25.000') && prevTxt.includes('50%'),
      'Expected 50% / 25.000 VND cancellation preview',
    )
    await patCtx.page.locator('#cancel-reason').fill('Synthetic S3b 50% cancel')
    await patCtx.page.getByRole('button', { name: 'Xác nhận hủy lịch' }).click()
    await patCtx.page
      .getByText(/Chờ duyệt hoàn tiền/)
      .waitFor({ state: 'visible', timeout: 15_000 })
    assert(
      patCtx.pageErrors.length === 0,
      `S3b patient pageErrors: ${patCtx.pageErrors.join('; ')}`,
    )
  } finally {
    await patCtx.context.close()
  }

  // Approve & complete Appt B 25000 refund on refundDayVn (produces real negative netCashFlowVnd = -25000 on refundDayVn!)
  const bRefunds = await api.req(
    'GET',
    `/appointments/${apptB.appointmentId}/refunds`,
    null,
    'ADMIN',
    200,
  )
  assert(
    bRefunds.length === 1 && bRefunds[0].amountVnd === '25000',
    'Expected 25000 refund for 50% cancellation',
  )
  await api.req(
    'POST',
    `/refunds/${bRefunds[0].id}/approval`,
    { expectedVersion: 0 },
    'ADMIN',
    200,
  )
  await api.req(
    'POST',
    `/refunds/${bRefunds[0].id}/completion`,
    {
      expectedVersion: 1,
      transferReference: 'SYNTH-S3B-REFUND-50PCT',
      requestKey: 's3b-complete-50pct',
    },
    'ADMIN',
    200,
  )
  // Issue Appt B cancellation fee bill (25000 allocated from retained deposit)
  const bFeeDraft = await api.req(
    'POST',
    `/appointments/${apptB.appointmentId}/bill`,
    { requestKey: 's3b-b-fee-bill' },
    'RECEPTIONIST',
    201,
  )
  const bFeeBill = await api.req(
    'POST',
    `/appointments/${apptB.appointmentId}/bill/issuance`,
    { expectedVersion: bFeeDraft.version },
    'RECEPTIONIST',
    200,
  )
  assert(
    bFeeBill.chargeType === 'CANCELLATION_FEE' &&
      bFeeBill.amountVnd === '25000' &&
      bFeeBill.allocatedVnd === '25000' &&
      bFeeBill.settlementStatus === 'PAID',
    'Expected 25000 PAID cancellation fee bill for 50% refund',
  )

  // Clinic-initiated cancellation on Appt C at 12h -> 100% refund (50000), left APPROVED (proves pendingRefundVnd=50000 & not in completedRefundVnd!)
  const cPrev = await api.req(
    'GET',
    `/appointments/${apptC.appointmentId}/cancellation-preview?cancellationType=CLINIC_INITIATED`,
    null,
    'RECEPTIONIST',
    200,
  )
  assert(
    cPrev.refundPercent === 100 &&
      cPrev.refundAmountVnd === '50000' &&
      cPrev.retainedAmountVnd === '0',
    'Clinic-initiated cancellation must be 100% refund',
  )
  await api.req(
    'POST',
    `/appointments/${apptC.appointmentId}/cancellation`,
    {
      expectedVersion: cPrev.appointmentVersion,
      reason: 'Synthetic clinic-initiated cancel 100%',
      cancellationType: 'CLINIC_INITIATED',
      expectedRefundAmountVnd: cPrev.refundAmountVnd,
      expectedRetainedAmountVnd: cPrev.retainedAmountVnd,
    },
    'RECEPTIONIST',
    200,
  )
  const cRefunds = await api.req(
    'GET',
    `/appointments/${apptC.appointmentId}/refunds`,
    null,
    'ADMIN',
    200,
  )
  assert(
    cRefunds.length === 1 && cRefunds[0].amountVnd === '50000',
    'Expected 50000 clinic refund',
  )
  await api.req(
    'POST',
    `/refunds/${cRefunds[0].id}/approval`,
    { expectedVersion: 0 },
    'ADMIN',
    200,
  )

  // Verify negative netCashFlowVnd on refundDayVn (0 received, 25000 completed refund -> -25000)!
  const negReport = await api.req(
    'GET',
    `/reports/financial?from=${refundDayVn}&to=${refundDayVn}`,
    null,
    'ADMIN',
    200,
  )
  assert(
    negReport.summary.netCashFlowVnd === '-25000',
    `Expected negative netCashFlowVnd=-25000 on ${refundDayVn}, got ${negReport.summary.netCashFlowVnd}`,
  )

  // Advance to 5 minutes before Appt A -> Clinical workflow PENDING->CONFIRMED->CHECKED_IN->IN_PROGRESS->COMPLETED!
  const targetA = Date.parse(apptA.startAt) - 5 * 60_000
  const secToA = Math.max(
    0,
    Math.floor((targetA - Date.parse(t12h.serverNow)) / 1000),
  )
  await proto.send('advance', { seconds: secToA })
  await api.loginRoles(['DOCTOR'])

  // Login RECEPTIONIST in browser (also extract zero-storage check + complete clinical check-in via UI/API -> let's do check-in via HTTP? Wait: login RECEPTIONIST in browser uses 1 login, and we can do check-in via Reception Desk OR HTTP! Let's check login budget:
  // Logins so far: T0(2) + T12h(2 + 1 browser = 3) + T_A(1 DOCTOR) = 6!
  // Adding HTTP RECEPTIONIST (1) + Browser RECEPTIONIST (1) + Browser ADMIN (1) = 9 total (<= 9, safe!).
  await api.loginRoles(['RECEPTIONIST'])
  const aCheckInCur = await api.req(
    'GET',
    `/appointments/${apptA.appointmentId}`,
    null,
    'RECEPTIONIST',
    200,
  )
  await api.req(
    'POST',
    `/appointments/${apptA.appointmentId}/check-in`,
    { expectedVersion: aCheckInCur.version },
    'RECEPTIONIST',
    200,
  )
  const medRec = await api.req(
    'POST',
    '/medical-records',
    { appointmentId: apptA.appointmentId },
    'DOCTOR',
    201,
  )
  const medPatched = await api.req(
    'PATCH',
    `/medical-records/${medRec.id}`,
    {
      expectedVersion: medRec.version,
      symptoms: 'Synthetic symptoms',
      diagnosis: 'Synthetic diagnosis',
      conclusion: 'Synthetic conclusion',
    },
    'DOCTOR',
    200,
  )
  await api.req(
    'POST',
    `/medical-records/${medRec.id}/completion`,
    { expectedVersion: medPatched.version },
    'DOCTOR',
    200,
  )

  // --- FINAL-INT10 & FINAL-INT11: Real Browser RECEPTIONIST Creates, Issues Bill & Collects Split CASH 100k + BANK_MANUAL 150k ---
  const recCtx = await openBrowserContext(browser)
  let billAId = ''
  let cashReceiptId = ''
  try {
    await loginInBrowser(recCtx.page, bootstrap.accounts.RECEPTIONIST)
    await navigateSpa(recCtx.page, '/bills')
    await recCtx.page
      .locator('#create-bill-appointment-id')
      .waitFor({ state: 'visible', timeout: 15_000 })
    const billsHeaderText = await recCtx.page.locator('main').innerText()
    assert(
      billsHeaderText.toLowerCase().includes('không phải hóa đơn thuế điện tử'),
      'Internal invoice disclaimer wording missing',
    )
    await recCtx.page
      .locator('#create-bill-appointment-id')
      .fill(apptA.appointmentId)
    await recCtx.page
      .getByRole('button', { name: 'Lập hóa đơn nội bộ' })
      .click()
    await recCtx.page.waitForURL(/\/bills\/\d+$/, { timeout: 15_000 })
    billAId = recCtx.page.url().split('/').pop()

    // Issue bill via real UI -> verify price=300000, allocated=50000, outstanding=250000!
    await recCtx.page
      .getByRole('button', { name: 'Phát hành hóa đơn nội bộ' })
      .waitFor({ state: 'visible', timeout: 15_000 })
    await recCtx.page
      .getByRole('button', { name: 'Phát hành hóa đơn nội bộ' })
      .click()
    await recCtx.page
      .getByRole('button', { name: 'Xác nhận phát hành' })
      .click()
    await recCtx.page
      .locator('#receipt-amount')
      .waitFor({ state: 'visible', timeout: 15_000 })

    const issuedBill = await api.req(
      'GET',
      `/bills/${billAId}`,
      null,
      'RECEPTIONIST',
      200,
    )
    assert(
      issuedBill.status === 'ISSUED' &&
        issuedBill.amountVnd === '300000' &&
        issuedBill.allocatedVnd === '50000' &&
        issuedBill.outstandingVnd === '250000' &&
        issuedBill.settlementStatus === 'PARTIALLY_PAID',
      'Issued bill deposit allocation mismatch',
    )

    // Verify overcollection rejection (250001 -> 409 RECEIPT_AMOUNT_EXCEEDED) & version conflict (expectedVersion=999 -> 409 VERSION_CONFLICT)
    await api.req(
      'POST',
      `/bills/${billAId}/receipts`,
      {
        amountVnd: '250001',
        method: 'CASH',
        requestKey: 's3b-overcollect',
        expectedVersion: issuedBill.version,
      },
      'RECEPTIONIST',
      409,
      'RECEIPT_AMOUNT_EXCEEDED',
    )
    await api.req(
      'POST',
      `/bills/${billAId}/receipts`,
      {
        amountVnd: '100000',
        method: 'CASH',
        requestKey: 's3b-stale-ver',
        expectedVersion: 999,
      },
      'RECEPTIONIST',
      409,
      'VERSION_CONFLICT',
    )

    // Split collection #1 via real UI: CASH 100000
    await recCtx.page.locator('#receipt-amount').fill('100000')
    await recCtx.page.locator('#receipt-method').selectOption('CASH')
    await recCtx.page.locator('#receipt-ref').fill('CASH-S3B-01')
    await recCtx.page
      .getByRole('checkbox', { name: /Tôi xác nhận phòng khám đã thực nhận/ })
      .check()
    await recCtx.page
      .getByRole('button', { name: 'Ghi nhận phiếu thu nội bộ' })
      .click()
    await recCtx.page.waitForFunction(
      () => document.querySelector('#receipt-amount')?.value === '150000',
      null,
      { timeout: 15_000 },
    )

    // Split collection #2 via real UI: BANK_MANUAL 150000
    await recCtx.page.locator('#receipt-method').selectOption('BANK_MANUAL')
    await recCtx.page.locator('#receipt-ref').fill('BANK-S3B-MANUAL-02')
    await recCtx.page
      .getByRole('checkbox', { name: /Tôi xác nhận phòng khám đã thực nhận/ })
      .check()
    await recCtx.page
      .getByRole('button', { name: 'Ghi nhận phiếu thu nội bộ' })
      .click()
    await recCtx.page
      .getByText('Đã thanh toán đủ', { exact: true })
      .first()
      .waitFor({ state: 'visible', timeout: 15_000 })

    // Verify final bill state + duplicate receipt replay idempotency
    const paidBill = await api.req(
      'GET',
      `/bills/${billAId}`,
      null,
      'RECEPTIONIST',
      200,
    )
    assert(
      paidBill.amountVnd === '300000' &&
        paidBill.allocatedVnd === '300000' &&
        paidBill.outstandingVnd === '0' &&
        paidBill.settlementStatus === 'PAID',
      'Final bill settlement mismatch',
    )
    const billReceipts = await api.req(
      'GET',
      `/bills/${billAId}/receipts`,
      null,
      'RECEPTIONIST',
      200,
    )
    assert(
      billReceipts.length === 3,
      `Expected 3 allocated receipts (deposit + CASH + BANK_MANUAL), got ${billReceipts.length}`,
    )
    cashReceiptId = billReceipts.find((r) => r.method === 'CASH')?.id ?? ''
    assert(Boolean(cashReceiptId), 'Missing CASH receipt')

    assert(
      recCtx.pageErrors.length === 0,
      `Receptionist pageErrors: ${recCtx.pageErrors.join('; ')}`,
    )
    assert(
      recCtx.consoleErrors.length === 0,
      `Receptionist consoleErrors: ${recCtx.consoleErrors.join('; ')}`,
    )
  } catch (err) {
    evidence.diagnostic = await capturePageDiagnostic(recCtx.page, {
      stage: 's3b-receptionist',
      pageErrors: recCtx.pageErrors,
      consoleErrors: recCtx.consoleErrors,
      failedRequests: recCtx.failedRequests.slice(-10),
    })
    throw err
  } finally {
    await recCtx.context.close()
  }

  // --- FINAL-INT12: Real Browser ADMIN Financial Report Reconciliation (All 11 Summary Fields + Daily Zero-Fill + byService) ---
  const admCtx = await openBrowserContext(browser)
  const fromDate = toVnDate(bootstrap.serverNow)
  const toDate = toVnDate(apptA.startAt)
  let exactReport = null
  try {
    await loginInBrowser(admCtx.page, bootstrap.accounts.ADMIN)
    await navigateSpa(admCtx.page, '/reports')
    await admCtx.page
      .getByRole('tab', { name: 'Báo cáo tài chính' })
      .waitFor({ state: 'visible', timeout: 15_000 })
    await admCtx.page.getByRole('tab', { name: 'Báo cáo tài chính' }).click()
    await admCtx.page
      .getByRole('heading', { name: /Dòng tiền & Doanh thu trong kỳ/ })
      .waitFor({ state: 'visible', timeout: 15_000 })

    // Adjust date filter in real UI to [fromDate, toDate] and capture the real browser's GET /api/v1/reports/financial response
    const dateInputs = admCtx.page.locator('input[type="date"]')
    await dateInputs.nth(0).fill(fromDate)
    await dateInputs.nth(1).fill(toDate)
    const reportRespPromise = admCtx.page.waitForResponse(
      (res) =>
        res.url().includes('/api/v1/reports/financial') &&
        res.url().includes(`from=${fromDate}`) &&
        res.url().includes(`to=${toDate}`) &&
        res.status() === 200,
      { timeout: 15_000 },
    )
    await admCtx.page
      .getByRole('button', { name: /Áp dụng|Xem báo cáo/ })
      .click()
    const reportResp = await reportRespPromise
    exactReport = (await reportResp.json()).data

    await admCtx.page
      .getByText('400.000 ₫')
      .first()
      .waitFor({ state: 'visible', timeout: 15_000 })
    const reportUiText = await admCtx.page.locator('main').innerText()
    assert(
      reportUiText.includes('400.000 ₫') &&
        reportUiText.includes('375.000 ₫') &&
        reportUiText.includes('300.000 ₫') &&
        reportUiText.includes('50.000 ₫') &&
        reportUiText.includes('25.000 ₫'),
      'Financial report UI missing exact reconciled ledger values',
    )
    assert(
      admCtx.pageErrors.length === 0,
      `S3b admin pageErrors: ${admCtx.pageErrors.join('; ')}`,
    )
    assert(
      admCtx.consoleErrors.length === 0,
      `S3b admin consoleErrors: ${admCtx.consoleErrors.join('; ')}`,
    )
  } catch (err) {
    evidence.diagnostic = await capturePageDiagnostic(admCtx.page, {
      stage: 's3b-admin',
      pageErrors: admCtx.pageErrors,
      consoleErrors: admCtx.consoleErrors,
      failedRequests: admCtx.failedRequests.slice(-10),
    })
    throw err
  } finally {
    await admCtx.context.close()
  }

  // Exact ledger check for Session 3B:
  // Received: Appt A (50k + 100k + 150k = 300k) + Appt B (50k) + Appt C (50k) = 400000
  // Completed refund: Appt B 50% = 25000 (Appt C 50000 is APPROVED -> pendingRefundVnd=50000, NOT completed!)
  // Net cash flow: 400000 - 25000 = 375000
  // Service revenue: Appt A issued bill = 300000
  // Cancellation fee: Appt B fee bill = 25000
  assert(
    Boolean(exactReport) &&
      exactReport.timezone === 'Asia/Ho_Chi_Minh' &&
      exactReport.summary.grossReceivedVnd === '400000' &&
      exactReport.summary.completedRefundVnd === '25000' &&
      exactReport.summary.netCashFlowVnd === '375000' &&
      exactReport.summary.heldDepositVnd === '0' &&
      exactReport.summary.pendingRefundVnd === '50000' &&
      exactReport.summary.serviceRevenueVnd === '300000' &&
      exactReport.summary.cancellationFeeVnd === '25000' &&
      exactReport.summary.noShowFeeVnd === '0' &&
      exactReport.summary.outstandingVnd === '0' &&
      exactReport.summary.reconciliationVnd === '0' &&
      exactReport.summary.completedUnbilledCount === 0 &&
      exactReport.daily.length >= 2 &&
      exactReport.byService.length === 1 &&
      exactReport.byService[0].serviceRevenueVnd === '300000',
    `Exact 11-field financial report mismatch: ${JSON.stringify(exactReport?.summary)}`,
  )
  // Verify CASH manual receipt cannot be manually refunded (FINAL-INT08; 10th/final login <= 10/60s)
  await api.loginRoles(['ADMIN'])
  const cashElig = await api.req(
    'GET',
    `/receipts/${cashReceiptId}/refund-eligibility`,
    null,
    'ADMIN',
    200,
  )
  assert(
    cashElig.canRefund === false && cashElig.refundableVnd === '0',
    'CASH manual receipt must not be eligible for manual refund',
  )

  evidence.details = {
    FINAL_INT07_50pct_clinic_reschedule: {
      status: 'PASS (REAL BROWSER)',
      rescheduleAnchorPreserved: true,
      refund50ApptId: apptB.appointmentId,
      refund50AmountVnd: '25000',
      cancelFeeBillId: bFeeBill.id,
      clinicCancelApptId: apptC.appointmentId,
      clinicRefundStatus: 'APPROVED',
      negativeNetCashFlowDay: refundDayVn,
      negativeNetCashFlowVnd: negReport.summary.netCashFlowVnd,
    },
    FINAL_INT10_INT11: {
      status: 'PASS (REAL BROWSER)',
      appointmentId: apptA.appointmentId,
      billId: billAId,
      allocatedDepositVnd: '50000',
      cashReceiptVnd: '100000',
      bankManualReceiptVnd: '150000',
      finalOutstandingVnd: '0',
      finalSettlementStatus: 'PAID',
      overcollection409: 'RECEIPT_AMOUNT_EXCEEDED',
      versionConflict409: 'VERSION_CONFLICT',
      cashReceiptRefundEligible: cashElig.canRefund,
    },
    FINAL_INT12: {
      status: 'PASS (REAL BROWSER)',
      from: fromDate,
      to: toDate,
      timezone: exactReport.timezone,
      summary: exactReport.summary,
      dailyCount: exactReport.daily.length,
      byService: exactReport.byService,
    },
  }
}

// ============================================================================
// SESSION 4: FINAL-INT13 (Feature Gates) & FINAL-INT14 (RBAC, Ownership, Session Safety, 320px/Dark/Keyboard)
// ============================================================================
async function runScenarioS4({
  bootstrap,
  proto,
  vite,
  browser,
  api,
  evidence,
}) {
  await api.loginRoles(['ADMIN', 'RECEPTIONIST', 'DOCTOR', 'PATIENT'])

  // Create & settle 1 SERVICE appointment owned by PATIENT A + 1 AWAITING_PAYMENT hold for expiry under gate OFF
  const apptOwned = await api.req(
    'POST',
    '/appointment-checkouts',
    {
      medicalServiceId: bootstrap.medicalServiceId,
      scheduleId: bootstrap.slots[0].scheduleId,
      startAt: bootstrap.slots[0].startAt,
      requestKey: 's4-owned-appt',
      reason: 'Synthetic S4 owned',
      expectedPriceVnd: '300000',
      expectedDepositVnd: '50000',
    },
    'PATIENT',
    201,
  )
  const ownedPay = await proto.send('transfer', {
    appointmentId: apptOwned.appointmentId,
    amountVnd: '50000',
    reference: 'synthetic-s4-owned',
  })

  const apptHold = await api.req(
    'POST',
    '/appointment-checkouts',
    {
      medicalServiceId: bootstrap.medicalServiceId,
      scheduleId: bootstrap.slots[1].scheduleId,
      startAt: bootstrap.slots[1].startAt,
      requestKey: 's4-gate-hold',
      reason: 'Synthetic S4 gate hold',
      expectedPriceVnd: '300000',
      expectedDepositVnd: '50000',
    },
    'PATIENT',
    201,
  )
  await proto.send('prepare', { appointmentId: apptHold.appointmentId })

  // --- FINAL-INT13.1: Backend Creation Gate OFF ---
  await proto.send('gate', { enabled: false })
  await api.req(
    'POST',
    '/appointment-checkouts',
    {
      medicalServiceId: bootstrap.medicalServiceId,
      scheduleId: bootstrap.slots[2].scheduleId,
      startAt: bootstrap.slots[2].startAt,
      requestKey: 's4-new-blocked',
      expectedPriceVnd: '300000',
      expectedDepositVnd: '50000',
    },
    'PATIENT',
    503,
    'CHECKOUT_NOT_AVAILABLE',
  )
  // Existing checkout readable & hold expiry + late settlement still work under gate OFF!
  await api.req(
    'GET',
    `/appointment-checkouts/${apptOwned.appointmentId}`,
    null,
    'PATIENT',
    200,
  )
  await api.req('GET', `/payments/${ownedPay.paymentId}`, null, 'PATIENT', 200)
  await proto.send('advance', { seconds: 601 })
  const lateUnderGateOff = await proto.send('transfer', {
    appointmentId: apptHold.appointmentId,
    amountVnd: '50000',
    reference: 'synthetic-s4-late-gate-off',
  })
  assert(
    lateUnderGateOff.appointmentStatus === 'CANCELLED' &&
      lateUnderGateOff.reviewCount === 1,
    'Hold expiry and late REVIEW must still work when creation gate is OFF',
  )
  await proto.send('gate', { enabled: true })

  // --- FINAL-INT14 HTTP RBAC & Ownership (including newly registered synthetic PATIENT B!) ---
  const patBEmail = 'synthetic-patient-b@example.invalid'
  const patBPass = 'SyntheticPass123!'
  await api.req(
    'POST',
    '/auth/register',
    { fullName: 'Synthetic Patient B', email: patBEmail, password: patBPass },
    null,
    201,
  )
  const patBLogin = await api.req(
    'POST',
    '/auth/login',
    { email: patBEmail, password: patBPass },
    null,
    200,
  )
  api.setToken('PATIENT_B', patBLogin.accessToken)

  // Foreign ownership -> 404
  await api.req(
    'GET',
    `/appointment-checkouts/${apptOwned.appointmentId}`,
    null,
    'PATIENT_B',
    404,
  )
  await api.req(
    'GET',
    `/payments/${ownedPay.paymentId}`,
    null,
    'PATIENT_B',
    404,
  )
  // Anonymous -> 401
  await api.req('GET', `/payments/${ownedPay.paymentId}`, null, null, 401)
  await api.req('GET', '/reports/financial', null, null, 401)
  // DOCTOR forbidden -> 403
  await api.req(
    'GET',
    `/appointment-checkouts/${apptOwned.appointmentId}`,
    null,
    'DOCTOR',
    403,
  )
  await api.req('GET', `/payments/${ownedPay.paymentId}`, null, 'DOCTOR', 403)
  await api.req('GET', '/reports/financial', null, 'DOCTOR', 403)
  // RECEPTIONIST forbidden from financial report & eligibility -> 403
  await api.req('GET', '/reports/financial', null, 'RECEPTIONIST', 403)
  await api.req(
    'GET',
    `/receipts/${lateUnderGateOff.receiptIds[0]}/refund-eligibility`,
    null,
    'RECEPTIONIST',
    403,
  )

  // --- FINAL-INT13.2: FE VITE_FINANCE_ENABLED=false + VITE_CHECKOUT_ENABLED=false -> SERVICE cancel BLOCKED (never sends legacy cancel!) ---
  await vite.start({ checkout: false, payment: true, finance: false })
  const finOffCtx = await openBrowserContext(browser)
  try {
    await loginInBrowser(finOffCtx.page, bootstrap.accounts.PATIENT)
    // Existing checkout snapshot still readable when checkout creation OFF & payment ON!
    await navigateSpa(
      finOffCtx.page,
      `/booking/checkout/${apptOwned.appointmentId}`,
    )
    await finOffCtx.page
      .getByRole('heading', { name: 'Đã thanh toán tiền đặt cọc' })
      .waitFor({ state: 'visible', timeout: 15_000 })

    // Open /appointments -> click Hủy lịch on existing SERVICE appointment -> must show VITE_FINANCE_ENABLED block & disable submit!
    await navigateSpa(finOffCtx.page, '/appointments')
    await finOffCtx.page
      .getByRole('button', { name: 'Hủy lịch' })
      .first()
      .waitFor({ state: 'visible', timeout: 15_000 })
    await finOffCtx.page
      .getByRole('button', { name: 'Hủy lịch' })
      .first()
      .click()
    await finOffCtx.page
      .getByText(/VITE_FINANCE_ENABLED=true/)
      .waitFor({ state: 'visible', timeout: 15_000 })
    await finOffCtx.page.locator('#cancel-reason').fill('Attempt legacy cancel')
    assert(
      await finOffCtx.page
        .getByRole('button', { name: 'Xác nhận hủy lịch' })
        .isDisabled(),
      'SERVICE cancel must stay disabled when VITE_FINANCE_ENABLED=false',
    )
    assert(
      finOffCtx.pageErrors.length === 0,
      `Fin-off pageErrors: ${finOffCtx.pageErrors.join('; ')}`,
    )
  } finally {
    await finOffCtx.context.close()
  }

  // --- FINAL-INT13.3: FE VITE_PAYMENT_ENABLED=false + VITE_CHECKOUT_ENABLED=true -> positive-deposit blocked, zero-deposit allowed! ---
  await vite.start({ checkout: true, payment: false, finance: true })
  const payOffCtx = await openBrowserContext(browser)
  try {
    await loginInBrowser(payOffCtx.page, bootstrap.accounts.PATIENT)
    await selectWizardToStep4(
      payOffCtx.page,
      'CO_SVC_1',
      bootstrap.slots[3].startAt,
    )
    await payOffCtx.page
      .getByText(/Cổng thanh toán đặt cọc chưa được kích hoạt/)
      .waitFor({ state: 'visible', timeout: 15_000 })
    assert(
      await payOffCtx.page
        .getByRole('button', { name: 'Tạo phiên giữ chỗ & Tiếp tục' })
        .isDisabled(),
      'Positive-deposit checkout must be disabled when VITE_PAYMENT_ENABLED=false',
    )
    // Verify 320px responsive + dark mode + keyboard focus + clean storage + logout isolation!
    await payOffCtx.page.setViewportSize({ width: 320, height: 700 })
    await payOffCtx.page.evaluate(() =>
      document.documentElement.classList.add('dark'),
    )
    const overflow = await payOffCtx.page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    )
    assert(overflow <= 2, `Expected 320px overflow <= 2, got ${overflow}`)
    await assertCleanStorage(payOffCtx.page)

    // Keyboard navigation focus check on back button
    await payOffCtx.page.setViewportSize({ width: 1280, height: 800 })
    await payOffCtx.page.keyboard.press('Tab')
    const hasActiveFocus = await payOffCtx.page.evaluate(
      () =>
        document.activeElement !== null &&
        document.activeElement !== document.body,
    )
    assert(hasActiveFocus, 'Expected visible keyboard focus after Tab')

    // Logout clears session & redirects to /login
    await payOffCtx.page.getByRole('button', { name: /Đăng xuất/ }).click()
    await payOffCtx.page.waitForURL(/\/login$/, { timeout: 15_000 })
    await assertCleanStorage(payOffCtx.page)
    assert(
      payOffCtx.pageErrors.length === 0,
      `Pay-off pageErrors: ${payOffCtx.pageErrors.join('; ')}`,
    )
  } finally {
    await payOffCtx.context.close()
  }

  // --- FINAL-INT14 Browser DOCTOR route guard (/forbidden) ---
  await vite.start({ checkout: true, payment: true, finance: true })
  const docCtx = await openBrowserContext(browser)
  try {
    await loginInBrowser(docCtx.page, bootstrap.accounts.DOCTOR)
    for (const forbiddenRoute of [
      `/booking/checkout/${apptOwned.appointmentId}`,
      '/payments',
      '/refunds',
      '/bills',
    ]) {
      await navigateSpa(docCtx.page, forbiddenRoute)
      await docCtx.page.waitForURL(/\/forbidden$/, { timeout: 15_000 })
    }
    assert(
      docCtx.pageErrors.length === 0,
      `Doctor pageErrors: ${docCtx.pageErrors.join('; ')}`,
    )
  } finally {
    await docCtx.context.close()
  }

  evidence.details = {
    FINAL_INT13: {
      status: 'PASS (REAL BROWSER + REAL HTTP)',
      backendGateOffNew503: 'CHECKOUT_NOT_AVAILABLE',
      backendGateOffHoldExpiryAndLateReview: true,
      feCheckoutOffExistingReadAllowed: true,
      feFinanceOffServiceCancelBlocked: true,
      fePaymentOffPositiveDepositBlocked: true,
    },
    FINAL_INT14: {
      status: 'PASS (REAL BROWSER + REAL HTTP)',
      patientBForeignOwnership404: true,
      anonymous401: true,
      doctorForbiddenRoutesAndApi403: true,
      receptionistReportEligibility403: true,
      logoutClearsMemorySession: true,
      storageClean: true,
      responsive320DarkKeyboard: true,
    },
  }
}

async function main() {
  const { scenario, reportPath } = parseArgs(process.argv.slice(2))
  const proto = new ProtocolClient()
  const startedAt = new Date().toISOString()
  const evidence = {
    scenario,
    startedAt,
    status: 'FAIL',
    details: {},
    error: null,
  }
  let vite = null
  let browser = null

  try {
    const bootstrap = await proto.readBootstrap()
    vite = new ViteManager(bootstrap.baseUrl)
    browser = await chromium.launch({ headless: true })
    const api = new ApiClient(bootstrap)

    const ctx = { bootstrap, proto, vite, browser, api, evidence }
    if (scenario === 's1') await runScenarioS1(ctx)
    else if (scenario === 's2') await runScenarioS2(ctx)
    else if (scenario === 's3a') await runScenarioS3a(ctx)
    else if (scenario === 's3b') await runScenarioS3b(ctx)
    else if (scenario === 's4') await runScenarioS4(ctx)
    else throw new Error(`Unknown scenario: ${scenario}`)

    evidence.status = 'PASS'
    evidence.commandsExecuted = proto.seq
    evidence.finishedAt = new Date().toISOString()
  } catch (err) {
    evidence.status = 'FAIL'
    evidence.error = sanitizeErrorMessage(err)
    evidence.finishedAt = new Date().toISOString()
    process.exitCode = 1
  } finally {
    if (browser) {
      try {
        await browser.close()
      } catch {
        // Ignore close errors
      }
    }
    if (vite) {
      await vite.stop()
    }
    proto.close()
    if (reportPath) {
      try {
        fs.mkdirSync(path.dirname(reportPath), { recursive: true })
        fs.writeFileSync(reportPath, JSON.stringify(evidence, null, 2), 'utf8')
      } catch {
        // Never emit to stdout
      }
    }
  }
}

void main()
