<!-- Improved compatibility of back to top link: See: https://github.com/othneildrew/Best-README-Template/pull/73 -->
<a id="readme-top"></a>

<!-- PROJECT SHIELDS -->
[![Contributors][contributors-shield]][contributors-url]
[![Forks][forks-shield]][forks-url]
[![Stargazers][stars-shield]][stars-url]
[![Issues][issues-shield]][issues-url]
[![MIT License][license-shield]][license-url]

<!-- PROJECT LOGO -->
<br />
<div align="center">
  <a href="https://makeanon.info">
    <img src="assets/logo.jpg" alt="MakeAnon Logo" width="88" height="88">
  </a>

  <h3 align="center">MakeAnon</h3>

  <p align="center">
    A privacy-focused email masking and forwarding service that protects your real address from spam, trackers, and data breaches.
<br />
<a href="https://makeanon.info/api/docs"><strong>Explore the API docs »</strong></a>
    <br />
    <br />
    <a href="https://makeanon.info">Live Service</a>
    &middot;
    <a href="https://github.com/citizen-123/MakeAnon/issues/new?labels=bug">Report Bug</a>
    &middot;
    <a href="https://github.com/citizen-123/MakeAnon/issues/new?labels=enhancement">Request Feature</a>
  </p>
</div>

<!-- TABLE OF CONTENTS -->
<details>
  <summary>Table of Contents</summary>
  <ol>
    <li>
      <a href="#about-the-project">About The Project</a>
      <ul>
        <li><a href="#built-with">Built With</a></li>
      </ul>
    </li>
    <li>
      <a href="#getting-started">Getting Started</a>
      <ul>
        <li><a href="#prerequisites">Prerequisites</a></li>
        <li><a href="#installation">Installation</a></li>
        <li><a href="#dkim--dns-setup">DKIM &amp; DNS Setup</a></li>
      </ul>
    </li>
    <li>
      <a href="#usage">Usage</a>
      <ul>
        <li><a href="#architecture">Architecture</a></li>
        <li><a href="#api-overview">API Overview</a></li>
        <li><a href="#testing">Testing</a></li>
      </ul>
    </li>
    <li><a href="#configuration">Configuration</a></li>
    <li><a href="#roadmap">Roadmap</a></li>
    <li><a href="#contributing">Contributing</a></li>
    <li><a href="#license">License</a></li>
    <li><a href="#contact">Contact</a></li>
    <li><a href="#acknowledgments">Acknowledgments</a></li>
  </ol>
</details>

<!-- ABOUT THE PROJECT -->
## About The Project

**MakeAnon** lets anyone generate anonymous or custom email aliases (`@makeanon.info`, `@makeanon.xyz`, `@iamanon.lol`, or your own self-hosted domains) that forward mail to a real inbox without ever exposing it.

Key highlights:
* **Optional accounts:** you can create and manage public aliases with a 48-hex-character management token without registering.
* **Encryption at rest:** destination addresses are encrypted with **AES-256-GCM** using per-alias keys derived via **HKDF-SHA256** from `MASTER_ENCRYPTION_KEY`.
* **Blind lookups:** **HMAC-SHA256** hashes enforce per-email alias limits without storing plaintext.
* **Deliverability built in:** outbound mail is signed with **DKIM (RSA-2048)** via Haraka and delivered directly to recipient MX servers.
* **Hardened inbound SMTP:** STARTTLS with automatic cert syncing, per-alias rate limiting, exact and glob sender blocking (`*@spam.com`), in-flight memory budgeting, and incremental SHA-256 retry deduplication.
* **Privacy-first logging and auto-cleanup:** masked sender addresses, `null` subjects, unverified aliases purged after 72 hours, disabled aliases after 30 days.
* **Optional accounts and admin API:** JWT authentication with `tokenVersion` revocation and private alias management, plus administrator endpoints.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

### Built With

* [![Node.js][Node.js-shield]][Node.js-url]
* [![TypeScript][TypeScript-shield]][TypeScript-url]
* [![Express][Express-shield]][Express-url]
* [![Prisma][Prisma-shield]][Prisma-url]
* [![PostgreSQL][PostgreSQL-shield]][PostgreSQL-url]
* [![Redis][Redis-shield]][Redis-url]
* [![Docker][Docker-shield]][Docker-url]
* [![Caddy][Caddy-shield]][Caddy-url]

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- GETTING STARTED -->
## Getting Started

Run MakeAnon yourself in a few minutes with Docker Compose (recommended) or directly on Node.js.

### Prerequisites

