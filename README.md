# IMS Deploy

A web page that replaces `updatedsmart.sh`: paste a release message, check the plan, deploy, and watch it run.

## Try it on a laptop

Needs Node.js 22.18 or newer and git.

```
npm ci
npm run demo
```

Open http://127.0.0.1:4100 and sign in as `demo` / `demo` (DevOps) or `asha` / `demo` (QA). Demo mode uses the real deployment code on throwaway git repositories in `.demo/`, with pretend services. It never touches nginx, systemd or real sites.

For UI work, run `IMS_DEMO=1 npm start` and `npm run dev` in two terminals.

## Install on the server

Use the same Linux user that runs `updatedsmart.sh` today.

1. Check that git works without asking for a password. If it asks, fix that first:
   `sudo -H git -C /var/www/html/WEBPOSREDIRECTFRONT fetch origin < /dev/null`
2. Clone this repository on the server and run `./deploy/install.sh`. To update later: `git pull && ./deploy/install.sh`. If the server has no recent Node.js, the installer puts a private copy in `.node/`. This works on Ubuntu 18.04 and newer.
3. Copy `deploy/nginx-ims-deploy.conf` to `/etc/nginx/sites-available/ims-deploy`, set the name and certificate, link it into `sites-enabled`, then run `sudo nginx -t && sudo systemctl reload nginx`.
4. Without https, set `COOKIE_SECURE=0` in `/etc/ims-deploy.conf` and restart. Do this only on a VPN or private network, because passwords then travel unencrypted.

### First run checklist

- [ ] `sudo -n /usr/local/sbin/ims-deploy-helper info frontend WEBPOSREDIRECTFRONT` prints a branch and commit.
- [ ] Environments shows a version and a running service for every site.
- [ ] Deploy the version that is already live to one low-risk site, frontend only.
- [ ] Do the same for its backend, then for an `account` frontend, and check its base href under Environments.

Keep `updatedsmart.sh` until these pass. Do not use both at the same time: the script does not know about the lock.

## Everyday tasks

| Task | How |
|---|---|
| Add, move or remove people | Team page (DevOps only) |
| See who did what | Team page, Activity |
| Change your own password | Click your name in the sidebar |
| Set up or change email | Team page, Email |
| Unlock an account | Team page, Unlock. It also ends by itself, or with a password reset |
| Locked out of every admin account | `./deploy/add-user.sh` on the server adds an admin or sets a password |
| Add or change a site | Sites page (DevOps only) |
| See the app's own log | `sudo journalctl -u ims-deploy -n 50` |
| Change folders or port | Edit `/etc/ims-deploy.conf`, then `sudo systemctl restart ims-deploy` |
| Back up | Copy the `data/` folder. It holds sites, users, history, the activity log and the email key |

## Roles

| | DevOps | QA |
|---|---|---|
| Deploy, retry, stop, redeploy | Yes | Yes |
| See environments, service logs and history | Yes | Yes |
| Restart a service by hand | Yes | No |
| Edit sites | Yes | No |
| Manage people, see the activity log | Yes | No |

Give every person their own account. A new account gets a temporary password that works only for choosing a real one, so nobody else knows it and the records can be trusted. Accounts from before roles existed are DevOps.

## Email and locked accounts

Emails go out through Zoho ZeptoMail over https. Enter the API key, the sender and the DevOps addresses under Team, Email, then use "Save and send a test". The key is stored in `data/email.json` on the server. Never put it in this repository.

- **Forgotten password:** the link on the sign-in page emails a link that works once, for 30 minutes. It needs an email address on the account (Team page).
- **Limits:** 5 wrong passwords lock an account for 30 minutes. Asking for more than 3 reset emails within an hour locks it for an hour.
- **Failures:** the DevOps addresses get an email when a deployment fails or waits for a decision, how it ended, when one was cut off by a crash or reboot, and when a manual restart fails. If an email cannot be sent, Team, Activity says why.

Emails cover what runs in this app, not `updatedsmart.sh` started by hand.

## How a deployment works

1. **Check.** Fetches every repository and confirms that the branches, tags and services exist. If anything is wrong it stops here and nothing has changed.
2. **Backend**, then its **load-balance copy**, then **Frontend**: checkout, pull, and the tag if there is one.
3. **Restart** nginx and the updated services. Each must come up within 5 seconds and stay up for 2 more.
4. **Service status.** Watches everything it restarted for 30 more seconds, because an error in new code often stops a service only after a while. If one stops or restarts itself, the deployment is not called successful.

The result page then keeps showing how the services of that site are doing now, also for older deployments.

If step 2, 3 or 4 fails, the deployment waits for someone to choose Retry, Continue anyway or Stop. Nobody else can deploy until then.

**Frontends that keep their base href** (a switch on the Sites page): `index.html` is backed up, removed, updated from git, and gets this server's `<base href>` written back. If anything fails, the previous version is restored.

**If the app or server stops mid-deployment**, that run is marked Interrupted at the next start, and a half-updated `index.html` is restored. So avoid `systemctl restart ims-deploy` during a deployment.

## Security

- `sudo` allows one script, `/usr/local/sbin/ims-deploy-helper`. It accepts a fixed list of actions, only folders inside the two base folders, and only `nginx` and `WEB*.service`.
- git runs as root, as it did in the old script, so hooks inside those repositories run as root too. Treat access to this app as access to the server.
- The app listens on 127.0.0.1 only. Put it behind https, and preferably a VPN.

## Development

`npm test`, `npm run typecheck`, `npm run build`. The built page in `dist/` is committed, because the server does not build it: run `npm run build` before committing any change to `client/` or `shared/`. The code is in `shared/` (parser and plan), `server/`, `helper/` (the root script) and `client/`.
