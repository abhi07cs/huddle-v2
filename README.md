# Huddle

A desktop video-meeting app (Electron) with **audio, video, screen sharing and chat**, plus a tiny signaling server.
Built on the same stack as Cheating Daddy (Electron Forge + Lit web components), with none of its stealth or AI features.
The same UI also runs in any browser, because the server serves `src/`.

## Using it with other people

Everyone installs the app (`npm run make` builds an installer). Then:

1. **Host:** open the app → **New meeting**. If no server is running, the app starts a built-in one automatically.
2. The bottom-left of the call shows the **invite**, like `192.168.1.20:8080/abc-defg-hij`. Click the copy icon and send **all of it** (address + code) to your guest.
3. **Guest:** open the app → paste the whole invite into the box → **Join**. The invite carries the host's address, so guests configure nothing.
   Only **New meeting** can start a meeting; pasting a code for a meeting that isn't running shows an error instead of opening an empty room.

**Internet access is automatic.** When you click **New meeting**, the app opens a free public address for your meeting (a Cloudflare
"quick tunnel": no account, no router settings). A few seconds later the invite in the bottom-left changes to something like
`happy-panda-1234.trycloudflare.com/abc-defg-hij`; copy it again and anyone, on any network, can paste it and ask to join.
- The first time, the app downloads the small `cloudflared` helper (~30 MB) from Cloudflare's official GitHub releases. Antivirus/SmartScreen may ask about it.
- Only the "who's in this call" messages travel through the tunnel. Audio and video go directly between participants.
- If the tunnel can't start (offline, blocked network), the app tells you and the invite still works for people on the same Wi-Fi.
- The meeting only exists while the host's app is open. New address each time you start a meeting.
- If you deploy your own server (below), the tunnel isn't needed and the code is a bare short code for everyone.

### Meet-style short codes: see DEPLOY.md

Follow **DEPLOY.md** to host the server once (free). Then everyone's app uses it and the invite is just a short code like `abc-defg-hij`.

### Details

The server is tiny (media goes peer-to-peer). Deploy it anywhere that runs Docker/Node:

- **Render:** push this folder to GitHub → render.com → New → Blueprint (uses `render.yaml`). You get `https://huddle-xxxx.onrender.com`.
- Then put `"defaultServerUrl": "wss://huddle-xxxx.onrender.com"` in `huddle.config.json` **before** `npm run make`, so every installed app uses it.
  Users can still override it under "Server settings".
- Quick test without deploying: run `npm run server`, then `cloudflared tunnel --url http://localhost:8080` and share the invite with the
  `https://….trycloudflare.com/r/<code>` address.

Also add a TURN server (see below) so people behind strict NATs/mobile networks can connect.

## Run from source

```bash
npm install
npm start           # desktop app
npm run server      # optional: standalone server + web UI on http://localhost:8080
```

## Admitting people (host controls)

The first person in a meeting is the **host**. Everyone else who pastes the invite sees *"Asking to join…"* until the host clicks **Admit**
(a pop-up with a sound and a badge on the People button appears for the host; **Deny** turns them away). In the People panel the host can
turn **Ask to join** off, which lets everyone in automatically. If the host leaves, the longest-present participant becomes host.

If someone connects but you can't see/hear them, Huddle warns after ~12 s: that means a firewall/router is blocking the direct media
connection (signaling still works). Allow Huddle in Windows Firewall for **Private and Public** networks, or add a TURN server.

## Keyboard shortcuts and window size

