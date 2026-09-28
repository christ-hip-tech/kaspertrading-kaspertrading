/**
 * What a day of monitoring actually contained.
 *
 * On 2026-09-10 the bearish filters were open on 53 of 54 ticks, price fell 69
 * pips in exactly that direction, and not one signal fired: the momentum
 * trigger wants a cross down from overbought, and in a sustained decline the
 * stochastic never climbs back there -- it peaked at 68.5 and spent the day
 * between 1 and 50.
 *
 * One day proves nothing. The question worth answering is whether "filters open
 * all day, no crossing" is the exception or the rule, and that needs weeks of
 * days counted the same way. Everything required is already in the per-tick
 * JSONL, so this derives rather than records: it cannot drift from the ticks,
 * and it works on the days already written.
 */

const SIDES = ['bullish', 'bearish'];

/** Numbers survive a round trip through some locales as "1,35" — accept both. */
function num(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') {
    const n = parseFloat(v.replace(',', '.'));
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function median(values) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function blocked(rec, side) {
  const b = rec?.[side]?.blockedBy;
  return Array.isArray(b) ? b.length > 0 : true;
}

/** Minutes of tick coverage a full weekday would have at a given interval. */
const DAY_MINUTES = 24 * 60;

/**
 * Share of the day actually observed, and whether that is enough to conclude
 * anything from.
 *
 * Counted because on 2026-09-28 the running tally read "6 signals, 2 winners,
 * 4 losers" as though it measured the strategy, when coverage over the second
 * half of the month had fallen to 3-20% a day and one weekday had no log at
 * all. Nothing fired, and nobody could say whether that was the rules
 * declining or nobody watching. Absence of signal is only evidence when
 * somebody was looking.
 *
 * The threshold is deliberately blunt. It is not a statistical criterion, just
 * a line under which a day's counts should not be read as a finding.
 */
export const COVERAGE_FLOOR_PCT = 40;

function coverageOf(recs, intervalMin) {
  const times = recs
    .map(r => Date.parse(r.at))
    .filter(t => Number.isFinite(t))
    .sort((a, b) => a - b);
  const expected = Math.round(DAY_MINUTES / intervalMin);
  const pct = expected ? Math.min(100, Math.round(recs.length / expected * 100)) : 0;
  return {
    pct,
    expected,
    // How much of the clock the ticks span, separately from how dense they are
    // inside it: an afternoon at full density and a whole day half-observed are
    // different failures and should not look alike.
    span_minutes: times.length > 1 ? Math.round((times.at(-1) - times[0]) / 60000) : 0,
    first: times.length ? new Date(times[0]).toISOString().slice(11, 16) : null,
    last: times.length ? new Date(times.at(-1)).toISOString().slice(11, 16) : null,
    sufficient: pct >= COVERAGE_FLOOR_PCT,
  };
}

/**
 * Fold one day's tick records into the counts worth comparing across days.
 *
 * Stale ticks never reach the JSONL, so every record here is a real
 * observation; no filtering is needed and none is done.
 */
export function summariseDay(records, { intervalMinutes = 5 } = {}) {
  const recs = (records || []).filter(r => r && typeof r === 'object');
  const ks = recs.map(r => num(r.stochastic?.k)).filter(v => v !== null);
  const dists = recs
    .map(r => num(r.higher_timeframe?.distance_atr))
    .filter(v => v !== null);

  const out = {
    ticks: recs.length,
    coverage: coverageOf(recs, intervalMinutes),
    stoch: {
      min: ks.length ? Math.min(...ks) : null,
      max: ks.length ? Math.max(...ks) : null,
      median: median(ks),
      // The two thresholds the momentum trigger actually uses. A day that never
      // reaches either cannot produce a crossing, whatever the filters say.
      reached_overbought: ks.some(k => k >= 80),
      reached_oversold: ks.some(k => k <= 20),
    },
    ema_distance_atr: { median: median(dists) },
    sides: {},
  };

  for (const side of SIDES) {
    const open = recs.filter(r => !blocked(r, side));
    const crossings = recs.filter(r => r?.[side]?.triggers?.momentum_cross === 'met');
    const signals = recs.filter(r =>
      !blocked(r, side)
      && r?.[side]?.triggers?.momentum_cross === 'met'
      && r?.[side]?.triggers?.structure === 'met');
    out.sides[side] = {
      filters_open: open.length,
      filters_open_pct: recs.length ? Math.round(open.length / recs.length * 100) : 0,
      crossings: crossings.length,
      signals: signals.length,
      // The case the whole exercise is about: the side was authorised for a
      // meaningful part of the day and the trigger never came. Only counted on
      // a day worth concluding from -- on a day observed 6% of the time it says
      // nothing about the market, only about the machine.
      open_but_never_triggered: out.coverage.sufficient && open.length > 0 && crossings.length === 0,
    };
  }

  return out;
}

/** One compact line per day, for scanning a month at a glance. */
export function formatDayLine(date, s) {
  const n = (v, d = 0) => (v === null || v === undefined ? '—' : v.toFixed(d));
  const side = k => {
    const x = s.sides[k];
    return `${String(x.filters_open_pct).padStart(3)}% ${String(x.crossings).padStart(2)}x ${x.signals}s`;
  };
  // Coverage leads the line, and a thin day is marked, so no row can be read
  // as a finding without the caveat arriving at the same moment.
  const cov = `${String(s.coverage.pct).padStart(3)}%${s.coverage.sufficient ? ' ' : '!'}`;
  return `${date}  ${cov} ${String(s.ticks).padStart(3)}t ${s.coverage.first ?? '--:--'}-${s.coverage.last ?? '--:--'}`
    + `  K ${n(s.stoch.min, 1).padStart(5)}–${n(s.stoch.max, 1).padEnd(5)}`
    + `  ${s.stoch.reached_overbought ? 'OB' : '..'}${s.stoch.reached_oversold ? 'OS' : '..'}`
    + `  |EMA| ${n(s.ema_distance_atr.median, 2).padStart(5)}xATR`
    + `  haussier ${side('bullish')}  baissier ${side('bearish')}`;
}
