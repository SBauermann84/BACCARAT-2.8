import test from 'node:test';
import assert from 'node:assert/strict';
import { GameResult, GameType, ManagementConfig, ManagementMode, RiskProfile, Strategy } from '../types';
import { dynamicStrategyEngine, getStrategyExplanation, resolveAdaptiveSensitivityProfile } from './dynamicStrategyEngine';
import { strategyEngine, evaluateBaccaratSequencePattern } from './strategyEngine';
import { runBacktest, runManagementModesComparison, resolveBankrollOperationalProfile } from './backtestEngine';
import { runManagementModesComparisonAsync } from './managementComparisonAsync';
import {
  calculatePayoutRatioForEntry,
  getDynamicBetAndState,
  getInitialProgressionState,
  updateProgressionState
} from './progressionEngine';
import { buildBeadPlate, buildBigRoad } from '../utils/baccaratRoads';

function makeBaccaratHistoryNewestFirst(chronologicalOutcomes: Array<'P' | 'B' | 'T'>): GameResult[] {
  const baseTs = 1_700_000_000_000;
  const chrono = chronologicalOutcomes.map((res, idx) => ({
    id: `r-${idx}`,
    gameType: GameType.BACCARAT,
    result: res,
    timestamp: baseTs + idx * 1000,
    sessionId: 'test-sess',
    metadata: {}
  }));
  return [...chrono].reverse();
}

const defaultConfig: ManagementConfig = {
  mode: ManagementMode.MARTINGALE,
  profile: RiskProfile.MODERATE,
  initialBet: 10,
  levels: 100,
  gameTarget: GameType.BACCARAT
};

test('dynamicStrategyEngine detects continuous 2-to-6 round emerging patterns for PLAYER, BANKER and TIE (Tier 8:1)', () => {
  const chrono: Array<'P' | 'B' | 'T'> = [
    'P', 'P', 'B',
    'P', 'P', 'B',
    'P', 'P', 'B',
    'B', 'P', 'B', 'P',
    'B', 'P', 'B', 'P',
    'B', 'P', 'B', 'P',
    'P', 'B', 'P', 'B', 'T',
    'P', 'B', 'P', 'B', 'T',
    'P', 'B', 'P', 'B', 'T',
    'B', 'B', 'P', 'P', 'B', 'B',
    'B', 'B', 'P', 'P', 'B', 'B',
    'P', 'P'
  ];

  const history = makeBaccaratHistoryNewestFirst(chrono);
  const res = dynamicStrategyEngine.analyzeAndGenerateStrategies(history, [], GameType.BACCARAT, defaultConfig);

  assert.ok(res.newStrategies.length > 0, 'Should generate adaptive strategies');

  const targets = new Set(res.newStrategies.map(s => s.rules?.predictedEntry));
  assert.ok(targets.has('PLAYER'), 'Should create at least one PLAYER adaptive strategy');
  assert.ok(targets.has('BANKER'), 'Should create at least one BANKER adaptive strategy');
  assert.ok(targets.has('TIE'), 'Should create at least one TIE adaptive strategy');

  for (const s of res.newStrategies) {
    assert.ok(Array.isArray(s.rules?.sequencePattern), 'Strategy should store sequencePattern');
    assert.ok(
      s.rules.sequencePattern.length >= 2 && s.rules.sequencePattern.length <= 6,
      `Pattern length should be between 2 and 6, got ${s.rules.sequencePattern.length}`
    );
    assert.equal(s.rules?.bets?.[0]?.amount, 1, 'Adaptive strategy must store normalized 1 unit amount');
    const expl = getStrategyExplanation(s);
    assert.ok(expl.objective.includes('rodadas') || expl.howItWorks.includes('2 a 6'), 'Should produce detailed explanation');
  }

  const strictRes = dynamicStrategyEngine.analyzeAndGenerateStrategies(history, [], GameType.BACCARAT, defaultConfig, 78);
  assert.ok(Array.isArray(strictRes.newStrategies));

  const extendedHistory = makeBaccaratHistoryNewestFirst([...chrono, 'B']);
  const recalib = dynamicStrategyEngine.analyzeAndGenerateStrategies(
    extendedHistory,
    res.newStrategies,
    GameType.BACCARAT,
    defaultConfig
  );
  assert.ok(Array.isArray(recalib.newStrategies), 'Recalibration runs cleanly without error');
});

test('strategyEngine fires signals conditionally for sequencePattern and handles TIE 8:1 backtest & payout ratios', () => {
  const chrono: Array<'P' | 'B' | 'T'> = [
    'P', 'B', 'P', 'B', 'T',
    'P', 'B', 'P', 'B', 'T',
    'P', 'B', 'P', 'B', 'T',
    'P', 'B', 'P', 'B'
  ];
  const history = makeBaccaratHistoryNewestFirst(chrono);

  assert.equal(evaluateBaccaratSequencePattern(['P', 'B', 'P', 'B'], 'TIE', history), 'T');
  assert.equal(evaluateBaccaratSequencePattern(['P', 'P'], 'BANKER', history), null);
  assert.equal(calculatePayoutRatioForEntry('TIE'), 8.0);
  assert.equal(calculatePayoutRatioForEntry('BANKER'), 0.95);
  assert.equal(calculatePayoutRatioForEntry('PLAYER'), 1.0);

  const tieStrat: Strategy = {
    id: 'adaptive-baccarat-t-p-b-p-b',
    name: 'IA [4R]: P→B→P→B → Tie (Tier 8:1)',
    gameType: GameType.BACCARAT,
    isActive: true,
    rules: {
      sequencePattern: ['P', 'B', 'P', 'B'],
      predictedEntry: 'TIE',
      bets: [{ type: 'even_chance', target: 'tie', amount: 10 }]
    },
    performance: {
      winRate: 100,
      totalEntries: 3,
      wins: 3,
      losses: 0,
      roi: 800,
      maxDrawdown: 0
    }
  };

  const tieStratRealistic: Strategy = {
    ...tieStrat,
    performance: { winRate: 33, totalEntries: 3, wins: 1, losses: 2, roi: 200, maxDrawdown: 2 }
  };

  const signals = strategyEngine.findStrategySignalsSync([tieStratRealistic], history, GameType.BACCARAT, 70);
  assert.equal(signals.length, 1);
  assert.equal(signals[0].entry, 'TIE');

  const bt = runBacktest(history, tieStrat, { ...defaultConfig, mode: ManagementMode.MARTINGALE, levels: 0, initialBet: 10 });
  assert.equal(bt.wins, 3);
  assert.equal(bt.losses, 0);
  assert.equal(bt.totalProfit, 240);
});

test('runManagementModesComparison evaluates all 18 modes with 1% initial bet and returns ranked metrics', () => {
  const chrono: Array<'P' | 'B' | 'T'> = [];
  const samplePattern: Array<'P' | 'B' | 'T'> = ['P', 'B', 'P', 'B', 'P', 'P', 'B', 'B', 'T', 'P', 'B', 'P'];
  for (let i = 0; i < 12; i++) {
    chrono.push(...samplePattern);
  }
  const history = makeBaccaratHistoryNewestFirst(chrono);

  const summary = runManagementModesComparison(history, GameType.BACCARAT, 1000);
  assert.equal(summary.bankrollAmount, 1000);
  assert.equal(summary.initialBet, 10);
  assert.equal(summary.target10Amount, 1100);
  assert.equal(summary.stopLoss50Amount, 500);
  assert.equal(summary.modes.length, 18);
  assert.equal(summary.modes.length, Object.values(ManagementMode).length);
  assert.ok(!summary.modes.some((m) => (m.mode as string) === 'fixed'));
  assert.ok(summary.bestOverallMode !== null);
  assert.ok(summary.bestLowRiskMode !== null);

  for (const m of summary.modes) {
    assert.ok(m.winRate10 >= 0 && m.winRate10 <= 100);
    assert.ok(m.stopLossRate >= 0 && m.stopLossRate <= 100);
    assert.ok(m.positiveRate >= 0 && m.positiveRate <= 100);
    assert.ok(m.maxRecoveryLevel >= 0 && m.maxRecoveryLevel <= 100);
  }

  for (let i = 1; i < summary.modes.length; i++) {
    assert.ok(summary.modes[i - 1].score >= summary.modes[i].score);
  }
});

