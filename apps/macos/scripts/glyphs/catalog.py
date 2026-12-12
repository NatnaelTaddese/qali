"""Turns the glyph source (board.py) into Qali/Theme/GlyphCatalog.swift.

Run from anywhere: `python3 apps/macos/scripts/glyphs/catalog.py`.
"""
import math, pathlib, re, runpy, sys
HERE = pathlib.Path(__file__).resolve().parent
src = runpy.run_path(str(HERE / 'board.py'), run_name='glyphs')
GROUPS = src['GROUPS']
OUT = sys.argv[1] if len(sys.argv) > 1 else str(HERE.parent.parent / 'Qali/Theme/GlyphCatalog.swift')

def tokens(d):
    for m in re.finditer(r'[MmLlHhVvCcSsQqTtAaZz]|-?(?:\d+\.?\d*|\.\d+)(?:e-?\d+)?', d):
        yield m.group(0)

def arc_to_cubics(x1, y1, rx, ry, phi, fa, fs, x2, y2):
    if rx == 0 or ry == 0: return [('L', x2, y2)]
    phi = math.radians(phi); c, s = math.cos(phi), math.sin(phi)
    dx, dy = (x1 - x2) / 2, (y1 - y2) / 2
    x1p, y1p = c*dx + s*dy, -s*dx + c*dy
    rx, ry = abs(rx), abs(ry)
    lam = x1p**2/rx**2 + y1p**2/ry**2
    if lam > 1: rx *= math.sqrt(lam); ry *= math.sqrt(lam)
    num = rx*rx*ry*ry - rx*rx*y1p*y1p - ry*ry*x1p*x1p
    den = rx*rx*y1p*y1p + ry*ry*x1p*x1p
    co = math.sqrt(max(0, num/den)) * (-1 if fa == fs else 1)
    cxp, cyp = co*rx*y1p/ry, -co*ry*x1p/rx
    cx, cy = c*cxp - s*cyp + (x1+x2)/2, s*cxp + c*cyp + (y1+y2)/2
    ang = lambda ux, uy, vx, vy: math.atan2(ux*vy - uy*vx, ux*vx + uy*vy)
    t1 = ang(1, 0, (x1p-cxp)/rx, (y1p-cyp)/ry)
    dt = ang((x1p-cxp)/rx, (y1p-cyp)/ry, (-x1p-cxp)/rx, (-y1p-cyp)/ry)
    if not fs and dt > 0: dt -= 2*math.pi
    if fs and dt < 0: dt += 2*math.pi
    n = max(1, math.ceil(abs(dt) / (math.pi/2))); d = dt / n
    k = 4/3 * math.tan(d/4); out = []
    pt = lambda t: (cx + rx*math.cos(t)*c - ry*math.sin(t)*s, cy + rx*math.cos(t)*s + ry*math.sin(t)*c)
    der = lambda t: (-rx*math.sin(t)*c - ry*math.cos(t)*s, -rx*math.sin(t)*s + ry*math.cos(t)*c)
    t = t1
    for _ in range(n):
        p0, p3 = pt(t), pt(t+d); d0, d3 = der(t), der(t+d)
        out.append(('C', p0[0]+k*d0[0], p0[1]+k*d0[1], p3[0]-k*d3[0], p3[1]-k*d3[1], p3[0], p3[1]))
        t += d
    return out

def parse(d):
    toks = list(tokens(d)); i = 0; cmds = []
    x = y = sx = sy = 0; cmd = None; lc = None
    def num():
        nonlocal i; v = float(toks[i]); i += 1; return v
    while i < len(toks):
        if re.match(r'[A-Za-z]', toks[i]): cmd = toks[i]; i += 1
        rel = cmd.islower(); C = cmd.upper()
        ox, oy = (x, y) if rel else (0, 0)
        if C == 'Z':
            cmds.append(('Z',)); x, y = sx, sy; lc = None; continue
        if C == 'M':
            x, y = ox+num(), oy+num(); sx, sy = x, y; cmds.append(('M', x, y))
            cmd = 'l' if rel else 'L'; lc = None
        elif C == 'L':
            x, y = ox+num(), oy+num(); cmds.append(('L', x, y)); lc = None
        elif C == 'H':
            x = ox+num(); cmds.append(('L', x, y)); lc = None
        elif C == 'V':
            y = oy+num(); cmds.append(('L', x, y)); lc = None
        elif C == 'C':
            a, b, c2, d2, e, f = ox+num(), oy+num(), ox+num(), oy+num(), ox+num(), oy+num()
            cmds.append(('C', a, b, c2, d2, e, f)); lc = ('C', c2, d2); x, y = e, f
        elif C == 'S':
            a, b = (2*x-lc[1], 2*y-lc[2]) if lc and lc[0] == 'C' else (x, y)
            c2, d2, e, f = ox+num(), oy+num(), ox+num(), oy+num()
            cmds.append(('C', a, b, c2, d2, e, f)); lc = ('C', c2, d2); x, y = e, f
        elif C == 'Q':
            a, b, e, f = ox+num(), oy+num(), ox+num(), oy+num()
            cmds.append(('Q', a, b, e, f)); lc = ('Q', a, b); x, y = e, f
        elif C == 'T':
            a, b = (2*x-lc[1], 2*y-lc[2]) if lc and lc[0] == 'Q' else (x, y)
            e, f = ox+num(), oy+num(); cmds.append(('Q', a, b, e, f)); lc = ('Q', a, b); x, y = e, f
        elif C == 'A':
            rx, ry, ph, fa, fs = num(), num(), num(), num(), num()
            e, f = ox+num(), oy+num()
            cmds += arc_to_cubics(x, y, rx, ry, ph, int(fa), int(fs), e, f); x, y = e, f; lc = None
    return cmds

