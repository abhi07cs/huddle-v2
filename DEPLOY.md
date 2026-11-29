# Get Meet-style short codes (one-time, free, ~10 minutes)

Goal: everyone installs the app and only needs a short code like `abc-defg-hij`, from any network.
For that, all apps must connect to one always-on server. You host it once on Render's free plan.

## 1. Put the project on GitHub
1. Create a free account at github.com → **New repository** → name it `huddle` → Create.
2. Upload this whole folder (without `node_modules`). Easiest: on the new repo page click **uploading an existing file**, drag the folder's contents in, **Commit changes**.

## 2. Deploy the server on Render
1. Create a free account at render.com (sign in with GitHub).
2. **New +** → **Blueprint** → pick your `huddle` repo → **Apply**. (It reads `render.yaml`.)
3. Wait ~3 minutes for "Live". Copy the address shown, like `https://huddle-xxxx.onrender.com`.
4. Open `https://huddle-xxxx.onrender.com/healthz` in a browser: it should say `ok`.

## 3. Build the installer that uses your server
```
npm run set-server -- https://huddle-xxxx.onrender.com
npm run make
```
Send the new `Setup.exe` (in `out\make\squirrel.windows\x64\`) to your friends. Everyone must use this new build.

## 4. Use it
Host: **New meeting** → the bar shows just the code (e.g. `ifi-mmiq-jga`) → send it.
Guest: paste the code → **Join** → host clicks **Admit**.

## Notes
- **Free plan sleeps** after ~15 min idle; the first connection then takes up to a minute (the app shows "Waking up the meeting server…"). To avoid it, use a paid Render plan, or ping `/healthz` every 5 minutes with a free monitor such as UptimeRobot.
- Only small signaling messages go through the server. Video/audio are peer-to-peer, so the free plan is plenty.
- If people on mobile data / strict office networks see no video, add a TURN server (e.g. a free Metered.ca account) and put its details in `iceServers` in the app's `config.json`.
