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
    Protect your real email address with instant, disposable aliases.
<br />
<a href="https://makeanon.info"><strong>Try MakeAnon »</strong></a>
    &middot;
    <a href="docs/README.md">Docs</a>
    &middot;
    <a href="https://makeanon.info/api/docs">API</a>
    &middot;
    <a href="https://github.com/citizen-123/MakeAnon/issues">Issues</a>
  </p>
</div>

![MakeAnon Create Alias screen](docs/img/create-alias.png)

## Why MakeAnon

Sign up for sites, newsletters, and trials using an alias like `shop@makeanon.info` instead of your real inbox. Mail forwards straight to you while your address stays private.

- Create an alias in seconds with no account needed
- Pick a custom name or generate a random one
- Block annoying senders anytime
- Pause or delete an alias with one click
- Self-host it on your own domain

## Quick Start

**Use the hosted site:** visit [makeanon.info](https://makeanon.info), enter your email, verify the link we send you, and share your new alias.

**Self-host with Docker:**

```sh
git clone https://github.com/citizen-123/MakeAnon.git
cd MakeAnon
cp .env.docker.example .env.docker
# Edit .env.docker with your domain, secrets, and IP
./scripts/rollout.sh
```

See the [deployment guide](docs/how-to/deploy-production.md) and [DNS setup](docs/how-to/configure-dkim-dns.md) for the full walkthrough.

## Documentation

Everything else lives in [`docs/`](docs/README.md):

- [Tutorials](docs/tutorial/first-alias.md): create your first alias or set up local dev
- [How-to guides](docs/how-to/deploy-production.md): deploy, configure DNS, manage accounts, and back up
- [Reference](docs/reference/api.md): API endpoints, configuration, database, and scripts
- [Explanation](docs/explanation/architecture.md): how MakeAnon works and protects your privacy

## Contributing

Fork the repo, make your changes on a branch, and open a pull request.

## License

MIT. See [LICENSE](LICENSE).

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
