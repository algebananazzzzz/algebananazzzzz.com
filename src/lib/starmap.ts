// Geometry for the starmap, computed once at build time like the orrery, so the
// island ships fixed coordinates instead of running a force simulation in the browser.
import { LINK_SCALE } from './orrery';

export const STARMAP_W = 160;
export const STARMAP_H = 100;

export type StarmapPageInput = {
  id: string;
  title: string;
  description: string;
  color?: string;
  quotes?: string[];
  links?: string[];
  children?: StarmapPageInput[];
};
export type StarmapInput = { shareUrl: string; pages: StarmapPageInput[] };
export type StarmapQuote = { text: string; href: string };

export type LabelSide = 'r' | 'br' | 'b' | 'bl' | 'l' | 'tl' | 't' | 'tr';

export type StarmapNode = {
  id: string;
  title: string;
  description: string;
  href: string;
  /** Inherited from the branch; null for the top-level pages, which are drawn in ink. */
  color: string | null;
  parent: string | null;
  depth: number;
  path: string[];
  kids: string[];
  out: string[];
  inn: string[];
  x: number;
  y: number;
  r: number;
  /** 0: a constellation. 1: a branch, always named. 2: a folder below one. 3: a single page. */
  tier: 0 | 1 | 2 | 3;
  label: LabelSide;
};
export type StarmapCrossLink = { a: string; b: string; d: string };
export type StarmapData = {
  nodes: StarmapNode[];
  roots: string[];
  cross: StarmapCrossLink[];
  bounds: { minX: number; maxX: number; minY: number; maxY: number };
};

type Sim = { x: number; y: number; vx: number; vy: number; ax: number; ay: number };

