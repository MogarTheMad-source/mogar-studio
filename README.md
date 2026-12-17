# Mogar Studio

A mobile-first multitrack recording studio for your phone, with a retro-futuristic Pip-Boy 3000 interface.

Live app: https://mogar-studio-fi2v3x.freebuff.site

## Features

- Record guitar and vocals straight from your phone microphone.
- Build songs with multiple tracks and stacked takes.
- Edit on a teal timeline: select, scissor, split, copy, paste, duplicate, loop and delete clips.
- Mix every track with volume, pan and gain.
- Add effects: reverb, delay, distortion and 3-band EQ.
- Keep a song library on your device, with backup and restore files.
- Export finished songs as WAV or MP3.

## Run locally

```bash
npm install
npm run dev
```

Then open the address it prints (default http://localhost:3000).

## Build

```bash
npm run build
```

The site is deployed from `site-manifest.json`, which serves the built files in `./dist` through `site/worker.mjs`.
