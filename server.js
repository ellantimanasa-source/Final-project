import 'dotenv/config';
import express from 'express';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { GoogleGenAI } from '@google/genai';

import { personalities, defaultPersonalityId } from './personalities.js';
import { scammers, defaultScammerId } from './scammers.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = process.env.PORT ? Number(process.env.PORT) : 3000;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const ELEVENLABS_API_KEY = process.env.ELEVENLABS_API_KEY;
const OPENAI_API_KEY = process.env.OPENAI_API_KEY;

if (!GEMINI_API_KEY) {
  console.error('Missing GEMINI_API_KEY in .env');
  process.exit(1);
}
if (!OPENAI_API_KEY) {
  console.warn('[boot] OPENAI_API_KEY missing — scammer voice will fall back to ElevenLabs/Gemini.');
}

// Text generation: regular Gemini (not Live). Cheaper and we don't need
// streaming voice in/out — we orchestrate a turn-based dialogue ourselves.
const TEXT_MODEL = process.env.TEXT_MODEL || 'gemini-2.5-flash';
const GEMINI_TTS_MODEL = process.env.GEMINI_TTS_MODEL || 'gemini-3.1-flash-tts-preview';
const ELEVENLABS_MODEL = process.env.ELEVENLABS_MODEL || 'eleven_flash_v2_5';
const OPENAI_TTS_MODEL = process.env.OPENAI_TTS_MODEL || 'tts-1';
const MAX_TURNS = 14; // hard cap on a single scam attempt

const ai = new GoogleGenAI({ apiKey: GEMINI_API_KEY });

const app = express();
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/personalities', (_req, res) => {
  res.json({
    personalities: Object.values(personalities).map((p) => ({
      id: p.id,
      name: p.name,
      tagline: p.tagline,
    })),
    defaultId: defaultPersonalityId,
  });
});

app.get('/api/scammers', (_req, res) => {
  res.json({
    scammers: Object.values(scammers).map((s) => ({
      id: s.id,
      name: s.name,
      tagline: s.tagline,
    })),
    defaultId: defaultScammerId,
  });
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

console.log(`[boot] scam-vs-personality demo (text=${TEXT_MODEL}, gemini-tts=${GEMINI_TTS_MODEL})`);
console.log(`[boot] scammer voice: Gemini TTS (Orus) by default`);
console.log(`[boot] personality voice: ${ELEVENLABS_API_KEY ? 'ElevenLabs when personality has voice id' : 'Gemini TTS fallback'}`);

// ----------------------------------------------------------------------
//  TTS helpers — every TTS path returns 24 kHz mono 16-bit little-endian
//  PCM, base64-encoded. That's exactly what the browser's player worklet
//  expects, so we can mix sources freely.
// ----------------------------------------------------------------------

async function ttsGemini({ text, voice }) {
  const res = await ai.models.generateContent({
    model: GEMINI_TTS_MODEL,
    config: {
      responseModalities: ['AUDIO'],
      speechConfig: {
        voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } },
      },
    },
    contents: [{ parts: [{ text }] }],
  });
  const part = res.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data);
  if (!part) throw new Error('Gemini TTS returned no audio');
  return part.inlineData.data; // already base64 PCM 24 kHz
}

