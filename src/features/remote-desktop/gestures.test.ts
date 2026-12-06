import { describe, expect, it } from 'vitest';

import { GESTURE, GestureEngine, glideDurationMs, type GestureEnv, type GestureMode, type GestureSink } from './gestures';
import { IDENTITY_VIEWPORT } from './geometry';

// A 1000×500 view showing 2000×1000 content exactly (no bars): norm = px / (1000, 500).
function rig(initial: GestureMode = 'direct', zoom = 1, macFling = false) {
  let mode = initial;
  const log: string[] = [];
  const sink: GestureSink = {
    move: (p) => log.push(`move ${p.x.toFixed(2)},${p.y.toFixed(2)}`),
    button: (b, d, p, c) => log.push(`${b} ${d ? 'down' : 'up'} x${c} ${p.x.toFixed(2)},${p.y.toFixed(2)}`),
    scroll: (dx, dy, phase, momentum, fling) => log.push(`scroll ${dx},${dy}${phase ? ` ${phase}` : momentum ? ` m:${momentum}` : ''}${fling ? ` fling ${Math.round(fling.x)},${Math.round(fling.y)}` : ''}`),
    zoom: (_f, factor, pan) => log.push(`zoom ${factor.toFixed(2)} pan ${pan.x},${pan.y}`),
    cursor: (p) => log.push(`cursor ${p.x.toFixed(2)},${p.y.toFixed(2)}`),
    haptic: (k) => log.push(`haptic ${k}`),
    zoomToggle: (f) => log.push(`toggle ${f.x},${f.y}`),
    swipe3: (d) => log.push(`swipe3 ${d}`),
  };
  const env: GestureEnv = {
    view: () => ({ w: 1000, h: 500 }),
    content: () => ({ w: 2000, h: 1000 }),
    viewport: () => ({ ...IDENTITY_VIEWPORT, zoom }),
    mode: () => mode,
    pointsPerPixel: () => 1,
    macFling: () => macFling,
  };
  const g = new GestureEngine(env, sink);
  return { g, log, setMode: (m: GestureMode) => (mode = m), take: () => log.splice(0) };
}
const at = (x: number, y: number) => ({ x, y });