test('All 18 ManagementModes follow their original progressions cleanly and support up to 100 levels', () => {
  // 1. Martingale: 1, 2, 4, 8, 16, 32, 64, 128... up to level 100
  const mgCfg: ManagementConfig = { ...defaultConfig, mode: ManagementMode.MARTINGALE, initialBet: 1, levels: 100 };
  let mg = getInitialProgressionState(mgCfg, 1);
  for (let i = 0; i < 10; i++) {
    assert.equal(mg.currentBetSize, Math.pow(2, i));
    mg = updateProgressionState(mg, false, -mg.currentBetSize, mgCfg, 1, undefined, 1);
  }
  assert.equal(mg.currentLevel, 10);
  mg = updateProgressionState(mg, true, mg.currentBetSize, mgCfg, 1, undefined, 1);
  assert.equal(mg.currentLevel, 0);
  assert.equal(mg.currentBetSize, 1);

  // Reach level 100 without crashing or resetting early
  let mg100 = getInitialProgressionState(mgCfg, 1);
  for (let i = 0; i < 100; i++) {
    mg100 = updateProgressionState(mg100, false, -mg100.currentBetSize, mgCfg, 1, undefined, 1);
  }
  assert.equal(mg100.currentLevel, 100);
  assert.ok(Number.isFinite(mg100.currentBetSize) && mg100.currentBetSize > 0);

  // 2. Soros: 1 -> 2 -> 4 -> reset on level 3
  const sorosCfg: ManagementConfig = { ...defaultConfig, mode: ManagementMode.SOROS, initialBet: 1, levels: 3 };
  let soros = getInitialProgressionState(sorosCfg, 1);
  assert.equal(soros.currentBetSize, 1);
  soros = updateProgressionState(soros, true, 1, sorosCfg, 1, undefined, 1);
  assert.equal(soros.currentBetSize, 2);
  soros = updateProgressionState(soros, true, 2, sorosCfg, 1, undefined, 1);
  assert.equal(soros.currentBetSize, 4);
  soros = updateProgressionState(soros, true, 4, sorosCfg, 1, undefined, 1);
  assert.equal(soros.currentBetSize, 1);

  // 3. Fibonacci: [1, 1, 2, 3, 5, 8], +1 on loss, -2 on win
  const fibCfg: ManagementConfig = { ...defaultConfig, mode: ManagementMode.FIBONACCI, initialBet: 1, levels: 100 };
  let fib = getInitialProgressionState(fibCfg, 1);
  const fibExpected = [1, 1, 2, 3, 5, 8];
  for (let i = 0; i < fibExpected.length; i++) {
    assert.equal(fib.currentBetSize, fibExpected[i]);
    fib = updateProgressionState(fib, false, -fib.currentBetSize, fibCfg, 1, undefined, 1);
  }
  // Win at index 6 (bet=13) drops index by 2 -> index 4 (bet=5)
  fib = updateProgressionState(fib, true, fib.currentBetSize, fibCfg, 1, undefined, 1);
  assert.equal(fib.currentLevel, 4);
  assert.equal(fib.currentBetSize, 5);

  // 4. D'Alembert: +1U on loss, -1U on win
  const dalCfg: ManagementConfig = { ...defaultConfig, mode: ManagementMode.D_ALEMBERT, initialBet: 1, levels: 100 };
  let dal = getInitialProgressionState(dalCfg, 1);
  assert.equal(dal.currentBetSize, 1);
  dal = updateProgressionState(dal, false, -1, dalCfg, 1, undefined, 1);
  assert.equal(dal.currentBetSize, 2);
  dal = updateProgressionState(dal, false, -2, dalCfg, 1, undefined, 1);
  assert.equal(dal.currentBetSize, 3);
  dal = updateProgressionState(dal, true, 3, dalCfg, 1, undefined, 1);
  assert.equal(dal.currentBetSize, 2);

  // 5. System 1-3-2-6
  const s1326Cfg: ManagementConfig = { ...defaultConfig, mode: ManagementMode.SYSTEM_1326, initialBet: 1, levels: 3 };
  let s1326 = getInitialProgressionState(s1326Cfg, 1);
  for (const expected of [1, 3, 2, 6]) {
    assert.equal(s1326.currentBetSize, expected);
    s1326 = updateProgressionState(s1326, true, expected, s1326Cfg, 1, undefined, 1);
  }
  assert.equal(s1326.currentBetSize, 1);

  // 6. All 18 modes run 100 steps cleanly without NaN or Infinity
  for (const mode of Object.values(ManagementMode)) {
    const cfg: ManagementConfig & { initialBalance?: number } = {
      ...defaultConfig,
      mode,
      initialBet: 10,
      levels: 100,
      initialBalance: 1000
    };
    let st = getInitialProgressionState(cfg, 1);
    for (let step = 0; step < 50; step++) {
      const isWin = step % 3 === 0;
      const profit = isWin ? st.currentBetSize : -st.currentBetSize;
      st = updateProgressionState(st, isWin, profit, cfg, 1, undefined, 1);
      assert.ok(Number.isFinite(st.currentBetSize) && st.currentBetSize >= 10, `${mode} step ${step} invalid bet ${st.currentBetSize}`);
    }
  }
});

test('runManagementModesComparison evaluates created strategies, 20,000 rounds, and enforces 1X base progression', () => {
  const createdStrategy: Strategy = {
    id: 'custom-user-pb',
    name: 'Estratégia Criada P->B',
    gameType: GameType.BACCARAT,
    isActive: true,
    rules: {
      sequencePattern: ['P', 'B'],
      predictedEntry: 'PLAYER',
      bets: [{ type: 'even_chance', target: 'player', amount: 1 }]
    },
    performance: { winRate: 0, totalEntries: 0, wins: 0, losses: 0, roi: 0, maxDrawdown: 0 }
  };

  const chrono20k: Array<'P' | 'B' | 'T'> = [];
  const seedSeq: Array<'P' | 'B' | 'T'> = ['P', 'B', 'P', 'B', 'P', 'P', 'B', 'B', 'T', 'P', 'B', 'P', 'P', 'B', 'P', 'B'];
  for (let i = 0; i < 1250; i++) {
    chrono20k.push(...seedSeq);
  }
  assert.equal(chrono20k.length, 20000);

  const history20k = makeBaccaratHistoryNewestFirst(chrono20k);

  const t0 = Date.now();
  const createdOnlySummary = runManagementModesComparison(history20k, GameType.BACCARAT, 1000, {
    strategies: [createdStrategy],
    sourceMode: 'CREATED_STRATEGIES'
  });
  const elapsedMs = Date.now() - t0;

  assert.equal(createdOnlySummary.historyCount, 20000);
  assert.equal(createdOnlySummary.stopLoss50Amount, 500);
  assert.equal(createdOnlySummary.target10Amount, 1100);
  assert.equal(createdOnlySummary.modes.length, Object.values(ManagementMode).length);
  assert.equal(createdOnlySummary.sourceMode, 'CREATED_STRATEGIES');
  assert.ok(createdOnlySummary.signalsAnalyzed > 1000, 'Should emit signals from created strategy across 20k rounds');
  assert.ok(createdOnlySummary.strategySummaries.some(s => s.id === 'custom-user-pb' && s.totalEntries > 0));
  assert.ok(elapsedMs < 3000, `20,000-round comparison should execute fast, took ${elapsedMs}ms`);

  for (const m of createdOnlySummary.modes) {
    assert.ok(m.positiveRate >= 0 && m.positiveRate <= 100);
    assert.ok(m.stopLossRate >= 0 && m.stopLossRate <= 100);
  }

  // Specific strategy filter test
  const specificSummary = runManagementModesComparison(history20k.slice(0, 400), GameType.BACCARAT, 500, {
    strategies: [createdStrategy],
    sourceMode: 'custom-user-pb'
  });
  assert.equal(specificSummary.initialBet, 5);
  assert.equal(specificSummary.stopLoss50Amount, 250);
  assert.equal(specificSummary.target10Amount, 550);
  assert.equal(specificSummary.sourceMode, 'custom-user-pb');
  assert.equal(specificSummary.modes.length, Object.values(ManagementMode).length);

  // Martingale doubles cleanly from 1X unit (2^level) purely without multiplier config
  const pureMgCfg: ManagementConfig = {
    ...defaultConfig,
    mode: ManagementMode.MARTINGALE,
    initialBet: 10,
    minChip: 10,
    levels: 100
  };
  let mgState = getInitialProgressionState(pureMgCfg, 1);
  assert.equal(mgState.currentBetSize, 10);
  mgState = updateProgressionState(mgState, false, -10, pureMgCfg, 1, undefined, 1);
  assert.equal(mgState.currentBetSize, 20);
  mgState = updateProgressionState(mgState, false, -20, pureMgCfg, 1, undefined, 1);
  assert.equal(mgState.currentBetSize, 40);
});

test('runManagementModesComparison enforces 50% Stop-Loss when losing streak hits half the bankroll', () => {
  // Always bet PLAYER on pure BANKER history -> guaranteed consecutive losses triggering 50% Stop-Loss
  const alwaysBetPlayer: Strategy = {
    id: 'always-p',
    name: 'Sempre Player',
    gameType: GameType.BACCARAT,
    isActive: true,
    rules: { predictedEntry: 'PLAYER', bets: [{ type: 'even_chance', target: 'player', amount: 1 }] },
    performance: { winRate: 0, totalEntries: 0, wins: 0, losses: 0, roi: 0, maxDrawdown: 0 }
  };
  const allBankers = makeBaccaratHistoryNewestFirst(Array(60).fill('B'));
  const summary = runManagementModesComparison(allBankers, GameType.BACCARAT, 1000, {
    strategies: [alwaysBetPlayer],
    sourceMode: 'always-p'
  });

  assert.equal(summary.stopLoss50Amount, 500);
  const mg = summary.modes.find(m => m.mode === ManagementMode.MARTINGALE);
  assert.ok(mg, 'Martingale should exist');
  assert.equal(mg.stopLossRate, 100, 'All losing sessions must stop at 50% stop-loss');
  assert.equal(mg.winRate10, 0);
  assert.equal(mg.positiveRate, 0);
});