def circle(cx, cy, r):
    return f'M{cx-r} {cy}A{r} {r} 0 1 1 {cx+r} {cy}A{r} {r} 0 1 1 {cx-r} {cy}Z'
def rrect(x, y, w, h, r):
    r = min(r, w/2, h/2)
    return (f'M{x+r} {y}H{x+w-r}A{r} {r} 0 0 1 {x+w} {y+r}V{y+h-r}A{r} {r} 0 0 1 {x+w-r} {y+h}'
            f'H{x+r}A{r} {r} 0 0 1 {x} {y+h-r}V{y+r}A{r} {r} 0 0 1 {x+r} {y}Z')

def layers(svg, name):
    out = []
    for tag, attrs in re.findall(r'<(path|circle|rect)\s([^>]*?)/>', svg):
        a = dict(re.findall(r'([\w-]+)="([^"]*)"', attrs))
        if tag == 'path': d = a['d']
        elif tag == 'circle': d = circle(float(a['cx']), float(a['cy']), float(a['r']))
        else: d = rrect(float(a['x']), float(a['y']), float(a['width']), float(a['height']), float(a.get('rx', 0)))
        cls = a.get('class', ''); style = a.get('style', ''); fill = a.get('fill')
        width = 'nil'
        m = re.search(r'stroke-width:([\d.]+)', style)
        if m: width = m.group(1)
        if cls == 'l': ink, kind = '.ink', '.stroke'
        elif cls == 'r': ink, kind = '.red', '.stroke'
        elif cls == 'k': ink, kind = '.knock', '.stroke'
        elif cls == 'gk': ink, kind = '.greenInk', '.stroke'
        elif cls == 'kf': ink, kind = '.knock', '.fill'
        elif cls == 'fs': ink, kind = ('.green' if '#5DC879' in style else '.ink'), '.fillStroke'
        elif fill == 'currentColor': ink, kind = '.ink', '.fill'
        elif fill == '#EF373D': ink, kind = '.red', '.fill'
        elif fill == '#5DC879': ink, kind = '.green', '.fill'
        else: raise SystemExit(f'unknown layer in {name}: {tag} {attrs}')
        nums = []
        for c in parse(d):
            code = {'M': 0, 'L': 1, 'Q': 2, 'C': 3, 'Z': 4}[c[0]]
            nums.append(str(code)); nums += [f'{v:.3f}'.rstrip('0').rstrip('.') for v in c[1:]]
        out.append(f'      .init({ink}, {kind}, width: {width}, path: [{", ".join(nums)}])')
    return out

# The app tints a task's priority flag itself, so its solid flag takes the ink.
OVERRIDE_SOLID = {'flag': '<path class="fs" d="{FLAG}"/><path class="l" d="M6 20.5V4.5"/>'.replace('{FLAG}', src['FLAG'])}

entries = []; names = []
for _, _, items in GROUPS:
    for gid, label, sf, line, solid in items:
        solid = OVERRIDE_SOLID.get(gid, solid)
        names.append(sf)
        body = ['    "%s": GlyphArt(' % sf, '    outline: [', ',\n'.join(layers(line, sf)), '    ],']
        if solid:
            body += ['    solid: [', ',\n'.join(layers(solid, sf)), '    ]']
        else:
            body += ['    solid: nil']
        body.append('  ),')
        entries.append('\n'.join(body))

swift = f'''// Generated by scripts/glyphs/catalog.py from scripts/glyphs/board.py, the
// source of the design canvas's MoreIcons board. Don't edit by hand: change
// board.py and regenerate, so the canvas and the app draw the same glyphs.

import Foundation

extension GlyphCatalog {{
  /// Every soft line glyph, keyed by the SF Symbol name it replaces.
  nonisolated static let art: [String: GlyphArt] = [
{chr(10).join(entries)}
  ]
}}
'''
open(OUT, 'w').write(swift)
print(len(names), 'glyphs:', ' '.join(names))