function rand(seed: number) {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const round2 = (v: number) => Math.round(v * 100) / 100;

function index(input: StarmapInput) {
  const byId = new Map<string, StarmapNode>();
  const list: StarmapNode[] = [];
  const walk = (p: StarmapPageInput, parent: StarmapNode | null) => {
    if (byId.has(p.id)) throw new Error(`Starmap page "${p.id}" appears twice.`);
    const n: StarmapNode = {
      id: p.id,
      title: p.title,
      description: p.description,
      href: `${input.shareUrl}/doc/${p.id}`,
      color: p.color ?? parent?.color ?? null,
      parent: parent?.id ?? null,
      depth: parent ? parent.depth + 1 : 0,
      path: parent ? [...parent.path, p.id] : [p.id],
      kids: (p.children ?? []).map((c) => c.id),
      out: p.links ?? [],
      inn: [],
      x: 0,
      y: 0,
      r: 0,
      tier: !parent ? 0 : parent.depth === 0 ? 1 : p.children?.length ? 2 : 3,
      label: 'r',
    };
    byId.set(n.id, n);
    list.push(n);
    for (const c of p.children ?? []) walk(c, n);
  };
  for (const p of input.pages) walk(p, null);
  for (const n of list) {
    for (const t of n.out) {
      const target = byId.get(t);
      if (!target) throw new Error(`Starmap page "${n.id}" links to unknown page "${t}".`);
      target.inn.push(n.id);
    }
  }
  return { byId, list };
}

// A radial tree per constellation: each depth sits on its own ring around the root, and every
// page gets a wedge of its parent's wedge in proportion to the pages at its tips. Wedges never
// overlap, so no two folders' links cross however large one of them grows. A short force pass
// then only nudges stars off each other and off the perfect rings.
//
// Labels run sideways, so pages side by side at the top and bottom of a ring need far more
// room than pages stacked at its sides: the rings are wider than tall.
const RX = 1.15;
const RY = 0.85;

function layout(byId: Map<string, StarmapNode>, list: StarmapNode[]) {
  const rnd = rand(11);
  const tips = new Map<string, number>();
  const tipsOf = (id: string): number => {
    const n = byId.get(id)!;
    const t = n.kids.length ? n.kids.reduce((sum, k) => sum + tipsOf(k), 0) : 1;
    tips.set(id, t);
    return t;
  };
  const roots = list.filter((n) => n.depth === 0);
  const wedge = new Map<string, [number, number]>();
  for (const r of roots) {
    tipsOf(r.id);
    // The wedge straight above the root stays empty for the constellation's name.
    wedge.set(r.id, [-Math.PI / 2 + 0.35, Math.PI * 1.5 - 0.35]);
  }
  for (const par of list) {
    const [a0, a1] = wedge.get(par.id)!;
    let at = a0;
    for (const id of par.kids) {
      const da = ((a1 - a0) * tips.get(id)!) / tips.get(par.id)!;
      wedge.set(id, [at, at + da]);
      at += da;
    }
  }

  // Most pages sit on the third ring, so it gets the widest step; the few deeper ones tuck in.
  const ring = (depth: number) =>
    depth === 0 ? 0 : depth <= 3 ? 14 + (depth - 1) * 12 : 38 + (depth - 3) * 7;
  // A small constellation gets tighter rings, leaving the width to the crowded one.
  const scale = new Map(roots.map((r) => [r.id, 0.75 + 0.25 * Math.min(1, tips.get(r.id)! / 40)]));
  const reach = new Map(roots.map((r) => [r.id, 0]));
  for (const n of list)
    reach.set(n.path[0], Math.max(reach.get(n.path[0])!, ring(n.depth) * scale.get(n.path[0])!));
  // Constellations sit side by side, each as wide as its outer ring, with even gaps between.
  const widths = roots.map((r) => 2 * reach.get(r.id)! * RX + 4);
  const gap = Math.max(0, (STARMAP_W - widths.reduce((a, b) => a + b, 0)) / (roots.length + 1));

  const P = new Map<string, Sim>();
  let left = gap;
  roots.forEach((r, i) => {
    const x = left + widths[i] / 2;
    left += widths[i] + gap;
    P.set(r.id, { x, y: STARMAP_H / 2, vx: 0, vy: 0, ax: x, ay: STARMAP_H / 2 });
  });
  for (const n of list) {
    if (!n.parent) continue;
    const [a0, a1] = wedge.get(n.id)!;
    const root = P.get(n.path[0])!;
    const a = (a0 + a1) / 2 + (rnd() - 0.5) * (a1 - a0) * 0.3;
    const R = ring(n.depth) * scale.get(n.path[0])! + (rnd() - 0.5) * 2.5;
    const x = root.x + Math.cos(a) * R * RX;
    const y = root.y + Math.sin(a) * R * RY;
    P.set(n.id, { x, y, vx: 0, vy: 0, ax: x, ay: y });
  }

  const ITER = 160;
  for (let it = 0; it < ITER; it++) {
    const alpha = 1 - it / ITER;
    for (const p of P.values()) {
      p.vx = (p.ax - p.x) * 0.06;
      p.vy = (p.ay - p.y) * 0.06;
    }
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = P.get(list[i].id)!;
        const b = P.get(list[j].id)!;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const d2 = Math.max(dx * dx + dy * dy, 0.4);
        if (d2 > 36) continue;
        const d = Math.sqrt(d2);
        const f = 4 / d2;
        a.vx -= (dx / d) * f;
        a.vy -= (dy / d) * f;
        b.vx += (dx / d) * f;
        b.vy += (dy / d) * f;
      }
    }
    for (const p of P.values()) {
      let vx = p.vx * alpha;
      let vy = p.vy * alpha;
      const m = Math.hypot(vx, vy);
      if (m > 0.8) {
        vx *= 0.8 / m;
        vy *= 0.8 / m;
      }
      p.x = clamp(p.x + vx, 8, STARMAP_W - 8);
      p.y = clamp(p.y + vy, 7, STARMAP_H - 7);
    }
  }
  return P;
}

/** Labels shrink slower than the camera zooms, so zooming in opens room between them. */
export const labelFont = (base: number, k: number) => base / Math.pow(k, 0.65);

