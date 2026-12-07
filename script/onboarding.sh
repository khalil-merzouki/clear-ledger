#!/usr/bin/env bash
set -e
cd -- "$(dirname -- "$0")/.."

if docker compose version >/dev/null 2>&1; then
  compose=(docker compose)
elif command -v docker-compose >/dev/null 2>&1; then
  compose=(docker-compose)
elif command -v brew >/dev/null 2>&1 &&
  [[ -x "$(brew --prefix)/opt/docker-compose/bin/docker-compose" ]]; then
  compose=("$(brew --prefix)/opt/docker-compose/bin/docker-compose")
else
  printf 'Docker Compose is required.\n' >&2
  exit 1
fi

printf 'Merchant name: '
IFS= read -r merchant_name
printf 'Merchant slug (e.g. acme-commerce): '
IFS= read -r merchant_slug
printf 'Admin email: '
IFS= read -r admin_email

"${compose[@]}" exec -T server \
  node - "$merchant_name" "$merchant_slug" "$admin_email" <<'JS'
const { openIdentityDatabase } = require('./dist/user-management/database')
const { provisionFirstAdmin } = require('./dist/user-management/provision')
const { IdentityMail } = require('./dist/user-management/mail')
const { emailSchema } = require('./dist/user-management/schemas')

async function main() {
  const [name, slug, email] = process.argv.slice(2).map(value => value.trim())
  if (!name || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
    throw new Error('Enter a merchant name and a slug such as acme-commerce.')
  }

  const adminEmail = emailSchema.parse(email)
  const db = openIdentityDatabase()
  try {
    const link = await provisionFirstAdmin(db, { name, slug }, adminEmail)
    if (!link) {
      console.log(`Admin already active for ${slug}.`)
      return
    }

    const delivery = await new IdentityMail().link('activation', link.email, link.raw)
    if (delivery !== 'sent') {
      throw new Error('Admin is pending. Rerun with the same details to resend the email.')
    }
    console.log(`Activation email sent to ${link.email}.`)
  } finally {
    await db.end()
  }
}

main().catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
JS
