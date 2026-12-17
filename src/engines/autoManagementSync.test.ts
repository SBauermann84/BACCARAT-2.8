import assert from 'node:assert/strict';
import test from 'node:test';
import { GameResult, GameType, ManagementConfig, ManagementMode, RiskProfile } from '../types';
import { getDynamicBetAndState, getInitialProgressionState } from './progressionEngine';
import {
  evaluateLiveManagementHealth,
  isCycleZeroedForModeSwitch,
  resolveAutoBestManagementModeTransition
} from './autoManagementSync';
import { resolveBankrollOperationalProfile } from './backtestEngine';

const makeConfig = (mode: ManagementMode, overrides: Partial<ManagementConfig> = {}): ManagementConfig => ({
  mode,
  profile: RiskProfile.MODERATE,
  initialBet: 1,
  minChip: 1,
  minBet: 1,
  maxBet: 999999,
  levels: 6,
  gameTarget: GameType.BACCARAT,
  initialBalance: 1000,
  ...overrides
});

const makeRound = (
  id: string,
  timestamp: number,
  isWin: boolean | undefined,
  profit: number,
  betSize: number = 1,
  result: 'P' | 'B' | 'T' = isWin === undefined ? 'T' : (isWin ? 'P' : 'B')
): GameResult => ({
  id,
  sessionId: 'test-sess',
  gameType: GameType.BACCARAT,
  result,
  timestamp,
  metadata: {},
  isWin,
  profit,
  betSize,
  positionCount: 1
});

test('isCycleZeroedForModeSwitch returns true at initial G0 across all 18 management modes', () => {
  for (const mode of Object.values(ManagementMode)) {
    const cfg = makeConfig(mode);
    const initial = getInitialProgressionState(cfg, 1);
    assert.equal(
      isCycleZeroedForModeSwitch(initial, cfg, 1),
      true,
      `Expected mode ${mode} to be zeroed (G0) at initial state`
    );
  }
});

