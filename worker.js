// worker.js (no imports)
let BUFF_MS = 12000;
let refractory = 300;

self.onmessage = (e) => {
  const d = e.data;
  if (!d) return;
  if (d.cmd === 'init') {
    // placeholder for future init
    return;
  }

  if (d.type === 'frame') {
    // Received transferred pixel buffer (Uint8ClampedArray buffer neutered on main thread)
    // reconstruct view
    try {
      const width = d.width, height = d.height;
      const buf = new Uint8ClampedArray(d.buffer); // takes ownership
      // compute red average
      let sum = 0; let count = 0;
      for (let i = 0; i < buf.length; i += 4) {
        sum += buf[i];
        count++;
      }
      const redAvg = sum / count;
      // send sample back for waveform & buffering in main thread
      self.postMessage({ type: 'sample', t: d.t, v: redAvg });
      // buffer management is done in main thread
    } catch (err) {
      self.postMessage({ err: 'frame processing error: ' + err.toString() });
    }
    return;
  }

  if (d.cmd === 'analyze') {
    const buff = d.buff; // array of {t,v}
    if (!buff || buff.length < 8) {
      self.postMessage({ type:'result', bpm: null });
      return;
    }

    // compute sample frequency
    const intervals = [];
    for (let i = 1; i < buff.length; i++) intervals.push((buff[i].t - buff[i-1].t) / 1000);
    const avgDt = intervals.reduce((a,b)=>a+b,0) / intervals.length;
    const fs = 1 / avgDt;

    const times = buff.map(x => x.t);
    const vals = buff.map(x => x.v);

    // optional simple bandpass using biquad-like IIR if requested (approx)
    let filtered = vals;
    if (d.useBand) {
      const f1 = d.f1, f2 = d.f2;
      const w0 = 2*Math.PI*Math.sqrt(f1*f2)/fs;
      const Q = Math.sqrt(f1*f2)/(f2 - f1 + 1e-9);
      const alpha = Math.sin(w0)/(2*Q);
      const cosw0 = Math.cos(w0);
      const b0 = alpha, b1 = 0, b2 = -alpha;
      const a0 = 1 + alpha, a1 = -2*cosw0, a2 = 1 - alpha;
      filtered = new Array(vals.length).fill(0);
      let x1=0,x2=0,y1=0,y2=0;
      for (let i=0;i<vals.length;i++) {
        const x0 = vals[i];
        const y0 = (b0*x0 + b1*x1 + b2*x2 - a1*y1 - a2*y2) / a0;
        filtered[i] = y0;
        x2 = x1; x1 = x0;
        y2 = y1; y1 = y0;
      }
      // remove DC
      const meanf = filtered.reduce((a,b)=>a+b,0)/filtered.length;
      for (let i=0;i<filtered.length;i++) filtered[i] -= meanf;
    }

    // smoothing
    const smooth = new Array(filtered.length);
    for (let i=0;i<filtered.length;i++) {
      const a = filtered[i-1] || filtered[i];
      const b = filtered[i];
      const c = filtered[i+1] || filtered[i];
      smooth[i] = (a + b + c) / 3;
    }

    // threshold: mean + 0.35*std
    const mean = smooth.reduce((a,b)=>a+b,0) / smooth.length;
    const std = Math.sqrt(smooth.reduce((a,b)=>a+(b-mean)*(b-mean),0)/smooth.length);
    const thresh = mean + 0.35 * std;

    // detect peaks with refractory period
    const peaks = [];
    let lastPeak = -1e9;
    for (let i = 1; i < smooth.length - 1; i++) {
      if (smooth[i] > smooth[i-1] && smooth[i] > smooth[i+1] && smooth[i] > thresh) {
        const tpeak = times[i];
        if (tpeak - lastPeak >= refractory) {
          peaks.push(tpeak);
          lastPeak = tpeak;
        }
      }
    }

    if (peaks.length < 2) {
      self.postMessage({ type: 'result', bpm: null, fs });
      return;
    }
    const intervalsMs = [];
    for (let i = 1; i < peaks.length; i++) intervalsMs.push(peaks[i] - peaks[i-1]);
    const avgMs = intervalsMs.reduce((a,b)=>a+b,0) / intervalsMs.length;
    const bpm = Math.round(60000 / avgMs);
    self.postMessage({ type: 'result', bpm, peaks, fs });
    return;
  }
};
