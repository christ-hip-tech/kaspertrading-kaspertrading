import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { summariseDay, formatDayLine, COVERAGE_FLOOR_PCT } from '../src/core/day-stats.js';

/** A full day of 5-minute ticks, so coverage clears the floor. */
const fullDay = (make) => Array.from({ length: 288 }, (_, i) => ({
  at: new Date(Date.UTC(2026, 8, 10, 0, i * 5)).toISOString(),
  ...make(i),
}));

/** One tick, shaped like the monitor's JSONL records. */
const tick = ({ k = 50, bullBlocked = [], bearBlocked = [], bullCross = 'unmet', bearCross = 'unmet', bullStruct = 'unmet', bearStruct = 'unmet', dist = 1.0 } = {}) => ({
  stochastic: { k, d: k },
  higher_timeframe: { distance_atr: dist },
  bullish: { blockedBy: bullBlocked, triggers: { momentum_cross: bullCross, structure: bullStruct } },
  bearish: { blockedBy: bearBlocked, triggers: { momentum_cross: bearCross, structure: bearStruct } },
});

describe('summariseDay', () => {
  test('counts the day that prompted this: filters open, no crossing', () => {
    // 2026-09-10: bearish filters open on nearly every tick, price fell 69 pips
    // in that direction, zero signals -- on a day observed well enough to say so.
    const recs = fullDay(i => tick({ k: 5 + i % 60, bearBlocked: i === 0 ? ['participation'] : [] }));
    const s = summariseDay(recs);
    assert.equal(s.ticks, 288);
    assert.equal(s.coverage.pct, 100);
    assert.equal(s.coverage.sufficient, true);
    assert.equal(s.sides.bearish.filters_open, 287);
    assert.equal(s.sides.bearish.crossings, 0);
    assert.equal(s.sides.bearish.signals, 0);
    assert.equal(s.sides.bearish.open_but_never_triggered, true);
  });

  test('flags a day where the stochastic never reached overbought', () => {
    const recs = Array.from({ length: 20 }, (_, i) => tick({ k: 10 + i * 2 }));  // 10..48
    const s = summariseDay(recs);
    assert.equal(s.stoch.max, 48);
    assert.equal(s.stoch.reached_overbought, false, 'no sell can fire on such a day');
    assert.equal(s.stoch.reached_oversold, true);
  });

  test('a signal needs the filters open, the structure and the crossing', () => {
    const recs = [
      tick({ bearBlocked: [], bearCross: 'met', bearStruct: 'met' }),   // signal
      tick({ bearBlocked: [], bearCross: 'met', bearStruct: 'unmet' }), // no structure
      tick({ bearBlocked: ['participation'], bearCross: 'met', bearStruct: 'met' }), // blocked
    ];
    const s = summariseDay(recs);
    assert.equal(s.sides.bearish.crossings, 3, 'all three crossed');
    assert.equal(s.sides.bearish.signals, 1, 'only one was a signal');
  });

  test('open_but_never_triggered is false once a crossing happened', () => {
    const s = summariseDay(fullDay(() => tick({ bearBlocked: [], bearCross: 'met' })));
    assert.equal(s.sides.bearish.open_but_never_triggered, false);
  });
});

describe('coverage', () => {
  test('a barely-observed day never counts as a finding', () => {
    // 2026-09-24: sixteen ticks, 6% of the day. The bearish side was open on
    // most of them and nothing crossed -- which says nothing about the market
    // and everything about the machine being off.
    const recs = Array.from({ length: 16 }, (_, i) => ({
      at: new Date(Date.UTC(2026, 8, 24, 13, i * 5)).toISOString(),
      ...tick({ k: 30, bearBlocked: [] }),
    }));
    const s = summariseDay(recs);
    assert.equal(s.coverage.pct, 6);
    assert.equal(s.coverage.sufficient, false);
    assert.equal(s.sides.bearish.filters_open, 16, 'the count is still reported');
    assert.equal(s.sides.bearish.open_but_never_triggered, false, 'but it is not a finding');
  });

  test('reports the window observed, not just the density', () => {
    // An afternoon at full density and a whole day half-observed can share a
    // tick count; the span tells them apart.
    const recs = Array.from({ length: 24 }, (_, i) => ({
      at: new Date(Date.UTC(2026, 8, 24, 14, i * 5)).toISOString(),
      ...tick(),
    }));
    const s = summariseDay(recs);
    assert.equal(s.coverage.first, '14:00');
    assert.equal(s.coverage.last, '15:55');
    assert.equal(s.coverage.span_minutes, 115);
  });

  test('the floor is the published constant, not a magic number', () => {
    const atFloor = Math.ceil(288 * COVERAGE_FLOOR_PCT / 100);
    const recs = Array.from({ length: atFloor }, (_, i) => ({
      at: new Date(Date.UTC(2026, 8, 24, 0, i * 5)).toISOString(),
      ...tick(),
    }));
    assert.equal(summariseDay(recs).coverage.sufficient, true);
  });

  test('an empty day reports zero coverage without throwing', () => {
    const s = summariseDay([]);
    assert.equal(s.coverage.pct, 0);
    assert.equal(s.coverage.sufficient, false);
    assert.equal(s.coverage.first, null);
  });

  test('records without timestamps still yield a tick-based coverage', () => {
    const s = summariseDay(Array.from({ length: 144 }, () => tick()));
    assert.equal(s.coverage.pct, 50);
    assert.equal(s.coverage.first, null, 'no window without timestamps');
  });

  test('a missing blockedBy counts as blocked, never as open', () => {
    // Absent evidence must not read as an authorised side -- the same rule the
    // signal evaluator applies to unknown verdicts.
    const s = summariseDay([{ stochastic: { k: 50 }, bullish: {}, bearish: {} }]);
    assert.equal(s.sides.bullish.filters_open, 0);
    assert.equal(s.sides.bearish.filters_open, 0);
  });

  test('reads numbers written with a comma decimal separator', () => {
    const s = summariseDay([{ stochastic: { k: '12,34' }, higher_timeframe: { distance_atr: '1,88' } }]);
    assert.equal(s.stoch.max, 12.34);
    assert.equal(s.ema_distance_atr.median, 1.88);
  });

  test('survives an empty or junk day without throwing', () => {
    const s = summariseDay([]);
    assert.equal(s.ticks, 0);
    assert.equal(s.stoch.max, null);
    assert.equal(s.sides.bearish.filters_open_pct, 0);
    assert.equal(summariseDay(null).ticks, 0);
    assert.equal(summariseDay([null, undefined, 3]).ticks, 0);
  });

  test('median of an even-length series averages the middle pair', () => {
    const s = summariseDay([tick({ k: 10 }), tick({ k: 20 }), tick({ k: 30 }), tick({ k: 40 })]);
    assert.equal(s.stoch.median, 25);
  });
});

describe('formatDayLine', () => {
  test('shows the date, the range and both sides', () => {
    const s = summariseDay([tick({ k: 5, bearBlocked: [] }), tick({ k: 68.5, bearBlocked: [] })]);
    const line = formatDayLine('2026-09-10', s);
    assert.match(line, /2026-09-10/);
    assert.match(line, /68\.5/);
    assert.match(line, /haussier/);
    assert.match(line, /baissier/);
  });

  test('marks a day that never reached overbought', () => {
    const s = summariseDay([tick({ k: 30 }), tick({ k: 68 })]);
    assert.ok(formatDayLine('2026-09-10', s).includes('..'), 'no OB marker');
  });
});
