/* Azm on stage — the call screen's bloom, loaded only when a call starts: soft living rings and seeds behind Azm,
   drawn from the live voice level. One animation frame from azm.js drives it, so picture and sound stay in step. */
(() => {
  if (window.DeepSproutAzmStage) return;
  const lerp = (a, b, t) => a + (b - a) * t;

  // The bloom: three soft, slowly turning petals of light whose size follows the voice.
  function bloom(canvas) {
    const context = canvas.getContext('2d');
    let width = 0, height = 0, clock = 0, level = 0, spin = 0;
    const tint = { listening: [104, 210, 150], speaking: [143, 226, 158], thinking: [226, 190, 106], muted: [150, 168, 160], idle: [120, 200, 150] };
    let color = [...tint.idle];
    const seeds = Array.from({ length: 22 }, (_, i) => ({ a: i / 22 * Math.PI * 2, r: .55 + Math.random() * .5, s: .2 + Math.random() * .5, z: Math.random() }));
    function resize() {
      const box = canvas.getBoundingClientRect(), ratio = Math.min(2, devicePixelRatio || 1);
      width = Math.max(1, Math.round(box.width * ratio)); height = Math.max(1, Math.round(box.height * ratio));
      if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
    }
    function frame(dt, mood, input, still) {
      resize();
      clock += dt;
      level += ((input || 0) - level) * Math.min(1, dt * (input > level ? 14 : 5));
      spin += dt * (mood === 'thinking' ? 1.4 : .25);
      const want = tint[mood] || tint.idle;
      color = color.map((v, i) => lerp(v, want[i], Math.min(1, dt * 3)));
      const [r, g, b] = color.map(Math.round);
      const cx = width / 2, cy = height / 2, base = Math.min(width, height) * .31;
      context.clearRect(0, 0, width, height);
      context.globalCompositeOperation = 'lighter';
      for (let layer = 0; layer < 3; layer++) {
        const radius = base * (1 + layer * .13) * (1 + level * (.16 + layer * .05));
        context.beginPath();
        for (let i = 0; i <= 96; i++) {
          const a = i / 96 * Math.PI * 2;
          const wobble = still ? 0 : Math.sin(a * (3 + layer) + clock * (.8 + layer * .35) + spin) * .035 +
            Math.sin(a * 5 - clock * 1.3 + layer) * .02 * (1 + level * 3);
          const rr = radius * (1 + wobble);
          const x = cx + Math.cos(a) * rr, y = cy + Math.sin(a) * rr;
          i ? context.lineTo(x, y) : context.moveTo(x, y);
        }
        const glow = context.createRadialGradient(cx, cy, radius * .2, cx, cy, radius * 1.05);
        glow.addColorStop(0, `rgba(${r},${g},${b},${.10 + level * .10})`);
        glow.addColorStop(.75, `rgba(${r},${g},${b},${.06 + level * .08})`);
        glow.addColorStop(1, `rgba(${r},${g},${b},0)`);
        context.fillStyle = glow;
        context.fill();
        context.lineWidth = Math.max(1, width / 420);
        context.strokeStyle = `rgba(${r},${g},${b},${.22 - layer * .05 + level * .25})`;
        context.stroke();
      }
      // Seeds drift around the ring; while thinking they gather and orbit faster.
      for (const seed of seeds) {
        seed.a += dt * seed.s * (mood === 'thinking' ? 1.8 : .35);
        const orbit = base * (mood === 'thinking' ? 1.12 : 1.05 + seed.r * .55) * (1 + level * .2);
        const x = cx + Math.cos(seed.a) * orbit, y = cy + Math.sin(seed.a) * orbit * .92 - (still ? 0 : Math.sin(clock + seed.z * 6) * 6);
        context.beginPath();
        context.arc(x, y, Math.max(1, width / 360) * (1 + seed.z * 1.6), 0, Math.PI * 2);
        context.fillStyle = `rgba(${r},${g},${b},${.25 + seed.z * .45})`;
        context.fill();
      }
      context.globalCompositeOperation = 'source-over';
    }
    return { frame };
  }

  window.DeepSproutAzmStage = { bloom };
})();
