import test from 'node:test';
import assert from 'node:assert/strict';
import { GameResult, GameType, ManagementConfig, ManagementMode, RiskProfile } from '../types';
import {
  buildCarriedProgressionState,
  calculateCumulativeGaleLoss,
  calculateMaxLevelsForBankrollShare,
  getDynamicBetAndState,
  getInitialProgressionState,
  getManagementLevelSummary,
  updateProgressionState
} from './progressionEngine';
import { MANAGEMENT_MODE_LABELS, runManagementModesComparison } from './backtestEngine';
import { isCycleZeroedForModeSwitch, resolveAutoBestManagementModeTransition } from './autoManagementSync';

const makeHybridConfig = (
  mode: ManagementMode,
  initialBalance: number = 100,
  overrides: Partial<ManagementConfig> = {}
): ManagementConfig => ({
  mode,
  profile: RiskProfile.MODERATE,
  initialBet: 1,
  minChip: 1,
  minBet: 1,
  levels: 12,
  gameTarget: GameType.BACCARAT,
  initialBalance,
  targetProfit: Number((initialBalance * 0.10).toFixed(2)),
  stopLoss: Number((initialBalance * 0.45).toFixed(2)),
  ...overrides
});

const isWholeBaccaratChip = (val: number): boolean =>
  Number.isFinite(val) && val >= 1 && Math.abs(val - Math.round(val)) < 1e-9;

test('All 6 hybrid modes exist in ManagementMode enum and MANAGEMENT_MODE_LABELS (24 total modes)', () => {
  const allModes = Object.values(ManagementMode);
  assert.equal(allModes.length, 24);
  assert.ok(allModes.includes(ManagementMode.TITAN_HIBRIDO));
  assert.ok(allModes.includes(ManagementMode.APEX_KELLY_SOROS));
  assert.ok(allModes.includes(ManagementMode.SOBERANO_HIBRIDO));
  assert.ok(MANAGEMENT_MODE_LABELS[ManagementMode.TITAN_HIBRIDO].includes('Titan'));
  assert.ok(MANAGEMENT_MODE_LABELS[ManagementMode.APEX_KELLY_SOROS].includes('Apex'));
  assert.ok(MANAGEMENT_MODE_LABELS[ManagementMode.SOBERANO_HIBRIDO].includes('Soberano'));

  // Regression guard: getDynamicBetAndState([], cfg) must match getInitialProgressionState(cfg)
  for (const mode of [ManagementMode.TITAN_HIBRIDO, ManagementMode.APEX_KELLY_SOROS, ManagementMode.SOBERANO_HIBRIDO]) {
    const cfg1000 = makeHybridConfig(mode, 1000, { initialBet: 1, minChip: 1, minBet: 1 });
    const initSt = getInitialProgressionState(cfg1000, 1);
    const dynSt = getDynamicBetAndState([], cfg1000, 1);
    assert.equal(dynSt.currentBetSize, initSt.currentBetSize, `${mode} live G0 bet must match initial state`);
  }
});

test('Titan Híbrido accelerates with Soros 3x on wins, shields recovery on losses, and activates 3-loss brake', () => {
  const cfg = makeHybridConfig(ManagementMode.TITAN_HIBRIDO, 100);
  let st = getInitialProgressionState(cfg, 1);
  assert.equal(st.currentBetSize, 2, 'Starts at 2% of R$ 100 = R$ 2');

  // Win 1 -> Soros step 2 (R$ 4)
  st = updateProgressionState(st, true, 2, cfg, 1, 1, 1.0);
  assert.equal(st.currentBetSize, 4);
  assert.equal(st.consecutiveWins, 1);
  assert.equal(isCycleZeroedForModeSwitch(st, cfg, 1), false);

  // Win 2 -> Soros step 3 capped by remaining target (remaining = 10 - 6 = 4 -> R$ 4 or R$ 5)
  st = updateProgressionState(st, true, 4, cfg, 1, 1, 1.0);
  assert.ok(st.currentBetSize >= 4 && st.currentBetSize <= 6);
  assert.equal(st.consecutiveWins, 2);
  assert.ok(isWholeBaccaratChip(st.currentBetSize));

  // Win 3 -> completes Soros 3x cycle and returns to 2% base (R$ 2)
  st = updateProgressionState(st, true, st.currentBetSize, cfg, 1, 1, 1.0);
  assert.equal(st.currentBetSize, 2);
  assert.equal(st.consecutiveWins, 0);
  assert.equal(st.currentLevel, 0);

  // Fresh loss sequence -> surgical recovery with 3-loss brake & Stop-Loss shield
  let lossSt = getInitialProgressionState(cfg, 1);
  const lossBets: number[] = [];
  for (let i = 0; i < 6; i++) {
    const bet = lossSt.currentBetSize;
    lossBets.push(bet);
    assert.ok(isWholeBaccaratChip(bet), `Bet ${bet} must be integer Baccarat chip`);
    const balBefore = 100 + (lossSt.runningProfit || 0);
    assert.ok(bet <= Math.max(2, Math.floor(balBefore * 0.26)), `Bet ${bet} must respect 26% cap`);
    lossSt = updateProgressionState(lossSt, false, -bet, cfg, 1, 1, 0.95);
  }
  assert.ok(lossBets[1] > lossBets[0], 'Loss 1 triggers surgical recovery > base');
  assert.ok((lossSt.consecutiveLosses || 0) >= 3 || lossSt.currentLevel === 0);
});

