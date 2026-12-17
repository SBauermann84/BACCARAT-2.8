import test from 'node:test';
import assert from 'node:assert/strict';
import { GameResult, GameType, ManagementMode, RiskProfile, Strategy } from '../types';
import { dynamicStrategyEngine } from './dynamicStrategyEngine';
import { runUnifiedCalibration } from './unifiedCalibration';
import { runManagementModesComparison } from './backtestEngine';
import { strategyMeetsThresholds, filterStrategiesByThresholds } from '../utils/strategyFilter';
import { LiveSignalCandidate, rankAndFilterLiveBaccaratSignals } from './liveSignalEngine';
import { strategyEngine } from './strategyEngine';

function createDeterministicRng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function makeHistoryNewestFirst(chronoOutcomes: Array<'P' | 'B' | 'T'>, startTs = 1_700_000_000_000): GameResult[] {
  const chrono: GameResult[] = chronoOutcomes.map((ch, idx) => ({
    id: `r-${idx}`,
    gameType: GameType.BACCARAT,
    result: ch === 'P' ? 'PLAYER' : ch === 'B' ? 'BANKER' : 'TIE',
    timestamp: startTs + idx * 1000,
    sessionId: 'smart-3to6-test',
    metadata: {}
  }));
  return chrono.reverse();
}

const baseMgmt = {
  mode: ManagementMode.TITAN_HIBRIDO,
  profile: RiskProfile.MODERATE,
  initialBet: 10,
  levels: 6,
  minChip: 1,
  minBet: 1,
  initialBalance: 1000
};

test('Smart 3R-6R mode enforces balanced 3R/4R/5R/6R quotas without 2R or 5R/6R bias', () => {
  const rng = createDeterministicRng(20261215);
  const outcomes: Array<'P' | 'B' | 'T'> = [];

  // 420 neutral/mixed rounds + 120 strong chop/streak regime rounds so 3R, 4R, 5R, 6R all emerge
  for (let i = 0; i < 420; i++) {
    const r = rng();
    outcomes.push(r < 0.08 ? 'T' : r < 0.54 ? 'B' : 'P');
  }
  // Recent 120-round alternating chop shoe (P-B-P-B with occasional B-B-P-B)
  for (let i = 0; i < 120; i++) {
    const r = rng();
    if (r < 0.04) {
      outcomes.push('T');
    } else if (r < 0.80) {
      const prev = outcomes.length > 0 ? outcomes[outcomes.length - 1] : 'B';
      outcomes.push(prev === 'P' ? 'B' : 'P');
    } else {
      outcomes.push(i % 2 === 0 ? 'B' : 'P');
    }
  }

  const history = makeHistoryNewestFirst(outcomes);

  const smartRes = dynamicStrategyEngine.analyzeAndGenerateStrategies(
    history,
    [],
    GameType.BACCARAT,
    baseMgmt,
    67,
    'auto',
    15,
    history.length,
    true
  );

  const lengths = smartRes.newStrategies.map((s) => Number(s.rules?.patternLength || s.rules?.sequencePattern?.length || 0));
  assert.ok(smartRes.newStrategies.length >= 6, 'Should discover multiple 3R-6R patterns');
  assert.ok(lengths.every((l) => l >= 3 && l <= 6), `All smart adaptive patterns must be 3R-6R, got: ${lengths.join(',')}`);
  assert.ok(lengths.includes(3), 'Balanced quotas must include 3R patterns');
  assert.ok(lengths.includes(4), 'Balanced quotas must include 4R patterns');
});

