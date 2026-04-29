// Captures mono microphone audio at the AudioContext's native rate,
// downsamples to 16 kHz, converts to 16-bit little-endian PCM,
// and posts ~100 ms chunks back to the main thread.
//
// Gemini Live expects: audio/pcm;rate=16000

class RecorderProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const targetRate = options?.processorOptions?.targetRate || 16000;
    this.ratio = sampleRate / targetRate; // e.g. 48000 / 16000 = 3
    this.phase = 0;
    this.sum = 0;
    this.count = 0;

    // 1600 samples @ 16 kHz = 100 ms per chunk.
    this.outBuf = new Int16Array(1600);
    this.outIdx = 0;
  }

  process(inputs) {
    const ch = inputs[0]?.[0];
    if (!ch) return true;

    for (let i = 0; i < ch.length; i++) {
      this.sum += ch[i];
      this.count += 1;
      this.phase += 1;

      if (this.phase >= this.ratio) {
        const avg = this.count > 0 ? this.sum / this.count : 0;
        const clamped = Math.max(-1, Math.min(1, avg));
        this.outBuf[this.outIdx++] =
          clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;

        this.phase -= this.ratio;
        this.sum = 0;
        this.count = 0;

        if (this.outIdx >= this.outBuf.length) {
          // Send a copy; the main thread base64-encodes and ships it.
          this.port.postMessage(this.outBuf.slice(0));
          this.outIdx = 0;
        }
      }
    }
    return true;
  }
}

registerProcessor('recorder-processor', RecorderProcessor);
