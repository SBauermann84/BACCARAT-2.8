import test from 'node:test';
import assert from 'node:assert/strict';
import {
  filterSignalsByStrategyThresholds,
  filterStrategiesByThresholds,
  strategyMeetsThresholds
} from './strategyFilter';

test('filterStrategiesByThresholds shows only strategies meeting >= minWinRate and >= minSamples (e.g. 67% and 15)', () => {
  const strategies = [
    { id: 'exact-match', winRate: 67, totalEntries: 15 },
    { id: 'high-match', winRate: 78.5, totalEntries: 24 },
    { id: 'too-few-samples', winRate: 85, totalEntries: 14 },
    { id: 'low-winrate', winRate: 66.9, totalEntries: 40 },
    { id: 'untested', winRate: 0, totalEntries: 0 }
  ];

  const filtered = filterStrategiesByThresholds(strategies, 67, 15);
  assert.deepEqual(
    filtered.map(s => s.id),
    ['exact-match', 'high-match']
  );
});

test('filterStrategiesByThresholds returns all strategies including untested 0-sample items when thresholds are 0% and 0', () => {
  const strategies = [
    { id: 'tested', winRate: 52, totalEntries: 8 },
    { id: 'untested', winRate: 0, totalEntries: 0 }
  ];

  const filtered = filterStrategiesByThresholds(strategies, 0, 0);
  assert.equal(filtered.length, 2);
});

test('strategyMeetsThresholds clamps out-of-range threshold parameters safely', () => {
  assert.equal(strategyMeetsThresholds({ winRate: 100, totalEntries: 5000 }, 150, 99999), true);
  assert.equal(strategyMeetsThresholds({ winRate: 0, totalEntries: 0 }, -10, -5), true);
});

test('filterSignalsByStrategyThresholds allows only active strategies meeting both winRate and minSamples on the table', () => {
  const evaluatedById = new Map([
    ['strat-pass-1', { winRate: 72.2, totalEntries: 18 }],
    ['strat-pass-exact', { winRate: 67.0, totalEntries: 15 }],
    ['strat-low-samples', { winRate: 90.0, totalEntries: 14 }],
    ['strat-low-wr', { winRate: 66.5, totalEntries: 35 }],
    ['strat-untested-system', { winRate: 0, totalEntries: 0 }],
    ['strat-paused', { winRate: 88.0, totalEntries: 25 }]
  ]);
  const activeIds = new Set([
    'strat-pass-1',
    'strat-pass-exact',
    'strat-low-samples',
    'strat-low-wr',
    'strat-untested-system'
  ]);

  const rawSignals = [
    { strategyId: 'strat-untested-system', entry: 'BANKER', confidence: 92 },
    { strategyId: 'strat-low-samples', entry: 'PLAYER', confidence: 90 },
    { strategyId: 'strat-low-wr', entry: 'BANKER', confidence: 75 },
    { strategyId: 'strat-pass-1', entry: 'BANKER', confidence: 72 },
    { strategyId: 'strat-pass-exact', entry: 'PLAYER', confidence: 67 },
    { strategyId: 'strat-paused', entry: 'PLAYER', confidence: 88 },
    { strategyId: 'strat-missing', entry: 'PLAYER', confidence: 99 }
  ];

  const filtered = filterSignalsByStrategyThresholds(rawSignals, evaluatedById, activeIds, 67, 15);
  assert.deepEqual(
    filtered.map(s => s.strategyId),
    ['strat-pass-1', 'strat-pass-exact']
  );
});