describe('the release speed and the glide the Mac runs', () => {
  // A drag upwards on the screen: the page moves down, so Mac points are positive.
  const drag = (g: GestureEngine, from: number, ys: number[], dt = 16) => {
    g.update([at(500, from)], 0);
    ys.forEach((y, i) => g.update([at(500, y)], (i + 1) * dt));
  };

  it('uses the last 100 ms only: a slow start does not drag a fast end down', () => {
    const { g, take } = rig('direct', 1, true);
    // 300 ms of slow travel (0.05 px/ms), then 100 ms at 1 px/ms
    g.update([at(500, 400)], 0);
    for (let t = 16; t <= 300; t += 16) g.update([at(500, 400 - 0.05 * t)], t);
    for (let t = 316; t <= 400; t += 12) g.update([at(500, 400 - 0.05 * 300 - (t - 300)), ], t);
    take();
    g.update([], 404);
    const ended = take().find((l) => l.includes('ended'))!;
    const vy = Number(ended.split('fling ')[1]!.split(',')[1]);
    expect(vy).toBeGreaterThan(900);
    expect(vy).toBeLessThan(1100); // ≈ 1 pt/ms = 1000 pt/s
  });

  it('a finger that rested before lifting does not fling, and neither does a slow drag', () => {
    const a = rig('direct', 1, true);
    drag(a.g, 400, [380, 340, 300]);
    a.take();
    a.g.update([], 300); // 252 ms after the last move
    expect(a.take()).toEqual(['scroll 0,0 ended']);
    const b = rig('direct', 1, true);
    drag(b.g, 400, [395, 390, 385, 380, 375, 370], 100); // 0.05 px/ms
    b.take();
    b.g.update([], 620);
    expect(b.take()).toEqual(['scroll 0,0 ended']);
  });

  it('reaches back for a long enough span when the last samples are bunched together', () => {
    const { g, take } = rig('direct', 1, true);
    g.update([at(500, 400)], 0);
    g.update([at(500, 380)], 20); // starts the scroll, no jump
    g.update([at(500, 340)], 60);
    g.update([at(500, 330)], 98); // the last two arrive nearly together (10 px in 2 ms)
    g.update([at(500, 320)], 100);
    take();
    g.update([], 104);
    const ended = take().find((l) => l.includes('ended'))!;
    const vy = Number(ended.split('fling ')[1]!.split(',')[1]);
    // 20 px over the 40 ms span reaching back from t=100 (sample at 60): 0.5 pt/ms, not 10 px / 2 ms
    expect(vy).toBeGreaterThan(450);
    expect(vy).toBeLessThan(1100);
  });

  it('hands the Mac the speed and glides nothing itself', () => {
    const { g, take } = rig('direct', 1, true);
    drag(g, 400, [380, 340, 300, 260, 220]);
    take();
    g.update([], 90);
    const closing = take();
    expect(closing).toEqual(['scroll 0,0 ended fling 0,2500']); // 40 px / 16 ms
    expect(g.momentum).toBe(false);
  });

  it('caps a very hard flick at 4000 points per second', () => {
    const { g, take } = rig('direct', 1, true);
    drag(g, 480, [450, 350, 250, 150, 50]); // 100 px / 16 ms
    take();
    g.update([], 90);
    expect(take()).toEqual(['scroll 0,0 ended fling 0,4000']);
  });

  it('a finger on the gliding page stops it, and lifting again is not a click', () => {
    const { g, take } = rig('direct', 1, true);
    drag(g, 400, [380, 340, 300, 260, 220]);
    g.update([], 90);
    take();
    g.update([at(500, 250)], 400); // inside the glide
    expect(take()).toEqual(['scroll 0,0 m:end']);
    g.update([], 450);
    expect(take()).toEqual([]); // no move, no button
    // the next tap is a tap again
    g.update([at(500, 250)], 2000);
    g.update([], 2050);
    expect(take().some((l) => l.includes('down'))).toBe(true);
  });

  it('a finger after the glide is over sends no stop', () => {
    const { g, take } = rig('direct', 1, true);
    drag(g, 400, [380, 340, 300, 260, 220]);
    g.update([], 90);
    take();
    g.update([at(500, 250)], 90 + glideDurationMs(2.5) + 1000);
    expect(take()).toEqual([]);
  });

  it('the glide lasts the frames it takes 0.95 per frame to fall under the stop speed', () => {
    // 4 pt/ms = 4000 pt/s: 4000·0.95ⁿ < 40 at n = 90 frames → 1.5 s
    expect(glideDurationMs(4)).toBeGreaterThan(1480);
    expect(glideDurationMs(4)).toBeLessThan(1520);
    expect(glideDurationMs(0.04)).toBe(0);
  });

  it('an older Mac still gets the glide from this side, with the same release speed', () => {
    const { g, take } = rig('direct', 1, false);
    drag(g, 400, [380, 340, 300, 260, 220]);
    take();
    g.update([], 90);
    expect(take()).toEqual(['scroll 0,0 ended']);
    expect(g.momentum).toBe(true);
  });
});

describe('trackpad mode, zoomed in', () => {
  it('the picture follows the cursor when it nears the view edge, with a hard clamp', () => {
    const calls: string[] = [];
    const sink: GestureSink = {
      move: () => {}, button: () => {}, scroll: () => {}, cursor: () => {}, haptic: () => {}, zoomToggle: () => {}, swipe3: () => {},
      zoom: (_f, factor, pan, live) => calls.push(`zoom ${factor} ${Math.round(pan.x)},${Math.round(pan.y)} live=${live}`),
    };
    const env: GestureEnv = {
      view: () => ({ w: 1000, h: 500 }), content: () => ({ w: 2000, h: 1000 }),
      viewport: () => ({ ...IDENTITY_VIEWPORT, zoom: 2 }), mode: () => 'trackpad', pointsPerPixel: () => 1,
    };
    const eng = new GestureEngine(env, sink);
    eng.setCursor({ x: 0.5, y: 0.5 });
    eng.update([at(500, 250)], 0);
    eng.update([at(900, 250)], 16); // drags the cursor far to the right of the zoomed picture
    expect(calls.some((c) => c.endsWith('live=false') && Number(c.split(' ')[2]!.split(',')[0]) < 0)).toBe(true);
  });
});

