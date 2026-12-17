import test from 'node:test';
import assert from 'node:assert/strict';
import { GameResult, GameType, ManagementConfig, ManagementMode, RiskProfile } from '../types';
import {
  buildCarriedProgressionState,
  getDynamicBetAndState,
  getInitialProgressionState,
  updateProgressionState
} from './progressionEngine';
import { runManagementModesComparison } from './backtestEngine';
import { runUnifiedCalibration } from './unifiedCalibration';
import { learningService } from '../services/learningService';

const makeConfig = (mode: ManagementMode, overrides: Partial<ManagementConfig> = {}): ManagementConfig => ({
  mode,
  profile: RiskProfile.MODERATE,
  initialBet: 1,
  minChip: 1,
  minBet: 1,
  maxBet: 999999,
  levels: 10,
  gameTarget: GameType.BACCARAT,
  initialBalance: 1000,
  keepAtMaxGale: false,
  ...overrides
});

const makeRound = (
  id: string,
  timestamp: number,
  isWin: boolean,
  profit: number,
  betSize: number,
  result: 'P' | 'B' = isWin ? 'P' : 'B'
): GameResult => ({
  id,
  sessionId: 'hwm-test-session',
  gameType: GameType.BACCARAT,
  result,
  timestamp,
  metadata: {},
  isWin,
  profit,
  betSize,
  positionCount: 1
});

test('HWM recovery guard: never returns to G0 on Win while runningProfit < maxRunningProfit (both zero peak and positive peak)', () => {
  // 1. Martingale on Banker (0.95:1): 5 losses = -31; G5 win pays 32 * 0.95 = +30.40 -> net -0.60 < 0 -> MUST stay at G5!
  const mgCfg = makeConfig(ManagementMode.MARTINGALE, { levels: 7 });
  let mg = getInitialProgressionState(mgCfg, 1);
  for (let i = 0; i < 5; i++) {
    mg = updateProgressionState(mg, false, -mg.currentBetSize, mgCfg, 1, undefined, 0.95);
  }
  assert.equal(mg.currentLevel, 5);
  assert.equal(mg.currentBetSize, 32);
  assert.equal(mg.runningProfit, -31);

  mg = updateProgressionState(mg, true, 30.4, mgCfg, 1, undefined, 0.95);
  assert.equal(mg.runningProfit, -0.6);
  assert.equal(mg.currentLevel, 5, 'Must stay at G5 because runningProfit (-0.60) < maxRunningProfit (0)');
  assert.equal(mg.currentBetSize, 32);

  mg = updateProgressionState(mg, true, 30.4, mgCfg, 1, undefined, 0.95);
  assert.equal(mg.runningProfit, 29.8);
  assert.equal(mg.currentLevel, 0, 'Must return to G0 once runningProfit >= maxRunningProfit');
  assert.equal(mg.currentBetSize, 1);

  // 2. Positive pre-loss peak (+10): falls below peak to +3 at G2 -> Win +4 (+7 < +10) MUST stay G2; Win +4 (+11 >= +10) returns to G0
  let peakMg = buildCarriedProgressionState(mgCfg, {
    level: 2,
    runningProfit: 3,
    maxRunningProfit: 10
  }, 1);
  assert.equal(peakMg.currentLevel, 2);
  assert.equal(peakMg.currentBetSize, 4);

  peakMg = updateProgressionState(peakMg, true, 4, mgCfg, 1); // +7 < +10 -> still below peak
  assert.equal(peakMg.runningProfit, 7);
  assert.equal(peakMg.maxRunningProfit, 10);
  assert.equal(peakMg.currentLevel, 2);
  assert.equal(peakMg.currentBetSize, 4);

  peakMg = updateProgressionState(peakMg, true, 4, mgCfg, 1); // +11 >= +10 -> recovers peak!
  assert.equal(peakMg.runningProfit, 11);
  assert.equal(peakMg.maxRunningProfit, 11);
  assert.equal(peakMg.currentLevel, 0);
  assert.equal(peakMg.currentBetSize, 1);

  // 3. Fibonacci at G2 (2U) after -1, -1 (-2): Banker win +1.90 -> -0.10 < 0 -> MUST NOT drop to G0!
  const fibCfg = makeConfig(ManagementMode.FIBONACCI, { levels: 11 });
  let fib = getInitialProgressionState(fibCfg, 1);
  fib = updateProgressionState(fib, false, -1, fibCfg, 1, undefined, 0.95);
  fib = updateProgressionState(fib, false, -1, fibCfg, 1, undefined, 0.95);
  assert.equal(fib.currentLevel, 2);
  fib = updateProgressionState(fib, true, 1.9, fibCfg, 1, undefined, 0.95);
  assert.equal(fib.runningProfit, -0.1);
  assert.equal(fib.currentLevel, 2, 'Fibonacci must hold G2 when Banker win leaves net -0.10 < 0');
  assert.equal(fib.currentBetSize, 2);
  fib = updateProgressionState(fib, true, 1.9, fibCfg, 1, undefined, 0.95);
  assert.equal(fib.runningProfit, 1.8);
  assert.equal(fib.currentLevel, 0);
  assert.equal(fib.currentBetSize, 1);

  // 4. D'Alembert at G1 (2U) with carried deficit -5: Win +2 -> -3 < 0 -> MUST hold G1 (NOT G0)!
  const dalCfg = makeConfig(ManagementMode.D_ALEMBERT, { levels: 30 });
  let dal = buildCarriedProgressionState(dalCfg, {
    level: 1,
    runningProfit: -5,
    maxRunningProfit: 0
  }, 1);
  dal = updateProgressionState(dal, true, 2, dalCfg, 1);
  assert.equal(dal.currentLevel, 1);
  assert.equal(dal.currentBetSize, 2);
  dal = updateProgressionState(dal, true, 2, dalCfg, 1); // -1 < 0 -> still G1
  assert.equal(dal.currentLevel, 1);
  dal = updateProgressionState(dal, true, 2, dalCfg, 1); // +1 >= 0 -> G0!
  assert.equal(dal.currentLevel, 0);
  assert.equal(dal.currentBetSize, 1);
});

