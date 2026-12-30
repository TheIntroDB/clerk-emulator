---
"clerk-emulator": minor
---

Implement the FAPI `/me` surface `<UserProfile />` needs, so an account page built on
Clerk's component renders locally instead of failing on endpoints the emulator did not
answer: `GET /v1/me` (and `/v1/me/<user id>`), `PATCH`/`DELETE /v1/me`,
`POST /v1/me/email_addresses` plus `prepare_verification` / `attempt_verification` /
delete, `GET /v1/me/sessions/active`, and `POST /v1/me/sessions/<id>/revoke`. Email
verification takes the fixed code `424242` — nothing is sent. A name change or a new
address sticks for the life of the process and the seed is back on restart. Nothing
changes for a client that never calls `/v1/me`: the routes are additive, and the only
edit to an existing response is the user payload inside `/v1/client`, which now carries
the FAPI user shape (`primary_email_address_id`, `*_enabled` flags, `object: "user"`).
