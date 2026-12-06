# PocketLab demo video (78.6 s, 1920×1080)

Made with Remotion (React), real captures of the live site, and ElevenLabs for the voiceover (voice "Eric"), the instrumental score and the UI sound effects.

- `capture.mjs`: Playwright captures of https://pocketlab-eight.vercel.app at Pixel 7 size. My orders is shown with a read-only wallet that only reports the real buyer's public address; it cannot sign.
- `rec-lab.mjs`: the phone-sized recording of the team-owned `/lab/v1` fixture used on the tester step.
- `tts.py`: voiceover with word timestamps (reads the key from `.secrets/xi_key`, which is git-ignored).
- `src/`: the composition. `timeline.ts` times every cue to the narrator's words.

Render:

```bash
cd video && npm ci && npx remotion render src/index.ts PocketLabDemo out/pocketlab-demo.mp4 --codec=h264 --crf=18
```
