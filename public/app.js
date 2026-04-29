// ----------------------------------------------------------------------
//  DOM
// ----------------------------------------------------------------------

const els = {
  personality:        document.getElementById('personality'),
  personalityTagline: document.getElementById('personality-tagline'),
  scammerName:        document.getElementById('scammer-name'),
  scammerTagline:     document.getElementById('scammer-tagline'),
  characterName:      document.getElementById('character-name'),
  characterTagline:   document.getElementById('character-tagline'),
  connect:            document.getElementById('connect-btn'),
  stop:               document.getElementById('stop-btn'),
  statusDot:          document.getElementById('status-dot'),
  statusText:         document.getElementById('status-text'),
  transcript:         document.getElementById('transcript'),
  speakerLabel:       document.getElementById('speaker-label'),
  speakerIndicator:   document.getElementById('speaker-indicator'),
};

// ----------------------------------------------------------------------
//  State
// ----------------------------------------------------------------------

let personalities = [];
let scammers = [];
let defaultPersonalityId = 'miranda';
let defaultScammerId = 'card_fraud';

let ws = null;
let playerCtx = null;       // AudioContext for playback (24 kHz)
let playerNode = null;

// ----------------------------------------------------------------------
//  Personality + scammer menus
// ----------------------------------------------------------------------

async function loadConfig() {
  const [pRes, sRes] = await Promise.all([
    fetch('/api/personalities').then((r) => r.json()),
    fetch('/api/scammers').then((r) => r.json()),
  ]);
  personalities = pRes.personalities;
  defaultPersonalityId = pRes.defaultId;
  scammers = sRes.scammers;
  defaultScammerId = sRes.defaultId;

  els.personality.innerHTML = '';
  for (const p of personalities) {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = p.name;
    els.personality.appendChild(opt);
  }
  els.personality.value = defaultPersonalityId;
  applyPersonalityHeader(defaultPersonalityId);
  applyScammer(defaultScammerId);
}

function applyPersonalityHeader(id) {
  const p = personalities.find((x) => x.id === id);
  if (!p) return;
  els.characterName.textContent = p.name;
  els.characterTagline.textContent = p.tagline || '';
  els.personalityTagline.textContent = p.tagline || '';
}

function applyScammer(id) {
  const s = scammers.find((x) => x.id === id);
  if (!s) return;
  els.scammerName.textContent = s.name;
  els.scammerTagline.textContent = s.tagline || '';
}

els.personality.addEventListener('change', (e) => {
  applyPersonalityHeader(e.target.value);
});

// ----------------------------------------------------------------------
//  Status + speaker indicator
// ----------------------------------------------------------------------

function setStatus(kind, label) {
  els.statusDot.className = `dot dot-${kind}`;
  els.statusText.textContent = label;
}

function setSpeaking(speaker, label) {
  els.speakerIndicator.className = `speaker-indicator ${speaker || 'idle'}`;
  els.speakerLabel.textContent = label || 'Idle';
}

// ----------------------------------------------------------------------
//  Transcript rendering
// ----------------------------------------------------------------------

function clearEmptyState() {
  const empty = els.transcript.querySelector('.empty-state');
  if (empty) empty.remove();
}

function clearTranscript() {
  els.transcript.innerHTML = `
    <div class="empty-state">
      <div class="empty-title">The phone is ringing.</div>
      <div class="empty-sub">
        Press <strong>Place the call</strong> to start the scam attempt.
      </div>
    </div>`;
}

function addTurn({ speaker, name, text }) {
  clearEmptyState();
  const wrap = document.createElement('div');
  wrap.className = `msg ${speaker}`;

  const who = document.createElement('span');
  who.className = 'who';
  who.textContent = name || (speaker === 'scammer' ? 'Scammer' : 'Target');
  wrap.appendChild(who);

  const body = document.createElement('span');
  body.className = 'body';
  body.textContent = text || '';
  wrap.appendChild(body);

  els.transcript.appendChild(wrap);
  els.transcript.scrollTop = els.transcript.scrollHeight;
}