test('isCycleZeroedForModeSwitch blocks mode switch mid-cycle across recovery, positive streaks, blocks, and Labouchere', () => {
  // 1. Martingale G1+ -> false, recovers on Win -> true
  const mgCfg = makeConfig(ManagementMode.MARTINGALE);
  const mgG1 = getDynamicBetAndState([makeRound('r1', 100, false, -1, 1)], mgCfg, 1);
  assert.equal(isCycleZeroedForModeSwitch(mgG1, mgCfg, 1), false);
  const mgReset = getDynamicBetAndState([
    makeRound('r2', 200, true, 2, 2),
    makeRound('r1', 100, false, -1, 1)
  ], mgCfg, 1);
  assert.equal(isCycleZeroedForModeSwitch(mgReset, mgCfg, 1), true);

  // 2. Oscar's Grind Híbrido: 1 loss enters recovery level >= 1 immediately; Banker 0.95 win at G0 opens positive leg until cycle closes
  const ogCfg = makeConfig(ManagementMode.OSCARS_GRIND);
  const ogAfterLoss = getDynamicBetAndState([makeRound('og1', 100, false, -1, 1)], ogCfg, 1);
  assert.ok(ogAfterLoss.currentLevel >= 1);
  assert.ok(ogAfterLoss.currentBetSize >= 2);
  assert.equal(isCycleZeroedForModeSwitch(ogAfterLoss, ogCfg, 1), false);
  // G0 win starts positive Oscar leg [1U -> 2U -> 3U -> 4U] -> blocks switch mid-cycle!
  const ogAfterBankerWin = getDynamicBetAndState([makeRound('ogb1', 100, true, 0.95, 1, 'B')], ogCfg, 1);
  assert.equal(isCycleZeroedForModeSwitch(ogAfterBankerWin, ogCfg, 1), false);
  // Completing full 4-win Oscar positive cycle returns cleanly to G0
  const ogClosed = getDynamicBetAndState([
    makeRound('ogp4', 400, true, 4, 4, 'P'),
    makeRound('ogp3', 300, true, 3, 3, 'P'),
    makeRound('ogp2', 200, true, 2, 2, 'P'),
    makeRound('ogp1', 100, true, 1, 1, 'P')
  ], ogCfg, 1);
  assert.equal(isCycleZeroedForModeSwitch(ogClosed, ogCfg, 1), true);

  // 3. Labouchere: [1,2,3] after 1 win leaves [2] with currentLevel=0 -> MUST still block until list finishes!
  const labCfg = makeConfig(ManagementMode.LABOUCHERE);
  const labAfterOneWin = getDynamicBetAndState([makeRound('l1', 100, true, 4, 4)], labCfg, 1);
  assert.equal(labAfterOneWin.currentLevel, 0);
  assert.equal(isCycleZeroedForModeSwitch(labAfterOneWin, labCfg, 1), false);
  const labCompleted = getDynamicBetAndState([
    makeRound('l2', 200, true, 2, 2),
    makeRound('l1', 100, true, 4, 4)
  ], labCfg, 1);
  assert.equal(isCycleZeroedForModeSwitch(labCompleted, labCfg, 1), true);

  // 4. Dutch (Holandês): mid 3-round block after 1 win still has dutchBlockRounds=1 -> MUST block!
  const dutchCfg = makeConfig(ManagementMode.DUTCH);
  const dutchMidBlock = getDynamicBetAndState([makeRound('d1', 100, true, 1, 1)], dutchCfg, 1);
  assert.equal(isCycleZeroedForModeSwitch(dutchMidBlock, dutchCfg, 1), false);
  const dutchBlockClosed = getDynamicBetAndState([
    makeRound('d3', 300, true, 1, 1),
    makeRound('d2', 200, true, 1, 1),
    makeRound('d1', 100, true, 1, 1)
  ], dutchCfg, 1);
  assert.equal(isCycleZeroedForModeSwitch(dutchBlockClosed, dutchCfg, 1), true);

  // 5. Star 2.2: G0 win stays flat at G0 (zeroed), while recovery win under deficit remains locked until peak recovery
  const star22Cfg = makeConfig(ManagementMode.STAR_2_2);
  const starCleanWin = getDynamicBetAndState([makeRound('s1', 100, true, 1, 1)], star22Cfg, 1);
  assert.equal(starCleanWin.currentBetSize, 1);
  assert.equal(isCycleZeroedForModeSwitch(starCleanWin, star22Cfg, 1), true);
  const starRecoveryMid = getDynamicBetAndState([
    makeRound('s_l2', 200, false, -2, 2),
    makeRound('s_l1', 100, false, -1, 1)
  ], star22Cfg, 1);
  assert.equal(isCycleZeroedForModeSwitch(starRecoveryMid, star22Cfg, 1), false);
  const starRecoveredPeak = getDynamicBetAndState([
    makeRound('s_w', 300, true, 3, 3),
    makeRound('s_l2', 200, false, -2, 2),
    makeRound('s_l1', 100, false, -1, 1)
  ], star22Cfg, 1);
  assert.equal(isCycleZeroedForModeSwitch(starRecoveredPeak, star22Cfg, 1), true);

  // 6. Sistema +2U/-1U and NFR84
  const sys2uCfg = makeConfig(ManagementMode.SISTEMA_2U_REC1);
  const sys2uMid = getDynamicBetAndState([makeRound('u1', 100, false, -1, 1)], sys2uCfg, 1);
  assert.equal(isCycleZeroedForModeSwitch(sys2uMid, sys2uCfg, 1), false);

  const nfrCfg = makeConfig(ManagementMode.NIVEL_FIXO_RECUPERACAO);
  const nfrMid = getDynamicBetAndState([
    makeRound('n2', 200, true, 1.9, 2, 'B'),
    makeRound('n1', 100, false, -1, 1)
  ], nfrCfg, 1);
  assert.equal(isCycleZeroedForModeSwitch(nfrMid, nfrCfg, 1), true);
  const nfrStillDeficit = getDynamicBetAndState([
    makeRound('n2', 200, true, 2, 2),
    makeRound('n1', 100, false, -3, 3)
  ], nfrCfg, 1);
  assert.equal(isCycleZeroedForModeSwitch(nfrStillDeficit, nfrCfg, 1), false);

  // 7. Oscar Grid Ultimate Híbrido: deficit blocks, closing recovery returns to G0 (true), positive Oscar leg blocks until 3-step cycle closes
  const ogUltCfg = makeConfig(ManagementMode.OSCAR_GRID_ULTIMATE);
  const ogUltLoss = getDynamicBetAndState([
    makeRound('ou2', 200, false, -2, 2),
    makeRound('ou1', 100, false, -1, 1)
  ], ogUltCfg, 1);
  assert.equal(isCycleZeroedForModeSwitch(ogUltLoss, ogUltCfg, 1), false);
  const ogUltRecovered = getDynamicBetAndState([
    makeRound('ou3', 300, true, 3, 3),
    makeRound('ou2', 200, false, -2, 2),
    makeRound('ou1', 100, false, -1, 1)
  ], ogUltCfg, 1);
  assert.equal(ogUltRecovered.currentLevel, 0);
  assert.ok((ogUltRecovered.cycleUnitsBalance || 0) >= 0);
  assert.equal(isCycleZeroedForModeSwitch(ogUltRecovered, ogUltCfg, 1), true);
  // G0 win starts positive Oscar step [1 -> 2 -> 3] so mid-leg switch is blocked until cycle closes
  const ogUltWinFromG0 = getDynamicBetAndState([makeRound('ou_g0', 100, true, 1, 1)], ogUltCfg, 1);
  assert.equal(ogUltWinFromG0.currentLevel, 1);
  assert.equal(isCycleZeroedForModeSwitch(ogUltWinFromG0, ogUltCfg, 1), false);
  const ogUltPosCycleDone = getDynamicBetAndState([
    makeRound('ou_p3', 300, true, 3, 3),
    makeRound('ou_p2', 200, true, 2, 2),
    makeRound('ou_p1', 100, true, 1, 1)
  ], ogUltCfg, 1);
  assert.equal(isCycleZeroedForModeSwitch(ogUltPosCycleDone, ogUltCfg, 1), true);
});

