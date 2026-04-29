# Scammer vs. Personality

A small webapp that runs a **simulated phone call between two AI characters** — a
scammer trying to phish payment-card details, and a personality of your choice
(Miranda Priestly, Ronny Chieng, or Trevor Noah) playing the target.

You sit back, watch the transcript, and listen.

```
┌───────────────────────┐                 ┌──────────────────────────┐
│                       │                 │                          │
│  Scammer (Mark)       │  ◀── audio ──▶ │  Personality (your pick) │
│  Gemini text          │                 │  Gemini text             │
│  Gemini TTS (Orus)    │                 │  ElevenLabs / Gemini TTS │
│                       │                 │                          │
└──────────┬────────────┘                 └──────────────────┬───────┘
           │                                                 │
           └──────────── Node/Express server ────────────────┘
                                  │
                                  ▼
                    Browser (transcript + 24 kHz PCM audio)
```

## How it works

- **Two POVs.** Each side has its own conversation history; the other side's
  lines arrive as `user` parts. That keeps both characters in their own role
  instead of confusingly speaking both.
- **One Gemini call per turn, per side**, using the regular (non-Live) text API
  with `gemini-2.5-flash`.
- **Voice mixing** — every TTS path returns 24 kHz mono 16-bit little-endian
  PCM, so the same browser-side AudioWorklet plays whichever source is in use:
  - Scammer → `gemini-3.1-flash-tts-preview` voice `Orus` (firm male).
  - Personality → ElevenLabs streaming TTS if the personality has an
    `elevenLabsVoiceId` set, otherwise OpenAI TTS, otherwise Gemini TTS.
- **Pacing** — the server estimates each clip's playback duration from the PCM
  byte count and waits before generating the next turn, so it sounds like a
  real call instead of a debate.

## Setup

Requires **Node.js 20+**.

```bash
npm install
cp .env.example .env   # then fill in your keys
npm start
```

Open http://localhost:3000.

### Required env vars

| Name | Purpose |
|---|---|
| `GEMINI_API_KEY` | Drives both text generation and the default TTS voices. Get one at https://aistudio.google.com/app/apikey |

### Optional env vars

| Name | Purpose |
|---|---|
| `ELEVENLABS_API_KEY` | If set AND a personality has an `elevenLabsVoiceId`, that character's voice runs through ElevenLabs (cloned voice). Otherwise we fall back to OpenAI / Gemini TTS. |
| `OPENAI_API_KEY` | If set, OpenAI TTS is used in preference to Gemini TTS for personalities without an ElevenLabs voice. |
| `TEXT_MODEL` | Override the Gemini text model. Default: `gemini-2.5-flash`. |
| `GEMINI_TTS_MODEL` | Override the Gemini TTS model. Default: `gemini-3.1-flash-tts-preview`. |
| `ELEVENLABS_MODEL` | Override the ElevenLabs TTS model. Default: `eleven_flash_v2_5`. |
| `OPENAI_TTS_MODEL` | Override the OpenAI TTS model. Default: `tts-1`. |
| `PORT` | HTTP port. Default: `3000`. |

## Adding a personality

Edit `personalities.js`. Each entry needs:

```js
sherlock: {
  id: 'sherlock',
  name: 'Sherlock Holmes',
  tagline: 'Consulting detective. 221B Baker Street.',
  voice: 'Charon',                        // Gemini fallback voice
  // elevenLabsVoiceId: '...',            // optional, if you've cloned a voice
  systemInstruction: `You are Sherlock Holmes ...`,
},
```

It will appear in the dropdown automatically on next server restart.

## Adding a scammer scenario

Edit `scammers.js` the same way. Each entry needs an `id`, `name`, `tagline`,
`geminiVoice`, `systemInstruction`, and an `openingLine` (the literal first
words the scammer says — used as a deterministic opener so the scene begins
in a recognizable place).

## Files

- `server.js` — Express + WebSocket server. Drives the alternating turn loop,
  routes TTS to the right backend, paces the conversation.
- `personalities.js` — character definitions (system prompts + voices).
- `scammers.js` — scammer personas.
- `public/index.html`, `public/styles.css` — the UI.
- `public/app.js` — frontend orchestration: WebSocket, transcript, playback.
- `public/player-worklet.js` — buffered 24 kHz PCM playback.
- `public/recorder-worklet.js` — legacy mic-capture worklet (no longer used,
  kept for reference if you ever re-enable the user-vs-bot mode).

## Disclaimer

This is a fictional roleplay between two AI characters meant for observation
and education — to show how a person might react to a card-phishing scam.
The "scammer" persona is not a script for real fraud; it's there so the demo
has something realistic to react against.
