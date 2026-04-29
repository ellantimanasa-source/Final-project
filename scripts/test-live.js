import 'dotenv/config';
import { GoogleGenAI, Modality } from '@google/genai';

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

async function trial(label, model, config) {
  console.log(`\n=== ${label} ===`);
  console.log(`model=${model}`);
  console.log(`config=${JSON.stringify(config)}`);

  return new Promise(async (resolve) => {
    let session;
    let resolved = false;
    const finish = (status, detail) => {
      if (resolved) return;
      resolved = true;
      console.log(`-> ${status}${detail ? ': ' + detail : ''}`);
      try { session?.close(); } catch {}
      resolve();
    };

    try {
      session = await ai.live.connect({
        model,
        config,
        callbacks: {
          onopen: () => console.log('   onopen'),
          onmessage: (m) => {
            console.log('   onmessage keys:', Object.keys(m));
            if (m.serverContent?.modelTurn?.parts) {
              for (const p of m.serverContent.modelTurn.parts) {
                if (p.text) console.log('   text:', JSON.stringify(p.text));
              }
            }
            if (m.serverContent?.turnComplete) finish('OK', 'turn complete');
          },
          onerror: (e) => finish('ERROR', e?.message || JSON.stringify(e)),
          onclose: (e) => finish('CLOSED', e?.reason || ''),
        },
      });

      await new Promise((r) => setTimeout(r, 800));
      session.sendRealtimeInput({ text: 'Say "hello" in two words.' });

      setTimeout(() => finish('TIMEOUT'), 12000);
    } catch (err) {
      finish('THROW', err?.message || String(err));
    }
  });
}

await trial('half-cascade + TEXT', 'gemini-3.1-flash-live-preview', {
  responseModalities: [Modality.TEXT],
});

await trial('half-cascade + AUDIO', 'gemini-3.1-flash-live-preview', {
  responseModalities: [Modality.AUDIO],
});

await trial('half-cascade + TEXT + sysprompt + inputTranscription', 'gemini-3.1-flash-live-preview', {
  responseModalities: [Modality.TEXT],
  systemInstruction: { parts: [{ text: 'You are concise.' }] },
  inputAudioTranscription: {},
});

await trial('native-audio + AUDIO', 'gemini-2.5-flash-native-audio-latest', {
  responseModalities: [Modality.AUDIO],
});

console.log('\nDone.');
process.exit(0);