// ----------------------------------------------------------------------
//  Audio playback (24 kHz PCM16)
// ----------------------------------------------------------------------

async function ensurePlayer() {
  if (playerCtx) return;
  playerCtx = new (window.AudioContext || window.webkitAudioContext)({
    sampleRate: 24000,
  });
  await playerCtx.audioWorklet.addModule('player-worklet.js');
  playerNode = new AudioWorkletNode(playerCtx, 'player-processor');
  playerNode.connect(playerCtx.destination);
}

function pcm16ToFloat32(int16) {
  const out = new Float32Array(int16.length);
  for (let i = 0; i < int16.length; i++) {
    const s = int16[i];
    out[i] = s < 0 ? s / 0x8000 : s / 0x7fff;
  }
  return out;
}

function base64ToBytes(b64) {
  const binary = atob(b64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function playAudioChunk(b64) {
  if (!playerNode) return;
  const bytes = base64ToBytes(b64);
  const int16 = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2);
  playerNode.port.postMessage(pcm16ToFloat32(int16));
}

function flushPlayback() {
  if (playerNode) playerNode.port.postMessage('flush');
}

// ----------------------------------------------------------------------
//  Connection
// ----------------------------------------------------------------------

async function connect() {
  const personalityId = els.personality.value;
  applyPersonalityHeader(personalityId);
  clearTranscript();

  els.connect.disabled = true;
  setStatus('connecting', 'Dialing…');
  setSpeaking('idle', 'Connecting');

  try {
    await ensurePlayer();
    if (playerCtx.state === 'suspended') await playerCtx.resume();

    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(`${proto}://${location.host}/ws`);

    ws.onopen = () => {
      ws.send(JSON.stringify({
        type: 'start',
        personalityId,
        scammerId: defaultScammerId,
      }));
    };

    ws.onmessage = (event) => {
      let msg;
      try { msg = JSON.parse(event.data); } catch { return; }

      switch (msg.type) {
        case 'ready': {
          setStatus('live', 'Live call');
          els.stop.disabled = false;
          break;
        }
        case 'turn': {
          addTurn({ speaker: msg.speaker, name: msg.name, text: msg.text });
          setSpeaking(msg.speaker, `${msg.name || msg.speaker} is speaking`);
          break;
        }
        case 'audio': {
          playAudioChunk(msg.data);
          break;
        }
        case 'done': {
          setSpeaking('idle', 'Call ended');
          break;
        }
        case 'error': {
          console.error(msg.message);
          setStatus('error', msg.message || 'Error');
          break;
        }
      }
    };

    ws.onerror = (e) => {
      console.error('WebSocket error', e);
      setStatus('error', 'Connection error');
    };

    ws.onclose = () => {
      els.connect.disabled = false;
      els.stop.disabled = true;
      setStatus('idle', 'Idle');
      setSpeaking('idle', 'Microphone off');
      ws = null;
    };
  } catch (err) {
    console.error(err);
    setStatus('error', err?.message || 'Failed to start');
    els.connect.disabled = false;
  }
}

function disconnect() {
  if (ws && ws.readyState === WebSocket.OPEN) {
    try { ws.send(JSON.stringify({ type: 'stop' })); } catch {}
    try { ws.close(); } catch {}
  }
  flushPlayback();
  els.connect.disabled = false;
  els.stop.disabled = true;
  setStatus('idle', 'Idle');
  setSpeaking('idle', 'Call ended');
}

els.connect.addEventListener('click', connect);
els.stop.addEventListener('click', disconnect);

// ----------------------------------------------------------------------
//  Boot
// ----------------------------------------------------------------------

loadConfig().catch((err) => {
  console.error(err);
  setStatus('error', 'Failed to load config');
});
