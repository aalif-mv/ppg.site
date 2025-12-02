// graph.js - draw waveform (main thread)
export function drawWave(buff) {
  const canvas = document.getElementById('wave');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const W = canvas.width = Math.min(720, window.innerWidth - 20);
  const H = canvas.height = 140;
  ctx.fillStyle = '#111';
  ctx.fillRect(0,0,W,H);
  if (!buff || buff.length < 2) return;

  const now = buff[buff.length - 1].t;
  const BUF_MS = 12000;
  const startT = now - BUF_MS;

  const vals = buff.map(x => x.v);
  const minv = Math.min(...vals);
  const maxv = Math.max(...vals);
  const span = Math.max(1e-6, maxv - minv);

  ctx.lineWidth = 2;
  ctx.strokeStyle = '#0f0';
  ctx.beginPath();
  for (let i = 0; i < buff.length; i++) {
    const x = ((buff[i].t - startT) / BUF_MS) * W;
    const y = H - ((buff[i].v - minv) / span) * H;
    if (i === 0) ctx.moveTo(x,y); else ctx.lineTo(x,y);
  }
  ctx.stroke();

  ctx.strokeStyle = '#333';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, H/2); ctx.lineTo(W, H/2); ctx.stroke();

  // update small color box
  const latest = buff[buff.length - 1].v || 0;
  const norm = (latest - minv) / span;
  const r = Math.round(200 * (0.6 + 0.4*norm)) + 20;
  const g = Math.round(80 * (0.4 + 0.6*(1-norm))) + 10;
  const colorBox = document.getElementById('colorBox');
  colorBox.style.background = `rgb(${r},${g},20)`;
}