describe('direct mode, zoomed in', () => {
  it('a one-finger drag pans the picture like a photo viewer and never presses a button', () => {
    const { g, take } = rig('direct', 2);
    g.update([at(500, 250)], 0);
    g.update([at(530, 250)], 16); // past the slop: catch up with the 30 px already travelled
    g.update([at(550, 260)], 32);
    g.update([], 40);
    expect(take()).toEqual(['zoom 1.00 pan 30,0', 'zoom 1.00 pan 20,10']);
  });

  it('a quick release hands over a fling, a rested one does not', () => {
    const { g } = rig('direct', 2);
    g.update([at(500, 250)], 0);
    g.update([at(560, 250)], 16);
    g.update([at(620, 250)], 32);
    g.update([], 40);
    const f = g.takeFling();
    expect(f && f.x).toBeGreaterThan(1);
    expect(g.takeFling()).toBeNull();

    g.update([at(500, 250)], 100);
    g.update([at(560, 250)], 116);
    g.update([at(620, 250)], 132);
    g.update([], 400); // fingers rested before lifting
    expect(g.takeFling()).toBeNull();
  });

  it('at zoom 1 a swipe scrolls instead (a Mac drag needs a long press first)', () => {
    const { g, take } = rig('direct', 1);
    g.update([at(500, 250)], 0);
    g.update([at(560, 250)], 16);
    g.update([], 40);
    expect(take().some((l) => l.startsWith('left'))).toBe(false);
  });

  it('a long press, then a drag, still works while zoomed in', () => {
    const { g, take } = rig('direct', 2);
    g.update([at(500, 250)], 0);
    g.tick(GESTURE.longPressMs + 1);
    g.update([at(560, 250)], 520);
    expect(take().some((l) => l.startsWith('left down'))).toBe(true);
    g.update([], 560);
    expect(g.holding).toBe(false);
  });
});

