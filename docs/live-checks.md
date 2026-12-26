# Live checks still to run

What the catalog has built and tested, but nobody has tried for real yet. Run each one after the
OpsCrew release it needs, note the date and result here, and open an issue for what fails.

| What | Needs | Check | Result |
|---|---|---|---|
| Pterodactyl Panel (#47) | Two servers and two domain names | Deploy the Panel with OpsCrew and sign in; connect a Wings node as [the guide](pterodactyl.md) says; start and stop a test server; deploy again and confirm the servers and the key are still there. | Not run |
| Pterodactyl Panel on a Portainer | A Portainer and a domain name | Deploy the Panel to the Portainer and sign in as the first administrator; deploy again and sign in again. | Not run |
| A web app on Gitea and GitLab (#43) | OpsCrew 0.2.18, a Gitea and a GitLab account, a runner of your own | `opscrew publish`, then a deploy and an upgrade on each host. | Not run |
| A LinuxGSM game on Gitea and GitLab (#43) | OpsCrew 0.2.18, the same accounts and a server | The same, with the game's agent off. | Not run |
| A Docker game's agent on GitLab (#43) | OpsCrew 0.2.18, a GitLab account and a server | Deploy with the agent on, then read its status and restart the game from the dashboard. | Not run |
| Terraria with tModLoader (`game-tmodloader`) | An amd64 server | Deploy it and join with a tModLoader client; send a console command; change a setting; back up and restore; stop and start, and confirm the world is kept. Then add a mod by hand and join again. | Not run |
| Paperless-ngx (`paperless-ngx`, #59) | A server with 2 CPUs and a domain name | Deploy it and sign in with the generated admin password; upload a scanned PDF of over 50 MB and find it by a word in it; take a snapshot, delete the document, restore, and find it again. | Not run |
| Jellyfin (#67) | OpsCrew 0.2.18, a server and a Portainer | A first deploy on both; sign in as the administrator, add a library and play a file from a phone; deploy again and sign in once more; update between two real versions with a library in it. | Not run |
| Immich (`immich`, #59) | A server with 8 GB, a Portainer and a domain name | Deploy it and sign in as the administrator; connect the mobile app and back up photos and a video of over 1 GB; search by content once the models are there; take a snapshot, delete an album, then restore the uploads folder and a nightly dump as [the guide](immich.md) says. | Not run |
| Ollama (#67) | A server with 4 GB, a Portainer and a domain name | Deploy it on both; pull a model and chat with the API key, from Open WebUI too; behind Cloudflare, load a model that takes over 100 seconds as `template.yaml` says, then get a streamed answer; deploy again and confirm that the model is kept. | Not run |
| n8n | A Portainer and a domain name | Deploy n8n to the Portainer and sign in as the owner. Publish a workflow with a one-minute schedule, deploy again while a long execution runs, and confirm that the execution finishes and each minute runs once. | Not run |
| Uptime Kuma (#67) | A server and a Portainer | A first deploy on both; sign in as the administrator, add a monitor; deploy again, restore a snapshot and sign in once more. | Not run |
| authentik, Open WebUI and Vaultwarden (#67) | A server and a Portainer | A first deploy of each on both, sign in, deploy again, restore a snapshot and sign in once more. In authentik, give a group a parent; in Open WebUI, add a document and a web page to a chat. | Not run |
| Flarum (#67) | A server and a Portainer | A first deploy on both; sign in as the administrator, start a discussion and upload an avatar; press "Clear cache" on the admin dashboard; deploy again, restore a snapshot and sign in once more. | Not run |
| Forgejo (#67) | OpsCrew 0.2.18, a server and a Portainer | A first deploy on both; sign in as the administrator, create a repository and push to it over HTTPS; deploy again, restore a snapshot and sign in once more. | Not run |
| Stalwart (#67) | OpsCrew 0.2.18, a server, a domain, and a provider that opens port 25 | Follow [the guide](stalwart.md); sign in at `/admin` from a browser; send and receive mail with another provider; read it in a mail app over 993 and send over 465 with a trusted certificate; check the DNS records and reverse DNS; take a snapshot, delete a mail and restore. The same first deploy on an arm64 server. | Not run |
| mailcow (`mailcow`, #60) | OpsCrew 0.2.18, a server with 8 GB, a domain, and a provider that opens port 25 | Deploy it and sign in at `/admin`; make a mailbox; send and receive mail with another provider; check the DNS records and reverse DNS; take a snapshot, delete a mail and restore; then destroy it. | Not run |
| WordPress (#67) | OpsCrew 0.2.18, a server behind Cloudflare and a Portainer | A first deploy on both; sign in as the administrator, upload an image, install a plugin and a theme; deploy again, restore a snapshot and sign in once more. | Not run |
