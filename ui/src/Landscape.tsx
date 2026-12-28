import { useEffect, useRef } from "react";

// A seeded point cloud. Repaint only when the viewport changes.
export function Landscape() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current!,
      ctx = canvas.getContext("2d")!;
    function draw() {
      const w = canvas.clientWidth,
        h = canvas.clientHeight,
        scale = Math.min(devicePixelRatio, 2);
      canvas.width = w * scale;
      canvas.height = h * scale;
      ctx.scale(scale, scale);
      let seed = 35;
      const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
      const moon = w * 0.785;
      const glow = ctx.createRadialGradient(
        moon,
        h * 0.33,
        3,
        moon,
        h * 0.33,
        h * 0.78,
      );
      glow.addColorStop(0, "#b294bb66");
      glow.addColorStop(0.4, "#81a2be20");
      glow.addColorStop(1, "#282a2e00");
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, w, h);
      for (let i = 0; i < w * 0.53; i++) {
        ctx.fillStyle = "rgba(197,200,198," + rand() * 0.65 + ")";
        ctx.fillRect(rand() * w, rand() * h, rand() + 0.4, 1);
      }
      ctx.fillStyle = "#c5c8c6";
      ctx.beginPath();
      ctx.arc(moon, h * 0.33, w < 600 ? 17 : 24, 0, Math.PI * 2);
      ctx.fill();
      for (let layer = 0; layer < 3; layer++) {
        for (let x = 0; x < w; x += 1.75) {
          const u = x / w,
            sin = Math.sin;
          const ridge = [
            0.52 +
              0.13 * sin(u * 7 - 1) +
              0.035 * sin(u * 19) +
              0.015 * sin(u * 43),
            0.67 + 0.16 * sin(u * 8.6 - 2.7) + 0.043 * sin(u * 17 + 2),
            0.77 + 0.115 * sin(u * 10 - 4.1) + 0.04 * sin(u * 18 - 4),
          ][layer];
          const top = h * ridge;
          ctx.fillStyle = ["#34333e", "#282e35", "#212428"][layer];
          ctx.fillRect(x, top, 2, h);
          for (let y = 0; y < h - top + 6; y += 2.2) {
            const a =
              (0.4 + rand() * 0.6) *
              Math.exp(
                -y / ((layer === 1 ? 44 : 33) + 16 * sin(u * 22 + layer)),
              ) *
              (0.74 + 0.26 * sin(x * 0.04 + y * 0.12));
            ctx.fillStyle =
              "rgba(" +
              ["178,148,187", "129,162,190", "95,137,172"][layer] +
              "," +
              a +
              ")";
            ctx.fillRect(x + rand(), top + y + rand() * 2 - 2, 1.3, 1.3);
          }
        }
      }
    }
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, []);
  return <canvas aria-hidden ref={ref} />;
}