test('useAppStore automatically syncs Mesa Baccarat insert/undo/reset and FIFO 20,000 limit with 18 Modos IA', async () => {
  const { useAppStore } = await import('../store/useAppStore');
  useAppStore.getState().resetHistory(GameType.BACCARAT);
  useAppStore.getState().resetBacktestHistory(GameType.BACCARAT);

  // 1. Insert 3 results on Mesa Baccarat
  const makeLive = (id: string, res: 'P' | 'B' | 'T', ts: number): GameResult => ({
    id,
    gameType: GameType.BACCARAT,
    result: res,
    timestamp: ts,
    sessionId: 'sess-1',
    metadata: {},
    profit: 0
  });

  useAppStore.getState().addResult(makeLive('m1', 'P', 1000));
  useAppStore.getState().addResult(makeLive('m2', 'B', 2000));
  useAppStore.getState().addResult(makeLive('m3', 'T', 3000));

  assert.equal(useAppStore.getState().historyBaccarat.length, 3);
  assert.equal(useAppStore.getState().backtestHistoryBaccarat.length, 3);
  assert.equal(useAppStore.getState().backtestHistoryBaccarat[0].id, 'm3');

  // 2. Delete last result on Mesa Baccarat -> synced removal in 18 Modos IA
  useAppStore.getState().removeLastResult(GameType.BACCARAT);
  assert.equal(useAppStore.getState().historyBaccarat.length, 2);
  assert.equal(useAppStore.getState().backtestHistoryBaccarat.length, 2);
  assert.equal(useAppStore.getState().backtestHistoryBaccarat[0].id, 'm2');

  // 3. Reset rounds on Mesa Baccarat -> historyBaccarat becomes empty, backtestHistoryBaccarat keeps accumulated results
  useAppStore.getState().resetHistory(GameType.BACCARAT);
  assert.equal(useAppStore.getState().historyBaccarat.length, 0);
  assert.equal(useAppStore.getState().backtestHistoryBaccarat.length, 2);

  // 4. Undo when Mesa Baccarat has 0 rounds must NOT erase accumulated 18 Modos IA history
  useAppStore.getState().removeLastResult(GameType.BACCARAT);
  assert.equal(useAppStore.getState().backtestHistoryBaccarat.length, 2);

  // 4b. Explicit removeLastBacktestResult deletes only the newest accumulated result (e.g., orphaned 'T')
  useAppStore.getState().addResult(makeLive('orphan-t', 'T', 3500));
  useAppStore.getState().resetHistory(GameType.BACCARAT);
  assert.equal(useAppStore.getState().historyBaccarat.length, 0);
  assert.equal(useAppStore.getState().backtestHistoryBaccarat.length, 3);
  assert.equal(useAppStore.getState().backtestHistoryBaccarat[0].result, 'T');

  const removed = useAppStore.getState().removeLastBacktestResult();
  assert.deepEqual(removed, { resultChar: 'T', remainingCount: 2 });
  assert.equal(useAppStore.getState().backtestHistoryBaccarat.length, 2);
  assert.equal(useAppStore.getState().backtestHistoryBaccarat[0].id, 'm2');
  assert.equal(useAppStore.getState().historyBaccarat.length, 0);

  // 5. Rolling 20,000 FIFO renewal: fill to 20,000, add 1 more on Mesa Baccarat -> length stays 20,000, newest at 0, oldest dropped
  const base20k: GameResult[] = [];
  for (let i = 0; i < 20000; i++) {
    base20k.push(makeLive(`bulk-${i}`, i % 2 === 0 ? 'P' : 'B', 100_000 + i));
  }
  useAppStore.getState().resetBacktestHistory(GameType.BACCARAT);
  useAppStore.getState().seedGameHistory(GameType.BACCARAT, base20k);
  assert.equal(useAppStore.getState().backtestHistoryBaccarat.length, 20000);
  assert.equal(useAppStore.getState().backtestHistoryBaccarat[19999].id, 'bulk-0');

  useAppStore.getState().addResult(makeLive('newest-20001', 'T', 500_000));
  const after20001 = useAppStore.getState().backtestHistoryBaccarat;
  assert.equal(after20001.length, 20000, 'Rolling capacity must stay capped at 20,000');
  assert.equal(after20001[0].id, 'newest-20001', 'Newest result must be at index 0');
  assert.equal(after20001.some(x => x.id === 'bulk-0'), false, 'Oldest result must be evicted when exceeding 20,000');

  // Clean store state for subsequent tests
  useAppStore.getState().resetHistory(GameType.BACCARAT);
  useAppStore.getState().resetBacktestHistory(GameType.BACCARAT);
});

test('AdaptiveSensitivity modes (auto, low, medium, high) calibrate aggressiveness and enforce positive ROI', async () => {
  const { resolveAdaptiveSensitivityProfile } = await import('./dynamicStrategyEngine');
  const { useAppStore } = await import('../store/useAppStore');

  // Rich shoe containing multiple repeating patterns across P, B and T
  const richChrono: Array<'P' | 'B' | 'T'> = [];
  const block: Array<'P' | 'B' | 'T'> = [
    'P', 'P', 'B',
    'P', 'B', 'B',
    'P', 'P', 'P', 'B',
    'B', 'B', 'P',
    'P', 'B', 'P', 'B', 'T',
    'P', 'B', 'P', 'P', 'B', 'B', 'T'
  ];
  for (let i = 0; i < 4; i++) {
    richChrono.push(...block);
  }
  // Inject a deliberate ~50% split pattern [T, B, T] -> alternating P/B outcomes (negative ROI for Banker 0.95:1)
  richChrono.push('T', 'B', 'T', 'B', 'T', 'B', 'T', 'P', 'T', 'B', 'T', 'B', 'T', 'P');

  const richHistory = makeBaccaratHistoryNewestFirst(richChrono);

  const lowRes = dynamicStrategyEngine.analyzeAndGenerateStrategies(richHistory, [], GameType.BACCARAT, defaultConfig, 70, 'low');
  const medRes = dynamicStrategyEngine.analyzeAndGenerateStrategies(richHistory, [], GameType.BACCARAT, defaultConfig, 70, 'medium');
  const highRes = dynamicStrategyEngine.analyzeAndGenerateStrategies(richHistory, [], GameType.BACCARAT, defaultConfig, 70, 'high');
  const autoRes = dynamicStrategyEngine.analyzeAndGenerateStrategies(richHistory, [], GameType.BACCARAT, defaultConfig, 70, 'auto');

  assert.equal(lowRes.appliedSensitivityProfile?.requestedMode, 'low');
  assert.equal(medRes.appliedSensitivityProfile?.requestedMode, 'medium');
  assert.equal(highRes.appliedSensitivityProfile?.requestedMode, 'high');
  assert.equal(autoRes.appliedSensitivityProfile?.requestedMode, 'auto');

  // Alta must allow at least as many or more strategies than Baixa
  assert.ok(highRes.newStrategies.length >= lowRes.newStrategies.length, `Expected high (${highRes.newStrategies.length}) >= low (${lowRes.newStrategies.length})`);
  // Auto dynamically expands on rich shoes to capture abundant profitable strategies
  assert.ok(autoRes.newStrategies.length >= lowRes.newStrategies.length, `Expected auto (${autoRes.newStrategies.length}) >= low (${lowRes.newStrategies.length})`);
  assert.ok(autoRes.newStrategies.length > 0, 'Auto mode must generate profitable assertive strategies');

  // Every generated adaptive strategy in ALL sensitivity modes must have strictly positive ROI (> 0)
  for (const res of [lowRes, medRes, highRes, autoRes]) {
    for (const strat of res.newStrategies) {
      assert.ok(strat.performance.roi > 0, `Strategy ${strat.name} must have ROI > 0, got ${strat.performance.roi}`);
      assert.ok(strat.performance.winRate >= (res.appliedSensitivityProfile?.tieMinWinRate ?? 0));
    }
  }

  // Profile resolution checks
  const autoDeepProfile = resolveAdaptiveSensitivityProfile('auto', 100, true, 70);
  assert.equal(autoDeepProfile.resolvedMode, 'high');
  assert.ok(autoDeepProfile.pbMinRoi > 0);

  // Store default & persistence behavior
  assert.equal(useAppStore.getState().settings.adaptiveSensitivity, 'auto');
  useAppStore.getState().updateSettings({ adaptiveSensitivity: 'high' });
  assert.equal(useAppStore.getState().settings.adaptiveSensitivity, 'high');
  useAppStore.getState().updateSettings({ adaptiveSensitivity: 'low' });
  assert.equal(useAppStore.getState().settings.adaptiveSensitivity, 'low');
  // Invalid value falls back safely to 'auto'
  useAppStore.getState().updateSettings({ adaptiveSensitivity: 'invalid' as any });
  assert.equal(useAppStore.getState().settings.adaptiveSensitivity, 'auto');
});

