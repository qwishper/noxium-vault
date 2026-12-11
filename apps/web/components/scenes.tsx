/* Isometric line scenes for the use-case cards. Drawn for a dark surface. */
import type { ReactNode } from 'react';

const STK = '#d9dbe2';
const TOP = '#171a22';
const SIDE = '#0c0e13';
const LIGHT = '#f4f3ef';
const HOT = '#ff8ab0';

type V = [number, number, number?];
const P = (i: number, j: number, k = 0): [number, number] => [170 + (i - j) * 0.866, 40 + (i + j) * 0.5 - k];
const pts = (a: V[]) => a.map(([i, j, k]) => P(i, j, k ?? 0).map((n) => n.toFixed(1)).join(',')).join(' ');

function Box({ i, j, w, d, h, top = TOP, side = SIDE, stroke = STK }: { i: number; j: number; w: number; d: number; h: number; top?: string; side?: string; stroke?: string }) {
  return (
    <g stroke={stroke} strokeWidth="1" strokeLinejoin="round">
      <polygon points={pts([[i + w, j, 0], [i + w, j + d, 0], [i + w, j + d, h], [i + w, j, h]])} fill={side} />
      <polygon points={pts([[i, j + d, 0], [i + w, j + d, 0], [i + w, j + d, h], [i, j + d, h]])} fill={side} />
      <polygon points={pts([[i, j, h], [i + w, j, h], [i + w, j + d, h], [i, j + d, h]])} fill={top} />
    </g>
  );
}
function Ln({ a, b, dash, color = STK, w = 1 }: { a: V; b: V; dash?: boolean; color?: string; w?: number }) {
  const [x1, y1] = P(a[0], a[1], a[2] ?? 0);
  const [x2, y2] = P(b[0], b[1], b[2] ?? 0);
  return <line x1={x1} y1={y1} x2={x2} y2={y2} stroke={color} strokeWidth={w} strokeDasharray={dash ? '4 5' : undefined} strokeLinecap="round" />;
}
function Arrow({ a, b, color = STK }: { a: V; b: V; color?: string }) {
  const [x1, y1] = P(a[0], a[1], a[2] ?? 0);
  const [x2, y2] = P(b[0], b[1], b[2] ?? 0);
  const ang = Math.atan2(y2 - y1, x2 - x1);
  const h = (s: number) => `${x2 - 8 * Math.cos(ang + s)},${y2 - 8 * Math.sin(ang + s)}`;
  return (
    <g>
      <line x1={x1} y1={y1} x2={x2} y2={y2} stroke={color} strokeDasharray="4 5" strokeLinecap="round" />
      <polyline points={`${h(0.45)} ${x2},${y2} ${h(-0.45)}`} fill="none" stroke={color} strokeLinecap="round" strokeLinejoin="round" />
    </g>
  );
}
function Label({ at, children, dy = 0, color = '#cfd2da', anchor = 'middle' }: { at: V; children: ReactNode; dy?: number; color?: string; anchor?: 'start' | 'middle' | 'end' }) {
  const [x, y] = P(at[0], at[1], at[2] ?? 0);
  return (
    <text x={x} y={y + dy} textAnchor={anchor} fontSize="13.5" fill={color} fontFamily="var(--font-sans), sans-serif" stroke="none">
      {children}
    </text>
  );
}
/** Lines drawn on a box's top face, running along i. */
function TopLines({ i, j, w, k, rows, gap, color = STK }: { i: number; j: number; w: number; k: number; rows: number; gap: number; color?: string }) {
  return (
    <g>
      {Array.from({ length: rows }, (_, n) => (
        <Ln key={n} a={[i, j + n * gap, k]} b={[i + w * (n % 2 ? 0.65 : 1), j + n * gap, k]} color={color} />
      ))}
    </g>
  );
}
function Padlock({ at, color = HOT }: { at: V; color?: string }) {
  const [x, y] = P(at[0], at[1], at[2] ?? 0);
  return (
    <g stroke={color} strokeWidth="1.4" fill="none">
      <path d={`M${x - 5} ${y - 4} v-4 a5 5 0 0 1 10 0 v4`} />
      <rect x={x - 8} y={y - 4} width="16" height="12" rx="2" fill={SIDE} />
      <circle cx={x} cy={y + 2} r="1.6" fill={color} stroke="none" />
    </g>
  );
}
function Laptop({ i, j }: { i: number; j: number }) {
  return (
    <g>
      <Box i={i} j={j} w={60} d={44} h={4} />
      <polygon points={pts([[i, j, 4], [i + 60, j, 4], [i + 60, j, 46], [i, j, 46]])} fill={SIDE} stroke={STK} />
      <polygon points={pts([[i + 6, j, 10], [i + 54, j, 10], [i + 54, j, 40], [i + 6, j, 40]])} fill="#1d2130" stroke={STK} strokeOpacity="0.5" />
      <TopLines i={i + 8} j={j + 10} w={44} k={4} rows={3} gap={10} color="#5a5f6e" />
    </g>
  );
}
function Ground() {
  return (
    <g stroke="#2a2e3a" strokeWidth="0.8" strokeDasharray="2 4">
      {Array.from({ length: 7 }, (_, n) => (
        <g key={n}>
          <Ln a={[-10, n * 38 - 10]} b={[240, n * 38 - 10]} color="#2a2e3a" />
          <Ln a={[n * 40 - 10, -10]} b={[n * 40 - 10, 220]} color="#2a2e3a" />
        </g>
      ))}
    </g>
  );
}