test('resolveAutoBestManagementModeTransition blocks switching mid-cycle or with unrecovered loss and applies cleanly once recovered at G0', () => {
  // Disabled preserves manual or legacy fixed without migrating
  const disabledRes = resolveAutoBestManagementModeTransition({
    enabled: false,
    bestRankedMode: ManagementMode.LABOUCHERE,
    currentMode: 'fixed',
    isCycleZeroed: true
  });
  assert.equal(disabledRes.shouldApply, false);
  assert.equal(disabledRes.status, 'disabled');

  // Mid-cycle by default -> deferred_mid_cycle (MUST NOT change before G0 recovery!)
  const midCycleRes = resolveAutoBestManagementModeTransition({
    enabled: true,
    bestRankedMode: ManagementMode.KELLY_CRITERION,
    currentMode: ManagementMode.MARTINGALE,
    isCycleZeroed: false
  });
  assert.equal(midCycleRes.shouldApply, false);
  assert.equal(midCycleRes.status, 'deferred_mid_cycle');

  // Even if isCycleZeroed is true, an unrecovered session deficit (hasUnrecoveredLoss: true) MUST block switching!
  const unrecoveredLossRes = resolveAutoBestManagementModeTransition({
    enabled: true,
    bestRankedMode: ManagementMode.KELLY_CRITERION,
    currentMode: ManagementMode.MARTINGALE,
    isCycleZeroed: true,
    hasUnrecoveredLoss: true,
    allowMidCycleSwitch: true
  });
  assert.equal(unrecoveredLossRes.shouldApply, false);
  assert.equal(unrecoveredLossRes.status, 'deferred_mid_cycle');

  // Enabled at G0 with zero deficit -> applies #1 mode!
  const g0Res = resolveAutoBestManagementModeTransition({
    enabled: true,
    bestRankedMode: ManagementMode.KELLY_CRITERION,
    currentMode: ManagementMode.MARTINGALE,
    isCycleZeroed: true,
    hasUnrecoveredLoss: false
  });
  assert.equal(g0Res.shouldApply, true);
  assert.equal(g0Res.status, 'applied');
  assert.equal(g0Res.nextMode, ManagementMode.KELLY_CRITERION);

  // Already active -> no redundant update
  const alreadyRes = resolveAutoBestManagementModeTransition({
    enabled: true,
    bestRankedMode: ManagementMode.KELLY_CRITERION,
    currentMode: ManagementMode.KELLY_CRITERION,
    isCycleZeroed: true,
    hasUnrecoveredLoss: false
  });
  assert.equal(alreadyRes.shouldApply, false);
  assert.equal(alreadyRes.status, 'already_active');
});