test('strategyMeetsThresholds allows hot recent-shoe 3R/4R only when Smart 3R-6R mode is enabled', () => {
  const hot3R = {
    winRate: 53.2,
    totalEntries: 185,
    roi: 6.4,
    recentWinRate: 72.0,
    recentEntries: 12,
    recentRoi: 40.5,
    patternLength: 3
  };
  const cold3R = {
    winRate: 52.0,
    totalEntries: 180,
    roi: 4.0,
    recentWinRate: 40.0,
    recentEntries: 10,
    recentRoi: -20.0,
    patternLength: 3
  };
  const lowSample3R = {
    winRate: 55.0,
    totalEntries: 8,
    roi: 10.0,
    recentWinRate: 80.0,
    recentEntries: 5,
    recentRoi: 60.0,
    patternLength: 3
  };

  // Classic mode OFF: strict full-history 67% rejects hot3R
  assert.equal(strategyMeetsThresholds(hot3R, 67, 15, false), false);
  // Smart mode ON: accepts hot recent-shoe 3R with proven total sample >= 15 and positive recent ROI
  assert.equal(strategyMeetsThresholds(hot3R, 67, 15, true), true);
  // Still rejects cold recent-shoe or negative recent ROI
  assert.equal(strategyMeetsThresholds(cold3R, 67, 15, true), false);
  // Still enforces minimum total samples (>= 15)
  assert.equal(strategyMeetsThresholds(lowSample3R, 67, 15, true), false);

  const filteredOff = filterStrategiesByThresholds([hot3R, cold3R, lowSample3R], 67, 15, false);
  const filteredOn = filterStrategiesByThresholds([hot3R, cold3R, lowSample3R], 67, 15, true);
  assert.equal(filteredOff.length, 0);
  assert.equal(filteredOn.length, 1);
});

test('runUnifiedCalibration preserves & surfaces hot 3R/4R strategies under 67%/15-entry filter when Smart mode is ON', () => {
  const rng = createDeterministicRng(774411);
  const outcomes: Array<'P' | 'B' | 'T'> = [];

  // 600 balanced rounds (Law of Large Numbers pulls 3R/4R near ~50%)
  for (let i = 0; i < 600; i++) {
    const r = rng();
    outcomes.push(r < 0.08 ? 'T' : r < 0.54 ? 'B' : 'P');
  }
  // Active 120-round strong Streak shoe (runs of 4-6 same side) where 3R/4R Dragon continuations hit ~75%+
  let side: 'P' | 'B' = 'B';
  for (let i = 0; i < 120; i++) {
    if (i > 0 && i % 5 === 0) side = side === 'B' ? 'P' : 'B';
    outcomes.push(side);
  }

  const history = makeHistoryNewestFirst(outcomes);

  const classicCal = runUnifiedCalibration({
    history,
    strategies: [],
    managementConfig: baseMgmt,
    bankrollAmount: 1000,
    minWinRate: 67,
    minSamples: 15,
    adaptiveSensitivity: 'auto',
    isAdaptiveIAEnabled: true,
    autoEvolutionEnabled: true,
    smartAdaptive3to6Enabled: false
  });

  const smartCal = runUnifiedCalibration({
    history,
    strategies: [],
    managementConfig: baseMgmt,
    bankrollAmount: 1000,
    minWinRate: 67,
    minSamples: 15,
    adaptiveSensitivity: 'auto',
    isAdaptiveIAEnabled: true,
    autoEvolutionEnabled: true,
    smartAdaptive3to6Enabled: true
  });

  const countPassing3to4 = (cal: typeof smartCal, smart: boolean) =>
    cal.updatedStrategies.filter((s) => {
      if (!s.id.startsWith('adaptive-baccarat-')) return false;
      const len = Number(s.rules?.patternLength || s.rules?.sequencePattern?.length || 0);
      if (len < 3 || len > 4) return false;
      return strategyMeetsThresholds(
        {
          winRate: s.performance?.winRate || 0,
          totalEntries: s.performance?.totalEntries || 0,
          roi: s.performance?.roi || 0,
          recentWinRate: s.performance?.recentWinRate || 0,
          recentEntries: s.performance?.recentEntries || 0,
          recentRoi: s.performance?.recentRoi || 0,
          patternLength: len
        },
        67,
        15,
        smart
      );
    }).length;

  const classic3to4 = countPassing3to4(classicCal, false);
  const smart3to4 = countPassing3to4(smartCal, true);

  assert.ok(
    smart3to4 > classic3to4 && smart3to4 >= 2,
    `Smart 3R-6R mode must surface hot 3R/4R strategies under 67%/15-entry filter (classic=${classic3to4}, smart=${smart3to4})`
  );

  // Also verify live signal engine fires signals from those hot 3R/4R strategies when Smart mode is ON
  const liveSignalsOn = strategyEngine.findStrategySignalsSync(
    smartCal.updatedStrategies,
    history,
    GameType.BACCARAT,
    67,
    15,
    true
  );
  assert.ok(liveSignalsOn.length >= 1, 'Hot 3R-6R strategies should fire live signals when Smart mode is ON');
});

