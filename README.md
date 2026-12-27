<a id="readme-top"></a>

[![Contributors][contributors-shield]][contributors-url]
[![Forks][forks-shield]][forks-url]
[![Stargazers][stars-shield]][stars-url]
[![Issues][issues-shield]][issues-url]
[![MIT License][license-shield]][license-url]

<br />
<div align="center">
  <a href="https://makeanon.info">
    <img src="assets/logo.svg" alt="MakeAnon Logo" width="80" height="80">
  </a>
  <h3 align="center">MakeAnon</h3>
  <p align="center">
    Email aliases that forward to your real inbox without exposing it.
<br />
<a href="docs/README.md"><strong>Docs »</strong></a>
    &middot;
    <a href="https://makeanon.info">Live Site</a>
    &middot;
    <a href="https://makeanon.info/api/docs">API Docs</a>
    &middot;
    <a href="https://github.com/citizen-123/MakeAnon/issues">Issues</a>
  </p>
</div>

<details>
  <summary>Table of Contents</summary>
  <ol>
    <li><a href="#about">About</a></li>
    <li><a href="#getting-started">Getting Started</a></li>
    <li><a href="#usage">Usage</a></li>
    <li><a href="#roadmap">Roadmap</a></li>
    <li><a href="#contributing">Contributing</a></li>
    <li><a href="#license">License</a></li>
    <li><a href="#contact">Contact</a></li>
  </ol>
</details>

## About

![MakeAnon Create Alias screen](docs/img/create-alias.png)

Give a site an alias like `shop@makeanon.info` instead of your real email. MakeAnon receives the mail on port 25 and decrypts your destination in memory. Haraka then signs it with DKIM and forwards it on.

- Public aliases work without an account and use a 48-hex-char management token.
- Destination addresses use AES-256-GCM with per-alias HKDF-SHA256 keys.
- Block senders by exact address or glob (`*@spam.com`).
- Unverified aliases delete after 72 hours. Disabled aliases delete after 30 days.
- Optional accounts add JWT auth (`tokenVersion` revocation) and private aliases.

Built with Node.js 20, TypeScript, Express 5, Prisma 7, PostgreSQL 17, Redis 7, Haraka, and Caddy.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

## Getting Started

You need Docker Compose and OpenSSL (for DKIM keys), plus port 25 open for inbound mail.

```sh
git clone https://github.com/citizen-123/MakeAnon.git
cd MakeAnon
cp .env.docker.example .env.docker
# Fill in DB_PASSWORD, JWT_SECRET, MASTER_ENCRYPTION_KEY, PUBLIC_IP, EMAIL_DOMAINS
```

Generate a 32-byte `MASTER_ENCRYPTION_KEY` (losing it makes stored emails unreadable):

```sh
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Create DKIM keys and DNS records (`MX`, `A`, `SPF`, `DKIM`, `DMARC`) using the [DKIM guide](docs/how-to/configure-dkim-dns.md), then deploy:

```sh
./scripts/rollout.sh
```

For manual Node.js setup, see the [local dev tutorial](docs/tutorial/local-dev-setup.md). For config vars, see [configuration reference](docs/reference/configuration.md).

<p align="right">(<a href="#readme-top">back to top</a>)</p>

## Usage

Create an alias:

```sh
curl -X POST https://makeanon.info/api/v1/alias \
  -H "Content-Type: application/json" \
  -d '{"destinationEmail":"you@example.com","label":"Shopping"}'
```

Verify the link sent to your inbox, then manage it with the returned `managementToken`.

- [First alias tutorial](docs/tutorial/first-alias.md)
- [API reference](docs/reference/api.md) (interactive UI at `/api/docs`)
- [Architecture](docs/explanation/architecture.md) and [security model](docs/explanation/security-and-privacy.md)
- [Tests & scripts](docs/reference/cli-and-scripts.md) (`npm test` runs 36 suites / 558 tests, 91%+ statement coverage)

<p align="right">(<a href="#readme-top">back to top</a>)</p>

## Roadmap

- [x] Public token-managed aliases & private JWT accounts
- [x] AES-256-GCM encryption at rest & DKIM signing via Haraka
- [x] Glob sender blocking, Redis rate limits, and automated rollouts
- [ ] Replying from aliases
- [ ] Browser tests for `public/js/app.js`
- [ ] CI workflow for `test:coverage` and `test:e2e`

<p align="right">(<a href="#readme-top">back to top</a>)</p>

## Contributing

Fork the repo, create a branch, run `npm run typecheck && npm test`, and open a PR.

## License

MIT. See [LICENSE](LICENSE).

## Contact

[github.com/citizen-123/MakeAnon](https://github.com/citizen-123/MakeAnon) · [makeanon.info](https://makeanon.info)

[contributors-shield]: https://img.shields.io/github/contributors/citizen-123/MakeAnon.svg?style=flat-square
[contributors-url]: https://github.com/citizen-123/MakeAnon/graphs/contributors
[forks-shield]: https://img.shields.io/github/forks/citizen-123/MakeAnon.svg?style=flat-square
[forks-url]: https://github.com/citizen-123/MakeAnon/network/members
[stars-shield]: https://img.shields.io/github/stars/citizen-123/MakeAnon.svg?style=flat-square
[stars-url]: https://github.com/citizen-123/MakeAnon/stargazers
[issues-shield]: https://img.shields.io/github/issues/citizen-123/MakeAnon.svg?style=flat-square
[issues-url]: https://github.com/citizen-123/MakeAnon/issues
[license-shield]: https://img.shields.io/github/license/citizen-123/MakeAnon.svg?style=flat-square
[license-url]: https://github.com/citizen-123/MakeAnon/blob/main/LICENSE