test('buildCarriedProgressionState preserves recovery level (clamped to new mode levels) across all 18 modes', () => {
  for (const mode of Object.values(ManagementMode)) {
    const cfg = makeConfig(mode, { levels: 7 });
    const carried = buildCarriedProgressionState(cfg, {
      level: 2,
      runningProfit: -5,
      maxRunningProfit: 0
    }, 1);

    assert.ok(Number.isFinite(carried.currentBetSize) && carried.currentBetSize > 0, `${mode} valid bet`);
    assert.equal(carried.runningProfit, -5, `${mode} runningProfit preserved`);
    assert.equal(carried.maxRunningProfit, 0, `${mode} maxRunningProfit preserved`);
    assert.equal(carried.currentLevel, 2, `${mode} preserves G2`);

    // Clamping when carried level exceeds new mode's 50% bankroll levels cap
    const tightCfg = makeConfig(mode, { levels: 3 });
    const clamped = buildCarriedProgressionState(tightCfg, {
      level: 9,
      runningProfit: -20,
      maxRunningProfit: 0
    }, 1);
    assert.ok(clamped.currentLevel <= 3, `${mode} clamps level <= 3 (got ${clamped.currentLevel})`);
  }
});

test('useAppStore.updateBankroll preserves G2 and HWM when switching from Oscar Grid Ultimate to Martingale, and clears on resetHistory', async () => {
  const { useAppStore } = await import('../store/useAppStore');

  // Reset clean
  useAppStore.setState({
    isSimulationMode: false,
    historyBaccarat: [],
    history: []
  });

  // Start in Oscar Grid Ultimate with R$ 1000 / R$ 1 chip
  useAppStore.getState().updateBankroll({
    initialBalance: 1000,
    balance: 1000,
    management: {
      ...useAppStore.getState().bankrollBaccarat.management,
      mode: ManagementMode.OSCAR_GRID_ULTIMATE,
      minChip: 1,
      initialBet: 1
    }
  });

  // Play 2 losses under Oscar Grid: r1 (-1 -> L2/G1), r2 (-1 -> L3/G2, runningProfit=-2, maxRunningProfit=0)
  const oscarHistNewestFirst: GameResult[] = [
    makeRound('r2', 2000, false, -1, 1),
    makeRound('r1', 1000, false, -1, 1)
  ];
  useAppStore.setState({
    historyBaccarat: oscarHistNewestFirst,
    history: oscarHistNewestFirst
  });

  const beforeSwitchMgmt = useAppStore.getState().bankrollBaccarat.management;
  const beforeState = getDynamicBetAndState(oscarHistNewestFirst, beforeSwitchMgmt, 1);
  assert.equal(beforeState.currentLevel, 2, 'Oscar Grid should be at G2 before switch');
  assert.equal(beforeState.runningProfit, -2);
  assert.equal(beforeState.maxRunningProfit, 0);

  // 1. Switch from Oscar Grid G2 to Martingale (just like Auto 1º IA or manual selector does!)
  useAppStore.getState().updateBankroll({
    balance: 998,
    management: {
      ...beforeSwitchMgmt,
      mode: ManagementMode.MARTINGALE
    }
  });

  const afterSwitchMgmt = useAppStore.getState().bankrollBaccarat.management;
  assert.equal(afterSwitchMgmt.mode, ManagementMode.MARTINGALE);
  assert.equal(afterSwitchMgmt.levels, 7, '50% bankroll cap auto-sets Martingale levels to 7');
  assert.equal(afterSwitchMgmt.progressionCarryOver?.level, 2);
  assert.equal(afterSwitchMgmt.progressionCarryOver?.runningProfit, -2);
  assert.equal(afterSwitchMgmt.progressionCarryOver?.maxRunningProfit, 0);

  // Immediately after switch -> Martingale MUST preserve G2 (bet R$ 4)!
  const afterSwitchState = getDynamicBetAndState(oscarHistNewestFirst, afterSwitchMgmt, 1);
  assert.equal(afterSwitchState.currentLevel, 2, 'Martingale must preserve G2 after switch');
  assert.equal(afterSwitchState.currentBetSize, 4);

  // 2. Switch again from Martingale G2 to Fibonacci -> MUST preserve G2 (bet R$ 2) and HWM (-2 / 0)
  useAppStore.getState().updateBankroll({
    balance: 998,
    management: {
      ...afterSwitchMgmt,
      mode: ManagementMode.FIBONACCI
    }
  });
  const fibMgmt = useAppStore.getState().bankrollBaccarat.management;
  assert.equal(fibMgmt.mode, ManagementMode.FIBONACCI);
  assert.equal(fibMgmt.levels, 11, '50% bankroll cap auto-sets Fibonacci levels to 11');
  const fibBeforeWin = getDynamicBetAndState(oscarHistNewestFirst, fibMgmt, 1);
  assert.equal(fibBeforeWin.currentLevel, 2, 'Fibonacci must preserve G2 after switch');
  assert.equal(fibBeforeWin.currentBetSize, 2);

  // Round r3: Banker WIN +1.90 under Fibonacci G2 -> runningProfit = -0.10 < maxRunningProfit (0) -> MUST stay G2 (R$ 2), NOT return to G0!
  const withR3: GameResult[] = [makeRound('r3', 3000, true, 1.9, 2, 'B'), ...oscarHistNewestFirst];
  const afterR3 = getDynamicBetAndState(withR3, fibMgmt, 1);
  assert.equal(afterR3.runningProfit, -0.1);
  assert.equal(afterR3.currentLevel, 2, 'Must stay at G2 because -0.10 < peak (0)');
  assert.equal(afterR3.currentBetSize, 2);

  // Round r4: Banker WIN +1.90 -> runningProfit = +1.80 >= 0 -> RECOVERED >= PEAK -> returns to G0 (R$ 1)!
  const withR4: GameResult[] = [makeRound('r4', 4000, true, 1.9, 2, 'B'), ...withR3];
  const afterR4 = getDynamicBetAndState(withR4, fibMgmt, 1);
  assert.equal(afterR4.runningProfit, 1.8);
  assert.equal(afterR4.maxRunningProfit, 1.8);
  assert.equal(afterR4.currentLevel, 0, 'Must return to G0 once runningProfit >= maxRunningProfit');
  assert.equal(afterR4.currentBetSize, 1);

  // Resetting history clears progressionCarryOver cleanly
  useAppStore.getState().resetHistory(GameType.BACCARAT);
  assert.equal(useAppStore.getState().bankrollBaccarat.management.progressionCarryOver, undefined);
});