describe('direct mode', () => {
  it('tap clicks under the finger', () => {
    const { g, take } = rig();
    g.update([at(500, 250)], 0);
    g.update([], 80);
    expect(take()).toEqual(['move 0.50,0.50', 'left down x1 0.50,0.50', 'left up x1 0.50,0.50']);
  });

  it('a second tap close in time and place is a double click', () => {
    const { g, take } = rig();
    g.update([at(500, 250)], 0);
    g.update([], 60);
    take();
    g.update([at(505, 252)], 200);
    g.update([], 250);
    expect(take()).toEqual(['move 0.51,0.50', 'left down x2 0.51,0.50', 'left up x2 0.51,0.50']);
  });

  it('a late second tap is a fresh single click', () => {
    const { g, take } = rig();
    g.update([at(500, 250)], 0);
    g.update([], 60);
    take();
    g.update([at(500, 250)], 900);
    g.update([], 950);
    expect(take()[1]).toBe('left down x1 0.50,0.50');
  });

  it('a one-finger swipe scrolls naturally under the finger and never presses a button', () => {
    const { g, take } = rig();
    g.update([at(500, 250)], 0);
    g.update([at(500, 235)], 16); // past the slop: decides to scroll, the slop itself is not scrolled
    expect(take()).toEqual(['move 0.50,0.50', 'scroll 0,0 began']); // the pointer under the finger; the gesture opens
    g.update([at(500, 200)], 32);
    g.update([at(500, 150)], 48);
    const lines = take();
    const dy = (l: string) => (l.startsWith('scroll') ? Number.parseFloat(l.split(',')[1] ?? '0') : 0);
    const total = lines.reduce((sum, l) => sum + dy(l), 0);
    expect(lines.every((l) => l.startsWith('scroll') && l.endsWith('changed'))).toBe(true);
    g.update([], 60);
    expect(take()).toContain('scroll 0,0 ended'); // one gesture, closed once
    expect(total).toBe(85); // the page follows the finger one for one; fingers up = the Mac scrolls down
  });

  it('a flick keeps gliding after the finger lifts and slows to a stop; a finger that rested does not', () => {
    const { g, take } = rig();
    g.update([at(500, 400)], 0);
    g.update([at(500, 360)], 16);
    g.update([at(500, 300)], 32);
    g.update([at(500, 230)], 48);
    take();
    g.update([], 56);
    expect(g.momentum).toBe(true);
    let now = 56;
    let total = 0;
    let steps = 0;
    while (g.momentum && steps < 2000) {
      now += 16;
      g.step(now);
      steps++;
    }
    for (const l of take()) total += l.startsWith('scroll') ? Number.parseFloat(l.split(',')[1] ?? '0') : 0;
    expect(total).toBeGreaterThan(100);
    expect(total).toBeLessThan(1400); // a hard flick (capped at 4 pt/ms) glides 4000·0.95/(1−0.95)/60 ≈ 1270 points, as Snug's does
    expect(g.momentum).toBe(false);
    expect(steps).toBeLessThan(2000);

    g.update([at(500, 400)], 5000);
    g.update([at(500, 360)], 5016);
    g.update([at(500, 300)], 5032);
    g.update([], 5400); // rested before lifting
    expect(g.momentum).toBe(false);
  });

  it('the whole scroll is phases the Mac can draw one trackpad gesture from', () => {
    const { g, take } = rig();
    g.update([at(500, 400)], 0);
    g.update([at(500, 380)], 16);
    expect(take()).toContain('scroll 0,0 began');
    g.update([at(500, 300)], 32);
    g.update([at(500, 200)], 48);
    expect(take().every((l) => l.endsWith('changed') || l === 'scroll 0,0 began')).toBe(true);
    g.update([], 60); // a hard flick: the finger gesture closes, then the glide runs
    const closing = take();
    expect(closing).toContain('scroll 0,0 ended');
    expect(g.momentum).toBe(true);
    g.step(76); // the caller's first glide frame
    expect(take().some((l) => l.includes('m:begin'))).toBe(true);
    let n = 1;
    while (g.momentum && n < 500) {
      g.step(60 + ++n * 16);
    }
    const glide = take();
    expect(glide.filter((l) => l.endsWith('changed')).length).toBe(0); // glide frames carry momentum phases
    expect(glide.at(-1)).toBe('scroll 0,0 m:end');
  });

  it('a finger landing on a gliding page stops it', () => {
    const { g } = rig();
    g.update([at(500, 400)], 0);
    g.update([at(500, 360)], 16);
    g.update([at(500, 300)], 32);
    g.update([at(500, 230)], 48);
    g.update([], 56);
    expect(g.momentum).toBe(true);
    g.update([at(500, 250)], 70);
    expect(g.momentum).toBe(false);
  });

  it('a long press arms a selection with a tick of the finger; nothing is pressed yet', () => {
    const { g, take } = rig();
    g.update([at(250, 125)], 0);
    g.tick(GESTURE.longPressMs - 1);
    expect(take()).toEqual([]);
    g.tick(GESTURE.longPressMs + 1);
    expect(take()).toEqual(['haptic press']);
  });

  it('long press, then drag: presses at the start, follows the finger, releases where it ends', () => {
    const { g, take } = rig();
    g.update([at(100, 100)], 0);
    g.tick(GESTURE.longPressMs + 1);
    take();
    g.update([at(104, 100)], 500); // inside the slop: still armed
    expect(take()).toEqual([]);
    g.update([at(300, 100)], 520);
    g.update([at(600, 300)], 540);
    g.update([], 560);
    expect(take()).toEqual([
      'move 0.10,0.20',
      'left down x1 0.10,0.20',
      'move 0.30,0.20',
      'move 0.60,0.60',
      'left up x1 0.60,0.60',
    ]);
  });

  it('long press, then lift without moving: a right click under the finger', () => {
    const { g, take } = rig();
    g.update([at(250, 125)], 0);
    g.tick(GESTURE.longPressMs + 1);
    take();
    g.update([], 800);
    expect(take()).toEqual(['move 0.25,0.25', 'right down x1 0.25,0.25', 'right up x1 0.25,0.25', 'haptic right']);
    g.update([], 900);
    expect(take()).toEqual([]);
  });

  it('a selection drag that leaves the picture sticks to the edge', () => {
    const { g, take } = rig();
    g.update([at(900, 100)], 0);
    g.tick(GESTURE.longPressMs + 1);
    g.update([at(1200, 100)], 520);
    expect(take().at(-1)).toBe('move 1.00,0.20');
  });

  it('a touch that lingers without a long press is not a tap', () => {
    const { g, take } = rig();
    g.update([at(500, 250)], 0);
    g.update([], GESTURE.tapMs + 50);
    expect(take()).toEqual([]);
  });
});

