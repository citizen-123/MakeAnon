# Create and Manage Your First Alias

In this tutorial you will create and verify an anonymous email alias, then block a sender and delete it using the live HTTP API (no account required).

## Prerequisites

- `curl` (and optionally `jq` for pretty-printing JSON)
- An email inbox you can check for the verification link
- Base URL set to your MakeAnon instance (for the public service, `https://makeanon.info`)

```sh
export BASE_URL="https://makeanon.info"
export DEST_EMAIL="you@example.com"
```

## 1. List available domains

```sh
curl -s "$BASE_URL/api/v1/domains" | jq .
```

Pick a domain `id` from `data[]` (or omit `domainId` to use the default domain).

## 2. Create a public alias

![Create New Alias form](../img/create-alias.png)

```sh
RESPONSE=$(curl -s -X POST "$BASE_URL/api/v1/alias" \
  -H "Content-Type: application/json" \
  -d "{\"destinationEmail\":\"$DEST_EMAIL\",\"label\":\"Tutorial test\"}")

echo "$RESPONSE" | jq .
export TOKEN=$(echo "$RESPONSE" | jq -r '.data.managementToken')
```

Save `managementToken`. MakeAnon cannot recover it if lost. At this point `emailVerified` is `false` and `isActive` is `false`, so the alias will **not** forward mail yet.

## 3. Verify your destination email

Open your inbox at `$DEST_EMAIL`, find the verification email from MakeAnon, and click the verification link (`GET /api/v1/verify/:token`).

Confirm the alias is now active (you can also paste your token in the web UI under **Manage**):

![Manage Your Aliases screen](../img/manage-alias.png)

```sh
curl -s "$BASE_URL/api/v1/manage/$TOKEN" | jq '{fullAddress: .data.fullAddress, emailVerified: .data.emailVerified, isActive: .data.isActive}'
```

## 4. Block a sender

Block mail from an unwanted domain using a glob pattern:

```sh
curl -s -X POST "$BASE_URL/api/v1/manage/$TOKEN/block" \
  -H "Content-Type: application/json" \
  -d '{"email":"*@spam.example","isPattern":true,"reason":"Testing blocklist"}' | jq .
```

## 5. Delete the alias

When you are finished testing, delete the alias:

```sh
curl -s -X DELETE "$BASE_URL/api/v1/manage/$TOKEN" | jq .
```

A follow-up `GET /api/v1/manage/$TOKEN` now returns `404`.

## Next steps

- Learn how MakeAnon protects your real address in [Security and privacy model](../explanation/security-and-privacy.md).
- Explore all endpoints in the [API reference](../reference/api.md).
