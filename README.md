# ADAM Walkie

Installable phone app (PWA) for talking to ADAM, which runs on the owner's PC.

- The app shell is hosted here on GitHub Pages, so it installs and opens anytime.
- Answers need the PC on, plus its private tunnel. When they can't be reached, the app says "ADAM offline", queues typed messages on the phone and sends them when the link is back.
- No link or key is stored in this repo. On first open, paste the private phone link into Settings (gear); it stays in the phone's own storage.

Install on Android: open the Pages link in Chrome, then menu > Install app (or Add to Home screen).

Deploy: push to `main`. Bump `VERSION` in walkie.js, `CACHE` in sw.js and version.json together.