test('baccaratPatternMiningEngine ROI, statsEngine normalization, trendAnalysisEngine, and large mined-strategy comparison run fast and accurately', async () => {
  const {
    convertMinedPatternsToStrategies,
    evaluateMinedPatternTrigger,
    getInitialMinedBaccaratStrategies
  } = await import('./baccaratPatternMiningEngine');
  const { findMostProbableEntry } = await import('./statsEngine');
  const { trendAnalysisEngine } = await import('./trendAnalysisEngine');

  // 1. convertMinedPatternsToStrategies uses actual entry payout (1.0 Player vs 0.95 Banker vs 8 Tie)
  const sampleMined = [
    {
      id: 'test-player',
      name: 'Player Test',
      roadSource: 'big_road' as const,
      roadSourceLabel: 'Grande Estrada',
      description: 'desc',
      predictedEntry: 'PLAYER' as const,
      totalOccurrences: 11,
      wins: 8,
      losses: 2,
      ties: 1,
      assertiveness: 80,
      confidence: 80,
      isActive: true,
      ruleCode: 'test-player',
      triggerCondition: () => 'PLAYER' as const
    },
    {
      id: 'test-banker',
      name: 'Banker Test',
      roadSource: 'big_road' as const,
      roadSourceLabel: 'Grande Estrada',
      description: 'desc',
      predictedEntry: 'BANKER' as const,
      totalOccurrences: 10,
      wins: 8,
      losses: 2,
      ties: 0,
      assertiveness: 80,
      confidence: 80,
      isActive: true,
      ruleCode: 'test-banker',
      triggerCondition: () => 'BANKER' as const
    },
    {
      id: 'test-tie',
      name: 'Tie Test',
      roadSource: 'bead_plate' as const,
      roadSourceLabel: 'Bead Plate',
      description: 'desc',
      predictedEntry: 'TIE' as const,
      totalOccurrences: 10,
      wins: 2,
      losses: 8,
      ties: 0,
      assertiveness: 20,
      confidence: 20,
      isActive: true,
      ruleCode: 'test-tie',
      triggerCondition: () => 'TIE' as const
    }
  ];
  const converted = convertMinedPatternsToStrategies(sampleMined);
  // Player: (8 * 1 - 2) / 10 = 60.0%
  assert.equal(converted.find(s => s.id === 'mined-baccarat-test-player')?.performance.roi, 60);
  // Banker: (8 * 0.95 - 2) / 10 = 56.0%
  assert.equal(converted.find(s => s.id === 'mined-baccarat-test-banker')?.performance.roi, 56);
  // Tie (skipped by >= 40 filter when totalOccurrences >= 5; check with < 5 occurrences)
  const lowSampleTie = convertMinedPatternsToStrategies([{ ...sampleMined[2], totalOccurrences: 4, wins: 1, losses: 3, assertiveness: 25 }]);
  // Tie: (1 * 8 - 3) / 4 = +125.0%
  assert.equal(lowSampleTie[0].performance.roi, 125);

  // 2. evaluateMinedPatternTrigger detects dragon banker & ping-pong cleanly
  const dragonBankerHist = makeBaccaratHistoryNewestFirst(['P', 'B', 'B', 'B']);
  assert.equal(evaluateMinedPatternTrigger('bigroad_dragon_banker', dragonBankerHist), 'BANKER');
  const pingPongHist = makeBaccaratHistoryNewestFirst(['P', 'B', 'P', 'B']);
  assert.equal(evaluateMinedPatternTrigger('bigroad_ping_pong', pingPongHist), 'PLAYER');

  // 3. findMostProbableEntry normalizes full labels ('PLAYER'/'BANKER')
  const fullLabelHist: GameResult[] = ['BANKER', 'BANKER', 'BANKER', 'BANKER', 'PLAYER'].map((res, idx) => ({
    id: `fl-${idx}`,
    gameType: GameType.BACCARAT,
    result: res,
    timestamp: 1_700_000_000_000 + (5 - idx) * 1000,
    sessionId: 'norm-sess',
    metadata: {}
  }));
  const prob = findMostProbableEntry(fullLabelHist, GameType.BACCARAT);
  assert.ok(prob, 'findMostProbableEntry must detect dominance on full string labels');
  assert.equal(prob?.entry, 'BANKER');

  const altLabelHist: GameResult[] = ['BANKER', 'PLAYER', 'BANKER', 'PLAYER', 'BANKER'].map((res, idx) => ({
    id: `alt-${idx}`,
    gameType: GameType.BACCARAT,
    result: res,
    timestamp: 1_700_000_000_000 + (5 - idx) * 1000,
    sessionId: 'norm-sess',
    metadata: {}
  }));
  const altProb = findMostProbableEntry(altLabelHist, GameType.BACCARAT);
  assert.ok(altProb, 'findMostProbableEntry must detect alternation on full string labels');
  assert.equal(altProb?.entry, 'PLAYER');

  // 4. trendAnalysisEngine returns consistent trends on newest-first history
  const trendHist = makeBaccaratHistoryNewestFirst(['P', 'P', 'P', 'B', 'B', 'P', 'B', 'B', 'B', 'B']);
  const trends = trendAnalysisEngine.getBaccaratTrends(trendHist);
  assert.ok(trends.mostAssertive, 'Should detect a mostAssertive trend');

  // 5. Fast 5,000-round comparison WITH ALL 13 mined Baccarat strategies active
  const allMinedStrategies = getInitialMinedBaccaratStrategies();
  const block5k: Array<'P' | 'B' | 'T'> = ['P', 'B', 'P', 'B', 'P', 'P', 'B', 'B', 'T', 'P', 'B', 'P', 'P', 'B', 'P', 'B', 'B', 'B', 'P', 'T'];
  const chrono5k: Array<'P' | 'B' | 'T'> = [];
  for (let i = 0; i < 250; i++) chrono5k.push(...block5k);
  const hist5k = makeBaccaratHistoryNewestFirst(chrono5k);

  const t0 = Date.now();
  const summary5k = runManagementModesComparison(hist5k, GameType.BACCARAT, 1000, {
    strategies: allMinedStrategies,
    sourceMode: 'COMBINED'
  });
  const elapsedMs = Date.now() - t0;
  assert.equal(summary5k.historyCount, 5000);
  assert.equal(summary5k.modes.length, Object.values(ManagementMode).length);
  assert.ok(summary5k.strategySummaries.length > 0, 'Mined strategies should record occurrences');
  assert.ok(elapsedMs < 3000, `5,000-round comparison with all mined road strategies must stay fast, took ${elapsedMs}ms`);
});

test('StrategyBaseSummary calculates exact payout ROI and identifies bestManagementMode per strategy', () => {
  const alwaysPlayer: Strategy = {
    id: 'test-roi-player',
    name: 'Sempre Player (ROI)',
    gameType: GameType.BACCARAT,
    isActive: true,
    rules: { predictedEntry: 'PLAYER', bets: [{ type: 'even_chance', target: 'player', amount: 1 }] },
    performance: { winRate: 0, totalEntries: 0, wins: 0, losses: 0, roi: 0, maxDrawdown: 0 }
  };
  const alwaysBanker: Strategy = {
    id: 'test-roi-banker',
    name: 'Sempre Banker (ROI)',
    gameType: GameType.BACCARAT,
    isActive: true,
    rules: { predictedEntry: 'BANKER', bets: [{ type: 'even_chance', target: 'banker', amount: 1 }] },
    performance: { winRate: 0, totalEntries: 0, wins: 0, losses: 0, roi: 0, maxDrawdown: 0 }
  };

  // First 2 rounds skipped for online evaluation (i >= 2); remaining 10 rounds: 8P, 2B
  const chrono: Array<'P' | 'B' | 'T'> = ['P', 'B', 'P', 'P', 'P', 'P', 'P', 'P', 'P', 'P', 'B', 'B'];
  const history = makeBaccaratHistoryNewestFirst(chrono);

  const summary = runManagementModesComparison(history, GameType.BACCARAT, 1000, {
    strategies: [alwaysPlayer, alwaysBanker],
    sourceMode: 'COMBINED'
  });

  const pSum = summary.strategySummaries.find(s => s.id === 'test-roi-player');
  const bSum = summary.strategySummaries.find(s => s.id === 'test-roi-banker');

  assert.ok(pSum, 'Player summary must exist');
  assert.ok(bSum, 'Banker summary must exist');

  // Player: 8 wins * 1.0 - 2 losses = +6 units over 10 decisive -> +60.0% ROI
  assert.equal(pSum.winRate, 80);
  assert.equal(pSum.roi, 60);
  assert.ok(pSum.bestManagementMode, 'Player strategy must have a ranked bestManagementMode');
  assert.ok(pSum.bestManagementLabel && pSum.bestManagementLabel.length > 0);

  // Banker: 2 wins * 0.95 - 8 losses = -6.1 units over 10 decisive -> -61.0% ROI
  assert.equal(bSum.winRate, 20);
  assert.equal(bSum.roi, -61);
  assert.ok(bSum.bestManagementMode, 'Banker strategy must have a ranked bestManagementMode');
});