Press **Ctrl+/** (or the keyboard button) to open the shortcut list. Click any shortcut, press new keys to rebind it, **Reset to Defaults** restores them.
Defaults: Ctrl+D mic, Ctrl+E camera, Ctrl+Shift+S share screen, Ctrl+Shift+C chat, Ctrl+Shift+P people, Ctrl+Shift+L copy invite,
Ctrl+Shift+B low-power mode, F11 full screen,
Ctrl+Arrow keys move the window (Up/Down/Left/Right), Ctrl+\ hides or shows the window (works even when another app is focused). The window can be resized down to a small size; controls and tiles re-flow to fit.

## Laptop getting hot? Low power mode

Devices (gear button) -> **Video quality -> Low power** (or Ctrl+Shift+B): 360p / 15 fps, no speaking-indicator analysis. In my measurements
this used about 45% less CPU for a 2-person call (28% less for 4). Computers with 4 or fewer cores start in this mode.
Huddle also prefers H.264 video (usually hardware-accelerated) when both sides support it, lowers quality as more people join, and
shares screens at 15 fps.

## Features

- Mic / camera on-off (Ctrl/Cmd+D, Ctrl/Cmd+E), live device switching, speaking indicator
- Screen sharing with a window/screen picker (Electron), system audio on Windows; spotlight layout while someone presents
- In-call chat, people list, join/leave toasts, pin any tile, meeting timer
- Up to 8 people per room (peer-to-peer mesh)

## Using Huddle next to another call (Meet, Teams, Zoom)

- **Both calls at once:** they run independently. Use **headphones**, otherwise each call's speakers feed the other's microphone and people hear echo.
  Mic and camera can be shared by both apps on Windows/macOS; if a camera is "busy", turn it off in one of the calls.
- **Keep the Huddle window out of your screen share:** click the eye button in the control bar (off by default). While on, Huddle shows a
  "Hidden from screen sharing" badge, and screen shares/screenshots made by other apps won't include this window.
  - Windows 10 (2004+) / 11: fully invisible to capture. macOS 14 and older: hidden. macOS 15+: some capture tools still see it. Linux: not supported.
  - When sharing *your own screen from Huddle*, Huddle's window is also excluded this way.
  - This only affects what other apps *capture*. Other people in your Huddle call can still see your Huddle camera, mic and shares.
  - Please use it for privacy (e.g. keeping a private chat out of a presentation), and follow the rules of whatever call or test you are in.

## How it works

```
server/signaling.js   WebSocket rooms: relays offers/answers/ICE, chat, mute + screen-share state
src/app/rtc.js        MeetingClient: one RTCPeerConnection per peer, perfect-negotiation, replaceTrack for mute/devices
src/app/*.js          Lit components: huddle-app, lobby-view, meeting-view, video-tile
src/index.js          Electron main: window, permissions, desktopCapturer + display-media handler, config store
src/preload.js        contextBridge API (getScreenSources / chooseScreenSource / config)
```

Media flows directly between participants; the server only passes small JSON messages.

## Going further

1. Host `server/signaling.js` somewhere with HTTPS/WSS (Render does this for you); browsers require HTTPS for camera access off localhost.
2. Add a TURN server (e.g. coturn) and list it in `iceServers` in the app config (`config.json` in the app's user-data folder), otherwise
   people behind strict NATs can't connect:
   `[{"urls":"stun:stun.l.google.com:19302"},{"urls":"turn:turn.example.com:3478","username":"u","credential":"p"}]`
3. For more than ~6–8 people, replace the mesh with an SFU (LiveKit, mediasoup). `rtc.js` is the only file that would change.

## Tests

`npm test` launches the real server and two or three headless Chromium peers with fake cameras and checks video decoding, chat, mute sync,
screen sharing and room limits. Needs Playwright browsers (`npx playwright install chromium`).

## Package

`npm run make` builds installers for your OS (Squirrel/DMG/AppImage).

## Taskbar

Huddle starts without a taskbar button (and without a Dock icon on macOS). To show it again, set `"hideFromTaskbar": false` in `config.json` inside the app's user-data folder (Windows: `%APPDATA%\Huddle`) and restart.

## Camera, links and screen share

- Turning the camera off releases it (the camera light goes out); turning it on opens it again.
- **Copy** puts the full meeting link on the clipboard. In the lobby you can join by pasting just the meeting code (e.g. `abc-defg-hij`) or the full link.
- While someone is presenting, **Hide participants / Show participants** collapses the video strip on the right.

## Staying connected

The app sends a small keep-alive message every 15 s so hosting proxies (Render) don't close an idle connection. If the connection drops anyway, Huddle shows "Reconnecting…" and rejoins the same meeting by itself (no host approval needed within 2 minutes) instead of ending the call. Note: deploying a new server version on Render restarts the server, which interrupts any call in progress.