// The zoom at which each tier of label shows: branches always, folders after one press of
// zoom-in, pages after two. The rest camera sits near 0.7 on a desktop and 0.5 on a phone,
// so the always-on labels are placed for the phone, where they are largest.
export const TIER_ZOOM = [0, 0, 0.9, 1.3] as const;
const PLACE_ZOOM = [0.5, 0.5, 0.9, 1.3] as const;

const LABEL_BASE = [1.25, 1.45, 1.45, 1.6] as const;
const SIDE_ANGLE: Record<LabelSide, number> = {
  r: 0,
  br: Math.PI / 4,
  b: Math.PI / 2,
  bl: (3 * Math.PI) / 4,
  l: Math.PI,
  tl: (-3 * Math.PI) / 4,
  t: -Math.PI / 2,
  tr: -Math.PI / 4,
};
const SIDES = Object.keys(SIDE_ANGLE) as LabelSide[];

/** Where a star's label sits relative to the star, shared by the build-time placement and the island. */
export function labelAt(n: Pick<StarmapNode, 'r' | 'tier'>, side: LabelSide, k: number) {
  const f = labelFont(LABEL_BASE[n.tier], k);
  const gap = n.r + (n.tier === 3 ? 0.9 : 1.1);
  const d = gap * Math.SQRT1_2;
  const a: 'start' | 'end' | 'middle' =
    side === 'r' || side === 'tr' || side === 'br'
      ? 'start'
      : side === 'l' || side === 'tl' || side === 'bl'
        ? 'end'
        : 'middle';
  const x = side === 'r' ? gap : side === 'l' ? -gap : a === 'start' ? d : a === 'end' ? -d : 0;
  const y =
    side === 't'
      ? -gap
      : side === 'b'
        ? gap + f * 0.75
        : side === 'tr' || side === 'tl'
          ? -d
          : side === 'br' || side === 'bl'
            ? d + f * 0.75
            : f * 0.35;
  return { x, y, a, f };
}

type Box = { x0: number; x1: number; y0: number; y1: number };

// Space Mono advances 0.6em plus the 0.08em tracking on the uppercase labels. Space Grotesk
// averages 0.57em a letter, and the extra covers titles heavy in wide capitals.
function labelBox(n: StarmapNode, side: LabelSide, k: number): Box {
  const { x, y, a, f } = labelAt(n, side, k);
  const w = n.title.length * f * (n.tier === 3 ? 0.6 : 0.69);
  const x0 = n.x + x - (a === 'start' ? 0 : a === 'end' ? w : w / 2);
  return { x0, x1: x0 + w, y0: n.y + y - f * 0.78, y1: n.y + y + f * 0.22 };
}

// The constellation names sit centred above their root star in wider-tracked capitals.
function rootBox(n: StarmapNode, k: number): Box {
  const f = labelFont(LABEL_BASE[0], k);
  const w = n.title.length * f * 0.82;
  return { x0: n.x - w / 2, x1: n.x + w / 2, y0: n.y - 6.5 - f * 0.78, y1: n.y - 6.5 + f * 0.22 };
}

const overlap = (a: Box, b: Box) =>
  Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) *
  Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));

function segmentHits(b: Box, x1: number, y1: number, x2: number, y2: number) {
  let t0 = 0;
  let t1 = 1;
  const dx = x2 - x1;
  const dy = y2 - y1;
  for (const [p, q] of [
    [-dx, x1 - b.x0],
    [dx, b.x1 - x1],
    [-dy, y1 - b.y0],
    [dy, b.y1 - y1],
  ]) {
    if (p === 0) {
      if (q < 0) return false;
    } else {
      const t = q / p;
      if (p < 0) t0 = Math.max(t0, t);
      else t1 = Math.min(t1, t);
      if (t0 > t1) return false;
    }
  }
  return true;
}

