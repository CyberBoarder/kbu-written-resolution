// 자필서명 패드 (마우스·터치·펜 공통, 외부 라이브러리 없음). 기존 Apps Script 서명 패드 이식.
// SignaturePad(canvas) → { clear(), hasInk(), toPng() }  toPng 는 잉크 영역 + 5px 만 잘라낸 PNG data URL
'use strict';
function SignaturePad(pad) {
  const ctx = pad.getContext('2d');
  let drawing = false, ink = false, prev = null;
  const pos = (e) => { const r = pad.getBoundingClientRect(); return [(e.clientX - r.left) * pad.width / r.width, (e.clientY - r.top) * pad.height / r.height]; };
  pad.style.touchAction = 'none';
  pad.onpointerdown = (e) => { e.preventDefault(); pad.setPointerCapture(e.pointerId); drawing = true; prev = pos(e); };
  pad.onpointermove = (e) => {
    if (!drawing) return;
    const xy = pos(e);
    if (Math.hypot(xy[0] - prev[0], xy[1] - prev[1]) < 1) return;
    ctx.strokeStyle = '#111'; ctx.lineWidth = 5; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.beginPath(); ctx.moveTo(...prev); ctx.lineTo(...xy); ctx.stroke();
    prev = xy; ink = true;
  };
  pad.onpointerup = pad.onpointercancel = pad.onlostpointercapture = () => { drawing = false; };
  return {
    clear() { drawing = false; ink = false; prev = null; ctx.clearRect(0, 0, pad.width, pad.height); },
    hasInk: () => ink,
    toPng() {
      const w = pad.width, h = pad.height, px = ctx.getImageData(0, 0, w, h).data;
      let l = w, r = -1, t = h, b = -1;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (px[(y * w + x) * 4 + 3] > 20) { l = Math.min(l, x); r = Math.max(r, x); t = Math.min(t, y); b = Math.max(b, y); }
      if (r < 0 || r - l < 20) throw new Error('서명을 입력하세요.');
      l = Math.max(0, l - 5); t = Math.max(0, t - 5); r = Math.min(w - 1, r + 5); b = Math.min(h - 1, b + 5);
      const c = document.createElement('canvas'); c.width = r - l + 1; c.height = b - t + 1;
      c.getContext('2d').drawImage(pad, l, t, c.width, c.height, 0, 0, c.width, c.height);
      return c.toDataURL('image/png');
    },
  };
}
