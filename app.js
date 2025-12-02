// app.js (ES module)
import { analyzeBufferMain } from './filters.js';
import { drawWave } from './graph.js';

const SAMPLE_W = 32, SAMPLE_H = 32;
const BUFFER_MS = 12000;
const MIN_DATA_MS = 3000;

const startBtn = document.getElementById('startBtn');
const stopBtn = document.getElementById('stopBtn');
const useWorkerEl = document.getElementById('useWorker');
const useBandEl = document.getElementById('useBand');
const fLowEl = document.getElementById('fLow');
const fHighEl = document.getElementById('fHigh');
const showWaveEl = document.getElementById('showWave');

const bpmEl = document.getElementById('bpm');
const fpsEl = document.getElementById('fps');
const modeEl = document.getElementById('mode');
const colorBox = document.getElementById('colorBox');
const logEl = document.getElementById('log');
const waveCanvas = document.getElementById('wave');

let videoEl = null;
let stream = null;
let track = null;
let running = false;
let processingWorker = null;

let offscreenCanvas = null;
let offscreenCtx = null;

let redBuffer = []; // {t, v}
let framesWindow = [];
let analysisTimer = null;

function log(msg) {
  const now = new Date().toLocaleTimeString();
  logEl.textContent = `[${now}] ${msg}\n` + logEl.textContent;
}

startBtn.addEventListener('click', start);
stopBtn.addEventListener('click', stop);

async function tryEnableTorch(track) {
  if (!track || !track.getCapabilities) return false;
  const caps = track.getCapabilities();
  if (caps.torch) {
    try {
      await track.applyConstraints({ advanced: [{ torch: true }] });
      return true;
    } catch (e) {
      return false;
    }
  }
  return false;
}

async function start() {
  if (running) return;
  running = true;
  startBtn.disabled = true;
  stopBtn.disabled = false;
  modeEl.textContent = 'starting';
  log('Starting camera...');

  videoEl = document.createElement('video');
  videoEl.autoplay = true;
  videoEl.playsInline = true;
  videoEl.muted = true;
//   videoEl.style.display = 'none';
  document.getElementById('vid_container').appendChild(videoEl);

  const constraints = {
    audio: false,
    video: {
      facingMode: 'environment',
      width: { ideal: 1280 },
      height: { ideal: 720 },
      advanced: [{ torch: true }]
    }
  };

  try {
    stream = await navigator.mediaDevices.getUserMedia(constraints);
  } catch (err) {
    log('getUserMedia failed: ' + err);
    alert('Camera permission denied or not available.');
    stop();
    return;
  }

  videoEl.srcObject = stream;
  track = stream.getVideoTracks()[0];

  const torchOn = await tryEnableTorch(track);
  if (torchOn) {
    log('Torch requested/enabled (if supported).');
    modeEl.textContent = 'torch (if supported)';
  } else {
    log('Torch not available; continuing without it.');
    modeEl.textContent = 'no-torch';
  }

  offscreenCanvas = document.createElement('canvas');
  offscreenCanvas.width = SAMPLE_W;
  offscreenCanvas.height = SAMPLE_H;
  offscreenCtx = offscreenCanvas.getContext('2d');
//   document.body.appendChild(offscreenCanvas);

  if (useWorkerEl.checked && typeof Worker !== 'undefined') {
    processingWorker = new Worker('worker.js');
    processingWorker.onmessage = onWorkerMessage;
    processingWorker.postMessage({
      cmd: 'init',
      useBand: useBandEl.checked,
      f1: parseFloat(fLowEl.value),
      f2: parseFloat(fHighEl.value)
    });
    log('Worker started.');
    modeEl.textContent = 'worker';
  } else {
    processingWorker = null;
    modeEl.textContent = 'main';
  }

  framesWindow = [];
  redBuffer = [];
  lastRaf = performance.now();
  requestAnimationFrame(captureFrame);

  if (analysisTimer) clearInterval(analysisTimer);
  analysisTimer = setInterval(triggerAnalysis, 1000);
}

function stop() {
  running = false;
  startBtn.disabled = false;
  stopBtn.disabled = true;
  modeEl.textContent = 'stopped';
  if (analysisTimer) clearInterval(analysisTimer);
  if (processingWorker) {
    processingWorker.terminate();
    processingWorker = null;
  }
  if (videoEl) {
    videoEl.pause();
    videoEl.srcObject = null;
    videoEl.remove();
    videoEl = null;
  }
  if (stream) {
    stream.getTracks().forEach(t => { try { t.stop(); } catch(e){} });
    stream = null;
  }
  track = null;
  redBuffer = [];
  drawWave([]); // clear
  log('Stopped.');
}

