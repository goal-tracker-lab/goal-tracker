# Putting Goal Tracker online

Two separate pieces, both free:

1. **The app** (static files) on GitHub Pages.
2. **The relay** (optional; only needed to keep several devices in step) on a free host. Without it the app works
   fully on one device, and you can still move data with backup files.

Nothing here has been run against a real account yet, so do each step once and check it before trusting it.

## 1. The app on GitHub Pages

1. Create a **public** GitHub repository (Pages is free for public repositories) and push this repo to it.
2. In the repository: Settings > Pages > Build and deployment > Source: **GitHub Actions**.
3. The workflow in `.github/workflows/pages.yml` runs on every push to `main`: type-check, tests, build, publish.
   The app appears at `https://<your-user>.github.io/<repo>/`.
4. Open that address on your phone in Safari, then Share > **Add to Home Screen**, and open the app **from the Home
   Screen icon** before doing anything else. Safari and the Home Screen app keep separate data on iPhone, so set up
   in the Home Screen app.
5. Choose **Start new**, write the 24 words down somewhere safe, and confirm. Those words are the only way to get your
   data onto another device or back after losing this one.

**Give the app an address of its own.** Browsers keep saved data per *site*, not per folder, so every Pages project of one
GitHub account (`<user>.github.io/...`) is the same site. Any other project page of that account, now or later, could
read the recovery key this app saves. Safest options, in order:
1. A GitHub **organization or second account used only for this repository** (its Pages address then hosts nothing else).
2. A custom domain or subdomain for this repository (Settings > Pages > Custom domain).
If your main account already hosts other Pages sites, do not use it for this app.
Also keep one copy of the app per address (a fork under the same account would share saved data and caches).

## 2. The relay (to sync devices)

Follow `relay/DEPLOY.md`. The free route is Render's free web service using `render.yaml` at the repo root:

1. Render dashboard > New > Blueprint > pick the repository.
2. Set `ALLOWED_OWNER_IDS` to your owner id: in the app, Settings > Sync shows it. Keep it private.
3. When it is live, `https://<service>.onrender.com/health` should answer. Then in the app: Settings > Sync > relay
   address `wss://<service>.onrender.com`, Save and reconnect.
4. On a second device: Welcome > **Add this device to my data**, type the 24 words and the same relay address.

Free Render services sleep after 15 minutes idle and start empty after waking; your devices refill them. The first
sync after a sleep takes about a minute. Details and the privacy notes are in `relay/DEPLOY.md`.

## Before relying on it

- Safari may clear a website's saved data after about a week without use **when it is only a browser tab**. An app added
  to the Home Screen is exempt, so always use the Home Screen icon, and keep a recent backup file anyway. (The simulator
  test showed Safari declines to promise persistence to the page, so do not rely on it.)
- Install the app on the phone, add a goal, import one real Health Auto Export file and one Apple Health export,
  and check the numbers against what you know.
- Download a backup (Settings > Backup) and keep it somewhere that is not the phone.