test('Corrigir Último (removeLastResult) clears recovery carry-over when anchor round or all rounds are erased, returning cleanly to G0 initial bet', async () => {
  const { useAppStore } = await import('../store/useAppStore');
  const store = useAppStore.getState();
  store.resetHistory(GameType.BACCARAT);
  store.updateBankroll({
    initialBalance: 100,
    balance: 100,
    profit: 0,
    management: {
      ...store.bankrollBaccarat.management,
      mode: ManagementMode.MARTINGALE,
      initialBet: 1,
      minChip: 1,
      levels: 5,
      progressionCarryOver: undefined
    }
  });

  // Add 2 consecutive losses (G0 -> G1 -> G2)
  useAppStore.getState().addResult(makeRound('undo-r1', 1000, false, -1, 1, 'B'));
  useAppStore.getState().addResult(makeRound('undo-r2', 2000, false, -2, 2, 'B'));

  // Switch mode mid-recovery (e.g. Martingale -> Fibonacci) to create progressionCarryOver anchored on undo-r2
  useAppStore.getState().updateBankroll({
    balance: 97,
    profit: -3,
    management: {
      ...useAppStore.getState().bankrollBaccarat.management,
      mode: ManagementMode.FIBONACCI
    }
  });
  const afterSwitchMgmt = useAppStore.getState().bankrollBaccarat.management;
  assert.equal(afterSwitchMgmt.progressionCarryOver?.afterRoundId, 'undo-r2');
  assert.equal(afterSwitchMgmt.progressionCarryOver?.level, 2);

  // Erase undo-r2 via Corrigir Último -> anchor round is gone, so carryOver MUST be cleared and state rolls back to G1 (from undo-r1)
  useAppStore.getState().removeLastResult(GameType.BACCARAT);
  const afterEraseOne = useAppStore.getState();
  assert.equal(afterEraseOne.historyBaccarat.length, 1);
  assert.equal(afterEraseOne.bankrollBaccarat.management.progressionCarryOver, undefined);
  const stateAfterEraseOne = getDynamicBetAndState(afterEraseOne.historyBaccarat, afterEraseOne.bankrollBaccarat.management, 1);
  assert.equal(stateAfterEraseOne.currentLevel, 1);

  // Erase undo-r1 via Corrigir Último -> history is empty (0 rounds), MUST return cleanly to G0 (R$ 1.00) and zero profit
  useAppStore.getState().removeLastResult(GameType.BACCARAT);
  const afterEraseAll = useAppStore.getState();
  assert.equal(afterEraseAll.historyBaccarat.length, 0);
  assert.equal(afterEraseAll.bankrollBaccarat.balance, 100);
  assert.equal(afterEraseAll.bankrollBaccarat.profit, 0);
  assert.equal(afterEraseAll.bankrollBaccarat.management.progressionCarryOver, undefined);

  const stateAtEmpty = getDynamicBetAndState(afterEraseAll.historyBaccarat, afterEraseAll.bankrollBaccarat.management, 1);
  assert.equal(stateAtEmpty.currentLevel, 0);
  assert.equal(stateAtEmpty.currentBetSize, 1);

  // Even if a stale carryOver with an erased anchor ID somehow remained, getDynamicBetAndState MUST ignore it when a new round is added
  const staleCfg = makeConfig(ManagementMode.FIBONACCI, {
    progressionCarryOver: {
      afterRoundId: 'deleted-round-id',
      afterTimestamp: 2000,
      level: 4,
      runningProfit: -15,
      maxRunningProfit: 0,
      cycleLoss: 15
    }
  });
  const freshRoundOnly = [makeRound('fresh-1', 5000, true, 1, 1, 'P')];
  const freshState = getDynamicBetAndState(freshRoundOnly, staleCfg, 1);
  assert.equal(freshState.currentLevel, 0, 'Orphaned progressionCarryOver must NEVER hijack a fresh session');
  assert.equal(freshState.currentBetSize, 1);
});

