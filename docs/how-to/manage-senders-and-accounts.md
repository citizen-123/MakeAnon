# Manage Senders, Accounts, and Private Aliases

Task-focused recipes for day-to-day alias and account management via `/api/v1`.

## Block or unblock a sender on a public alias

Block an exact sender address:

```sh
curl -X POST "$BASE_URL/api/v1/manage/$TOKEN/block" \
  -H "Content-Type: application/json" \
  -d '{"email":"spammer@example.com","isPattern":false,"reason":"Spam"}'
```

Block a glob pattern (`*` for any run of chars, `?` for one char, max 5 `*` wildcards):

```sh
curl -X POST "$BASE_URL/api/v1/manage/$TOKEN/block" \
  -H "Content-Type: application/json" \
  -d '{"email":"*@spam.example","isPattern":true}'
```

Unblock by the `id` returned when blocking (or listed in `GET /api/v1/manage/$TOKEN`):

```sh
curl -X DELETE "$BASE_URL/api/v1/manage/$TOKEN/block/$SENDER_ID"
```

Blocking and unblocking both invalidate the Redis alias cache so changes take effect on the next email.

## Filter, sort, and paginate private aliases

With `JWT` from `POST /api/v1/auth/login`:

```sh
curl -H "Authorization: Bearer $JWT" \
  "$BASE_URL/api/v1/aliases?active=true&sortBy=forwardCount&sortOrder=desc&page=1&limit=20"
```

`active` strictly accepts `true` or `false`. Any other value returns `400`.

## Rotate a user's password (and revoke old JWTs)

```sh
curl -X POST "$BASE_URL/api/v1/auth/change-password" \
  -H "Authorization: Bearer $JWT" \
  -H "Content-Type: application/json" \
  -d '{"currentPassword":"OldPassword1","newPassword":"NewPassword2"}'
```

Changing a password increments `User.tokenVersion` in PostgreSQL, immediately invalidating every previously issued JWT with `401`. Use the fresh `data.token` returned in the response for the current session.

## Set or clear an alias expiration date

```sh
# Set expiration to a future ISO date (within 365 days)
curl -X PATCH "$BASE_URL/api/v1/aliases/$ALIAS_ID" \
  -H "Authorization: Bearer $JWT" \
  -H "Content-Type: application/json" \
  -d '{"expiresAt":"2027-06-01T00:00:00.000Z"}'

# Clear expiration
curl -X PATCH "$BASE_URL/api/v1/aliases/$ALIAS_ID" \
  -H "Authorization: Bearer $JWT" \
  -H "Content-Type: application/json" \
  -d '{"expiresAt":null}'
```
