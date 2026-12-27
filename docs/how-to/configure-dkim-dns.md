# Configure DKIM Keys and DNS Records

Haraka signs every outbound forwarded email with DKIM using per-domain RSA-2048 keys under `haraka/config/dkim/<domain>/`.

## 1. Generate a domain keypair

Replace `yourdomain.com` with your alias domain and `default` with your chosen selector:

```sh
DOMAIN="yourdomain.com"
SELECTOR="default"

mkdir -p "haraka/config/dkim/$DOMAIN"
openssl genrsa -out "haraka/config/dkim/$DOMAIN/private" 2048
openssl rsa -in "haraka/config/dkim/$DOMAIN/private" \
  -pubout -out "haraka/config/dkim/$DOMAIN/public"
echo "$SELECTOR" > "haraka/config/dkim/$DOMAIN/selector"
```

Private keys are excluded from git by `.gitignore`.

## 2. Extract the DNS-ready public key

```sh
sed '/^-/d' "haraka/config/dkim/$DOMAIN/public" | tr -d '\n' && echo
```

## 3. Publish DNS records

Add these records at your DNS provider for each alias domain:

| Type | Name | Value |
|------|------|-------|
| **MX** | `@` | `10 mail.yourdomain.com` |
| **A** | `mail` | `YOUR_SERVER_IP` |
| **SPF** | `@` | `v=spf1 ip4:YOUR_SERVER_IP ~all` |
| **DKIM** | `default._domainkey` | `v=DKIM1; k=rsa; p=<output from step 2>` |
| **DMARC** | `_dmarc` | `v=DMARC1; p=quarantine; rua=mailto:admin@yourdomain.com` |

Set a matching reverse DNS (PTR) record for `YOUR_SERVER_IP` pointing to `mail.yourdomain.com` so major inbox providers accept forwarded mail.

## 4. Reload Haraka

After adding or rotating keys:

```sh
docker compose --env-file .env.docker restart haraka
```