// Greedy placement: the always-on branch labels pick first, then folders, then pages, each
// taking the spot of eight around its star that covers the fewest labels, stars and lines.
// Other labels are measured at the zoom of the label being placed, where they are smaller.
function placeLabels(byId: Map<string, StarmapNode>, list: StarmapNode[]) {
  const roots = list.filter((n) => n.tier === 0);
  const stars = list.map((n) => ({
    id: n.id,
    box: { x0: n.x - n.r - 0.3, x1: n.x + n.r + 0.3, y0: n.y - n.r - 0.3, y1: n.y + n.r + 0.3 },
  }));
  const links = list.filter((n) => n.parent).map((n) => [n, byId.get(n.parent!)!] as const);
  const size = (n: StarmapNode): number => 1 + n.kids.reduce((s, k) => s + size(byId.get(k)!), 0);
  const order = list.filter((n) => n.tier > 0).sort((a, b) => a.tier - b.tier || size(b) - size(a));
  const placed: StarmapNode[] = [];
  for (const n of order) {
    const p = byId.get(n.parent!)!;
    const away = Math.atan2(n.y - p.y, n.x - p.x);
    const k = PLACE_ZOOM[n.tier];
    const f = labelFont(LABEL_BASE[n.tier], k);
    const taken = [
      ...roots.map((r) => rootBox(r, k)),
      ...placed.map((q) => labelBox(q, q.label, k)),
    ];
    let best: { side: LabelSide; cost: number } | null = null;
    for (const side of SIDES) {
      const box = labelBox(n, side, k);
      let cost = (1 - Math.cos(SIDE_ANGLE[side] - away)) * 0.4 * f * f;
      for (const t of taken) cost += overlap(box, t) * 12;
      for (const s of stars) if (s.id !== n.id) cost += overlap(box, s.box) * 12;
      for (const [c, q] of links)
        if (c !== n && q !== n && segmentHits(box, c.x, c.y, q.x, q.y)) cost += f * f * 0.6;
      if (!best || cost < best.cost) best = { side, cost };
    }
    n.label = best!.side;
    placed.push(n);
  }
}

/** Every tip-callout quote in the wiki, in page order, each linking to its page in the public wiki. */
export function collectQuotes(input: StarmapInput): StarmapQuote[] {
  const walk = (p: StarmapPageInput): StarmapQuote[] => [
    ...(p.quotes ?? []).map((text) => ({ text, href: `${input.shareUrl}/doc/${p.id}` })),
    ...(p.children ?? []).flatMap(walk),
  ];
  return input.pages.flatMap(walk);
}

export function buildStarmap(input: StarmapInput): StarmapData {
  const { byId, list } = index(input);
  const P = layout(byId, list);
  for (const n of list) {
    const p = P.get(n.id)!;
    n.x = round2(p.x);
    n.y = round2(p.y);
    const degree = n.kids.length + n.out.length + n.inn.length + (n.parent ? 1 : 0);
    n.r = n.depth === 0 ? 1.25 : round2(0.42 + Math.min(degree, 8) * 0.09);
  }
  placeLabels(byId, list);

  const rnd = rand(5);
  const u = (v: number) => round2(v * LINK_SCALE);
  const cross = list.flatMap((n) =>
    n.out.map((t) => {
      const a = n;
      const b = byId.get(t)!;
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const s = 0.18 + rnd() * 0.12;
      return {
        a: a.id,
        b: b.id,
        d: `M${u(a.x)} ${u(a.y)}Q${u(mx - dy * s)} ${u(my + dx * s)} ${u(b.x)} ${u(b.y)}`,
      };
    }),
  );

  const xs = list.map((n) => n.x);
  const ys = list.map((n) => n.y);
  return {
    nodes: list,
    roots: list.filter((n) => n.depth === 0).map((n) => n.id),
    cross,
    bounds: {
      // Wide enough for a label set to the side of an edge star.
      minX: round2(Math.min(...xs) - 16),
      maxX: round2(Math.max(...xs) + 16),
      minY: round2(Math.min(...ys) - 6),
      maxY: round2(Math.max(...ys) + 7),
    },
  };
}
