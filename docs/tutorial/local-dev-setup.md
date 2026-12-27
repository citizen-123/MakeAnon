# Run MakeAnon Locally for Development

In this tutorial you will clone MakeAnon and configure local environment variables. You will then start the API server and run the automated test suite.

## Prerequisites

- Node.js `>= 20.0.0` and `npm`
- Git
- Docker & Docker Compose (only needed for the live E2E suite or local Postgres/Redis)

## 1. Clone and install dependencies

```sh
git clone https://github.com/citizen-123/MakeAnon.git
cd MakeAnon
npm install
```

## 2. Configure `.env`

Copy the example environment file and generate a 32-byte encryption key and JWT secret:

```sh
cp .env.example .env
node -e "console.log('MASTER_ENCRYPTION_KEY=' + require('crypto').randomBytes(32).toString('hex'))"
node -e "console.log('JWT_SECRET=' + require('crypto').randomBytes(32).toString('hex'))"
```

Update `DATABASE_URL`, `MASTER_ENCRYPTION_KEY`, `JWT_SECRET`, and `EMAIL_DOMAINS` in `.env`.

## 3. Generate Prisma client and sync schema

With PostgreSQL running at `DATABASE_URL`:

```sh
npm run db:generate
npm run db:push
```

## 4. Run typecheck and tests

The non-E2E suites mock PostgreSQL, Redis, and outbound SMTP, so they run fast with no external services:

```sh
npm run typecheck
npm test
```

Check coverage against the enforced Jest thresholds:

```sh
npm run test:coverage
```

## 5. Run the development server

```sh
npm run dev
```

Confirm the server is responding:

```sh
curl -s http://localhost:3000/api/v1/health
```

## 6. (Optional) Run the live E2E suite

To test against real PostgreSQL, Redis, Haraka, and Mailpit in an isolated Docker stack:

```sh
npm run dev:up
npm run test:e2e
npm run dev:down
```

## Next steps

- Look up every available script in [Scripts and testing reference](../reference/cli-and-scripts.md).
- Read [Architecture overview](../explanation/architecture.md) to understand how inbound and outbound mail fit together.