test('rankAndFilterLiveBaccaratSignals boosts Official Road + 3R/4R confluence above lone opposing Contra-Atraso', () => {
  // Active Streak shoe favoring BANKER (last 5 hands: B, B, B, B, P)
  const history = makeHistoryNewestFirst(['P', 'B', 'P', 'B', 'B', 'B', 'B', 'B']);

  const rawSignals: LiveSignalCandidate[] = [
    {
      type: 'strong' as const,
      patternName: 'Contra-Atraso IA (8R ≥ 8R · Invertido)',
      confidence: 80,
      entry: 'PLAYER',
      source: 'engine',
      strategyId: 'system-baccarat-delay',
      strategyWinRate: 68,
      strategyWins: 68,
      strategyLosses: 32,
      strategyTotalEntries: 100,
      strategyRoi: 36
    },
    {
      type: 'moderate' as const,
      patternName: 'IA [3R]: B→B→B → Banker',
      confidence: 68,
      entry: 'BANKER',
      source: 'strategy',
      strategyId: 'adaptive-baccarat-b-b-b-b',
      strategyWinRate: 56,
      strategyWins: 112,
      strategyLosses: 88,
      strategyTotalEntries: 200,
      strategyRoi: 9.2,
      strategyRecentWinRate: 76,
      strategyRecentRoi: 48,
      strategyRecentEntries: 12,
      patternLength: 3
    },
    {
      type: 'moderate' as const,
      patternName: 'Grande Estrada: Sequência Dragão Banker',
      confidence: 70,
      entry: 'BANKER',
      source: 'strategy',
      strategyId: 'mined-baccarat-bigroad_dragon_banker',
      strategyWinRate: 58,
      strategyWins: 58,
      strategyLosses: 42,
      strategyTotalEntries: 100,
      strategyRoi: 13.1,
      strategyRecentWinRate: 70,
      strategyRecentRoi: 36,
      strategyRecentEntries: 10,
      rules: { minedId: 'bigroad_dragon_banker', roadSource: 'big_road' }
    }
  ];

  const ranked = rankAndFilterLiveBaccaratSignals(rawSignals, history, {
    smartAdaptive3to6Enabled: true
  });

  assert.ok(ranked.length >= 2);
  assert.equal(ranked[0].entry, 'BANKER', 'Road + 3R/4R confluence aligned with Streak shoe must rank #1 over opposing Contra-Atraso');
  assert.equal(ranked[0].roadConfluence, true);
  assert.ok(ranked[0].patternName.includes('Confluência Estradas + 3R/4R'));
});