* **Docker & Docker Compose** (recommended for full stack with Haraka, Postgres, Redis, Caddy, and certsync)
* **Node.js `>= 20.0.0`** & **npm** (for local development or manual hosting)
* **OpenSSL** (for generating DKIM keys)
* Inbound **port 25** open if receiving mail directly from the internet

### Installation

#### Docker Compose (Recommended)

1. Clone the repository
   ```sh
   git clone https://github.com/citizen-123/MakeAnon.git
   cd MakeAnon
   ```
2. Configure environment variables
   ```sh
   cp .env.docker.example .env.docker
   # Set at minimum: DB_PASSWORD, JWT_SECRET, MASTER_ENCRYPTION_KEY, PUBLIC_IP, EMAIL_DOMAINS
   ```
   Generate a 32-byte encryption key:
   ```sh
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```
   > Back up `MASTER_ENCRYPTION_KEY` securely. If lost, encrypted emails are unrecoverable.
3. Generate DKIM keys for each domain (see [DKIM & DNS Setup](#dkim--dns-setup)).
4. Deploy with the automated rollout script (test gate → snapshot → backup → build → deploy → smoke checks):
   ```sh
   ./scripts/rollout.sh
   ```
   To roll back a release:
   ```sh
   ./scripts/rollback.sh <RELEASE_ID>
   ```

#### Manual Installation

```sh
git clone https://github.com/citizen-123/MakeAnon.git
cd MakeAnon
npm install
cp .env.example .env
npm run db:generate
npm run db:push
npm run build
npm start
```

### DKIM & DNS Setup

Generate an RSA-2048 keypair per domain (private keys are gitignored):

```sh
mkdir -p haraka/config/dkim/yourdomain.com
openssl genrsa -out haraka/config/dkim/yourdomain.com/private 2048
openssl rsa -in haraka/config/dkim/yourdomain.com/private -pubout -out haraka/config/dkim/yourdomain.com/public
echo "selector" > haraka/config/dkim/yourdomain.com/selector
```

Add these DNS records for each alias domain:

| Type | Name | Value |
|------|------|-------|
| **MX** | `@` | `10 mail.yourdomain.com` |
| **A** | `mail` | `YOUR_SERVER_IP` |
| **SPF** | `@` | `v=spf1 ip4:YOUR_SERVER_IP ~all` |
| **DKIM** | `selector._domainkey` | `v=DKIM1; k=rsa; p=<public key without headers/newlines>` |
| **DMARC** | `_dmarc` | `v=DMARC1; p=quarantine; rua=mailto:admin@yourdomain.com` |

Extract the DNS-ready DKIM public key:

```sh
sed '/^-/d' haraka/config/dkim/yourdomain.com/public | tr -d '\n'
```

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- USAGE -->
## Usage

1. **Create an alias** via the web app at [makeanon.info](https://makeanon.info) or `POST /api/v1/alias`.
2. **Verify your destination** by clicking the emailed link (unverified aliases are deleted after 72 hours).
3. **Share your alias** with any site or sender. Mail forwards to your real inbox with `Reply-To` preserved and destination encrypted at rest.
4. **Manage your alias** via the management link/token to toggle, delete, or block senders (exact or glob patterns).

### Architecture

```text
Internet ──► MX :25 ──► smtp-server (STARTTLS, in-flight byte cap)
                          ├─ Validate domain against PostgreSQL
                          ├─ Look up alias (Redis cache → PostgreSQL)
                          ├─ Check active / verified / expiry / owner / blocklist / rate limit
                          ├─ Decrypt destination (AES-256-GCM + HKDF-SHA256)
                          └─► Haraka :2525 ──► DKIM sign ──► Recipient MX
```

Docker services: `caddy` (`:80/:443`) → `app` (`:3000` API, `:25` SMTP) → `postgres` (`:5432`), `redis` (`:6379`), `haraka` (`:2525`), `certsync` (syncs Caddy's Let's Encrypt cert to `/certs/smtp.{crt,key}`).

### API Overview

Interactive OpenAPI docs are served at **`/api/docs`** (JSON spec at **`/api/docs.json`**). Endpoints use the `/api/v1` prefix.

**Create a public alias:**

```http
POST /api/v1/alias
Content-Type: application/json

{
  "destinationEmail": "you@example.com",
  "customAlias": "shopping",
  "domainId": "uuid",
  "label": "Online Stores",
  "expiresIn": 30
}
```

**Block a sender (exact or glob pattern):**

```http
POST /api/v1/manage/:token/block
Content-Type: application/json

{
  "email": "*@spam.com",
  "reason": "Unsolicited mail",
  "isPattern": true
}
```

| Area | Endpoints |
|------|-----------|
| **Public** | `POST /alias`, `GET /verify/:token`, `POST /verify/resend`, `POST /management-link`, `GET/PUT/PATCH/DELETE /manage/:token`, `POST /manage/:token/block`, `DELETE /manage/:token/block/:senderId`, `GET /domains`, `GET /domains/:id`, `GET /health`, `GET /stats` |
| **Auth** | `POST /auth/signup`, `POST /auth/login`, `GET/PUT /auth/profile`, `POST /auth/change-password`, `DELETE /auth/account` |
| **Private Aliases** *(JWT)* | `POST/GET /aliases`, `GET /aliases/stats`, `GET /aliases/logs`, `GET/PUT/PATCH/DELETE /aliases/:id`, `POST /aliases/:id/toggle` |
| **Domains** *(Admin)* | `POST /domains`, `PUT/PATCH /domains/:id`, `DELETE /domains/:id`, `POST /domains/:id/toggle` |
| **Admin** *(JWT + Admin)* | `GET /admin/stats`, `GET /admin/users`, `PUT /admin/users/:id`, `GET /admin/aliases`, `DELETE /admin/aliases/:id`, `GET /admin/logs`, `POST /admin/cleanup` |

### Testing

MakeAnon includes unit, integration, functional, contract, smoke, security, regression, and live-stack E2E suites (36 suites, 558 tests, 91%+ statement coverage):

```sh
npm test                 # Run all non-E2E suites
npm run test:unit        # Unit tests
npm run test:integration # Route & middleware integration tests
npm run test:functional  # End-to-end mocked consumer journeys
npm run test:contract    # OpenAPI, response envelope, error & header contracts
npm run test:smoke       # Fast CI/pre-deploy smoke checks
npm run test:security    # Security tests
npm run test:regression  # Audit regression tests
npm run test:coverage    # Enforce Jest coverage thresholds
npm run typecheck        # TypeScript check without emitting
npm run lint             # ESLint

# Live E2E suite against isolated Docker dev stack
npm run dev:up && npm run test:e2e && npm run dev:down
```

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- CONFIGURATION -->
## Configuration

See [`.env.example`](.env.example) and [`.env.docker.example`](.env.docker.example) for the complete reference.

| Group | Variables |
|-------|-----------|
| **Required** | `MASTER_ENCRYPTION_KEY`, `DATABASE_URL` (or `DB_PASSWORD` in Docker), `JWT_SECRET`, `EMAIL_DOMAINS`, `PUBLIC_IP` (Docker) |
| **Server** | `PORT` (`3000`), `HOST` (`0.0.0.0`), `NODE_ENV`, `BASE_URL`, `CORS_ORIGIN`, `ENABLE_API_DOCS` (`true`) |
| **Inbound SMTP** | `SMTP_ENABLED` (`true`), `SMTP_PORT` (`25`), `SMTP_HOST` (`0.0.0.0`), `SMTP_TLS_ENABLED`, `SMTP_TLS_KEY_PATH` (`/certs/smtp.key`), `SMTP_TLS_CERT_PATH` (`/certs/smtp.crt`), `MAX_EMAIL_SIZE_BYTES` (`26214400`), `SMTP_MAX_CLIENTS` (`50`), `SMTP_MAX_IN_FLIGHT_BYTES` (`104857600`) |
| **Outbound SMTP** | `SMTP_OUTBOUND_HOST` (`haraka`), `SMTP_OUTBOUND_PORT` (`2525`), `SMTP_OUTBOUND_SECURE` (`false`), `SMTP_OUTBOUND_USER`, `SMTP_OUTBOUND_PASS`, `SMTP_FROM_ADDRESS`, `SMTP_FROM_NAME` |
| **Rate Limits** | `RATE_LIMIT_WINDOW_MS` (`900000`), `RATE_LIMIT_MAX_REQUESTS` (`100`), `ALIAS_CREATION_LIMIT_PER_HOUR` (`10`), `ALIAS_CREATION_LIMIT_PER_IP_PER_HOUR` (`20`), `FORWARD_LIMIT_PER_MINUTE` (`30`) |
| **Aliases & Cleanup** | `MAX_ALIASES_PER_EMAIL` (`10`), `MAX_ALIASES_PER_USER` (`100`), `ALIAS_LENGTH` (`8`), `ALLOW_CUSTOM_ALIASES` (`true`), `REQUIRE_EMAIL_VERIFICATION` (`true`), `BLOCK_DISPOSABLE_EMAILS` (`false`), `LOG` (`ALL`), `CLEANUP_INTERVAL_HOURS` (`1`), `LOG_RETENTION_DAYS` (`30`), `DELETE_EXPIRED_ALIASES` (`true`) |

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- ROADMAP -->
## Roadmap

- [x] Anonymous public aliases with token management
- [x] AES-256-GCM + HKDF-SHA256 encryption at rest & HMAC-SHA256 lookups
- [x] Haraka outbound relay with RSA-2048 DKIM signing
- [x] Glob-pattern sender blocking & Redis-backed rate limiting (with in-memory fallback)
- [x] Automated rollout/rollback scripts with pre-deploy DB backups
- [x] Full unit, integration, functional, contract, smoke, and E2E test suites
- [ ] Sending replies from aliases
- [ ] Browser/DOM tests for the static SPA (`public/js/app.js`)
- [ ] CI workflow running `test:coverage` and `test:e2e` on pull requests
- [ ] Encrypted backup rotation & restore drills

See the [open issues](https://github.com/citizen-123/MakeAnon/issues) for a full list of proposed features and known issues.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- CONTRIBUTING -->
## Contributing

Contributions are welcome.

1. Fork the Project
2. Create your Feature Branch (`git checkout -b feature/AmazingFeature`)
3. Make your changes and run `npm run typecheck && npm test`
4. Commit your Changes (`git commit -m 'Add some AmazingFeature'`)
5. Push to the Branch (`git push origin feature/AmazingFeature`)
6. Open a Pull Request

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- LICENSE -->
## License

Distributed under the MIT License.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- CONTACT -->
## Contact

Project Link: [https://github.com/citizen-123/MakeAnon](https://github.com/citizen-123/MakeAnon)
Live Service: [https://makeanon.info](https://makeanon.info)

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- ACKNOWLEDGMENTS -->
## Acknowledgments

* [Best-README-Template](https://github.com/othneildrew/Best-README-Template)
* [Haraka](https://haraka.github.io/)
* [Nodemailer & smtp-server](https://nodemailer.com/)
* [Caddy](https://caddyserver.com/)
* [Prisma](https://www.prisma.io/)
* [Shields.io](https://shields.io/)

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- MARKDOWN LINKS & IMAGES -->
[contributors-shield]: https://img.shields.io/github/contributors/citizen-123/MakeAnon.svg?style=for-the-badge
[contributors-url]: https://github.com/citizen-123/MakeAnon/graphs/contributors
[forks-shield]: https://img.shields.io/github/forks/citizen-123/MakeAnon.svg?style=for-the-badge
[forks-url]: https://github.com/citizen-123/MakeAnon/network/members
[stars-shield]: https://img.shields.io/github/stars/citizen-123/MakeAnon.svg?style=for-the-badge
[stars-url]: https://github.com/citizen-123/MakeAnon/stargazers
[issues-shield]: https://img.shields.io/github/issues/citizen-123/MakeAnon.svg?style=for-the-badge
[issues-url]: https://github.com/citizen-123/MakeAnon/issues
[license-shield]: https://img.shields.io/github/license/citizen-123/MakeAnon.svg?style=for-the-badge
[license-url]: https://github.com/citizen-123/MakeAnon/blob/main/package.json

[Node.js-shield]: https://img.shields.io/badge/Node.js-20+-339933?style=for-the-badge&logo=node.js&logoColor=white
[Node.js-url]: https://nodejs.org/
[TypeScript-shield]: https://img.shields.io/badge/TypeScript-5.x-3178C6?style=for-the-badge&logo=typescript&logoColor=white
[TypeScript-url]: https://www.typescriptlang.org/
[Express-shield]: https://img.shields.io/badge/Express-5.x-000000?style=for-the-badge&logo=express&logoColor=white
[Express-url]: https://expressjs.com/
[Prisma-shield]: https://img.shields.io/badge/Prisma-7.x-2D3748?style=for-the-badge&logo=prisma&logoColor=white
[Prisma-url]: https://www.prisma.io/
[PostgreSQL-shield]: https://img.shields.io/badge/PostgreSQL-17-4169E1?style=for-the-badge&logo=postgresql&logoColor=white
[PostgreSQL-url]: https://www.postgresql.org/
[Redis-shield]: https://img.shields.io/badge/Redis-7-DC382D?style=for-the-badge&logo=redis&logoColor=white
[Redis-url]: https://redis.io/
[Docker-shield]: https://img.shields.io/badge/Docker-Compose-2496ED?style=for-the-badge&logo=docker&logoColor=white
[Docker-url]: https://www.docker.com/
[Caddy-shield]: https://img.shields.io/badge/Caddy-2-1F88C0?style=for-the-badge&logo=caddy&logoColor=white
[Caddy-url]: https://caddyserver.com/
