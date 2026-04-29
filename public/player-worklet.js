// Plays back streaming PCM audio from the model.
// The AudioContext that hosts this worklet is created at 24 kHz,
// matching Gemini Live's output rate, so no resampling is needed.
//
// Main thread posts:
//   - Float32Array chunks  -> queued for playback
//   - 'flush'              -> drop everything (used on interruption)

class PlayerProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.queue = [];   // pending Float32Array chunks
    this.cursor = 0;   // read offset within queue[0]

    this.port.onmessage = (e) => {
      if (e.data === 'flush') {
        this.queue = [];
        this.cursor = 0;
        return;
      }
      if (e.data instanceof Float32Array) {
        this.queue.push(e.data);
      }
    };
  }

  process(_inputs, outputs) {
    const out = outputs[0][0];
    let i = 0;

    while (i < out.length) {
      if (this.queue.length === 0) {
        out[i++] = 0; // silence when nothing queued
        continue;
      }
      const cur = this.queue[0];
      const remaining = cur.length - this.cursor;
      const take = Math.min(remaining, out.length - i);
      for (let j = 0; j < take; j++) {
        out[i + j] = cur[this.cursor + j];
      }
      i += take;
      this.cursor += take;
      if (this.cursor >= cur.length) {
        this.queue.shift();
        this.cursor = 0;
      }
    }
    return true;
  }
}

registerProcessor('player-processor', PlayerProcessor);
