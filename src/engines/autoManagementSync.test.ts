import assert from 'node:assert/strict';
import test from 'node:test';
import { GameResult, GameType, ManagementConfig, ManagementMode, RiskProfile } from '../types';
import { getDynamicBetAndState, getInitialProgressionState } from './progressionEngine';
import {
  isCycleZeroedForModeSwitch,
  resolveAutoBestManagementModeTransition
} from './autoManagementSync';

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

  // 2. Oscar's Grind: 1 loss leaves currentLevel=0 but cycleProfit=-1 -> MUST still block mid-cycle!
  const ogCfg = makeConfig(ManagementMode.OSCARS_GRIND);
  const ogAfterLoss = getDynamicBetAndState([makeRound('og1', 100, false, -1, 1)], ogCfg, 1);
  assert.equal(ogAfterLoss.currentLevel, 0);
  assert.equal(isCycleZeroedForModeSwitch(ogAfterLoss, ogCfg, 1), false);
  // Banker 0.95 win at G0 leaves cycleProfit=0.95 < 1 -> still in cycle until cycle finishes
  const ogAfterBankerWin = getDynamicBetAndState([makeRound('ogb1', 100, true, 0.95, 1, 'B')], ogCfg, 1);
  assert.equal(isCycleZeroedForModeSwitch(ogAfterBankerWin, ogCfg, 1), false);
  // Player +1 win closes cycle cleanly back to G0
  const ogClosed = getDynamicBetAndState([makeRound('ogp1', 100, true, 1, 1, 'P')], ogCfg, 1);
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

  // 5. Star 2.2 / Star 2.0 / Sistema 1-3-2-6 / Soros: 1st win leaves consecutiveWins=1 or currentLevel=1 -> MUST block!
  const star22Cfg = makeConfig(ManagementMode.STAR_2_2);
  const starOneWin = getDynamicBetAndState([makeRound('s1', 100, true, 1, 1)], star22Cfg, 1);
  assert.equal(isCycleZeroedForModeSwitch(starOneWin, star22Cfg, 1), false);
  const starTwoWins = getDynamicBetAndState([
    makeRound('s2', 200, true, 1.5, 1.5),
    makeRound('s1', 100, true, 1, 1)
  ], star22Cfg, 1);
  assert.equal(isCycleZeroedForModeSwitch(starTwoWins, star22Cfg, 1), true);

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

  // 7. Oscar Grid Ultimate: deficit blocks (even after partial win), closing recovery to >=0 unlocks even if level stays > 1
  const ogUltCfg = makeConfig(ManagementMode.OSCAR_GRID_ULTIMATE);
  const ogUltLoss = getDynamicBetAndState([
    makeRound('ou2', 200, false, -1, 1),
    makeRound('ou1', 100, false, -1, 1)
  ], ogUltCfg, 1);
  assert.equal(isCycleZeroedForModeSwitch(ogUltLoss, ogUltCfg, 1), false);
  const ogUltRecovered = getDynamicBetAndState([
    makeRound('ou3', 300, true, 2, 2),
    makeRound('ou2', 200, false, -1, 1),
    makeRound('ou1', 100, false, -1, 1)
  ], ogUltCfg, 1);
  assert.ok(ogUltRecovered.currentLevel > 0);
  assert.ok((ogUltRecovered.cycleUnitsBalance || 0) >= 0);
  assert.equal(isCycleZeroedForModeSwitch(ogUltRecovered, ogUltCfg, 1), true);
  const ogUltWinFromG0 = getDynamicBetAndState([makeRound('ou_g0', 100, true, 1, 1)], ogUltCfg, 1);
  assert.equal(isCycleZeroedForModeSwitch(ogUltWinFromG0, ogUltCfg, 1), true);
});

test('resolveAutoBestManagementModeTransition defers mid-cycle and applies strictly at G0 while respecting disabled state', () => {
  // Disabled preserves manual or legacy fixed without migrating
  const disabledRes = resolveAutoBestManagementModeTransition({
    enabled: false,
    bestRankedMode: ManagementMode.LABOUCHERE,
    currentMode: 'fixed',
    isCycleZeroed: true
  });
  assert.equal(disabledRes.shouldApply, false);
  assert.equal(disabledRes.status, 'disabled');

  // Enabled mid-cycle -> MUST defer!
  const midCycleRes = resolveAutoBestManagementModeTransition({
    enabled: true,
    bestRankedMode: ManagementMode.KELLY_CRITERION,
    currentMode: ManagementMode.MARTINGALE,
    isCycleZeroed: false
  });
  assert.equal(midCycleRes.shouldApply, false);
  assert.equal(midCycleRes.status, 'deferred_mid_cycle');
  assert.equal(midCycleRes.nextMode, ManagementMode.KELLY_CRITERION);

  // Enabled at G0 -> applies #1 mode!
  const g0Res = resolveAutoBestManagementModeTransition({
    enabled: true,
    bestRankedMode: ManagementMode.KELLY_CRITERION,
    currentMode: ManagementMode.MARTINGALE,
    isCycleZeroed: true
  });
  assert.equal(g0Res.shouldApply, true);
  assert.equal(g0Res.status, 'applied');
  assert.equal(g0Res.nextMode, ManagementMode.KELLY_CRITERION);

  // Already active -> no redundant update
  const alreadyRes = resolveAutoBestManagementModeTransition({
    enabled: true,
    bestRankedMode: ManagementMode.KELLY_CRITERION,
    currentMode: ManagementMode.KELLY_CRITERION,
    isCycleZeroed: true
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