/* capture loop: draw video frame -> read ImageData -> send to worker (transfer) or process locally */
let lastRaf = 0;
async function captureFrame(t) {
  if (!running) return;
  if (!videoEl || videoEl.readyState < 2) {
    requestAnimationFrame(captureFrame);
    return;
  }

  // FPS calc
  framesWindow.push(t);
  const cutoff = t - 1000;
  framesWindow = framesWindow.filter(x => x >= cutoff);
  fpsEl.textContent = framesWindow.length;

  // draw to small canvas
  try {
    offscreenCtx.drawImage(videoEl, 0, 0, SAMPLE_W, SAMPLE_H);
    const im = offscreenCtx.getImageData(0, 0, SAMPLE_W, SAMPLE_H);
    // compute red average quickly
    let sum = 0; let count = 0;
    const data = im.data;
    for (let i = 0; i < data.length; i += 4) {
      sum += data[i];
      count++;
    }
    const redAvg = sum / count;
    const sample = { t, v: redAvg };

    console.log("RED:", redAvg);

    // push into buffer (for main thread drawing/analysis)
    redBuffer.push(sample);
    const cutoffBuffer = t - BUFFER_MS;
    while (redBuffer.length && redBuffer[0].t < cutoffBuffer) redBuffer.shift();

    // update color box & waveform
    if (showWaveEl.checked) {
      drawWave(redBuffer);
    } else {
      // update color only
      const vals = redBuffer.map(x=>x.v);
      const minv = Math.min(...vals), maxv = Math.max(...vals);
      const span = Math.max(1, maxv - minv);
      const norm = (redAvg - minv) / span;
      const r = Math.round(200 * (0.6 + 0.4*norm)) + 20;
      const g = Math.round(80 * (0.4 + 0.6*(1-norm))) + 10;
      colorBox.style.background = `rgb(${r},${g},20)`;
    }

    // if worker exists, transfer pixel buffer for worker-side sampling
    if (processingWorker) {
      // transfer the underlying buffer (ArrayBuffer) so worker doesn't copy pixels
      processingWorker.postMessage({
        type: 'frame',
        width: SAMPLE_W, height: SAMPLE_H,
        buffer: im.data.buffer,
        t
      }, [im.data.buffer]);
      // IMPORTANT: after transfer, im.data.buffer is neutered in main thread, but we don't need it further
    }
  } catch (err) {
    log('capture error: ' + err);
  }

  requestAnimationFrame(captureFrame);
}

/* worker message handler */
function onWorkerMessage(e) {
  const d = e.data;
  if (!d) return;
  if (d.type === 'sample') {
    // worker sent back a red sample (for waveform)
    redBuffer.push({ t: d.t, v: d.v });
    const cutoffBuffer = d.t - BUFFER_MS;
    while (redBuffer.length && redBuffer[0].t < cutoffBuffer) redBuffer.shift();
    if (showWaveEl.checked) drawWave(redBuffer);
  } else if (d.type === 'result') {
    if (d.bpm) {
      bpmEl.textContent = d.bpm;
      log(`Worker BPM: ${d.bpm} (fs=${d.fs ? d.fs.toFixed(1) : '?' } Hz)`);
    } else {
      bpmEl.textContent = '--';
    }
  } else if (d.err) {
    log('Worker error: ' + d.err);
  }
}

/* analysis trigger (worker or main) */
function triggerAnalysis() {
  if (!running) return;
  if (redBuffer.length < 8) return;
  const first = redBuffer[0].t, last = redBuffer[redBuffer.length - 1].t;
  if ((last - first) < MIN_DATA_MS) return;

  if (processingWorker) {
    // send raw timestamps+values to worker so it can run analysis without pixel work
    // But buffer contains only samples in ms with v; copy minimal structure
    const buffCopy = redBuffer.map(x => ({ t: x.t, v: x.v }));
    processingWorker.postMessage({
      cmd: 'analyze',
      buff: buffCopy,
      useBand: useBandEl.checked,
      f1: parseFloat(fLowEl.value),
      f2: parseFloat(fHighEl.value)
    });
  } else {
    // main-thread analysis using filters.js
    const res = analyzeBufferMain(redBuffer, useBandEl.checked, parseFloat(fLowEl.value), parseFloat(fHighEl.value));
    if (res && res.bpm) {
      bpmEl.textContent = res.bpm;
      log(`Main BPM: ${res.bpm} (fs=${res.fs ? res.fs.toFixed(1) : '?' } Hz)`);
    } else {
      bpmEl.textContent = '--';
    }
  }
}