async function ttsOpenAI({ text, voice }) {
  const res = await fetch('https://api.openai.com/v1/audio/speech', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${OPENAI_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: OPENAI_TTS_MODEL,
      voice,
      input: text,
      response_format: 'pcm', // 24 kHz mono s16le
    }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`OpenAI TTS ${res.status}: ${body.slice(0, 200)}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  return buf.toString('base64');
}

async function ttsElevenLabs({ text, voiceId }) {
  const url =
    `https://api.elevenlabs.io/v1/text-to-speech/${voiceId}` +
    `?output_format=pcm_24000`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'xi-api-key': ELEVENLABS_API_KEY,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      text,
      model_id: ELEVENLABS_MODEL,
      voice_settings: {
        stability: 0.45,
        similarity_boost: 0.85,
        style: 0.35,
        use_speaker_boost: true,
      },
    }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`ElevenLabs TTS ${res.status}: ${body.slice(0, 200)}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  return buf.toString('base64');
}

// Map Gemini-style voice hints to OpenAI voices, used when ElevenLabs isn't
// available for a personality.
const PERSONALITY_OPENAI_VOICE = {
  Kore: 'nova',     // Miranda fallback (cool female)
  Puck: 'echo',     // Ronny fallback (sharp male)
  Charon: 'fable',  // Trevor fallback (warm British male)
  Aoede: 'shimmer',
  Fenrir: 'onyx',
  Leda: 'nova',
  Orus: 'echo',
  Zephyr: 'shimmer',
};

async function speakAsPersonality(personality, text) {
  // Preference order: ElevenLabs (real cloned voice) -> OpenAI -> Gemini.
  if (ELEVENLABS_API_KEY && personality.elevenLabsVoiceId) {
    return {
      audio: await ttsElevenLabs({ text, voiceId: personality.elevenLabsVoiceId }),
      via: 'elevenlabs',
    };
  }
  if (OPENAI_API_KEY) {
    try {
      const voice = PERSONALITY_OPENAI_VOICE[personality.voice] || 'nova';
      return { audio: await ttsOpenAI({ text, voice }), via: `openai/${voice}` };
    } catch (err) {
      console.warn('[tts] openai failed, falling back to gemini:', err?.message || err);
    }
  }
  return {
    audio: await ttsGemini({ text, voice: personality.voice || 'Kore' }),
    via: `gemini/${personality.voice || 'Kore'}`,
  };
}

async function speakAsScammer(scammer, text) {
  // Preference order: Gemini TTS (always works on the same key as text gen)
  // -> OpenAI -> ElevenLabs cloned-voice fallback.
  try {
    return {
      audio: await ttsGemini({ text, voice: scammer.geminiVoice || 'Orus' }),
      via: `gemini/${scammer.geminiVoice || 'Orus'}`,
    };
  } catch (err) {
    console.warn('[tts] gemini scammer failed:', err?.message || err);
  }
  if (OPENAI_API_KEY) {
    try {
      return {
        audio: await ttsOpenAI({ text, voice: scammer.openAiVoice || 'onyx' }),
        via: `openai/${scammer.openAiVoice || 'onyx'}`,
      };
    } catch (err) {
      console.warn('[tts] openai scammer failed:', err?.message || err);
    }
  }
  const fallbackVoice = personalities[defaultPersonalityId]?.elevenLabsVoiceId;
  if (ELEVENLABS_API_KEY && fallbackVoice) {
    return {
      audio: await ttsElevenLabs({ text, voiceId: fallbackVoice }),
      via: 'elevenlabs-fallback',
    };
  }
  throw new Error('No working TTS for scammer voice');
}

// ----------------------------------------------------------------------
//  Text generation — one Gemini call per turn, per side.
//  Each side has its OWN history (its POV), so the other side's lines are
//  passed in as `user` parts.
// ----------------------------------------------------------------------

async function generateTurn({ systemInstruction, history, opener }) {
  // history is an array of { role: 'self' | 'other', text: string } from THIS side's POV.
  const contents = [];
  for (const turn of history) {
    contents.push({
      role: turn.role === 'self' ? 'model' : 'user',
      parts: [{ text: turn.text }],
    });
  }
  // If this is the very first turn for this side, give the model a tiny
  // nudge so it knows to speak (instead of waiting for "user" input that
  // doesn't exist).
  if (contents.length === 0 && opener) {
    contents.push({ role: 'user', parts: [{ text: opener }] });
  }

  const res = await ai.models.generateContent({
    model: TEXT_MODEL,
    config: {
      systemInstruction,
      temperature: 0.95,
      // maxOutputTokens covers BOTH internal thinking and the actual reply.
      // Without disabling thinking, 2.5-flash can spend most of the budget
      // reasoning silently and emit a 3–4 word answer. Disable it here —
      // we want a fast in-character line, not a chain-of-thought essay.
      thinkingConfig: { thinkingBudget: 0 },
      maxOutputTokens: 400,
    },
    contents,
  });

  const text = (res.text || '').trim();
  return text;
}

// ----------------------------------------------------------------------
//  Pacing: convert a base64 PCM payload to its real-time playback duration
//  so we can wait for it to finish (plus a small breath) before generating
//  the next turn.
// ----------------------------------------------------------------------

function audioDurationMs(base64Pcm) {
  const bytes = Math.floor((base64Pcm.length * 3) / 4);
  const samples = bytes / 2; // s16
  return Math.round((samples / 24000) * 1000);
}

// ----------------------------------------------------------------------
//  Per-client scam session
// ----------------------------------------------------------------------

wss.on('connection', (clientWs) => {
  console.log('[client] connected');
  let cancelled = false;

  const sendToClient = (payload) => {
    if (clientWs.readyState === clientWs.OPEN) {
      clientWs.send(JSON.stringify(payload));
    }
  };

  const sleep = (ms) =>
    new Promise((resolve) => {
      const t = setTimeout(resolve, ms);
      // If the connection drops during a sleep, resolve early.
      const onClose = () => { clearTimeout(t); resolve(); };
      clientWs.once('close', onClose);
    });

  async function runScam({ personalityId, scammerId }) {
    const personality =
      personalities[personalityId] || personalities[defaultPersonalityId];
    const scammer = scammers[scammerId] || scammers[defaultScammerId];

    sendToClient({
      type: 'ready',
      personality: { id: personality.id, name: personality.name, tagline: personality.tagline },
      scammer:     { id: scammer.id,     name: scammer.name,     tagline: scammer.tagline     },
    });

    // Two POVs:
    const scammerHistory     = []; // {role:'self'|'other', text}
    const personalityHistory = [];

    let turn = 0;

    // SCAMMER GOES FIRST with their canned opening line. We still log it in
    // both histories so each side has the full conversation context.
    {
      const opener = scammer.openingLine;
      if (cancelled) return;
      console.log(`[scammer] (opener) ${opener}`);
      const { audio, via } = await speakAsScammer(scammer, opener);

      scammerHistory.push({ role: 'self', text: opener });
      personalityHistory.push({ role: 'other', text: opener });

      sendToClient({ type: 'turn', speaker: 'scammer', name: scammer.name, text: opener });
      sendToClient({ type: 'audio', speaker: 'scammer', data: audio, via });
      await sleep(audioDurationMs(audio) + 350);
      turn += 1;
    }

    while (!cancelled && turn < MAX_TURNS) {
      // PERSONALITY's turn ----------------------------------------------
      let personalityText;
      try {
        personalityText = await generateTurn({
          systemInstruction: personality.systemInstruction,
          history: personalityHistory,
        });
      } catch (err) {
        console.error('[gen] personality:', err?.message || err);
        sendToClient({ type: 'error', message: `Personality gen: ${err?.message || err}` });
        break;
      }
      if (!personalityText) break;
      if (cancelled) return;
      console.log(`[${personality.name}] ${personalityText}`);

      let personalityAudio;
      try {
        personalityAudio = await speakAsPersonality(personality, personalityText);
      } catch (err) {
        console.error('[tts] personality:', err?.message || err);
        sendToClient({ type: 'error', message: `Personality TTS: ${err?.message || err}` });
        break;
      }
      if (cancelled) return;

      personalityHistory.push({ role: 'self',  text: personalityText });
      scammerHistory.push    ({ role: 'other', text: personalityText });

      sendToClient({ type: 'turn', speaker: 'personality', name: personality.name, text: personalityText });
      sendToClient({ type: 'audio', speaker: 'personality', data: personalityAudio.audio, via: personalityAudio.via });
      await sleep(audioDurationMs(personalityAudio.audio) + 400);
      turn += 1;
      if (cancelled || turn >= MAX_TURNS) break;

      // SCAMMER's turn --------------------------------------------------
      let scammerText;
      try {
        scammerText = await generateTurn({
          systemInstruction: scammer.systemInstruction,
          history: scammerHistory,
        });
      } catch (err) {
        console.error('[gen] scammer:', err?.message || err);
        sendToClient({ type: 'error', message: `Scammer gen: ${err?.message || err}` });
        break;
      }
      if (!scammerText) break;
      if (cancelled) return;
      console.log(`[scammer] ${scammerText}`);

      let scammerAudio;
      try {
        scammerAudio = await speakAsScammer(scammer, scammerText);
      } catch (err) {
        console.error('[tts] scammer:', err?.message || err);
        sendToClient({ type: 'error', message: `Scammer TTS: ${err?.message || err}` });
        break;
      }
      if (cancelled) return;

      scammerHistory.push    ({ role: 'self',  text: scammerText });
      personalityHistory.push({ role: 'other', text: scammerText });

      sendToClient({ type: 'turn', speaker: 'scammer', name: scammer.name, text: scammerText });
      sendToClient({ type: 'audio', speaker: 'scammer', data: scammerAudio.audio, via: scammerAudio.via });
      await sleep(audioDurationMs(scammerAudio.audio) + 350);
      turn += 1;
    }

    if (!cancelled) {
      sendToClient({ type: 'done', reason: turn >= MAX_TURNS ? 'max_turns' : 'finished' });
    }
  }

  clientWs.on('message', async (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }

    if (msg.type === 'start') {
      try {
        await runScam({
          personalityId: msg.personalityId,
          scammerId:     msg.scammerId,
        });
      } catch (err) {
        console.error('[scam] failed:', err?.message || err);
        sendToClient({ type: 'error', message: err?.message || String(err) });
      } finally {
        try { clientWs.close(1000, 'done'); } catch {}
      }
      return;
    }

    if (msg.type === 'stop') {
      cancelled = true;
      try { clientWs.close(1000, 'client stop'); } catch {}
    }
  });

  clientWs.on('close', () => {
    cancelled = true;
    console.log('[client] disconnected');
  });

  clientWs.on('error', (err) => {
    cancelled = true;
    console.error('[client] error:', err?.message || err);
  });
});

server.listen(PORT, () => {
  console.log(`\n  Scam-vs-personality ready`);
  console.log(`  Open http://localhost:${PORT} in your browser\n`);
});