test('getDynamicBetAndState respects cycleResetAfterRoundId so G0 mode switches start cleanly at 1U even in the same millisecond', () => {
  // Prior session under Martingale ended at G0 after [L(-1), L(-2), W(+4)], all ending on round r3 at ts=1000
  const prevHistoryNewestFirst: GameResult[] = [
    makeRound('r3', 1000, true, 4, 4),
    makeRound('r2', 900, false, -2, 2),
    makeRound('r1', 800, false, -1, 1)
  ];

  // Switching to D'Alembert anchored after r3 must start at G0 (1U), NOT replay r1..r3 into G1 (2U)!
  const dalCfg = makeConfig(ManagementMode.D_ALEMBERT, {
    cycleResetAfterRoundId: 'r3',
    cycleResetTimestamp: 1000
  });
  const afterSwitch = getDynamicBetAndState(prevHistoryNewestFirst, dalCfg, 1);
  assert.equal(afterSwitch.currentLevel, 0);
  assert.equal(afterSwitch.currentBetSize, 1);
  assert.equal(isCycleZeroedForModeSwitch(afterSwitch, dalCfg, 1), true);

  // Adding round r4 in the exact same millisecond (ts=1000) still advances D'Alembert cleanly from G0 -> G1
  const withR4: GameResult[] = [
    makeRound('r4', 1000, false, -1, 1),
    ...prevHistoryNewestFirst
  ];
  const afterR4Loss = getDynamicBetAndState(withR4, dalCfg, 1);
  assert.equal(afterR4Loss.currentLevel, 1);
  assert.equal(afterR4Loss.currentBetSize, 2);
  assert.equal(isCycleZeroedForModeSwitch(afterR4Loss, dalCfg, 1), false);
});

test('evaluateLiveManagementHealth detects 3+ consecutive losses, >=10% drawdown, and <45% win rate underperformance', () => {
  // 3 consecutive losses totaling -R$ 6 on R$ 100 bankroll (6% drawdown) -> triggers underperformance!
  const losingStreak: GameResult[] = [
    makeRound('l3', 300, false, -2, 2),
    makeRound('l2', 200, false, -2, 2),
    makeRound('l1', 100, false, -2, 2)
  ];
  const streakHealth = evaluateLiveManagementHealth({ history: losingStreak, initialBalance: 100 });
  assert.equal(streakHealth.isUnderperforming, true);
  assert.equal(streakHealth.consecutiveLosses, 3);
  assert.equal(streakHealth.drawdownPct, 6);

  // 4 rounds with 10%+ drawdown (-12 on 100) even after a win -> triggers underperformance!
  const ddHistory: GameResult[] = [
    makeRound('d4', 400, true, 2, 2),
    makeRound('d3', 300, false, -6, 6),
    makeRound('d2', 200, false, -4, 4),
    makeRound('d1', 100, false, -4, 4)
  ];
  const ddHealth = evaluateLiveManagementHealth({ history: ddHistory, initialBalance: 100 });
  assert.equal(ddHealth.isUnderperforming, true);
  assert.equal(ddHealth.drawdownPct, 12);

  // Anchor ignores older losses from a previous mode!
  const anchoredHealth = evaluateLiveManagementHealth({
    history: ddHistory,
    initialBalance: 100,
    afterRoundId: 'd3'
  });
  assert.equal(anchoredHealth.entriesSinceSwitch, 1);
  assert.equal(anchoredHealth.isUnderperforming, false);
});

