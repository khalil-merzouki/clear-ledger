# User Management

See the [functional requirements](https://app.notion.com/p/4212db5d7274818f8500e66ef27faf44) and the [local admin setup](development.md#provision-a-merchant-admin).

## Account lifecycle

- Accounts start pending and become active when the user opens the invitation and sets a password. Active users can sign in. Disabling an account immediately revokes its sessions. Reactivation restores access with the existing credentials.
- Activation and reset links expire after 60 minutes and can be used once. Resending issues a replacement. Users who lose access to their work email contact support.
- Passwords require at least 15 characters. Email codes expire after 10 minutes and allow five attempts. Resending after 60 seconds supersedes the old code. Sessions expire after 15 minutes of inactivity or 8 hours total.
- Users can enroll up to 10 passkeys and remove them from **Security settings**. Password recovery revokes all sessions and passkeys. Changing a password while signed in rotates the current session and revokes other sessions while preserving passkeys.
- Admin invitations, role changes, disables, reactivations, admin-initiated resets, password changes, and passkey changes require fresh verification. Merchant admins cannot disable or demote their last active admin.

## API

All paths start with `/api`. The browser sends the session cookie on same-origin requests. Mutation endpoints require the configured `Origin`. A protected action takes the grant returned by email or passkey verification for that action.

| Method | Path                        | Purpose                                                   |
| ------ | --------------------------- | --------------------------------------------------------- |
| GET    | `/auth/session`             | Read the signed-in user, role, and merchant               |
| POST   | `/auth/logout`              | Revoke the current session                                |
| POST   | `/auth/activate`            | Accept an invitation and set the initial password         |
| POST   | `/auth/password/start`      | Start password sign-in                                    |
| POST   | `/auth/password/resend`     | Request a replacement email code                          |
| POST   | `/auth/password/verify`     | Exchange a sign-in code for a session                     |
| POST   | `/auth/passkey/options`     | Start passkey sign-in with an email                       |
| POST   | `/auth/passkey/verify`      | Verify the passkey and create a session                   |
| POST   | `/auth/reset/request`       | Request a password recovery link                          |
| POST   | `/auth/reset/complete`      | Reset the password with the emailed link                  |
| POST   | `/auth/step-up/start`       | Start email or passkey verification for a specific action |
| POST   | `/auth/step-up/resend`      | Replace the action's email code                           |
| POST   | `/auth/step-up/email`       | Exchange the action's email code for a grant              |
| POST   | `/auth/step-up/passkey`     | Exchange a passkey assertion for a grant                  |
| POST   | `/auth/step-up/cancel`      | Discard a pending challenge or grant                      |
| POST   | `/account/password`         | Change the signed-in user's password                      |
| GET    | `/account/passkeys`         | List the user's passkeys                                  |
| POST   | `/account/passkeys/options` | Start passkey enrollment with a grant                     |
| POST   | `/account/passkeys`         | Finish passkey enrollment                                 |
| DELETE | `/account/passkeys/:id`     | Remove a passkey                                          |
| GET    | `/users`                    | List users in the admin's merchant                        |
| POST   | `/users/invitations`        | Invite a user in the admin's merchant                     |
| POST   | `/users/:id/invitation`     | Reissue a pending invitation                              |
| POST   | `/users/:id/reset`          | Send a user a password reset link                         |
| PATCH  | `/users/:id/role`           | Change a merchant user's role                             |
| PATCH  | `/users/:id/status`         | Disable or reactivate a merchant user                     |

## Environment

- `DATABASE_URL` connects the API to PostgreSQL. The API applies identity migrations on start.
- `APP_ORIGIN` defaults to `http://localhost:8080` in local Compose. For direct Vite development, configure the server to use the browser's Vite origin. The hostname also determines the WebAuthn relying party ID.
- Outside HTTP localhost, configure an HTTPS `APP_ORIGIN` and a randomly generated `AUTH_CODE_SECRET` of at least 32 characters.
- `SMTP_URL` and `MAIL_FROM` set the SMTP server and sender. Compose uses Mailpit. If an invitation or an admin-initiated reset fails to send, Team Access shows the delivery failure and the admin can reissue it.
