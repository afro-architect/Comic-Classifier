import { lagNote } from '../ml/lag.js';
import React, { useMemo } from 'react';
import { mergePrims } from '../artist/ink.js';
import { InkFrame } from './hand.jsx';
import { getAnalysis, subscribeAnalysis } from '../ml/forms.js';

/** Renders a built panel as live SVG. Text stays as <text> so it stays crisp. */
export function PanelSVG({ panel, className = '', rotate = true, ariaLabel }) {
  const paths = useMemo(() => mergePrims(panel.prims), [panel]);
  return (
    <svg
      viewBox={`0 0 ${panel.w} ${panel.h}`}
      className={className}
      role="img"
      aria-label={ariaLabel || (panel.meta?.caption ? `Comic panel: ${panel.meta.caption}` : 'Comic panel')}
      style={{ transform: rotate ? `rotate(${panel.rotation.toFixed(2)}deg)` : undefined }}
    >
      <rect width={panel.w} height={panel.h} fill="#f4f0e6" />
      {paths.map((p, i) => (
        <path key={i} d={p.d} fill={p.fill} opacity={p.opacity} />
      ))}
      {panel.texts.map((t, i) => (
        <text
          key={`t${i}`}
          x={t.x}
          y={t.y}
          fontSize={t.size}
          textAnchor={t.anchor}
          fontWeight={t.weight}
          opacity={t.opacity ?? 1}
          fill="#191713"
          style={{ fontFamily: t.font === 'caveat' ? "'Caveat', cursive" : "'Patrick Hand', cursive" }}
        >
          {t.text}
        </text>
      ))}
    </svg>
  );
}

/** Pencil-construction skeleton that gets inked over. */
export function PanelSkeleton() {
  return (
    <div className="relative aspect-[660/520] w-full">
      <svg viewBox="0 0 660 520" className="h-full w-full" aria-hidden="true">
        <rect width="660" height="520" fill="#f4f0e6" />
        <g stroke="#b9b2a2" strokeWidth="1.6" fill="none" className="scribble">
          <path d="M30 26 L630 30 L628 492 L26 488 Z" />
          <path d="M120 120 a90 90 0 1 0 0.1 0" />
          <path d="M96 300 q110 -80 220 6 q40 90 -20 150" />
          <path d="M420 150 l70 40 l-20 130 l-80 -20 Z" />
          <path d="M60 420 L600 424" />
        </g>
        <text x="330" y="270" textAnchor="middle" fontSize="30" fill="#8d8676" style={{ fontFamily: "'Caveat', cursive" }}>
          inking…
        </text>
      </svg>
    </div>
  );
}

const EDGE = ['watching', 'cutout'];
const DETAIL = ['fingers', 'held', 'depth', 'drawing'];
const STEPS = ['watching', 'cutout', 'fingers', 'held', 'depth', 'drawing', 'ready'];

const TIPS = [
  'Hold one object steady for a second and I will study it, then trace it.',
  'Plain backgrounds give the cleanest lines, but busy rooms are fine. I will pick out the object near the centre.',
  'Keep the object near the middle and a little away from your hand.',
  'Soft light helps. Hard shadows can look like part of the object.',
];

