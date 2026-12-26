# Stalwart

The [`stalwart`](../templates/stalwart) template runs a [Stalwart](https://stalw.art) mail server on
a server of your own. The first deploy sets it up: the host name, your mail domain, the DKIM keys,
the first administrator and how it reads a visitor's address behind OpsCrew's HTTPS proxy. These
steps are left for you.

## After the first deploy

1. **Sign in** at `https://<the app's address>/admin` as `admin@<your mail domain>`, with the
   password `STALWART_ADMIN_PASSWORD` from your project's secrets. Change it there and turn on
   two-factor authentication. Only the first deploy reads that secret; a later change of it does
   nothing.
2. **Add the DNS records** of your domain that Stalwart shows for it: MX, SPF, DKIM and DMARC. Point
   MX at the app's address.
3. **Reverse DNS:** at your server's provider, set the PTR record of the server's address to the
   app's address.
4. **Port 25** must be open both ways. Many providers block it until you ask. Without it no mail
   comes in from other servers, or none goes out.
5. **A certificate for the mail ports.** OpsCrew's proxy has one for the web address only, and
   holds ports 80 and 443, so Stalwart can get its own only through DNS. In `/admin`, connect your
   DNS provider and set the domain's certificate to automatic with the DNS challenge, or add a
   certificate by hand and renew it yourself. Until then mail apps warn about the certificate on
   465, 993, 995 and 4190.
6. **Accounts:** add your users in `/admin`.

The figures' exporter is on from the first deploy, and only with its user name and password. Keep
both set: with neither, anyone could read the figures.

## When an address is banned

Stalwart bans an address that fails to sign in too often or looks for weaknesses. The visitor's own
address is banned, not the proxy's. To lift a ban, delete the address under the blocked addresses in
`/admin`. If it is yours, sign in from another network.

Stalwart reads the visitor's address behind exactly two proxies, OpsCrew's. Put another one in
front only if OpsCrew sets it up, as it does with Cloudflare. Don't change "Client IP source" or
"Forwarded hops" in `/admin`.

## If the first deploy stops halfway

Deploy again. The release starts the setup over, and moves the files of the stopped one to a folder
`stopped-setup-…` in the data folder, which you can delete once the server works.