describe('trackpad mode', () => {
  it('moving drives the cursor relatively and a tap clicks at the cursor', () => {
    const { g, take } = rig('trackpad');
    g.update([at(500, 250)], 0);
    g.update([at(560, 250)], 100);
    const moved = take();
    expect(moved[0]).toMatch(/^cursor 0\.\d+,0\.50$/);
    expect(g.cursor.x).toBeGreaterThan(0.5);
    g.update([], 130);
    expect(take()).toEqual([]); // it moved: no click on lift
    g.update([at(100, 100)], 600);
    g.update([], 650);
    const { x, y } = g.cursor;
    expect(take()).toEqual([`left down x1 ${x.toFixed(2)},${y.toFixed(2)}`, `left up x1 ${x.toFixed(2)},${y.toFixed(2)}`]);
  });

  it('faster motion travels farther than slow motion for the same distance', () => {
    const slow = rig('trackpad');
    slow.g.update([at(500, 250)], 0);
    slow.g.update([at(540, 250)], 400);
    const fast = rig('trackpad');
    fast.g.update([at(500, 250)], 0);
    fast.g.update([at(540, 250)], 20);
    expect(fast.g.cursor.x).toBeGreaterThan(slow.g.cursor.x);
  });

  it('long press holds the button, movement drags, lift releases', () => {
    const { g, take } = rig('trackpad');
    g.update([at(500, 250)], 0);
    g.tick(GESTURE.longPressMs + 5);
    expect(take()).toEqual(['left down x1 0.50,0.50', 'haptic press']);
    expect(g.holding).toBe(true);
    g.update([at(540, 250)], 600);
    g.update([], 700);
    const log = take();
    expect(log.some((l) => l.startsWith('move '))).toBe(true);
    expect(log.at(-1)).toMatch(/^left up x1 /);
    expect(g.holding).toBe(false);
  });

  it('the cursor never leaves the picture', () => {
    const { g } = rig('trackpad');
    g.update([at(0, 0)], 0);
    g.update([at(-4000, -4000)], 10);
    expect(g.cursor).toEqual({ x: 0, y: 0 });
  });
});

describe('two and three fingers', () => {
  it('two-finger drag scrolls naturally (fingers up = Mac scrolls down) and keeps sub-point remainders', () => {
    const { g, take } = rig();
    g.update([at(400, 300), at(500, 300)], 0);
    g.update([at(400, 280), at(500, 280)], 20); // decides: scroll; baseline reset
    g.update([at(400, 250), at(500, 250)], 40);
    g.update([at(400, 200), at(500, 200)], 60);
    const total = take().reduce((sum, l) => sum + (l.startsWith('scroll') ? Number.parseFloat(l.split(',')[1] ?? '0') : 0), 0);
    expect(total).toBe(80); // 80 px of finger travel after the baseline, one for one
  });

  it('pinch reports zoom factors and the centroid pan', () => {
    const { g, take } = rig();
    g.update([at(400, 250), at(600, 250)], 0);
    g.update([at(350, 250), at(650, 250)], 20); // distance 200 → 300: pinch decided, catching up at once
    g.update([at(300, 250), at(700, 250)], 40);
    expect(take()).toEqual(['zoom 1.50 pan 0,0', 'zoom 1.33 pan 0,0']);
  });

  it('a quick two-finger tap is a right click (under the fingers in direct mode)', () => {
    const { g, take } = rig();
    g.update([at(400, 250), at(500, 250)], 0);
    g.update([], 120);
    expect(take()).toEqual([]); // held back for the double-tap window
    g.tick(120 + GESTURE.doubleTapMs + 1);
    expect(take()).toEqual(['move 0.45,0.50', 'right down x1 0.45,0.50', 'right up x1 0.45,0.50', 'haptic right']);
  });

  it('a second two-finger tap inside the window toggles zoom instead of opening a menu', () => {
    const { g, take } = rig();
    g.update([at(400, 250), at(500, 250)], 0);
    g.update([], 100);
    g.update([at(405, 250), at(505, 250)], 220);
    g.update([], 300);
    g.tick(300 + GESTURE.doubleTapMs + 1);
    expect(take()).toEqual(['toggle 455,250']);
  });

  it('a lone two-finger tap, then another gesture, still sends its right click first', () => {
    const { g, take } = rig();
    g.update([at(400, 250), at(500, 250)], 0);
    g.update([], 100);
    g.update([at(100, 100)], 150); // the next touch flushes the held click
    expect(take().slice(0, 3)).toEqual(['move 0.45,0.50', 'right down x1 0.45,0.50', 'right up x1 0.45,0.50']);
  });

  it('and at the cursor in trackpad mode; lifting one finger then the other clicks once', () => {
    const { g, take } = rig('trackpad');
    g.update([at(400, 250), at(500, 250)], 0);
    g.update([at(400, 250)], 100);
    g.update([], 130);
    g.tick(130 + GESTURE.doubleTapMs + 1);
    expect(take()).toEqual(['right down x1 0.50,0.50', 'right up x1 0.50,0.50', 'haptic right']);
  });

  it('a second finger landing during a pending touch cancels its click', () => {
    const { g, take } = rig();
    g.update([at(400, 250)], 0);
    g.update([at(400, 250), at(500, 250)], 30);
    g.update([], 90);
    expect(take().filter((l) => l.startsWith('left'))).toEqual([]);
  });

  it('a second finger during a drag is ignored; three fingers release a held drag', () => {
    const { g, take } = rig();
    g.update([at(100, 100)], 0);
    g.tick(GESTURE.longPressMs + 1);
    g.update([at(300, 100)], 520);
    take();
    g.update([at(300, 100), at(600, 100)], 30);
    expect(take()).toEqual([]);
    g.update([at(300, 100), at(600, 100), at(700, 100)], 40);
    expect(take()).toEqual(['left up x1 0.30,0.20']);
    expect(g.holding).toBe(false);
    g.update([], 80);
    expect(take()).toEqual([]);
  });

  it('three fingers swiped clearly become a Mac gesture on lift; a small move is nothing', () => {
    const { g, take } = rig();
    const three = (dx: number, dy: number) => [at(300 + dx, 250 + dy), at(400 + dx, 250 + dy), at(500 + dx, 250 + dy)];
    g.update(three(0, 0), 0);
    g.update(three(10, -150), 50);
    g.update([], 90);
    expect(take()).toEqual(['swipe3 up']);
    g.update(three(0, 0), 200);
    g.update(three(-160, 20), 250);
    g.update([], 300);
    expect(take()).toEqual(['swipe3 left']);
    g.update(three(0, 0), 400);
    g.update(three(20, 15), 450);
    g.update([], 500);
    expect(take()).toEqual([]);
  });

  it('reset releases a held button (screen left / mode switched) and the next touch works at once', () => {
    const { g, take } = rig('trackpad');
    g.update([at(500, 250)], 0);
    g.tick(GESTURE.longPressMs + 5);
    take();
    g.reset();
    expect(take()).toEqual(['left up x1 0.50,0.50']);
    g.update([at(500, 250)], 2000);
    g.update([], 2050);
    expect(take().length).toBe(2); // a fresh tap is not swallowed
  });
});

