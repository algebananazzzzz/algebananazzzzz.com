import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  buildStarmap,
  collectQuotes,
  labelAt,
  STARMAP_H,
  STARMAP_W,
  type StarmapInput,
} from './starmap';

const page = (id: string, children: StarmapInput['pages'] = [], extra = {}) => ({
  id,
  title: id,
  description: `${id} page`,
  ...extra,
  ...(children.length ? { children } : {}),
});

const input: StarmapInput = {
  shareUrl: 'https://outline.example/s/abc',
  pages: [
    page('lab', [
      page('net', [page('dns'), page('vlan')], { color: '#007B69' }),
      page('svc', [], { color: '#006C4E', links: ['os'], quotes: ['Ship it, then watch it.'] }),
    ]),
    page('know', [
      page(
        'os',
        [
          page('mem', [], { quotes: ['Pages are promises.', 'Swap is a confession.'] }),
          page('cpu'),
          page('io'),
        ],
        {
          color: '#854299',
        },
      ),
      page('go', [], { color: '#0073A1', links: ['cpu'] }),
    ]),
  ],
};

const real = JSON.parse(readFileSync('src/content/starmap-manifest.json', 'utf8')) as StarmapInput;

type Pt = { x: number; y: number };
const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);

describe('buildStarmap', () => {
  it('is deterministic across builds', () => {
    expect(buildStarmap(input)).toEqual(buildStarmap(input));
  });

  it('lists pages in tree order with paths, share links and branch colours', () => {
    const { nodes, roots } = buildStarmap(input);
    expect(nodes.map((n) => n.id)).toEqual([
      'lab',
      'net',
      'dns',
      'vlan',
      'svc',
      'know',
      'os',
      'mem',
      'cpu',
      'io',
      'go',
    ]);
    expect(roots).toEqual(['lab', 'know']);
    const byId = new Map(nodes.map((n) => [n.id, n]));
    expect(byId.get('dns')).toMatchObject({
      path: ['lab', 'net', 'dns'],
      color: '#007B69',
      href: 'https://outline.example/s/abc/doc/dns',
    });
    expect(byId.get('lab')!.color).toBeNull();
    expect(byId.get('cpu')!.inn).toEqual(['go']);
  });

  it('keeps every star inside the field and each constellation on its own side', () => {
    const { nodes } = buildStarmap(input);
    for (const n of nodes) {
      expect(n.x).toBeGreaterThanOrEqual(8);
      expect(n.x).toBeLessThanOrEqual(STARMAP_W - 8);
      expect(n.y).toBeGreaterThanOrEqual(7);
      expect(n.y).toBeLessThanOrEqual(STARMAP_H - 7);
    }
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const lab = byId.get('lab')!;
    const know = byId.get('know')!;
    for (const n of nodes.filter((n) => n.depth > 0)) {
      const root = byId.get(n.path[0])!;
      const other = root === lab ? know : lab;
      expect(dist(n, root)).toBeLessThan(dist(n, other));
    }
  });

  it('draws one curve per cross-link', () => {
    const { cross } = buildStarmap(input);
    expect(cross.map((c) => [c.a, c.b])).toEqual([
      ['svc', 'os'],
      ['go', 'cpu'],
    ]);
  });

  it('rejects a duplicate page and a link to an unknown page', () => {
    const dup = { ...input, pages: [page('a', [page('b')]), page('b')] };
    expect(() => buildStarmap(dup)).toThrow(/"b" appears twice/);
    const dangling = { ...input, pages: [page('a', [], { links: ['ghost'] })] };
    expect(() => buildStarmap(dangling)).toThrow(/"a" links to unknown page "ghost"/);
  });

  it('lays out the generated starmap-manifest.json', () => {
    const { nodes } = buildStarmap(real);
    expect(nodes.length).toBeGreaterThan(0);
    expect(nodes.filter((n) => n.depth === 1).every((n) => n.color)).toBe(true);
  });

  it('ranks labels: branches, then folders, then single pages', () => {
    const tiers = buildStarmap({
      shareUrl: input.shareUrl,
      pages: [page('root', [page('branch', [page('folder', [page('leaf')]), page('note')])])],
    }).nodes.map((n) => [n.id, n.tier]);
    expect(tiers).toEqual([
      ['root', 0],
      ['branch', 1],
      ['folder', 2],
      ['leaf', 3],
      ['note', 3],
    ]);
  });

  it('keeps every folder in its own wedge, so no two links of the real wiki cross', () => {
    const { nodes } = buildStarmap(real);
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const links = nodes.filter((n) => n.parent).map((n) => [byId.get(n.parent!)!, n] as const);
    const side = (a: Pt, b: Pt, c: Pt) =>
      Math.sign((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
    const crossings = [];
    for (let i = 0; i < links.length; i++)
      for (let j = i + 1; j < links.length; j++) {
        const [a, b] = links[i];
        const [c, d] = links[j];
        if (new Set([a.id, b.id, c.id, d.id]).size < 4) continue;
        if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0)
          crossings.push(`${a.title}→${b.title} × ${c.title}→${d.title}`);
      }
    expect(crossings).toEqual([]);
  });

  it('places the always-on labels of the real wiki clear of each other at phone zoom', () => {
    const { nodes } = buildStarmap(real);
    const k = 0.5;
    const boxes = nodes
      .filter((n) => n.tier === 1)
      .map((n) => {
        const { x, y, a, f } = labelAt(n, n.label, k);
        const w = n.title.length * f * 0.69;
        const x0 = n.x + x - (a === 'start' ? 0 : a === 'end' ? w : w / 2);
        return { t: n.title, x0, x1: x0 + w, y0: n.y + y - f * 0.78, y1: n.y + y + f * 0.22 };
      });
    const hits = [];
    for (let i = 0; i < boxes.length; i++)
      for (let j = i + 1; j < boxes.length; j++) {
        const [p, q] = [boxes[i], boxes[j]];
        if (p.x0 < q.x1 && q.x0 < p.x1 && p.y0 < q.y1 && q.y0 < p.y1) hits.push(`${p.t} | ${q.t}`);
      }
    expect(hits).toEqual([]);
  });
});

describe('collectQuotes', () => {
  it('gathers every quote in page order with a link to its page in the wiki', () => {
    expect(collectQuotes(input)).toEqual([
      { text: 'Ship it, then watch it.', href: 'https://outline.example/s/abc/doc/svc' },
      { text: 'Pages are promises.', href: 'https://outline.example/s/abc/doc/mem' },
      { text: 'Swap is a confession.', href: 'https://outline.example/s/abc/doc/mem' },
    ]);
  });
});