test('Incremental mineBaccaratPatterns, shared-snapshot findStrategySignalsSync, atomic addResult, and coalescedStorage', async () => {
  const { mineBaccaratPatterns, getInitialMinedBaccaratStrategies } = await import('./baccaratPatternMiningEngine');
  const { useAppStore } = await import('../store/useAppStore');
  const { createCoalescedStorage, flushCoalescedStorage } = await import('../utils/safeStorage');

  // 1. Mixed 300-round P/B/T history with ties and streaks -> fast mining & signal check
  const sampleBlock: Array<'P' | 'B' | 'T'> = [
    'P', 'P', 'P', 'B', 'T', 'B', 'B', 'P', 'B', 'P',
    'B', 'B', 'B', 'B', 'P', 'P', 'T', 'B', 'P', 'P'
  ];
  const chrono300: Array<'P' | 'B' | 'T'> = [];
  for (let i = 0; i < 15; i++) chrono300.push(...sampleBlock);
  const hist300 = makeBaccaratHistoryNewestFirst(chrono300);

  const tMine0 = Date.now();
  const mined = mineBaccaratPatterns(hist300, 50);
  const mineElapsed = Date.now() - tMine0;
  assert.equal(mined.length, 13, 'All 13 mined candidate patterns should be evaluated');
  assert.ok(mineElapsed < 50, `Incremental mineBaccaratPatterns(300) should run fast, took ${mineElapsed}ms`);

  const allMinedStrats = getInitialMinedBaccaratStrategies();
  const tSig0 = Date.now();
  const sigs = strategyEngine.findStrategySignalsSync(allMinedStrats, hist300, GameType.BACCARAT, 50);
  const sigElapsed = Date.now() - tSig0;
  assert.ok(Array.isArray(sigs), 'Signals array should be returned');
  assert.ok(sigElapsed < 30, `Shared-snapshot findStrategySignalsSync should run fast, took ${sigElapsed}ms`);

  // 2. Atomic addResult with bankrollBalance option
  useAppStore.getState().resetHistory(GameType.BACCARAT);
  useAppStore.getState().resetBacktestHistory(GameType.BACCARAT);
  const startBal = useAppStore.getState().bankrollBaccarat.balance;
  useAppStore.getState().addResult(
    {
      id: 'atomic-1',
      gameType: GameType.BACCARAT,
      result: 'P',
      timestamp: 9_000_000,
      sessionId: 'sess-atomic',
      metadata: { betTarget: 'PLAYER', betSize: 10 },
      profit: 10,
      isWin: true,
      betSize: 10
    },
    { bankrollBalance: Number((startBal + 10).toFixed(2)) }
  );
  assert.equal(useAppStore.getState().historyBaccarat[0].id, 'atomic-1');
  assert.equal(useAppStore.getState().bankrollBaccarat.balance, Number((startBal + 10).toFixed(2)));
  useAppStore.getState().resetHistory(GameType.BACCARAT);
  useAppStore.getState().resetBacktestHistory(GameType.BACCARAT);

  // 3. Coalesced storage read-your-writes & flush behavior (including simulated browser window timer mode)
  const mem = new Map<string, string>();
  const fakeBase = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, v); },
    removeItem: (k: string) => { mem.delete(k); }
  };
  const syncCoalesced = createCoalescedStorage(fakeBase, 200);
  syncCoalesced.setItem('k1', 'v1');
  assert.equal(syncCoalesced.getItem('k1'), 'v1');

  // Simulate browser window presence to verify buffering + flushCoalescedStorage
  const origWindow = (globalThis as any).window;
  try {
    (globalThis as any).window = { addEventListener: () => {} };
    const asyncCoalesced = createCoalescedStorage(fakeBase, 5000);
    asyncCoalesced.setItem('k2', 'pending-val');
    assert.equal(asyncCoalesced.getItem('k2'), 'pending-val', 'Should read buffered value immediately before flush');
    assert.equal(mem.has('k2'), false, 'Should defer underlying setItem until flush');
    flushCoalescedStorage();
    assert.equal(mem.get('k2'), 'pending-val', 'flushCoalescedStorage must flush pending writes synchronously');
  } finally {
    if (origWindow === undefined) {
      delete (globalThis as any).window;
    } else {
      (globalThis as any).window = origWindow;
    }
  }
});

test('runManagementModesComparison handles 20,000 rounds + 75 active strategies fast and matches async wrapper', async () => {
  const outcomes20k: Array<'P' | 'B' | 'T'> = [];
  const pattern: Array<'P' | 'B' | 'T'> = ['P', 'P', 'B', 'P', 'B', 'T', 'B', 'B', 'P', 'B'];
  for (let i = 0; i < 20_000; i++) {
    outcomes20k.push(pattern[(i + Math.floor(i / 7)) % pattern.length]);
  }
  const history20k = makeBaccaratHistoryNewestFirst(outcomes20k);

  const strategies75: Strategy[] = [];
  for (let i = 0; i < 75; i++) {
    const seqLen = 2 + (i % 4);
    const seq: Array<'P' | 'B' | 'T'> = [];
    for (let k = 0; k < seqLen; k++) {
      seq.push((i + k) % 2 === 0 ? 'P' : 'B');
    }
    strategies75.push({
      id: `perf_strat_${i}`,
      name: `Perf Strat ${i}`,
      gameType: GameType.BACCARAT,
      isActive: true,
      isSystem: i < 15,
      rules: {
        sequencePattern: seq,
        predictedEntry: i % 3 === 0 ? 'BANKER' : 'PLAYER'
      },
      performance: {
        winRate: 0,
        totalEntries: 0,
        wins: 0,
        losses: 0,
        roi: 0,
        maxDrawdown: 0
      }
    });
  }

  const t0 = Date.now();
  const syncSummary = runManagementModesComparison(history20k, GameType.BACCARAT, 1000, {
    strategies: strategies75,
    sourceMode: 'COMBINED'
  });
  const elapsedMs = Date.now() - t0;

  assert.equal(syncSummary.modes.length, Object.values(ManagementMode).length, 'Should evaluate all management modes');
  assert.ok(syncSummary.bestOverallMode, 'Should pick a best overall management mode');
  assert.ok(
    Array.isArray(syncSummary.strategySummaries) && syncSummary.strategySummaries.length > 0,
    'Should populate strategySummaries'
  );
  assert.ok(elapsedMs < 1500, `20k + 75 strategies comparison should run under 1500ms, took ${elapsedMs}ms`);

  const asyncSummary = await runManagementModesComparisonAsync(
    history20k.slice(0, 600),
    GameType.BACCARAT,
    1000,
    { strategies: strategies75.slice(0, 20), sourceMode: 'COMBINED' }
  );
  const syncSliceSummary = runManagementModesComparison(
    history20k.slice(0, 600),
    GameType.BACCARAT,
    1000,
    { strategies: strategies75.slice(0, 20), sourceMode: 'COMBINED' }
  );
  assert.deepEqual(asyncSummary, syncSliceSummary, 'Async wrapper must produce deep-equal comparison output');
});

test('getDynamicBetAndState preserves exact progression math across negative/positive/labouchere modes', () => {
  const outcomes: Array<{ res: 'P' | 'B' | 'T'; isWin?: boolean; profit?: number }> = [
    { res: 'P', isWin: false, profit: -10 },
    { res: 'B', isWin: false, profit: -20 },
    { res: 'T', isWin: undefined, profit: 0 },
    { res: 'P', isWin: false, profit: -30 },
    { res: 'B', isWin: true, profit: 50 },
    { res: 'P', isWin: false, profit: -10 },
    { res: 'B', isWin: false, profit: -10 }
  ];
  // Newest-first order expected by getDynamicBetAndState
  const historyNewestFirst: GameResult[] = [...outcomes].reverse().map((item, idx) => ({
    id: `dyn-${idx}`,
    gameType: GameType.BACCARAT,
    result: item.res,
    timestamp: 5_000_000 + (outcomes.length - idx) * 1000,
    sessionId: 'dyn-test',
    metadata: {},
    isWin: item.isWin,
    profit: item.profit
  }));

  const modesToVerify = [
    ManagementMode.MARTINGALE,
    ManagementMode.FIBONACCI,
    ManagementMode.PADOVAN,
    ManagementMode.STAR_2_2,
    ManagementMode.STAR_2_0,
    ManagementMode.LABOUCHERE
  ];

  for (const mode of modesToVerify) {
    const cfg: ManagementConfig = {
      mode,
      profile: RiskProfile.MODERATE,
      initialBet: 10,
      levels: 6,
      gameTarget: GameType.BACCARAT
    };

    const actual = getDynamicBetAndState(historyNewestFirst, cfg, 1);

    // Reference chronological replay using initialChip = 10
    let expected = getInitialProgressionState(cfg, 1);
    if (mode !== ManagementMode.LABOUCHERE && mode !== ManagementMode.KELLY_CRITERION) {
      expected.currentBetSize = 10;
    }
    expected.sequenceBaseBet = 10;
    for (const item of outcomes) {
      if (item.isWin === undefined) continue;
      expected = updateProgressionState(expected, item.isWin, item.profit, cfg, 1, 10);
    }

    assert.equal(actual.currentBetSize, expected.currentBetSize, `${mode} bet size mismatch`);
    assert.equal(actual.currentLevel, expected.currentLevel, `${mode} level mismatch`);
    assert.equal(actual.fibIndex, expected.fibIndex, `${mode} fibIndex mismatch`);
    assert.deepEqual(actual.labouchereList, expected.labouchereList, `${mode} labouchereList mismatch`);
  }
});