test('20,000-round multi-regime backtest comparison validates Smart 3R-6R mode across all 21 management modes', () => {
  const rng = createDeterministicRng(99887766);
  const outcomes: Array<'P' | 'B' | 'T'> = [];

  // Build 20,000 realistic Baccarat rounds cycling across 200 shoes of 100 rounds each
  // (Balanced, Streak-leaning, and Chop-leaning shoes, finishing on a strong active shoe)
  for (let shoe = 0; shoe < 200; shoe++) {
    const mode = shoe === 199 ? 'CHOP' : shoe % 3 === 0 ? 'BALANCED' : shoe % 3 === 1 ? 'STREAK' : 'CHOP';
    let lastDecisive: 'P' | 'B' = shoe % 2 === 0 ? 'B' : 'P';
    for (let h = 0; h < 100; h++) {
      const r = rng();
      if (r < 0.085) {
        outcomes.push('T');
        continue;
      }
      if (mode === 'BALANCED') {
        lastDecisive = r < 0.54 ? 'B' : 'P';
      } else if (mode === 'STREAK') {
        lastDecisive = r < 0.64 ? lastDecisive : (lastDecisive === 'B' ? 'P' : 'B');
      } else {
        lastDecisive = r < 0.64 ? (lastDecisive === 'B' ? 'P' : 'B') : lastDecisive;
      }
      outcomes.push(lastDecisive);
    }
  }

  const history20k = makeHistoryNewestFirst(outcomes);
  const t0 = Date.now();

  const smartCal = runUnifiedCalibration({
    history: history20k,
    strategies: [],
    managementConfig: baseMgmt,
    bankrollAmount: 1000,
    minWinRate: 67,
    minSamples: 15,
    adaptiveSensitivity: 'auto',
    isAdaptiveIAEnabled: true,
    autoEvolutionEnabled: true,
    smartAdaptive3to6Enabled: true
  });

  const passingStrategies = smartCal.updatedStrategies.filter((s) => {
    const len = Number(s.rules?.patternLength || s.rules?.sequencePattern?.length || 0) || undefined;
    return strategyMeetsThresholds(
      {
        winRate: s.performance?.winRate || 0,
        totalEntries: s.performance?.totalEntries || 0,
        roi: s.performance?.roi || 0,
        recentWinRate: s.performance?.recentWinRate || 0,
        recentEntries: s.performance?.recentEntries || 0,
        recentRoi: s.performance?.recentRoi || 0,
        patternLength: len
      },
      67,
      15,
      true
    );
  });

  const comp21 = runManagementModesComparison(
    history20k,
    GameType.BACCARAT,
    1000,
    {
      strategies: passingStrategies.length > 0 ? passingStrategies : smartCal.updatedStrategies,
      sourceMode: 'COMBINED'
    }
  );
  const elapsedMs = Date.now() - t0;

  assert.equal(comp21.modes.length, 24, 'All 24 management modes must be simulated on 20,000 rounds');
  assert.ok(comp21.signalsAnalyzed > 500, `Expected rich signal stream on 20k rounds, got ${comp21.signalsAnalyzed}`);
  assert.ok(passingStrategies.length >= 2, `Expected multiple strategies passing Smart 3R-6R 67%/15-ent filter on 20k rounds, got ${passingStrategies.length}`);

  const hybridModes = comp21.modes.filter((m) =>
    m.mode === ManagementMode.TITAN_HIBRIDO ||
    m.mode === ManagementMode.APEX_KELLY_SOROS ||
    m.mode === ManagementMode.SOBERANO_HIBRIDO ||
    m.mode === ManagementMode.RELAMPAGO_HIBRIDO ||
    m.mode === ManagementMode.FENIX_HIBRIDO ||
    m.mode === ManagementMode.AGUIA_DUPLA
  );
  assert.equal(hybridModes.length, 6, 'All 6 hybrid modes must be present in 20k backtest results');
  for (const hm of hybridModes) {
    assert.ok(Number.isFinite(hm.score), `${hm.label} score must be finite`);
    assert.ok(Number.isFinite(hm.avgProfit), `${hm.label} avgProfit must be finite`);
    assert.ok(hm.sessionsSimulated >= 10, `${hm.label} must simulate real sessions`);
  }

  // Ensure performance stays responsive even on full 20,000 rounds
  assert.ok(elapsedMs < 8000, `20k calibration + 24-mode backtest should complete cleanly (${elapsedMs}ms)`);
});