test('resolveAutoBestManagementModeTransition triggers adaptive_failover to next best recent mode when current #1 mode is bleeding on live table', () => {
  const rankedModes = [
    { mode: ManagementMode.KELLY_CRITERION, label: 'Critério de Kelly', score: 52, recentScore: 48, avgProfit: 8, recentAvgProfit: 5 },
    { mode: ManagementMode.OSCAR_GRID_ULTIMATE, label: 'Oscar Grid Ultimate', score: 49, recentScore: 61, avgProfit: 12, recentAvgProfit: 18 },
    { mode: ManagementMode.MARTINGALE, label: 'Martingale', score: 45, recentScore: 40, avgProfit: 6, recentAvgProfit: 4 }
  ];

  // Mid-recovery (isCycleZeroed: false / hasUnrecoveredLoss: true) -> defers adaptive_failover until balance recovers back to G0!
  const deferredFailover = resolveAutoBestManagementModeTransition({
    enabled: true,
    bestRankedMode: ManagementMode.KELLY_CRITERION,
    currentMode: ManagementMode.KELLY_CRITERION,
    isCycleZeroed: false,
    hasUnrecoveredLoss: true,
    rankedModes,
    liveHealth: {
      entriesSinceSwitch: 5,
      winsSinceSwitch: 1,
      lossesSinceSwitch: 4,
      winRatePct: 20,
      netProfitSinceSwitch: -12,
      drawdownPct: 12,
      consecutiveLosses: 3,
      isUnderperforming: true,
      reason: '3 perdas seguidas (-12.0% da banca)'
    },
    demotedModes: []
  });
  assert.equal(deferredFailover.shouldApply, false);
  assert.equal(deferredFailover.status, 'deferred_mid_cycle');

  // Once recovered back to G0 -> adaptive_failover applies to best recovery-capable alternative!
  const failover = resolveAutoBestManagementModeTransition({
    enabled: true,
    bestRankedMode: ManagementMode.KELLY_CRITERION,
    currentMode: ManagementMode.KELLY_CRITERION,
    isCycleZeroed: true,
    hasUnrecoveredLoss: false,
    rankedModes,
    liveHealth: {
      entriesSinceSwitch: 5,
      winsSinceSwitch: 1,
      lossesSinceSwitch: 4,
      winRatePct: 20,
      netProfitSinceSwitch: -12,
      drawdownPct: 12,
      consecutiveLosses: 3,
      isUnderperforming: true,
      reason: '3 perdas seguidas (-12.0% da banca)'
    },
    demotedModes: []
  });

  assert.equal(failover.shouldApply, true);
  assert.equal(failover.status, 'adaptive_failover');
  assert.equal(failover.nextMode, ManagementMode.OSCAR_GRID_ULTIMATE);

  // Once Kelly is demoted for the session, Auto 1º IA stays on Oscar Grid Ultimate instead of bouncing right back to Kelly!
  const stayOnReplacement = resolveAutoBestManagementModeTransition({
    enabled: true,
    bestRankedMode: ManagementMode.KELLY_CRITERION,
    currentMode: ManagementMode.OSCAR_GRID_ULTIMATE,
    isCycleZeroed: false,
    rankedModes,
    liveHealth: {
      entriesSinceSwitch: 1,
      winsSinceSwitch: 1,
      lossesSinceSwitch: 0,
      winRatePct: 100,
      netProfitSinceSwitch: 3,
      drawdownPct: 0,
      consecutiveLosses: 0,
      isUnderperforming: false,
      reason: null
    },
    demotedModes: [ManagementMode.KELLY_CRITERION]
  });
  assert.equal(stayOnReplacement.shouldApply, false);
  assert.equal(stayOnReplacement.status, 'already_active');
});

test('resolveBankrollOperationalProfile supports selectable 1%-10% entryPctOverride and keeps Adaptar à Banca micro bankroll at 1%', () => {
  // Adaptar à Banca on R$ 100 must use 1% (R$ 1.00), NOT 2% (R$ 2.00)
  const microAdapt = resolveBankrollOperationalProfile(100, {
    tableMinChip: 1,
    adaptToBankroll: true
  });
  assert.equal(microAdapt.entryPct, 1);
  assert.equal(microAdapt.initialBet, 1);
  assert.equal(microAdapt.effectiveEntryPct, 1);

  // Selectable 1% through 10% on R$ 100 and R$ 1,000 bankrolls
  for (let pct = 1; pct <= 10; pct++) {
    const p100 = resolveBankrollOperationalProfile(100, {
      tableMinChip: 1,
      adaptToBankroll: false,
      entryPctOverride: pct
    });
    assert.equal(p100.entryPct, pct);
    assert.equal(p100.initialBet, pct);
    assert.equal(p100.tierLabel, `Base Fixa ${pct}%`);

    const p1000 = resolveBankrollOperationalProfile(1000, {
      tableMinChip: 1,
      adaptToBankroll: false,
      entryPctOverride: pct
    });
    assert.equal(p1000.entryPct, pct);
    assert.equal(p1000.initialBet, pct * 10);
  }

  // Clamping out-of-range overrides cleanly to [1, 10]
  const clampedHigh = resolveBankrollOperationalProfile(100, {
    tableMinChip: 1,
    adaptToBankroll: false,
    entryPctOverride: 25
  });
  assert.equal(clampedHigh.entryPct, 10);
  assert.equal(clampedHigh.initialBet, 10);
});


