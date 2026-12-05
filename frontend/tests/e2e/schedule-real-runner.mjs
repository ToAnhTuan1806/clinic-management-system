// Real Vite + Spring Boot + isolated MySQL via MySqlBrowserAcceptanceHarnessTest.
import { chromium, expect, request } from '@playwright/test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const frames = createInterface({ input: process.stdin })[Symbol.asyncIterator]()
const qa = JSON.parse((await frames.next()).value)
const root = fileURLToPath(new URL('../../../', import.meta.url))
const frontend = 'http://localhost:5173'
const checks = []
const tokens = {}
let browser, vite, api
let step = 'fixture protocol'
let httpStatus
let result = { status: 'FAIL' }
try {
  assert.match(qa.baseUrl, /^http:\/\/127\.0\.0\.1:\d+$/)
  process.stdout.write(
    JSON.stringify({ id: '1', op: 'gate', enabled: false }) + '\n',
  )
  assert.equal(JSON.parse((await frames.next()).value).ok, true)
  const env = {
    ...process.env,
    VITE_API_BASE_URL: qa.baseUrl,
    VITE_GOOGLE_CLIENT_ID: '',
    VITE_D13_API_READY: 'true',
  }
  for (const domain of [
    'AUTH',
    'DIRECTORY',
    'SCHEDULE',
    'BOOKING',
    'PROFILE',
    'PATIENT',
    'EXAMINATION',
    'HISTORY',
    'PRESCRIPTION',
    'SERVICE_CATALOG',
    'CHECKOUT',
    'PAYMENT',
    'FINANCE',
  ])
    env[`VITE_${domain}_MOCK`] = 'false'
  for (const domain of ['CHECKOUT', 'PAYMENT', 'FINANCE'])
    env[`VITE_${domain}_ENABLED`] = 'false'
  vite = spawn(
    process.execPath,
    [
      'node_modules/vite/bin/vite.js',
      '--host',
      'localhost',
      '--port',
      '5173',
      '--strictPort',
    ],
    { cwd: root + 'frontend', env, stdio: 'ignore' },
  )
  step = 'standalone Vite startup'
  let ready = false
  for (let attempt = 0; attempt < 60; attempt++) {
    if (vite.exitCode !== null) throw Error('VITE_START_FAILED')
    if (
      await fetch(frontend + '/login')
        .then((r) => r.status === 200)
        .catch(() => false)
    ) {
      ready = true
      break
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  assert(ready, 'Vite login page did not become ready')
  api = await request.newContext({ baseURL: qa.baseUrl })
  assert.equal((await api.get('/api/v1/health')).status(), 200)
  assert.equal((await api.get('/login')).status(), 401)
  browser = await chromium.launch({ headless: true })
  async function login(role) {
    const context = await browser.newContext()
    const page = await context.newPage()
    page.setDefaultTimeout(20000)
    await page.goto(frontend + '/login')
    await page
      .getByLabel('Email', { exact: true })
      .fill(qa.accounts[role].email)
    await page
      .getByLabel('M\u1eadt kh\u1ea9u', { exact: true })
      .fill(qa.accounts[role].password)
    const response = page.waitForResponse(
      (r) =>
        r.url() === qa.baseUrl + '/api/v1/auth/login' &&
        r.request().method() === 'POST',
    )
    await page
      .getByRole('button', { name: '\u0110\u0103ng nh\u1eadp', exact: true })
      .click()
    const loggedIn = await response
    assert.equal(loggedIn.status(), 200)
    tokens[role] = (await loggedIn.json()).data.accessToken
    await page.waitForURL(role === 'PATIENT' ? '**/booking' : '**/dashboard')
    return { context, page }
  }
  const move = (page, path) =>
    page.evaluate((target) => {
      history.pushState(null, '', target)
      dispatchEvent(new PopStateEvent('popstate'))
    }, path)
  const scheduleResponse = (page) =>
    page.waitForResponse((r) => {
      const url = new URL(r.url())
      return (
        url.origin === qa.baseUrl &&
        url.pathname === '/api/v1/doctor-schedules' &&
        url.searchParams.get('doctorId') === qa.doctorId &&
        r.status() === 200
      )
    })
  for (const role of ['ADMIN', 'RECEPTIONIST', 'DOCTOR']) {
    step = role + ' real login'
    const { context, page } = await login(role)
    step = role + ' real doctor schedules'
    const response = role === 'DOCTOR' ? scheduleResponse(page) : null
    await move(page, '/schedules')
    if (role === 'DOCTOR') {
      await response
      await expect(page.getByText(/L\u1ecbch c\u1ee7a t\u00f4i:/)).toBeVisible()
      await expect(
        page.getByRole('button', {
          name: 'Th\u00eam ca l\u00e0m vi\u1ec7c',
          exact: true,
        }),
      ).toHaveCount(0)
      const actor = await api.get('/api/v1/auth/me', {
        headers: { Authorization: 'Bearer ' + tokens[role] },
      })
      assert.notEqual((await actor.json()).data.id, qa.doctorId)
      assert.equal(
        (
          await api.get('/api/v1/doctor-schedules?doctorId=999999', {
            headers: { Authorization: 'Bearer ' + tokens[role] },
          })
        ).status(),
        403,
      )
    } else {
      const filter = page.getByRole('combobox', {
        name: 'L\u1ecdc theo b\u00e1c s\u0129',
      })
      await expect(filter).toContainText('CO_DR')
      const response = scheduleResponse(page)
      await filter.selectOption(qa.doctorId)
      await response
      await expect(filter).toHaveValue(qa.doctorId)
    }
    checks.push(role + ' uses real doctorId and role scope')
    await context.close()
  }
  step = 'patient real browser booking'
  const { context, page } = await login('PATIENT')
  await page
    .getByRole('button', { name: /Synthetic checkout specialty 1/ })
    .click()
  await page
    .getByRole('button', { name: /Ch\u1ecdn b\u00e1c s\u0129/ })
    .first()
    .click()
  const date = new Date(new Date(qa.slots[0].startAt).getTime() + 7 * 3600000)
    .toISOString()
    .slice(0, 10)
  await page.locator('input[type="date"]').fill(date)
  await page
    .locator('button:has-text(":")')
    .filter({ hasText: '-' })
    .first()
    .click()
  await page
    .getByRole('button', { name: /Ti\u1ebfp t\u1ee5c x\u00e1c nh\u1eadn/ })
    .click()
  await page
    .locator('#booking-reason')
    .fill('Synthetic independent architecture acceptance')
  await page
    .getByRole('button', {
      name: /X\u00e1c nh\u1eadn & \u0110\u1eb7t l\u1ecbch/,
    })
    .click()
  const bookedResponse = page.waitForResponse(
    (r) =>
      r.url() === qa.baseUrl + '/api/v1/appointments' &&
      r.request().method() === 'POST',
  )
  await page
    .getByRole('button', {
      name: /\u0110\u1ed3ng \u00fd & \u0110\u1eb7t l\u1ecbch/,
    })
    .click()
  const booked = await bookedResponse
  step = 'patient booking response'
  httpStatus = booked.status()
  assert.equal(booked.status(), 201)
  let appointment = (await booked.json()).data
  await expect(
    page.getByRole('heading', {
      name: '\u0110\u1eb7t l\u1ecbch kh\u00e1m th\u00e0nh c\u00f4ng!',
    }),
  ).toBeVisible()
  assert(
    await page.evaluate(
      () =>
        Object.keys(localStorage).every((k) => k === 'clinic-theme') &&
        sessionStorage.length === 0,
    ),
  )
  await page.reload()
  await page.waitForURL('**/login')
  await context.close()
  let serverNow = qa.serverNow
  let frameId = 1
  for (const action of ['confirmation', 'check-in']) {
    step = 'appointment ' + action
    // Align the frozen QA clock with creation time, then the scheduled clinic date.
    const target =
      action === 'confirmation'
        ? Date.parse(appointment.createdAt) + 1000
        : Date.parse(appointment.startAt) - 5 * 60000
    const seconds = Math.max(
      0,
      Math.ceil((target - Date.parse(serverNow)) / 1000),
    )
    process.stdout.write(
      JSON.stringify({ id: String(++frameId), op: 'advance', seconds }) + '\n',
    )
    const advanced = JSON.parse((await frames.next()).value)
    assert.equal(advanced.ok, true)
    serverNow = advanced.data.serverNow
    const refreshed = await api.post('/api/v1/auth/login', {
      data: qa.accounts.RECEPTIONIST,
    })
    assert.equal(refreshed.status(), 200)
    tokens.RECEPTIONIST = (await refreshed.json()).data.accessToken
    const response = await api.post(
      `/api/v1/appointments/${appointment.id}/${action}`,
      {
        headers: { Authorization: 'Bearer ' + tokens.RECEPTIONIST },
        data: { expectedVersion: appointment.version },
      },
    )
    httpStatus = response.status()
    assert.equal(response.status(), 200)
    appointment = (await response.json()).data
  }
  assert.equal(appointment.status, 'CHECKED_IN')
  checks.push('PATIENT browser booking, confirmation/check-in, memory-only JWT')
  result = {
    status: 'PASS',
    checks,
    frontend: 'standalone Vite',
    backend: 'standalone Spring Boot',
    explicitApiOrigin: true,
    realHttp: true,
    mocks: false,
    screenshots: 0,
  }
} catch (error) {
  result = { status: 'FAIL', step, httpStatus, errorType: error.name, checks }
  process.exitCode = 1
} finally {
  await browser?.close()
  await api?.dispose()
  if (vite && vite.exitCode === null) {
    const exited = new Promise((resolve) => vite.once('exit', resolve))
    vite.kill()
    await exited
  }
  await writeFile(
    new URL(
      '../../../backend/build/s4-08-cleanup-browser.json',
      import.meta.url,
    ),
    JSON.stringify(result, null, 2),
  )
  process.stdin.destroy()
}