test('18 Modos IA adapts operational parameters and simulation results to bankroll size and real table minimum chip', async () => {
  const p100 = resolveBankrollOperationalProfile(100, { tableMinChip: 5, adaptToBankroll: true });
  const p500 = resolveBankrollOperationalProfile(500, { tableMinChip: 5, adaptToBankroll: true });
  const p1000 = resolveBankrollOperationalProfile(1000, { tableMinChip: 5, adaptToBankroll: true });
  const p5000 = resolveBankrollOperationalProfile(5000, { tableMinChip: 5, adaptToBankroll: true });

  // R$ 100 on a R$ 5 table is chip-constrained (5% per entry), shorter recovery cap (N4), +15% target, -35% stop
  assert.equal(p100.tierId, 'micro');
  assert.equal(p100.initialBet, 5);
  assert.equal(p100.effectiveEntryPct, 5);
  assert.equal(p100.isChipConstrained, true);
  assert.equal(p100.targetPct, 15);
  assert.equal(p100.stopLossPct, 35);
  assert.equal(p100.maxRecoveryLevels, 4);

  // R$ 500 on a R$ 5 table gets 1% entry, +10% target, -45% stop, N6 cap
  assert.equal(p500.tierId, 'mid');
  assert.equal(p500.initialBet, 5);
  assert.equal(p500.effectiveEntryPct, 1);
  assert.equal(p500.isChipConstrained, false);
  assert.equal(p500.targetPct, 10);
  assert.equal(p500.stopLossPct, 45);
  assert.equal(p500.maxRecoveryLevels, 6);

  // R$ 1.000 on R$ 1 table enters at R$ 8 (0.8%), +8% target, -30% stop, N8 cap
  const p1000Chip1 = resolveBankrollOperationalProfile(1000, { tableMinChip: 1, adaptToBankroll: true });
  assert.equal(p1000Chip1.tierId, 'solid');
  assert.equal(p1000Chip1.initialBet, 8);
  assert.equal(p1000Chip1.targetPct, 8);
  assert.equal(p1000Chip1.stopLossPct, 30);
  assert.equal(p1000Chip1.maxRecoveryLevels, 8);

  // R$ 5.000 on R$ 5 table enters conservatively at R$ 25 (0.5%), +5% target, -20% stop, N10 cap
  assert.equal(p5000.tierId, 'high');
  assert.equal(p5000.initialBet, 25);
  assert.equal(p5000.effectiveEntryPct, 0.5);
  assert.equal(p5000.targetPct, 5);
  assert.equal(p5000.stopLossPct, 20);
  assert.equal(p5000.maxRecoveryLevels, 10);
  assert.equal(p1000.tierId, 'solid');

  // Verify live 18-mode simulator produces distinct rankings/metrics across bankroll tiers
  const seq: Array<'P' | 'B' | 'T'> = ['P', 'B', 'P', 'P', 'B', 'P', 'B', 'B', 'P', 'B', 'P', 'P', 'B', 'T', 'B', 'P'];
  const chrono: Array<'P' | 'B' | 'T'> = [];
  for (let i = 0; i < 40; i++) chrono.push(...seq);
  const hist = makeBaccaratHistoryNewestFirst(chrono);

  const sim100 = runManagementModesComparison(hist, GameType.BACCARAT, 100, {
    tableMinChip: 5,
    adaptToBankroll: true
  });
  const sim1000 = runManagementModesComparison(hist, GameType.BACCARAT, 1000, {
    tableMinChip: 5,
    adaptToBankroll: true
  });
  const sim5000 = runManagementModesComparison(hist, GameType.BACCARAT, 5000, {
    tableMinChip: 5,
    adaptToBankroll: true
  });

  assert.equal(sim100.operationalProfile.tierId, 'micro');
  assert.equal(sim1000.operationalProfile.tierId, 'solid');
  assert.equal(sim5000.operationalProfile.tierId, 'high');

  const mg100 = sim100.modes.find(m => m.mode === ManagementMode.MARTINGALE)!;
  const mg5000 = sim5000.modes.find(m => m.mode === ManagementMode.MARTINGALE)!;
  assert.notDeepEqual(
    { wr: mg100.winRate10, sl: mg100.stopLossRate, dd: mg100.maxDrawdownPct, rec: mg100.maxRecoveryLevel },
    { wr: mg5000.winRate10, sl: mg5000.stopLossRate, dd: mg5000.maxDrawdownPct, rec: mg5000.maxRecoveryLevel },
    'R$ 100 on R$ 5 table and R$ 5.000 must behave differently across progression metrics'
  );

  const asyncSim100 = await runManagementModesComparisonAsync(hist, GameType.BACCARAT, 100, {
    tableMinChip: 5,
    adaptToBankroll: true
  });
  assert.deepEqual(asyncSim100, sim100, 'Async worker wrapper must forward tableMinChip and adaptToBankroll identically');
});

test('Auto day transition never erases today first round (T/P/B) from Mesa Baccarat and stays synced with 18 Modos IA', async () => {
  const { useAppStore } = await import('../store/useAppStore');

  useAppStore.getState().resetHistory(GameType.BACCARAT);
  useAppStore.getState().resetBacktestHistory(GameType.BACCARAT);

  const now = Date.now();
  const yesterdayStr = new Date(now - 24 * 60 * 60 * 1000).toLocaleDateString('sv-SE');
  const todayStr = new Date(now).toLocaleDateString('sv-SE');

  // Simulate stale activeOperationalDateBaccarat from previous day + adding today's first result 'T'
  useAppStore.setState({ activeOperationalDateBaccarat: yesterdayStr });
  useAppStore.getState().addResult({
    id: 'today-first-t',
    gameType: GameType.BACCARAT,
    result: 'T',
    timestamp: now,
    sessionId: 'test-sess',
    metadata: {},
    profit: 0
  });

  await useAppStore.getState().checkAndTriggerAutoDayTransition(GameType.BACCARAT);

  const afterCheck = useAppStore.getState();
  assert.equal(afterCheck.activeOperationalDateBaccarat, todayStr, 'Operational date should advance to today');
  assert.equal(afterCheck.historyBaccarat.length, 1, 'First round T added today must remain on Mesa Baccarat');
  assert.equal(afterCheck.historyBaccarat[0].result, 'T');
  assert.equal(afterCheck.backtestHistoryBaccarat.length, 1, 'First round T must also appear in 18 Modos IA collector');
  assert.equal(afterCheck.backtestHistoryBaccarat[0].result, 'T');

  // Verify roadmaps represent initial Tie ('T') immediately on both Bead Plate and Big Road
  const bead = buildBeadPlate([{ result: 'T' }], 6, 13);
  assert.equal(bead.grid[0][0], 'T');
  const bigBefore = buildBigRoad([{ result: 'T' }], 6);
  assert.equal(bigBefore.cells.length, 0);
  assert.equal(bigBefore.pendingTiesAtStart, 1);

  const bigAfter = buildBigRoad([{ result: 'T' }, { result: 'B' }], 6);
  assert.equal(bigAfter.cells.length, 1);
  assert.equal(bigAfter.cells[0].winner, 'B');
  assert.equal(bigAfter.cells[0].tieCount, 1);
  assert.equal(bigAfter.pendingTiesAtStart, 0);

  // Also test stale previous-day round + today's round preserves today's round while archiving yesterday's
  useAppStore.getState().resetHistory(GameType.BACCARAT);
  useAppStore.getState().resetBacktestHistory(GameType.BACCARAT);
  useAppStore.setState({ activeOperationalDateBaccarat: yesterdayStr });
  useAppStore.getState().addResult({
    id: 'yesterday-p',
    gameType: GameType.BACCARAT,
    result: 'P',
    timestamp: now - 36 * 60 * 60 * 1000,
    sessionId: 'test-sess',
    metadata: {},
    profit: 10
  });
  useAppStore.getState().addResult({
    id: 'today-b',
    gameType: GameType.BACCARAT,
    result: 'B',
    timestamp: now,
    sessionId: 'test-sess',
    metadata: {},
    profit: 0
  });

  await useAppStore.getState().checkAndTriggerAutoDayTransition(GameType.BACCARAT);
  const afterMixed = useAppStore.getState();
  assert.equal(afterMixed.activeOperationalDateBaccarat, todayStr);
  assert.equal(afterMixed.historyBaccarat.length, 1, 'Only previous-day round should be archived; today round stays');
  assert.equal(afterMixed.historyBaccarat[0].id, 'today-b');

  useAppStore.getState().resetHistory(GameType.BACCARAT);
  useAppStore.getState().resetBacktestHistory(GameType.BACCARAT);
});