/** What the artist is doing right now, in plain steps, with a timer and a next step. */
export function AnalysisStrip({ panelIndex = null }) {
  const [, setTick] = React.useState(0);
  const seenPanel = React.useRef(panelIndex);
  const drawnAt = React.useRef(0);
  React.useEffect(() => {
    const off = subscribeAnalysis(() => setTick((n) => n + 1));
    const id = setInterval(() => setTick((n) => n + 1), 200);
    return () => {
      off();
      clearInterval(id);
    };
  }, []);
  if (panelIndex !== seenPanel.current) {
    seenPanel.current = panelIndex;
    if (panelIndex !== null) drawnAt.current = Date.now();
  }

  const a = getAnalysis();
  const now = Date.now();
  const secs = Math.max(0, (now - a.since) / 1000);
  const offline = !a.lastObs || now - a.lastObs > 3000;
  const justDrawn = drawnAt.current && now - drawnAt.current < 10000 && !offline && a.stage !== 'paused' && a.stage !== 'idle';

  let text;
  let sub = null;
  let color = '#8d8676';
  let pulse = false;
  const left = Math.max(0, 10 - (now - drawnAt.current) / 1000);
  if (offline) {
    text = 'Start the camera, then show me one object';
    sub = TIPS[0];
  } else if (justDrawn) {
    // the countdown is the time to reposition; the next capture is whatever is in frame at 0
    const n = Math.ceil(left);
    if (left <= 3) {
      text = `Hold steady. Capturing in ${n}`;
      sub = 'I will draw whatever is in front of the camera when this hits zero.';
      color = '#b8322a';
      pulse = true;
    } else {
      text = `Drawn. Panel ${panelIndex + 1} is in your strip`;
      sub = `Your move: switch objects or turn this one to a new angle. Next capture in ${n}s.`;
      color = '#3f6a22';
    }
  } else if (EDGE.includes(a.stage)) {
    text = `Tracing the outer edges · ${secs.toFixed(1)}s`;
    color = '#b8322a';
    pulse = true;
  } else if (DETAIL.includes(a.stage)) {
    text = a.stage === 'held' ? `Checking what your hand is holding · ${secs.toFixed(1)}s` : `Adding the little details · ${secs.toFixed(1)}s`;
    sub = lagNote();
    color = '#b8322a';
    pulse = true;
  } else if (a.stage === 'ready') {
    text = 'Studied. The drawing is ready';
    sub = 'Hold steady and it joins your strip. Moving the object starts a new study.';
    color = '#3f6a22';
  } else if (a.stage === 'paused') {
    text = 'Paused while you record samples';
  } else if (a.stage === 'crowded') {
    text = 'Busy scene. Move the object toward the centre';
    sub = 'The AI cutout is still loading, so a plainer background helps for now.';
  } else {
    text = 'Looking for an object';
    sub = TIPS[1 + (Math.floor(now / 6000) % (TIPS.length - 1))];
  }
  const at = offline ? -1 : justDrawn ? STEPS.length - 1 : STEPS.indexOf(a.stage);

  return (
    <div className="px-3 pb-1 pt-2" role="status" aria-live="polite">
      <div className="flex items-center gap-2">
        <span
          className={pulse ? 'inline-block h-2.5 w-2.5 shrink-0 animate-pulse rounded-full' : 'inline-block h-2.5 w-2.5 shrink-0 rounded-full'}
          style={{ background: color }}
        />
        <span className="font-letter text-[16px] text-ink70">{text}</span>
        <span className="ml-auto flex items-center gap-1" aria-hidden="true">
          {STEPS.map((s, i) => (
            <span key={s} className="inline-block h-1.5 w-4 rounded-full" style={{ background: i <= at ? color : '#d8d2c2' }} />
          ))}
        </span>
      </div>
      {sub && <p className="mt-0.5 pl-[18px] font-letter text-[14px] text-ink70">{sub}</p>}
    </div>
  );
}

export default function PanelStage({ panel, loading, badge, children }) {
  return (
    <div className="relative">
      <AnalysisStrip panelIndex={panel ? panel.meta?.panelIndex ?? null : null} />
      <div className="relative p-2 sm:p-3">
        <InkFrameWrap>
          {loading || !panel ? (
            <PanelSkeleton />
          ) : (
            <PanelSVG
              key={`${panel.meta?.panelIndex}-${panel.meta?.label}-${panel.meta?.caption}`}
              panel={panel}
              className="ink-in block h-auto w-full"
            />
          )}
        </InkFrameWrap>
      </div>
      {badge}
      {children}
    </div>
  );
}

function InkFrameWrap({ children }) {
  const ref = React.useRef(null);
  const [size, setSize] = React.useState({ w: 0, h: 0 });
  React.useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      setSize({ w: r.width, h: r.height });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <div ref={ref} className="relative">
      <InkFrame seed="stage" w={size.w} h={size.h} weight={3.2} overshoot={10} opacity={0.9} />
      <div className="p-2">{children}</div>
    </div>
  );
}
