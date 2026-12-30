# Stalwart

The [`stalwart`](../templates/stalwart) template runs a [Stalwart](https://stalw.art) mail server on
a server of your own. The first deploy sets it up: the host name, your mail domain, the DKIM keys,
the first administrator and how it reads a visitor's address behind OpsCrew's HTTPS proxy. These
steps are left for you.

Don't deploy it to a Docker Swarm. OpsCrew 0.2.18 opens the mail ports there and doesn't refuse the
app, but on the web address Stalwart can't tell visitors apart there, so
[a ban](#when-an-address-is-banned) could shut out everyone.

## After the first deploy

1. **Sign in** at `https://<the app's address>/admin` as `admin@<your mail domain>`, with the
   password `STALWART_ADMIN_PASSWORD` from your project's secrets. Change it there and turn on
   two-factor authentication. Only the first deploy reads that secret; a later change of it does
   nothing.
2. **Add the DNS records** of your domain that Stalwart shows for it: MX, SPF, DKIM and DMARC. MX,
   the reverse DNS and your mail apps all use the app's address as the mail server's name. If the
   domain is at Cloudflare, set that name's record to "DNS only": Cloudflare's web proxy doesn't
   forward the mail ports.
3. **Reverse DNS:** at your server's provider, set the PTR record of the server's address to the mail
   server's name.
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

## Snapshots pause the mail

OpsCrew 0.2.18 stops Stalwart while it copies the mail folder, at every snapshot: by hand, on a
schedule and before each release. Stalwart's database can't be copied safely while it runs. Until the
copy is done nobody can read or send mail, and other servers can't deliver; they normally keep the
mail and try again. The pause is short for a small server and grows with the mail it holds. Schedule
snapshots for a quiet hour, and leave room on the disk: each one holds all the mail.

**Don't rely on a snapshot taken with OpsCrew 0.2.17 or older.** It copied the database while Stalwart
wrote to it, so it may not open again. Take a new one after you update OpsCrew and deploy again.

To back up without a pause, turn on [Stalwart's own backup](https://stalw.art/docs/management/backup)
in `/admin` under Settings > Storage > Data Retention, to a bucket outside the server. OpsCrew's
`restore` can't put that one back; follow Stalwart's page.

**A server deployed from this template before `snapshot: stopped` was in it** keeps its mail in
another Docker volume, `<app>_files` instead of `<app>_vol_stalwart`, and OpsCrew doesn't copy it over.
With the new `opscrew/declared.yaml`, `npx opscrew design` refuses the plan because the folder is in
it twice. Don't remove `storage.files` from `opscrew/plan.yaml` to get past that: Stalwart would start
empty. Keep the old `storage` part of `opscrew/declared.yaml` until you have moved the data yourself,
with Stalwart stopped.

## When an address is banned

Stalwart bans an address that fails to sign in too often or looks for weaknesses. The visitor's own
address is banned, not the proxy's; this is checked for IPv4 addresses, not for IPv6 yet. To lift a
ban:

1. Delete the address from the blocked addresses in `/admin`. If it is yours, sign in from another
   network.
2. Run the action that reloads the blocked addresses, `ReloadBlockedIps`, or restart the app. Until
   then Stalwart goes on refusing the address.

Stalwart reads the visitor's address behind exactly two proxies, OpsCrew's. Put no other one in
front, and don't change "Client IP source" or "Forwarded hops" in `/admin`.

## When you update a server that is already set up

It keeps its own settings; the release changes none of them. Check in `/admin` that the client IP
source is `X-Forwarded-For` with 2 forwarded hops, and that the Prometheus exporter has a user name
and a password.

## If the first deploy stops halfway

Deploy again. The release starts the setup over, and moves the files of the stopped one to a folder
`stopped-setup-…` in the data folder, which you can delete once the server works.