test('seedBacktestHistory imports exclusively into 18 Modos IA without altering Mesa Baccarat roadmaps, and live operating continues collecting', async () => {
  const { useAppStore } = await import('../store/useAppStore');

  useAppStore.getState().resetHistory(GameType.BACCARAT);
  useAppStore.getState().resetBacktestHistory(GameType.BACCARAT);

  const now = Date.now();
  // Add 1 real Mesa Baccarat result first
  useAppStore.getState().addResult({
    id: 'mesa-live-1',
    gameType: GameType.BACCARAT,
    result: 'P',
    timestamp: now,
    sessionId: 'live-mesa',
    metadata: {},
    profit: 0
  });

  // Bulk import 30 historical rounds into 18 Modos IA only
  const imported: GameResult[] = Array.from({ length: 30 }, (_, idx) => ({
    id: `bulk-imp-${idx}`,
    gameType: GameType.BACCARAT,
    result: idx % 3 === 0 ? 'B' : (idx % 5 === 0 ? 'T' : 'P'),
    timestamp: now - (30 - idx) * 1000,
    sessionId: 'bulk-import',
    metadata: {}
  }));

  useAppStore.getState().seedBacktestHistory(imported);

  const afterImport = useAppStore.getState();
  assert.equal(afterImport.historyBaccarat.length, 1, 'Mesa Baccarat history must remain untouched by 18 Modos IA bulk import');
  assert.equal(afterImport.historyBaccarat[0].id, 'mesa-live-1');
  assert.equal(afterImport.backtestHistoryBaccarat.length, 31, '18 Modos IA collector must contain live + imported rounds');

  // Continuing to operate live on Mesa Baccarat must add to both Mesa and 18 Modos IA
  useAppStore.getState().addResult({
    id: 'mesa-live-2',
    gameType: GameType.BACCARAT,
    result: 'B',
    timestamp: now + 5000,
    sessionId: 'live-mesa',
    metadata: {},
    profit: 10
  });

  const afterLiveClick = useAppStore.getState();
  assert.equal(afterLiveClick.historyBaccarat.length, 2, 'Live operating must keep adding to Mesa Baccarat');
  assert.equal(afterLiveClick.historyBaccarat[0].id, 'mesa-live-2');
  assert.equal(afterLiveClick.backtestHistoryBaccarat.length, 32, 'Live operating must continue collecting into 18 Modos IA');
  assert.equal(afterLiveClick.backtestHistoryBaccarat[0].id, 'mesa-live-2');

  // Auto-Pause Stop Win and Stop Loss defaults must be false (only lock when explicitly enabled in Settings)
  assert.equal(afterLiveClick.settings.autoPauseStopWin, false);
  assert.equal(afterLiveClick.settings.autoPauseStopLoss, false);
  assert.equal(afterLiveClick.settings.autoPauseEnabled, false);

  useAppStore.getState().resetHistory(GameType.BACCARAT);
  useAppStore.getState().resetBacktestHistory(GameType.BACCARAT);
});

test('resetBacktestHistory clears only 18 Modos IA collector and storage without resetting live Mesa Baccarat balance or roadmaps', async () => {
  const mem = new Map<string, string>();
  const origLocalStorage = (globalThis as any).localStorage;
  (globalThis as any).localStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, String(v)); },
    removeItem: (k: string) => { mem.delete(k); },
    clear: () => { mem.clear(); },
    key: (i: number) => Array.from(mem.keys())[i] ?? null,
    get length() { return mem.size; }
  };

  try {
    const { useAppStore } = await import('../store/useAppStore');
    const { safeStorage } = await import('../utils/safeStorage');

    useAppStore.getState().resetHistory(GameType.BACCARAT);
    useAppStore.getState().resetBacktestHistory(GameType.BACCARAT);

    const now = Date.now();
    const initialBal = useAppStore.getState().bankrollBaccarat.initialBalance || 1000;
    const targetLiveBal = Number((initialBal - 25).toFixed(2));

    useAppStore.getState().addResult(
      {
        id: 'live-preserve-1',
        gameType: GameType.BACCARAT,
        result: 'B',
        timestamp: now,
        sessionId: 'live-sess',
        metadata: { betTarget: 'PLAYER', betSize: 25 },
        isWin: false,
        profit: -25,
        betSize: 25
      },
      { bankrollBalance: targetLiveBal }
    );

    // Import extra rounds into 18 Modos IA collector (flushes casino-ai-backtest-history-v1 synchronously)
    const bulk: GameResult[] = Array.from({ length: 20 }, (_, i) => ({
      id: `imp-clear-${i}`,
      gameType: GameType.BACCARAT,
      result: i % 2 === 0 ? 'P' : 'B',
      timestamp: now - (20 - i) * 1000,
      sessionId: 'bulk-import',
      metadata: {}
    }));
    useAppStore.getState().seedBacktestHistory(bulk);

    assert.equal(useAppStore.getState().backtestHistoryBaccarat.length, 21);
    assert.ok(safeStorage.getItem('casino-ai-backtest-history-v1'), '20k collector storage should exist before clear');

    // Clear 18 Modos IA base
    useAppStore.getState().resetBacktestHistory(GameType.BACCARAT);

    const afterClear = useAppStore.getState();
    assert.equal(afterClear.backtestHistoryBaccarat.length, 0, '18 Modos IA collector must be emptied');
    assert.equal(safeStorage.getItem('casino-ai-backtest-history-v1'), null, '20k collector storage must be removed immediately');
    assert.equal(afterClear.bankrollBaccarat.balance, targetLiveBal, 'Mesa Baccarat balance must NOT be reset when clearing 18 Modos IA');
    assert.equal(afterClear.historyBaccarat.length, 1, 'Mesa Baccarat live rounds must remain intact');
    assert.equal(afterClear.historyBaccarat[0].id, 'live-preserve-1');

    useAppStore.getState().resetHistory(GameType.BACCARAT);
    useAppStore.getState().resetBacktestHistory(GameType.BACCARAT);
  } finally {
    if (origLocalStorage === undefined) {
      delete (globalThis as any).localStorage;
    } else {
      (globalThis as any).localStorage = origLocalStorage;
    }
  }
});

test('resolveAdaptiveSensitivityProfile and dynamicStrategyEngine enforce minSamplesOverride', () => {
  const profileLowSamples = resolveAdaptiveSensitivityProfile('high', 50, false, 55, 1);
  assert.equal(profileLowSamples.minSamplesShort, 2);
  assert.equal(profileLowSamples.minSamplesLong, 2);
  assert.ok(!profileLowSamples.summaryLabel.includes('Amostragem'));

  const profileStrictSamples = resolveAdaptiveSensitivityProfile('high', 50, false, 55, 6);
  assert.equal(profileStrictSamples.minSamplesShort, 6);
  assert.equal(profileStrictSamples.minSamplesLong, 6);
  assert.ok(profileStrictSamples.summaryLabel.includes('Amostragem ≥6'));

  // Clamping boundaries
  const profileMaxClamped = resolveAdaptiveSensitivityProfile('auto', 100, false, undefined, 99999);
  assert.equal(profileMaxClamped.minSamplesShort, 5000);
  assert.equal(profileMaxClamped.minSamplesLong, 5000);

  // Build deterministic history where P-P -> B occurs 3 times with 100% win rate
  // With minSamplesOverride=2 it should be discovered; with minSamplesOverride=5 it must be filtered out
  const outcomes: Array<'P' | 'B'> = [
    'P', 'P', 'B',
    'B', 'B', 'P',
    'P', 'P', 'B',
    'B', 'P', 'B',
    'P', 'P', 'B',
    'B', 'B', 'P'
  ];
  const now = Date.now();
  // Seed newest-first (app convention), engine reverses to chronological
  const historyNewestFirst: GameResult[] = [...outcomes].reverse().map((res, idx) => ({
    id: `min-samp-${idx}`,
    gameType: GameType.BACCARAT,
    result: res,
    timestamp: now - idx * 1000,
    sessionId: 'test-min-samples',
    metadata: {}
  }));

  const resAllow3 = dynamicStrategyEngine.analyzeAndGenerateStrategies(
    historyNewestFirst,
    [],
    GameType.BACCARAT,
    defaultConfig,
    55,
    'high',
    2
  );
  const foundPP = resAllow3.newStrategies.find(
    s => Array.isArray(s.rules?.sequencePattern) &&
      s.rules.sequencePattern.join('-') === 'P-P' &&
      s.rules.predictedEntry === 'BANKER'
  );
  assert.ok(foundPP, 'Pattern P-P -> BANKER with 4 samples must be generated when minSamplesOverride=2');
  assert.equal(foundPP!.performance.totalEntries, 4);

  const resRequire5 = dynamicStrategyEngine.analyzeAndGenerateStrategies(
    historyNewestFirst,
    [],
    GameType.BACCARAT,
    defaultConfig,
    55,
    'high',
    5
  );
  assert.equal(
    resRequire5.newStrategies.some(s => (s.performance?.totalEntries ?? 0) < 5),
    false,
    'No adaptive strategy with fewer than 5 entries should be generated when minSamplesOverride=5'
  );
});

