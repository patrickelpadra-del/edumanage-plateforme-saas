import { useEffect, useRef, useState } from 'preact/hooks';
import { num } from '../lib/format';

/** Courbe à une série, en pourcentage. L'axe ne part pas de zéro : ses bornes sont toujours affichées. */
export function RateLine({ points, label }: { points: Array<{ label: string; value: number }>; label: string }) {
  const [hover, setHover] = useState<number | null>(null);
  // Le dessin suit la largeur réelle : le texte garde sa taille sur un petit écran.
  const box = useRef<HTMLDivElement>(null);
  const [W, setWidth] = useState(600);
  useEffect(() => {
    const resize = () => { if (box.current) setWidth(Math.max(240, box.current.clientWidth)); };
    resize();
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  if (points.length < 2) return null;
  const H = 190, L = 44, R = 44, T = 14, B = 28;
  const low = Math.max(0, Math.floor((Math.min(...points.map((p) => p.value)) - 5) / 10) * 10);
  const x = (i: number) => L + (i * (W - L - R)) / (points.length - 1);
  const y = (v: number) => T + ((100 - v) * (H - T - B)) / (100 - low);
  const ticks = [low, (low + 100) / 2, 100];
  const last = points[points.length - 1]!;
  return (
    <div class="chart" ref={box} onPointerLeave={() => setHover(null)}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${label} : ${points.map((p) => `${p.label} ${num(p.value)} %`).join(', ')}`}>
        {ticks.map((t) => <g key={t}><line x1={L} x2={W - R} y1={y(t)} y2={y(t)} stroke="#e2e8f0" /><text x={L - 8} y={y(t) + 4} text-anchor="end">{num(t)} %</text></g>)}
        {hover !== null && <line x1={x(hover)} x2={x(hover)} y1={T} y2={H - B} stroke="#94a3b8" stroke-dasharray="3 3" />}
        <polyline points={points.map((p, i) => `${x(i)},${y(p.value)}`).join(' ')} fill="none" stroke="#2868d9" stroke-width="2" stroke-linejoin="round" />
        {points.map((p, i) => <g key={p.label}><circle cx={x(i)} cy={y(p.value)} r={hover === i ? 5.5 : 4} fill="#2868d9" stroke="#fff" stroke-width="2" /><text x={x(i)} y={H - 8} text-anchor="middle">{p.label}</text>
          <rect x={x(i) - (W - L - R) / (points.length - 1) / 2} y={0} width={(W - L - R) / (points.length - 1)} height={H} fill="transparent" onPointerEnter={() => setHover(i)} onPointerDown={() => setHover(i)} /></g>)}
        {hover === null && <text x={x(points.length - 1)} y={y(last.value) - 11} text-anchor="middle" style={{ fontWeight: 700, fill: '#17263b' }}>{num(last.value)} %</text>}
      </svg>
      {hover !== null && <div class="tip" style={{ left: `${(x(hover) / W) * 100}%`, top: `${(y(points[hover]!.value) / H) * 100}%` }}>{points[hover]!.label} : <b>{num(points[hover]!.value)} %</b></div>}
    </div>
  );
}