describe('strict mutual exclusion between click, double-click, right-click and scroll', () => {
  it('never mis-clicks on a short micro-swipe past tapSlop or a swipe that returns to start', () => {
    const { g, take } = rig('direct');
    g.update([at(500, 250)], 0);
    g.update([at(500, 243)], 20);
    g.update([], 40);
    expect(take()).toEqual([]);

    g.update([at(500, 250)], 100);
    g.update([at(500, 243)], 120);
    g.update([at(500, 250)], 140);
    g.update([], 160);
    expect(take()).toEqual([]);
  });

  it('scrolling clears prior tap memory so a tap right after scroll is a single click, never a double click', () => {
    const { g, take } = rig('direct');
    g.update([at(500, 250)], 0);
    g.update([], 40);
    expect(take()).toEqual(['move 0.50,0.50', 'left down x1 0.50,0.50', 'left up x1 0.50,0.50']);

    g.update([at(500, 250)], 80);
    g.update([at(500, 235)], 96);
    g.update([at(500, 210)], 112);
    g.update([], 140);
    const scrollEvents = take();
    expect(scrollEvents.some((e) => e.includes('left') || e.includes('right'))).toBe(false);

    g.update([at(500, 250)], 180);
    g.update([], 210);
    expect(take()).toEqual(['move 0.50,0.50', 'left down x1 0.50,0.50', 'left up x1 0.50,0.50']);
  });

  it('a second finger brushing the screen during one-finger scroll never triggers a two-finger right-click', () => {
    const { g, take } = rig('direct');
    g.update([at(500, 250)], 0);
    g.update([at(500, 230)], 16);
    g.update([at(500, 210)], 32);
    take();
    g.update([at(500, 210), at(560, 210)], 48);
    g.update([], 80);
    g.tick(500);
    const events = take();
    expect(events).toContain('scroll 0,0 ended');
    expect(events.some((e) => e.includes('right') || e.includes('left'))).toBe(false);
  });
});