test('18 Modos IA simulator (runManagementModesComparison) executes cleanly with HWM recovery rule across all 18 modes', () => {
  const hist: GameResult[] = Array.from({ length: 60 }, (_, idx) => ({
    id: `sim-${idx}`,
    sessionId: 'sim-sess',
    gameType: GameType.BACCARAT,
    result: idx % 5 === 0 ? 'T' : (idx % 2 === 0 ? 'B' : 'P'),
    timestamp: 1000 + (60 - idx) * 1000,
    metadata: {}
  }));

  const summary = runManagementModesComparison(hist, GameType.BACCARAT, 1000);
  assert.equal(summary.modes.length, 24);
  for (const row of summary.modes) {
    assert.ok(Number.isFinite(row.score), `${row.mode} finite score`);
    assert.ok(Number.isFinite(row.avgProfit), `${row.mode} finite avgProfit`);
    assert.ok(row.winRate10 >= 0 && row.winRate10 <= 100, `${row.mode} valid winRate10`);
  }
});

test('Full 20,000-round coverage: runUnifiedCalibration mines oldest rounds (>19,000 ago) without 1k/2k truncation', () => {
  // Build 20,000 chronological rounds:
  // Only rounds 10..15 (19,985 rounds ago!) have a Banker Dragon (B-B-B-B-B-B);
  // All remaining 19,984 rounds strictly alternate P-B-P-B (never 3 Bankers in a row).
  const chrono: GameResult[] = [];
  const baseTs = 1_700_000_000_000;
  for (let i = 0; i < 20_000; i++) {
    const res = i >= 10 && i <= 15 ? 'B' : (i % 2 === 0 ? 'P' : 'B');
    chrono.push({
      id: `full20k-${i}`,
      sessionId: 'full20k',
      gameType: GameType.BACCARAT,
      result: res,
      timestamp: baseTs + i * 1000,
      metadata: {}
    });
  }
  const newestFirst = [...chrono].reverse();

  const t0 = Date.now();
  const cal = runUnifiedCalibration({
    history: newestFirst,
    strategies: [],
    managementConfig: makeConfig(ManagementMode.MARTINGALE),
    bankrollAmount: 1000,
    minWinRate: 50,
    minSamples: 3,
    adaptiveSensitivity: 'auto',
    isAdaptiveIAEnabled: true,
    autoEvolutionEnabled: true
  });
  const elapsedMs = Date.now() - t0;

  assert.equal(cal.historyCount, 20_000);
  const dragonBanker = cal.updatedStrategies.find(s => s.id === 'mined-baccarat-bigroad_dragon_banker');
  assert.ok(dragonBanker, 'mined-baccarat-bigroad_dragon_banker must exist');
  assert.ok(
    (dragonBanker.performance?.totalEntries ?? 0) >= 3,
    `Expected Dragon Banker from 19,985 rounds ago to be counted (got ${dragonBanker.performance?.totalEntries})`
  );
  assert.ok(elapsedMs < 3000, `Full 20,000-round calibration should stay fast, took ${elapsedMs}ms`);
});