test('useAppStore.updateSettings validates, clamps, and persists strategyMinSamples', async () => {
  const mem = new Map<string, string>();
  const origLocalStorage = (globalThis as any).localStorage;
  (globalThis as any).localStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, String(v)); },
    removeItem: (k: string) => { mem.delete(k); },
    clear: () => { mem.clear(); },
    key: (i: number) => Array.from(mem.keys())[i] ?? null,
    get length() { return mem.size; }
  };

  try {
    const { useAppStore } = await import('../store/useAppStore');
    const prev = useAppStore.getState().settings.strategyMinSamples ?? 1;

    useAppStore.getState().updateSettings({ strategyMinSamples: 12 });
    assert.equal(useAppStore.getState().settings.strategyMinSamples, 12);

    useAppStore.getState().updateSettings({ strategyMinSamples: 0 });
    assert.equal(useAppStore.getState().settings.strategyMinSamples, 0, 'strategyMinSamples=0 should be allowed to include untested strategies');

    useAppStore.getState().updateSettings({ strategyMinSamples: -5 });
    assert.equal(useAppStore.getState().settings.strategyMinSamples, 0, 'strategyMinSamples must clamp to minimum 0');

    useAppStore.getState().updateSettings({ strategyMinSamples: 99999 });
    assert.equal(useAppStore.getState().settings.strategyMinSamples, 5000, 'strategyMinSamples must clamp to maximum 5000');

    // Restore original value
    useAppStore.getState().updateSettings({ strategyMinSamples: prev });
  } finally {
    if (origLocalStorage === undefined) {
      delete (globalThis as any).localStorage;
    } else {
      (globalThis as any).localStorage = origLocalStorage;
    }
  }
});

test('strategyEngine.findStrategySignalsSync enforces minWinRate and minSamples and does not let low-sample strategies crowd out valid ones', () => {
  // Tail is B-P-B-P chronologically
  const history = makeBaccaratHistoryNewestFirst(['P', 'P', 'B', 'P', 'B', 'P']);

  const makePatternStrat = (id: string, winRate: number, totalEntries: number): Strategy => ({
    id,
    name: id,
    gameType: GameType.BACCARAT,
    isActive: true,
    rules: {
      sequencePattern: ['B', 'P'],
      predictedEntry: 'BANKER',
      bets: [{ type: 'even_chance', target: 'banker', amount: 1 }]
    },
    performance: {
      winRate,
      totalEntries,
      wins: Math.round((winRate / 100) * totalEntries),
      losses: totalEntries - Math.round((winRate / 100) * totalEntries),
      roi: 20,
      maxDrawdown: 1
    }
  });

  const strats: Strategy[] = [
    makePatternStrat('high-wr-low-samples-1', 95, 4),
    makePatternStrat('high-wr-low-samples-2', 90, 10),
    makePatternStrat('high-wr-low-samples-3', 85, 14),
    makePatternStrat('untested-0-samples', 0, 0),
    makePatternStrat('low-wr-many-samples', 66.5, 30),
    makePatternStrat('valid-match-70-16', 70, 16),
    makePatternStrat('valid-match-exact-67-15', 67, 15)
  ];

  const signals = strategyEngine.findStrategySignalsSync(strats, history, GameType.BACCARAT, 67, 15);
  assert.deepEqual(
    signals.map(s => s.strategyId),
    ['valid-match-70-16', 'valid-match-exact-67-15'],
    'Only strategies meeting both >= 67% winRate and >= 15 samples should emit table entry signals'
  );
});

test('runManagementModesComparison tests all 18 modes per active and paused pattern/strategy with topManagementModes and no paused leakage', () => {
  const chrono: Array<'P' | 'B' | 'T'> = [];
  for (let i = 0; i < 16; i++) {
    // Pattern ['P', 'P'] -> 'B' hits strongly; ['B', 'B'] -> 'T' hits on Tie (8:1)
    chrono.push('P', 'P', 'B', 'B', 'B', 'T');
  }
  const history = makeBaccaratHistoryNewestFirst(chrono);

  const activeEvenStrat: Strategy = {
    id: 'active-pp-banker',
    name: 'Ativa PP -> Banker',
    gameType: GameType.BACCARAT,
    isActive: true,
    rules: {
      sequencePattern: ['P', 'P'],
      predictedEntry: 'BANKER',
      bets: [{ type: 'even_chance', target: 'banker', amount: 1 }]
    },
    performance: { winRate: 0, totalEntries: 0, wins: 0, losses: 0, roi: 0, maxDrawdown: 0 }
  };

  const pausedTieStrat: Strategy = {
    id: 'paused-bb-tie',
    name: 'Pausada BB -> Tie',
    gameType: GameType.BACCARAT,
    isActive: false,
    rules: {
      sequencePattern: ['B', 'B'],
      predictedEntry: 'TIE',
      bets: [{ type: 'even_chance', target: 'tie', amount: 1 }]
    },
    performance: { winRate: 0, totalEntries: 0, wins: 0, losses: 0, roi: 0, maxDrawdown: 0 }
  };

  const combinedWithPausedEvaluated = runManagementModesComparison(history, GameType.BACCARAT, 1000, {
    strategies: [activeEvenStrat, pausedTieStrat],
    sourceMode: 'CREATED_STRATEGIES',
    includePausedStrategies: true,
    includeZeroEntrySummaries: true
  });

  const combinedActiveOnly = runManagementModesComparison(history, GameType.BACCARAT, 1000, {
    strategies: [activeEvenStrat],
    sourceMode: 'CREATED_STRATEGIES'
  });

  assert.equal(combinedWithPausedEvaluated.modes.length, 18, 'Global ranking must evaluate all 18 modes');
  assert.equal(
    combinedWithPausedEvaluated.signalsAnalyzed,
    combinedActiveOnly.signalsAnalyzed,
    'Paused strategies must NOT leak into global CREATED_STRATEGIES stream even when includePausedStrategies=true'
  );

  const activeSummary = combinedWithPausedEvaluated.strategySummaries.find(s => s.id === 'active-pp-banker');
  const pausedSummary = combinedWithPausedEvaluated.strategySummaries.find(s => s.id === 'paused-bb-tie');

  assert.ok(activeSummary, 'Active strategy summary must be present');
  assert.ok(pausedSummary, 'Paused strategy summary must also be evaluated across all 18 modes');
  assert.equal(pausedSummary!.isActive, false);
  assert.ok(pausedSummary!.totalEntries >= 10, `Paused strategy should collect entries, got ${pausedSummary!.totalEntries}`);
  assert.ok(activeSummary!.topManagementModes && activeSummary!.topManagementModes.length === 3, 'Active strategy should expose Top 3 ideal modes');
  assert.ok(pausedSummary!.topManagementModes && pausedSummary!.topManagementModes.length === 3, 'Paused strategy should expose Top 3 ideal modes');
  assert.equal(
    activeSummary!.bestManagementMode,
    activeSummary!.topManagementModes![0].mode,
    'bestManagementMode must match #1 in topManagementModes'
  );
  assert.ok(
    pausedSummary!.topManagementModes![0].score >= pausedSummary!.topManagementModes![1].score &&
      pausedSummary!.topManagementModes![1].score >= pausedSummary!.topManagementModes![2].score,
    'topManagementModes must be ordered descending by score'
  );

  // Clicking the paused strategy card filters the 18-mode table to that specific strategy
  const pausedSpecific = runManagementModesComparison(history, GameType.BACCARAT, 1000, {
    strategies: [activeEvenStrat, pausedTieStrat],
    sourceMode: 'paused-bb-tie',
    includePausedStrategies: true
  });
  assert.equal(pausedSpecific.modes.length, 18, 'Specific paused strategy comparison must evaluate all 18 modes');
  assert.equal(pausedSpecific.bestOverallMode?.mode, pausedSummary!.bestManagementMode);
});

test('useAppStore persist merge does NOT blindly migrate legacy fixed mode to Martingale', async () => {
  const { useAppStore } = await import('../store/useAppStore');
  const persistOpts = (useAppStore as any).persist?.getOptions?.();
  assert.ok(persistOpts && typeof persistOpts.merge === 'function', 'Persist merge option must be exposed');

  const current = useAppStore.getState();
  const legacyPersistedState = {
    bankrollBaccarat: {
      ...current.bankrollBaccarat,
      management: {
        ...current.bankrollBaccarat.management,
        mode: 'fixed'
      }
    },
    strategiesBaccarat: [
      {
        id: 'legacy-fixed-strat',
        name: 'Legacy Fixed Strat',
        gameType: GameType.BACCARAT,
        isActive: true,
        rules: { progressionMode: 'fixed', sequencePattern: ['P', 'P'], predictedEntry: 'BANKER' },
        management: {
          mode: 'fixed',
          profile: RiskProfile.MODERATE,
          initialBet: 10,
          levels: 5,
          gameTarget: GameType.BACCARAT
        },
        performance: { winRate: 0, totalEntries: 0, wins: 0, losses: 0, roi: 0, maxDrawdown: 0 }
      }
    ]
  };

  const merged = persistOpts.merge(legacyPersistedState, current);
  assert.equal(
    merged.bankrollBaccarat.management.mode,
    'fixed',
    'Legacy bankroll mode "fixed" must NOT be silently auto-migrated to Martingale'
  );
  const mergedStrat = merged.strategiesBaccarat.find((s: Strategy) => s.id === 'legacy-fixed-strat');
  assert.ok(mergedStrat, 'Legacy strategy must be preserved');
  assert.equal(
    mergedStrat.management?.mode,
    'fixed',
    'Legacy strategy management.mode "fixed" must NOT be silently auto-migrated to Martingale'
  );
  assert.equal(
    mergedStrat.rules?.progressionMode,
    'fixed',
    'Legacy strategy rules.progressionMode "fixed" must NOT be silently auto-migrated to Martingale'
  );
});