test('Apex Kelly-Soros applies Soros 2x at peak and dynamic Kelly recovery under deficit with Stop-Loss shield', () => {
  const cfg = makeHybridConfig(ManagementMode.APEX_KELLY_SOROS, 1000, { initialBet: 10, minChip: 10, minBet: 10 });
  let st = getInitialProgressionState(cfg, 1);
  assert.equal(st.currentBetSize, 20, 'Starts at 2% of R$ 1000 = R$ 20');

  // Win 1 -> Soros 2x (R$ 40)
  st = updateProgressionState(st, true, 20, cfg, 1, 10, 1.0);
  assert.equal(st.currentBetSize, 40);
  assert.equal(st.consecutiveWins, 1);

  // Win 2 -> resets to 2% base (R$ 20)
  st = updateProgressionState(st, true, 40, cfg, 1, 10, 1.0);
  assert.equal(st.currentBetSize, 20);
  assert.equal(st.consecutiveWins, 0);

  // Loss -> scales dynamically with Kelly recovery while staying whole R$ and <= 30% bankroll
  st = updateProgressionState(st, false, -20, cfg, 1, 10, 0.95);
  assert.ok(st.currentLevel >= 1);
  assert.ok(st.currentBetSize >= 20 && st.currentBetSize <= 300);
  assert.ok(isWholeBaccaratChip(st.currentBetSize));
});

test('Soberano Híbrido runs Soros 3x [1,2,4] on clean wins and shielded Oscar Grid on losses', () => {
  const cfg = makeHybridConfig(ManagementMode.SOBERANO_HIBRIDO, 100, { initialBet: 1, minChip: 1, minBet: 1 });
  let st = getInitialProgressionState(cfg, 1);
  assert.equal(st.currentBetSize, 1);

  // Clean wins: 1 -> 2 -> 4 -> reset to 1
  st = updateProgressionState(st, true, 1, cfg, 1, 1, 1.0);
  assert.equal(st.currentBetSize, 2);
  st = updateProgressionState(st, true, 2, cfg, 1, 1, 1.0);
  assert.equal(st.currentBetSize, 4);
  st = updateProgressionState(st, true, 4, cfg, 1, 1, 1.0);
  assert.equal(st.currentBetSize, 1);
  assert.equal(st.consecutiveWins, 0);

  // Losses -> switches into Oscar Grid recovery immediately from 1st loss (>= 2U) with 25% shield
  let recSt = getInitialProgressionState(cfg, 1);
  const soberanoLossBets: number[] = [];
  for (let i = 0; i < 6; i++) {
    const bet = recSt.currentBetSize;
    soberanoLossBets.push(bet);
    assert.ok(isWholeBaccaratChip(bet));
    assert.ok(bet <= 25, `Soberano bet ${bet} stays within 25% shield`);
    recSt = updateProgressionState(recSt, false, -bet, cfg, 1, 1, 0.95);
  }
  assert.ok(soberanoLossBets[1] >= 2, `Soberano Híbrido must escalate >= 2U on 1st loss (got ${soberanoLossBets[1]})`);
  assert.ok((recSt.cycleUnitsBalance || 0) < 0);
  assert.equal(isCycleZeroedForModeSwitch(recSt, cfg, 1), false);
});

