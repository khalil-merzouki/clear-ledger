import { expect, test } from './browser'
import { demoSession, mockSession } from './identity-fixtures'

const challenge = { id: '22222222-2222-4222-8222-222222222222' }
const user = {
  id: '33333333-3333-4333-8333-333333333333',
  email: 'agent@northstar.example',
  status: 'pending',
  role: 'agent',
}
const admin = { ...demoSession, role: 'admin' } as const
const token = 'test-link-token'
const password = 'a carefully selected demo phrase'

test('requires sign-in, checks the email code, and signs out', async ({
  page,
}) => {
  await mockSession(page, null)
  await page.route('**/api/auth/password/start', (route) => {
    const credentials = route.request().postDataJSON()
    if (
      credentials.email === demoSession.email &&
      credentials.password === password
    )
      return route.fulfill({ json: challenge })
    return route.fulfill({
      status: 401,
      json: { message: 'Incorrect email or password.' },
    })
  })
  await page.route('**/api/auth/password/resend', (route) =>
    route.fulfill({ json: { accepted: true } }),
  )
  await page.route('**/api/auth/password/verify', async (route) => {
    if (route.request().postDataJSON().code === '123456') {
      await mockSession(page, demoSession)
      await route.fulfill({ json: { authenticated: true } })
    } else
      await route.fulfill({
        status: 401,
        json: { message: 'Sign-in could not be verified' },
      })
  })
  await page.route('**/api/auth/logout', async (route) => {
    await mockSession(page, null)
    await route.fulfill({ json: { authenticated: false } })
  })
  await page.goto('/deposits')
  await expect(page).toHaveURL(/\/login$/)
  await expect(
    page.getByRole('link', { name: 'Create a new account' }),
  ).toHaveAttribute('href', '/signup')
  await page.getByRole('button', { name: 'Sign in with a passkey' }).click()
  await expect(page.getByRole('alert')).toHaveText(
    'Enter your work email before using a passkey.',
  )
  for (const credentials of [
    { email: 'unknown@northstar.example', password },
    { email: demoSession.email, password: 'wrong password' },
  ]) {
    await page.getByLabel('Work email').fill(credentials.email)
    await page
      .getByLabel('Password', { exact: true })
      .fill(credentials.password)
    await page.getByRole('button', { name: 'Continue with password' }).click()
    await expect(page.getByRole('alert')).toHaveText(
      'Incorrect email or password.',
    )
    await expect(page.getByLabel('Email code')).toHaveCount(0)
  }
  await page.getByLabel('Work email').fill(demoSession.email)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Continue with password' }).click()
  await expect(
    page.getByRole('heading', { name: 'Verify your sign-in' }),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Resend code' }).click()
  await expect(page.getByRole('status')).toContainText('replacement code')
  await page.getByLabel('Email code').fill('000000')
  await page.getByRole('button', { name: 'Verify and sign in' }).click()
  await expect(page.getByRole('alert')).toHaveText(
    'Sign-in could not be verified',
  )
  await page.getByLabel('Email code').fill('123456')
  await page.getByRole('button', { name: 'Verify and sign in' }).click()
  await expect(
    page.getByRole('heading', { name: 'Deposits', exact: true }),
  ).toBeVisible()
  await page.getByText(demoSession.email, { exact: true }).click()
  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(page).toHaveURL(/\/login$/)
})

test('activates from an invitation and resets through a separate email link', async ({
  page,
}) => {
  await mockSession(page, null)
  await page.route('**/api/auth/activate', (route) => {
    expect(route.request().postDataJSON()).toEqual({ token, password })
    return route.fulfill({ json: { activated: true } })
  })
  await page.route('**/api/auth/reset/request', (route) =>
    route.fulfill({ json: { accepted: true } }),
  )
  await page.route('**/api/auth/reset/complete', (route) =>
    route.fulfill({ json: { reset: true } }),
  )
  await page.goto('/activate')
  await expect(page.getByRole('alert')).toHaveText(
    'Open the link from your ClearLedger email.',
  )
  await page.goto(`/activate#token=${token}`)
  // The fragment is set by email navigation and the page reads it at mount.
  await page.reload()
  await page.getByLabel('New password').fill(password)
  await page.getByLabel('Confirm password').fill('mismatched')
  await page.getByRole('button', { name: 'Activate account' }).click()
  await expect(page.getByRole('alert')).toHaveText('Passwords must match.')
  await page.getByLabel('Confirm password').fill(password)
  await page.getByRole('button', { name: 'Activate account' }).click()
  await expect(page.getByRole('status')).toHaveText('Your account is active.')
  await expect(page).toHaveURL(/\/activate$/)
  await page.getByRole('link', { name: 'Back to sign in' }).click()
  await page.getByRole('link', { name: 'Forgot password?' }).click()
  await expect(
    page.getByRole('heading', { name: 'Forgot password' }),
  ).toBeVisible()
  await page.getByLabel('Work email').fill(demoSession.email)
  await page.getByRole('button', { name: 'Request reset link' }).click()
  await expect(page.getByRole('status')).toContainText(
    'If the account is eligible',
  )
  await page.goto(`/reset-password#token=${token}`)
  await page.getByLabel('New password').fill(password)
  await page.getByLabel('Confirm password').fill(password)
  await page.getByRole('button', { name: 'Reset password' }).click()
  await expect(page.getByRole('status')).toHaveText('Your password was reset.')
})

test('invites, resends, and verifies privileged team changes', async ({
  page,
}) => {
  await mockSession(page, admin)
  await page.route('**/api/users', (route) => route.fulfill({ json: [admin] }))
  await page.route('**/api/users/invitations', (route) =>
    route.fulfill({ json: { user, delivery: 'sent' } }),
  )
  await page.route('**/api/users/*/invitation', (route) =>
    route.fulfill({ json: { delivery: 'retry' } }),
  )
  await page.route('**/api/auth/step-up/start', (route) =>
    route.fulfill({ json: { ...challenge, delivery: 'sent' } }),
  )
  await page.route('**/api/auth/step-up/cancel', (route) =>
    route.fulfill({ json: { cancelled: true } }),
  )
  await page.route('**/api/auth/step-up/email', (route) =>
    route.fulfill({ json: { grant: 'test-grant' } }),
  )
  await page.route('**/api/users/*/role', (route) => {
    expect(route.request().postDataJSON()).toEqual({
      role: 'supervisor',
      grant: 'test-grant',
    })
    return route.fulfill({
      json: { ...user, role: 'supervisor', status: 'active' },
    })
  })
  await page.route('**/api/users/*/status', (route) => {
    const { status } = route.request().postDataJSON()
    return route.fulfill({ json: { ...user, role: 'supervisor', status } })
  })
  await page.route('**/api/users/*/reset', (route) =>
    route.fulfill({ json: { delivery: 'sent' } }),
  )
  await page.goto('/team-access')
  await page.getByRole('button', { name: `Manage ${admin.email}` }).click()
  await expect(
    page.getByRole('button', { name: 'Disable user' }),
  ).toBeDisabled()
  await page.getByRole('button', { name: 'Close user details' }).click()
  await page.getByLabel('Email', { exact: true }).fill(user.email)
  await page.getByRole('button', { name: 'Send invitation' }).click()
  await expect(page.getByRole('status')).toHaveText('Invitation sent.')
  await page.getByRole('button', { name: `Manage ${user.email}` }).click()
  await page.getByRole('button', { name: 'Resend invitation' }).click()
  await expect(page.getByRole('alert')).toContainText('Email delivery failed')
  await page.getByLabel('New role').selectOption('supervisor')
  await page.getByRole('button', { name: 'Change role' }).click()
  await completeStep(page)
  await expect(page.getByRole('status')).toHaveText('Role updated.')
  for (const [action, status] of [
    ['Disable user', 'Account disabled.'],
    ['Reactivate user', 'Account reactivated.'],
    ['Send password reset', 'Password reset email sent.'],
  ]) {
    await page.getByRole('button', { name: action }).click()
    await completeStep(page)
    await expect(page.getByRole('status')).toHaveText(status)
  }
  await page.getByRole('button', { name: 'Disable user' }).click()
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Send email code' })
    .click()
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()
  await expect(page.getByRole('dialog')).toBeHidden()
})

test('manages personal credentials through the security screen', async ({
  page,
}) => {
  await mockSession(page, admin)
  await page.route('**/api/account/passkeys', (route) =>
    route.fulfill({
      json: [
        {
          id: 'example-key',
          label: 'Laptop',
          createdAt: '2026-11-25T12:00:00Z',
        },
      ],
    }),
  )
  await page.route('**/api/account/passkeys/example-key', (route) =>
    route.fulfill({ json: { removed: true } }),
  )
  await page.route('**/api/auth/step-up/start', (route) =>
    route.fulfill({ json: { ...challenge, delivery: 'sent' } }),
  )
  await page.route('**/api/auth/step-up/email', (route) =>
    route.fulfill({ json: { grant: 'test-grant' } }),
  )
  await page.route('**/api/account/password', (route) =>
    route.fulfill({ json: { authenticated: true } }),
  )
  await page.goto('/deposits')
  await page.getByText(admin.email, { exact: true }).click()
  await page.getByRole('link', { name: 'Security settings' }).click()
  await expect(
    page.getByRole('heading', { name: 'Security settings' }),
  ).toBeVisible()
  await page.getByLabel('New password').fill(password)
  await page.getByLabel('Confirm password').fill(password)
  await page.getByRole('button', { name: 'Change password' }).click()
  await completeStep(page)
  await expect(page.getByRole('status')).toContainText('Password changed')
  await page.getByRole('button', { name: 'Remove Laptop' }).click()
  await completeStep(page)
  await expect(page.getByText('No passkeys registered.')).toBeVisible()
  await page.getByLabel('Passkey name').fill('Work laptop')
  await page.getByRole('button', { name: 'Add passkey' }).click()
  await expect(page.getByRole('dialog')).toContainText(
    'Add passkey Work laptop',
  )
})

async function completeStep(page: import('@playwright/test').Page) {
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: 'Send email code' }).click()
  await dialog.getByLabel('Email code').fill('123456')
  await dialog.getByRole('button', { name: 'Verify and continue' }).click()
  await expect(dialog).toBeHidden()
}