export type SceneId = 'exposure' | 'seed' | 'panic' | 'decoy' | 'sign' | 'verify' | 'x402' | 'budget' | 'memory' | 'qaoa';

const SCENES: Record<SceneId, { label: string; draw: () => ReactNode }> = {
  /* Address card leaks its public key; exposure bars climb. */
  exposure: {
    label: 'A wallet address leaking its public key into a rising exposure score',
    draw: () => (
      <>
        <Box i={0} j={100} w={84} d={60} h={6} />
        <TopLines i={10} j={110} w={64} k={6} rows={4} gap={12} />
        <Ln a={[42, 130, 6]} b={[42, 130, 62]} dash color={HOT} />
        {(() => {
          const [x, y] = P(42, 130, 70);
          return (
            <g stroke={HOT} strokeWidth="1.4" fill="none">
              <circle cx={x - 6} cy={y} r="6" />
              <path d={`M${x} ${y} h14 m-4 0 v5 m-5 -5 v4`} />
            </g>
          );
        })()}
        <Label at={[42, 130, 86]} color={HOT}>public key</Label>
        <Arrow a={[90, 120, 0]} b={[140, 56, 0]} />
        <Box i={140} j={20} w={20} d={20} h={22} />
        <Box i={168} j={20} w={20} d={20} h={44} />
        <Box i={196} j={20} w={20} d={20} h={70} top={HOT} />
        <Label at={[42, 160, 0]} dy={22}>Address</Label>
        <Label at={[200, 40, 0]} dy={24}>Exposure score</Label>
      </>
    ),
  },
  /* 24 words on paper → unplugged laptop → vault. */
  seed: {
    label: 'Twenty-four seed words, an unplugged laptop and a vault',
    draw: () => (
      <>
        <Box i={0} j={110} w={64} d={78} h={2} top={LIGHT} />
        {Array.from({ length: 3 }, (_, n) => (
          <Ln key={`c${n}`} a={[16 * (n + 1), 110, 2]} b={[16 * (n + 1), 188, 2]} color="#4b5060" />
        ))}
        {Array.from({ length: 5 }, (_, n) => (
          <Ln key={`r${n}`} a={[0, 110 + 13 * (n + 1), 2]} b={[64, 110 + 13 * (n + 1), 2]} color="#4b5060" />
        ))}
        <Laptop i={88} j={70} />
        <Ln a={[148, 100, 2]} b={[162, 100, 2]} w={2} />
        <Ln a={[172, 100, 2]} b={[186, 100, 2]} w={2} />
        <Label at={[167, 100, 2]} dy={4} color={HOT}>×</Label>
        <Arrow a={[118, 70, 50]} b={[176, 40, 52]} />
        <Box i={176} j={0} w={54} d={54} h={52} />
        {(() => {
          const [x, y] = P(203, 54, 26);
          return <ellipse cx={x} cy={y} rx="9" ry="11" fill="none" stroke={STK} transform={`translate(${x} ${y}) skewY(30) translate(${-x} ${-y})`} />;
        })()}
        <Label at={[32, 188, 0]} dy={22}>24 seed words</Label>
        <Label at={[118, 114, 0]} dy={22}>Offline laptop</Label>
        <Label at={[203, 54, 0]} dy={24}>Vault</Label>
      </>
    ),
  },
  /* Cracked pool drains; guardian at 03:00 routes funds to the cold wallet. */
  panic: {
    label: 'A drained protocol, a guardian awake at 3 a.m., funds moving to a cold wallet',
    draw: () => (
      <>
        <polygon points={pts([[10, 170, 0], [60, 170, 0], [60, 190, 0], [10, 190, 0]])} fill={HOT} fillOpacity="0.25" stroke={HOT} />
        <Box i={0} j={110} w={34} d={58} h={40} />
        <Box i={40} j={110} w={30} d={58} h={32} />
        <Ln a={[37, 110, 44]} b={[37, 168, 0]} color={HOT} w={1.4} />
        <Arrow a={[74, 130, 14]} b={[112, 96, 14]} color={HOT} />
        <Box i={112} j={70} w={26} d={26} h={74} />
        {(() => {
          const [x, y] = P(125, 83, 98);
          return (
            <g stroke={STK} strokeWidth="1.2" fill={SIDE}>
              <circle cx={x} cy={y} r="13" />
              <path d={`M${x} ${y} v-8 M${x} ${y} h6`} strokeLinecap="round" />
            </g>
          );
        })()}
        <Arrow a={[140, 80, 14]} b={[184, 42, 14]} />
        <Box i={184} j={0} w={52} d={52} h={30} top={LIGHT} />
        <Label at={[35, 168, 0]} dy={30}>Exploit</Label>
        <Label at={[125, 96, 0]} dy={22}>Guardian 03:00</Label>
        <Label at={[210, 52, 0]} dy={24}>Cold wallet</Label>
      </>
    ),
  },
  /* Word #25 opens a decoy (lid up) while the real vault locks. */
  decoy: {
    label: 'The twenty-fifth word opens a decoy vault while the real one locks',
    draw: () => (
      <>
        <Box i={0} j={100} w={60} d={60} h={40} />
        <polygon points={pts([[0, 100, 40], [60, 100, 40], [60, 72, 72], [0, 72, 72]])} fill={TOP} stroke={STK} />
        <TopLines i={10} j={112} w={40} k={40} rows={3} gap={14} color="#5a5f6e" />
        <Box i={96} j={60} w={34} d={20} h={3} top={LIGHT} />
        <Label at={[113, 70, 3]} dy={-6}>#25</Label>
        <Arrow a={[96, 80, 2]} b={[62, 112, 2]} />
        <Arrow a={[130, 62, 2]} b={[166, 40, 2]} color={HOT} />
        <Box i={166} j={0} w={60} d={60} h={40} />
        <Padlock at={[196, 60, 22]} />
        <Label at={[30, 160, 0]} dy={22}>Decoy vault opens</Label>
        <Label at={[196, 60, 0]} dy={24} color={HOT}>Real vault locks</Label>
      </>
    ),
  },
  /* Action document → offline signer → QR frames. */
  sign: {
    label: 'A vault action signed offline with ML-DSA and streamed out as QR frames',
    draw: () => (
      <>
        <Box i={0} j={110} w={50} d={64} h={3} />
        <TopLines i={8} j={120} w={34} k={3} rows={4} gap={12} />
        <Arrow a={[54, 140, 2]} b={[86, 116, 2]} />
        <Laptop i={88} j={70} />
        <Arrow a={[150, 88, 10]} b={[180, 56, 18]} />
        {[0, 1, 2].map((n) => (
          <g key={n}>
            <Box i={172 + n * 14} j={0 + n * 4} w={40} d={40} h={2} top={n === 2 ? LIGHT : TOP} />
            {n === 2 &&
              [
                [4, 4],
                [24, 4],
                [4, 24],
                [16, 14],
                [26, 24],
                [14, 28],
              ].map(([a, b], m) => (
                <polygon key={m} points={pts([[172 + 28 + a, 8 + b, 2], [172 + 28 + a + 8, 8 + b, 2], [172 + 28 + a + 8, 8 + b + 8, 2], [172 + 28 + a, 8 + b + 8, 2]])} fill="#14161d" />
              ))}
          </g>
        ))}
        <Label at={[25, 174, 0]} dy={22}>Action</Label>
        <Label at={[118, 114, 0]} dy={22}>ML-DSA-65 signer</Label>
        <Label at={[214, 48, 0]} dy={26}>QR frames</Label>
      </>
    ),
  },
  /* Big signature → zk prover → tiny proof checked by the vault. */
  verify: {
    label: 'A large post-quantum signature compressed by a zk prover into a small proof the vault checks',
    draw: () => (
      <>
        <Box i={0} j={112} w={60} d={56} h={34} />
        {[8, 16, 24].map((k) => (
          <Ln key={k} a={[0, 168, k]} b={[60, 168, k]} color="#5a5f6e" />
        ))}
        <Arrow a={[64, 140, 16]} b={[96, 108, 16]} />
        <Box i={96} j={60} w={50} d={50} h={50} />
        <TopLines i={104} j={68} w={34} k={50} rows={4} gap={10} color="#5a5f6e" />
        <Arrow a={[150, 80, 20]} b={[188, 46, 34]} />
        <Box i={176} j={0} w={54} d={54} h={28} />
        <Box i={196} j={20} w={14} d={14} h={6} top={LIGHT} />
        <Label at={[30, 168, 0]} dy={22}>3,309-byte signature</Label>
        <Label at={[121, 110, 0]} dy={22}>zk prover</Label>
        <Label at={[203, 54, 0]} dy={24}>Vault checks proof</Label>
      </>
    ),
  },
  /* API answers 402 → agent pays USDG → receipt. */
  x402: {
    label: 'An API answering 402, the agent paying USDG, and an on-chain receipt',
    draw: () => (
      <>
        <Box i={0} j={100} w={48} d={60} h={66} />
        {[14, 28, 42, 56].map((k) => (
          <Ln key={k} a={[48, 108, k]} b={[48, 150, k]} color="#5a5f6e" />
        ))}
        <Label at={[24, 130, 66]} dy={-10} color={HOT}>402</Label>
        <Arrow a={[52, 120, 10]} b={[96, 92, 10]} />
        {[0, 9, 18].map((k) => {
          const [x, y] = P(118, 84, k);
          return <ellipse key={k} cx={x} cy={y} rx="22" ry="11" fill={k === 18 ? LIGHT : TOP} stroke={STK} />;
        })}
        <Arrow a={[140, 76, 10]} b={[178, 44, 4]} />
        <Box i={178} j={10} w={40} d={58} h={2} />
        <TopLines i={186} j={20} w={24} k={2} rows={3} gap={10} />
        <polyline points={`${P(190, 54, 2).join(',')} ${P(196, 60, 2).join(',')} ${P(210, 46, 2).join(',')}`} fill="none" stroke={LIGHT} strokeWidth="1.6" />
        <Label at={[24, 160, 0]} dy={22}>Payment required</Label>
        <Label at={[118, 84, 0]} dy={30}>USDG</Label>
        <Label at={[198, 68, 0]} dy={22}>Receipt</Label>
      </>
    ),
  },
  /* Agent cube spends up to a cap; one transfer bounces off the fence. */
  budget: {
    label: 'An agent spending within a daily cap, with one transfer blocked',
    draw: () => (
      <>
        <Box i={0} j={110} w={44} d={44} h={44} top={LIGHT} />
        {[14, 30].map((di) => (
          <polygon key={di} points={pts([[di, 154, 30], [di + 6, 154, 30], [di + 6, 154, 24], [di, 154, 24]])} fill={STK} />
        ))}
        <Arrow a={[48, 124, 10]} b={[120, 78, 10]} />
        <Box i={128} j={50} w={18} d={18} h={80} side="#0c0e13" />
        <Box i={128} j={50} w={18} d={18} h={46} top={LIGHT} />
        <Label at={[137, 59, 80]} dy={-8}>cap</Label>
        {[0, 1, 2, 3].map((n) => (
          <Box key={n} i={170 + n * 18} j={0} w={4} d={4} h={34} />
        ))}
        <Ln a={[170, 2, 30]} b={[228, 2, 30]} />
        <Ln a={[170, 2, 16]} b={[228, 2, 16]} />
        <Arrow a={[48, 112, 20]} b={[166, 6, 22]} color={HOT} />
        <Label at={[186, 2, 40]} dy={-6} color={HOT}>blocked</Label>
        <Label at={[22, 154, 0]} dy={22}>Agent</Label>
        <Label at={[137, 68, 0]} dy={22}>Daily cap</Label>
      </>
    ),
  },
  /* Loose notes → sealed box only the vault key opens. */
  memory: {
    label: 'Loose notes sealed into a box with ML-KEM-768',
    draw: () => (
      <>
        {[0, 10, 20].map((k, n) => (
          <g key={k}>
            <Box i={n * 6} j={110 - n * 6} w={56} d={66} h={2} top={n === 2 ? '#1d2130' : TOP} />
            {n === 2 && <TopLines i={n * 6 + 8} j={118 - n * 6} w={40} k={2} rows={4} gap={12} />}
          </g>
        ))}
        <Arrow a={[70, 120, 6]} b={[150, 70, 10]} />
        <Box i={160} j={10} w={62} d={62} h={46} />
        <Ln a={[191, 10, 46]} b={[191, 72, 46]} color={LIGHT} w={2} />
        <Ln a={[191, 72, 46]} b={[191, 72, 0]} color={LIGHT} w={2} />
        <Padlock at={[191, 72, 26]} color={LIGHT} />
        <Label at={[34, 170, 0]} dy={22}>Notes</Label>
        <Label at={[191, 72, 0]} dy={24}>Sealed · ML-KEM-768</Label>
      </>
    ),
  },
  /* Asset graph: QAOA picks three nodes. */
  qaoa: {
    label: 'A graph of eight assets with three picked by the QAOA circuit',
    draw: () => {
      const nodes: [number, number, boolean][] = [
        [10, 120, false],
        [60, 150, true],
        [40, 70, false],
        [100, 100, true],
        [90, 20, false],
        [150, 60, false],
        [170, 120, false],
        [200, 10, true],
      ];
      const edges = [
        [0, 1],
        [0, 2],
        [1, 3],
        [2, 3],
        [2, 4],
        [3, 5],
        [4, 5],
        [5, 7],
        [3, 6],
        [5, 6],
        [4, 7],
      ];
      return (
        <>
          {edges.map(([a, b], n) => (
            <Ln key={n} a={[nodes[a][0] + 9, nodes[a][1] + 9, 0]} b={[nodes[b][0] + 9, nodes[b][1] + 9, 0]} dash={!(nodes[a][2] && nodes[b][2])} color={nodes[a][2] && nodes[b][2] ? LIGHT : '#5a5f6e'} />
          ))}
          {nodes.map(([i, j, on], n) => (
            <Box key={n} i={i} j={j} w={18} d={18} h={on ? 30 : 12} top={on ? LIGHT : TOP} />
          ))}
          <Label at={[30, 160, 0]} dy={26}>8 assets</Label>
          <Label at={[210, 20, 0]} dy={26}>3 picked</Label>
        </>
      );
    },
  },
};

export function Scene({ id }: { id: SceneId }) {
  const s = SCENES[id];
  return (
    <svg viewBox="-12 -28 404 290" width="100%" style={{ marginTop: 'auto', maxHeight: 250 }} role="img" aria-label={s.label}>
      <Ground />
      {s.draw()}
    </svg>
  );
}
