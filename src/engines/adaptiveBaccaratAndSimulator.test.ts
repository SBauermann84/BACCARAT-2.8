import test from 'node:test';
import assert from 'node:assert/strict';
import { GameResult, GameType, ManagementConfig, ManagementMode, RiskProfile, Strategy } from '../types';
import { dynamicStrategyEngine, getStrategyExplanation } from './dynamicStrategyEngine';
import { strategyEngine, evaluateBaccaratSequencePattern } from './strategyEngine';
import { runBacktest, runManagementModesComparison } from './backtestEngine';
import {
  calculatePayoutRatioForEntry,
  getInitialProgressionState,
  updateProgressionState
} from './progressionEngine';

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
  multiplier: 2,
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

  const bt = runBacktest(history, tieStrat, { ...defaultConfig, mode: ManagementMode.FIXED, initialBet: 10 });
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
  assert.equal(createdOnlySummary.modes.length, 18);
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
  assert.equal(specificSummary.modes.length, 18);

  // Even if stale multiplier is passed in config, Martingale doubles cleanly from 1X unit (2^level)
  const staleMultiplierCfg: ManagementConfig = {
    ...defaultConfig,
    mode: ManagementMode.MARTINGALE,
    initialBet: 10,
    levels: 100,
    multiplier: 5
  };
  let mgState = getInitialProgressionState(staleMultiplierCfg, 1);
  assert.equal(mgState.currentBetSize, 10);
  mgState = updateProgressionState(mgState, false, -10, staleMultiplierCfg, 1, undefined, 1);
  assert.equal(mgState.currentBetSize, 20);
  mgState = updateProgressionState(mgState, false, -20, staleMultiplierCfg, 1, undefined, 1);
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