test('registers a merchant with sample accounts and opens Team Access', async ({
  page,
}) => {
  await mockSession(page, null)
  let signupRequests = 0
  let resendRequests = 0
  await page.route('**/api/auth/signup', (route) => {
    signupRequests++
    expect(route.request().postDataJSON()).toEqual({
      email: admin.email,
      password,
    })
    return route.fulfill({ json: { accepted: true } })
  })
  await page.route('**/api/auth/signup/resend', (route) => {
    resendRequests++
    expect(route.request().postDataJSON()).toEqual({ email: admin.email })
    return route.fulfill({ json: { accepted: true } })
  })
  await page.route('**/api/auth/signup/confirm', (route) => {
    const body = route.request().postDataJSON()
    expect(body.token).toBe(token)
    return route.fulfill({
      json: { passwordRequired: body.password !== password },
    })
  })
  await page.route('**/api/auth/signup/setup', async (route) => {
    if (route.request().method() === 'GET')
      return route.fulfill({ json: { email: admin.email } })
    expect(route.request().postDataJSON()).toEqual({
      name: 'Fictional Merchant',
      businessRegistrationNumber: 'SIM-100',
      accounts: [
        {
          currency: 'EUR',
          iban: 'NL87CLDG0000000001',
          bic: 'CLDGNL00',
          label: null,
        },
        {
          currency: 'GBP',
          iban: 'NL06CLDG0000000004',
          bic: 'CLDGNL00',
          label: null,
        },
      ],
    })
    await mockSession(page, {
      ...admin,
      merchant: { ...admin.merchant, name: 'Fictional Merchant' },
    })
    return route.fulfill({ json: { authenticated: true } })
  })
  await page.route('**/api/users', (route) => route.fulfill({ json: [] }))
  await page.goto('/')
  await page.getByRole('link', { name: 'Create a new account' }).click()
  await expect(
    page.getByRole('heading', { name: 'Create a new account' }),
  ).toBeVisible()
  const resend = page.getByRole('button', { name: /resend.*confirmation/i })
  await expect(resend).toHaveCount(0)
  await page.getByLabel('Email address').fill(admin.email)
  const passwordInput = page.getByLabel('Password', { exact: true })
  const confirmationInput = page.getByLabel('Confirm password', { exact: true })
  await passwordInput.fill(password)
  await confirmationInput.fill('a different demo password')
  await expect(passwordInput).toHaveAttribute('type', 'password')
  await expect(confirmationInput).toHaveAttribute('type', 'password')
  await page.getByRole('button', { name: 'Show password', exact: true }).click()
  await expect(passwordInput).toHaveAttribute('type', 'text')
  await expect(confirmationInput).toHaveAttribute('type', 'password')
  await page.getByRole('button', { name: 'Hide password', exact: true }).click()
  await expect(passwordInput).toHaveAttribute('type', 'password')
  await page.getByRole('button', { name: 'Show password confirmation' }).click()
  await expect(confirmationInput).toHaveAttribute('type', 'text')
  await page.getByRole('button', { name: 'Hide password confirmation' }).click()
  await expect(confirmationInput).toHaveAttribute('type', 'password')
  await page.getByRole('button', { name: 'Sign up' }).click()
  await expect(page.getByRole('alert')).toHaveText('Passwords must match.')
  await expect(resend).toHaveCount(0)
  expect(signupRequests).toBe(0)
  await confirmationInput.fill(password)
  await page.getByRole('button', { name: 'Sign up' }).click()
  await expect(
    page.getByRole('heading', { name: 'Check your email' }),
  ).toBeVisible()
  expect(signupRequests).toBe(1)
  await expect(page.getByLabel('Email address')).toHaveAttribute('readonly', '')
  await resend.click()
  await expect.poll(() => resendRequests).toBe(1)
  await page.goto('/confirm-signup#token=' + token)
  await page.getByLabel('Password').fill(password)
  await page.getByRole('button', { name: 'Confirm email' }).click()
  await expect(
    page.getByText('Use fictional business and bank details', { exact: false }),
  ).toBeVisible()
  await page.getByLabel('Merchant display name').fill('Fictional Merchant')
  await page.getByLabel('Business registration number').fill('SIM-100')
  await page.getByRole('button', { name: 'Use sample EUR account' }).click()
  await page.getByLabel('Add GBP receiving account').check()
  await page.getByRole('button', { name: 'Use sample GBP account' }).click()
  await page.getByRole('button', { name: 'Create workspace' }).click()
  await expect(page).toHaveURL(/\/deposits$/)
  await expect(page.getByRole('button', { name: 'Skip for now' })).toBeVisible()
  await page.getByRole('link', { name: 'Invite teammates' }).click()
  await expect(page).toHaveURL(/\/team-access$/)
})

test('returns a verified signup to merchant setup after email-code sign-in', async ({
  page,
}) => {
  await mockSession(page, null)
  await page.route('**/api/auth/password/start', (route) =>
    route.fulfill({ json: challenge }),
  )
  await page.route('**/api/auth/password/verify', (route) =>
    route.fulfill({ json: { authenticated: false, setupRequired: true } }),
  )
  await page.route('**/api/auth/signup/setup', (route) =>
    route.fulfill({ json: { email: admin.email } }),
  )
  await page.goto('/login')
  await page.getByLabel('Work email').fill(admin.email)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Continue with password' }).click()
  await page.getByLabel('Email code').fill('123456')
  await page.getByRole('button', { name: 'Verify and sign in' }).click()
  await expect(
    page.getByRole('heading', { name: 'Set up your merchant' }),
  ).toBeVisible()
  await expect(page.getByLabel('Merchant display name')).toBeVisible()
})