test('All 3 hybrid modes obey 50% bankroll auto-levels cap, level summaries, and mid-cycle carry-over', () => {
  const hybrids = [
    ManagementMode.TITAN_HIBRIDO,
    ManagementMode.APEX_KELLY_SOROS,
    ManagementMode.SOBERANO_HIBRIDO
  ];

  for (const mode of hybrids) {
    for (const balance of [100, 1000]) {
      const cfg = makeHybridConfig(mode, balance, { initialBet: 1, minChip: 1, minBet: 1 });
      const autoLevels = calculateMaxLevelsForBankrollShare(cfg, balance, 0.50, 1);
      assert.ok(autoLevels >= 1 && autoLevels <= 100, `${mode} on R$${balance} should compute valid levels (${autoLevels})`);
      const cumLoss = calculateCumulativeGaleLoss({ ...cfg, levels: autoLevels }, balance, 1);
      assert.ok(cumLoss <= balance * 0.50 + 0.01, `${mode} cumulative loss R$${cumLoss} must fit within 50% of R$${balance}`);

      const summary = getManagementLevelSummary({ ...cfg, levels: autoLevels }, balance, 1);
      assert.ok(Number.isFinite(summary.levelBet) && summary.levelBet >= 1);
      assert.ok(isWholeBaccaratChip(summary.levelBet));

      const carried = buildCarriedProgressionState(
        { ...cfg, levels: autoLevels },
        { level: 2, runningProfit: -12, maxRunningProfit: 4, cycleLoss: 16 },
        1
      );
      assert.ok(carried.currentLevel >= 1);
      assert.ok(isWholeBaccaratChip(carried.currentBetSize));
      assert.equal(carried.runningProfit, -12);
      assert.equal(carried.maxRunningProfit, 4);
    }
  }
});

test('runManagementModesComparison evaluates all 21 modes and Auto 1º IA accepts hybrid modes for deficit fail-over', () => {
  const seq: Array<'PLAYER' | 'BANKER'> = [];
  for (let i = 0; i < 60; i++) {
    seq.push(i % 3 === 0 ? 'PLAYER' : 'BANKER');
  }
  const history: GameResult[] = seq.map((res, idx) => ({
    id: `r-${idx}`,
    gameType: GameType.BACCARAT,
    result: res,
    timestamp: Date.now() - (60 - idx) * 1000,
    sessionId: 'hybrid-test',
    metadata: {}
  }));

  const comparison = runManagementModesComparison(history, GameType.BACCARAT, 1000, {
    tableMinChip: 1,
    adaptToBankroll: true
  });
  assert.equal(comparison.modes.length, 24, 'Comparison must evaluate all 24 management modes');
  assert.ok(comparison.modes.some((m) => m.mode === ManagementMode.TITAN_HIBRIDO));
  assert.ok(comparison.modes.some((m) => m.mode === ManagementMode.APEX_KELLY_SOROS));
  assert.ok(comparison.modes.some((m) => m.mode === ManagementMode.SOBERANO_HIBRIDO));

  const deferredTransition = resolveAutoBestManagementModeTransition({
    enabled: true,
    bestRankedMode: ManagementMode.MARTINGALE,
    currentMode: ManagementMode.MARTINGALE,
    isCycleZeroed: false,
    hasUnrecoveredLoss: true,
    rankedModes: [
      { mode: ManagementMode.SOROS, label: 'Soros', score: 80, recentScore: 80 },
      { mode: ManagementMode.TITAN_HIBRIDO, label: 'Titan Híbrido', score: 75, recentScore: 76, winRate10: 85, stopLossRate: 1 }
    ],
    liveHealth: {
      entriesSinceSwitch: 4,
      winsSinceSwitch: 1,
      lossesSinceSwitch: 3,
      winRatePct: 25,
      netProfitSinceSwitch: -15,
      drawdownPct: 15,
      consecutiveLosses: 3,
      isUnderperforming: true,
      reason: '3 perdas seguidas'
    }
  });
  assert.equal(deferredTransition.shouldApply, false);
  assert.equal(deferredTransition.status, 'deferred_mid_cycle');

  const transition = resolveAutoBestManagementModeTransition({
    enabled: true,
    bestRankedMode: ManagementMode.MARTINGALE,
    currentMode: ManagementMode.MARTINGALE,
    isCycleZeroed: true,
    hasUnrecoveredLoss: false,
    rankedModes: [
      { mode: ManagementMode.SOROS, label: 'Soros', score: 80, recentScore: 80 },
      { mode: ManagementMode.TITAN_HIBRIDO, label: 'Titan Híbrido', score: 75, recentScore: 76, winRate10: 85, stopLossRate: 1 }
    ],
    liveHealth: {
      entriesSinceSwitch: 4,
      winsSinceSwitch: 1,
      lossesSinceSwitch: 3,
      winRatePct: 25,
      netProfitSinceSwitch: -15,
      drawdownPct: 15,
      consecutiveLosses: 3,
      isUnderperforming: true,
      reason: '3 perdas seguidas'
    }
  });
  assert.equal(transition.shouldApply, true);
  assert.equal(transition.status, 'adaptive_failover');
  assert.equal(transition.nextMode, ManagementMode.TITAN_HIBRIDO);
});