test('Full 20,000-round coverage: 18 Modos IA simulates consecutive sessions end-to-end (>40 sessions, zero sparse sampling)', () => {
  // Deterministic PRNG realistic Baccarat shoe (P ~44.6%, B ~45.9%, T ~9.5%)
  let seed = 133742;
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const baseTs = 1_700_000_000_000;
  const chrono: GameResult[] = [];
  for (let i = 0; i < 20_000; i++) {
    const r = nextRand();
    const res = r < 0.095 ? 'T' : (r < 0.541 ? 'P' : 'B');
    chrono.push({
      id: `sim20k-${i}`,
      sessionId: 'sim20k',
      gameType: GameType.BACCARAT,
      result: res,
      timestamp: baseTs + i * 1000,
      metadata: {}
    });
  }
  const newestFirst = [...chrono].reverse();

  const summary = runManagementModesComparison(newestFirst, GameType.BACCARAT, 1000, {
    sourceMode: 'AI_ONLY'
  });

  assert.equal(summary.historyCount, 20_000);
  assert.equal(summary.modes.length, 24);
  assert.ok(
    summary.sessionsSimulated > 40,
    `Expected >40 real sequential sessions across 20,000 rounds (got ${summary.sessionsSimulated})`
  );
  for (const row of summary.modes) {
    assert.ok(Number.isFinite(row.score), `${row.mode} finite score`);
    assert.ok(Number.isFinite(row.avgProfit), `${row.mode} finite avgProfit`);
    assert.ok(
      typeof row.sessionsSimulated === 'number' && row.sessionsSimulated >= 30,
      `${row.mode} should complete >=30 real consecutive sessions across 20k rounds (got ${row.sessionsSimulated})`
    );
  }
});

test('Full 20,000-round coverage: learningService indexes Baccarat history beyond the old 2,500-round cap', async () => {
  // Put 5,000 rounds where indices 3500..3505 (newest-first, i.e., beyond the old 2,500 slice) have 6 consecutive Ties
  const baseTs = 1_700_000_000_000;
  const newestFirst: GameResult[] = [];
  for (let i = 0; i < 5000; i++) {
    const res = i >= 3500 && i <= 3505 ? 'T' : (i % 2 === 0 ? 'P' : 'B');
    newestFirst.push({
      id: `learn5k-${i}`,
      sessionId: 'learn5k',
      gameType: GameType.BACCARAT,
      result: res,
      timestamp: baseTs + (5000 - i) * 1000,
      metadata: {}
    });
  }

  learningService.syncAllHistoricalData([], [], [], [], newestFirst);
  const prediction = learningService.getRecommendedEntrySync(GameType.BACCARAT, ['T', 'T', 'T'], 50);
  assert.ok(
    prediction && prediction.entry === 'TIE' && prediction.count >= 2,
    `Expected T-T-T sequence at index 3500+ to be indexed in learningService (got ${JSON.stringify(prediction)})`
  );
});

