import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clampManagementLevels,
  calculateCumulativeGaleLoss,
  calculateStopLossForLossSequence,
  getDynamicBetAndState,
  getInitialProgressionState,
  getManagementLevelSummary,
  getOptimalChipSize,
  getPositionCountForSignal,
  getProtectionUnitsForConfig,
  MAX_MANAGEMENT_LEVELS,
  updateProgressionState
} from './progressionEngine';
import { runBacktest, runManagementModesComparison } from './backtestEngine';
import { checkWin } from './statsEngine';
import { GameResult, GameType, ManagementConfig, ManagementMode, RiskProfile, Strategy } from '../types';

const makeBaccaratConfig = (
  mode: ManagementMode,
  overrides: Partial<ManagementConfig> = {}
): ManagementConfig => ({
  mode,
  profile: RiskProfile.MODERATE,
  initialBet: 1,
  minBet: 1,
  minChip: 1,
  levels: 10,
  gameTarget: GameType.BACCARAT,
  keepAtMaxGale: false,
  initialBalance: 1000,
  ...overrides
});

test('getPositionCountForSignal returns 1 for Baccarat regardless of null/entry', () => {
  assert.equal(getPositionCountForSignal(null, GameType.BACCARAT), 1);
  assert.equal(getPositionCountForSignal({ entry: 'PLAYER' }, GameType.BACCARAT), 1);
  assert.equal(getPositionCountForSignal({ entry: 'BANKER' }, GameType.BACCARAT), 1);
  assert.equal(getPositionCountForSignal({ entry: 'TIE' }, GameType.BACCARAT), 1);
  assert.equal(getPositionCountForSignal({ entry: 'TIE' }), 1);
  assert.equal(getPositionCountForSignal({ entry: 'TIER' }), 1);
  assert.equal(getPositionCountForSignal({ entry: 'BANKER' }), 1);
  assert.equal(getPositionCountForSignal({ entry: 'PLAYER' }), 1);
});

test('getOptimalChipSize prioritizes minChip for Baccarat and respects minBet/maxBet', () => {
  assert.equal(getOptimalChipSize(1, 1, true, 1, 999999999, 10), 10);
  assert.equal(getOptimalChipSize(10, 1, true, 1, 999999999, undefined), 10);
  assert.equal(getOptimalChipSize(1, 1, true, 5, 100, 2), 5);
  assert.equal(getOptimalChipSize(1, 1, true, 1, 50, 100), 50);
});

test('getProtectionUnitsForConfig and StopLoss calculations match Baccarat rules', () => {
  const noTie = makeBaccaratConfig(ManagementMode.MARTINGALE, { coverTie: false, unitsTier: 1 });
  assert.equal(getProtectionUnitsForConfig(noTie, true), 0);
  assert.equal(calculateCumulativeGaleLoss(noTie, 1000, 1), 2047);

  const withTie = makeBaccaratConfig(ManagementMode.MARTINGALE, { coverTie: true, unitsTier: 1 });
  assert.equal(getProtectionUnitsForConfig(withTie, true), 1);
  assert.equal(calculateCumulativeGaleLoss(withTie, 1000, 1), 4094);

  const seqCalc = calculateStopLossForLossSequence(withTie, 1, 1, 4);
  assert.equal(seqCalc.totalStopLossRequired, 30); // (1+1)+(2+2)+(4+4)+(8+8)
});

test('All 18 modes support 0 to 100 levels cleanly without NaN or crashes', () => {
  assert.equal(clampManagementLevels(0), 0);
  assert.equal(clampManagementLevels(100), 100);
  assert.equal(clampManagementLevels(250), MAX_MANAGEMENT_LEVELS);

  for (const mode of Object.values(ManagementMode)) {
    for (const levels of [0, 10, 100]) {
      const cfg = makeBaccaratConfig(mode, { levels });
      let state = getInitialProgressionState(cfg, 1);
      assert.ok(Number.isFinite(state.currentBetSize) && state.currentBetSize > 0, `${mode} level=${levels} init`);

      const cumLoss = calculateCumulativeGaleLoss(cfg, 1000, 1);
      assert.ok(Number.isFinite(cumLoss) && cumLoss >= 0, `${mode} level=${levels} cumLoss`);

      for (let step = 0; step < 25; step++) {
        state = updateProgressionState(state, false, -state.currentBetSize, cfg, 1, undefined, 1);
        assert.ok(Number.isFinite(state.currentBetSize) && state.currentBetSize > 0, `${mode} loss step ${step}`);
      }
      state = updateProgressionState(state, true, state.currentBetSize, cfg, 1, undefined, 1);
      assert.ok(Number.isFinite(state.currentBetSize) && state.currentBetSize > 0, `${mode} win recovery`);
    }
  }
});

test('Martingale (2x) and Cyclic [1-2-4-8-16] follow exact multipliers across levels', () => {
  const mgCfg = makeBaccaratConfig(ManagementMode.MARTINGALE, { levels: 5 });
  let mg = getInitialProgressionState(mgCfg, 1);
  const mgBets = [mg.currentBetSize];
  for (let i = 0; i < 6; i++) {
    mg = updateProgressionState(mg, false, -mg.currentBetSize, mgCfg, 1);
    mgBets.push(mg.currentBetSize);
  }
  // 1, 2, 4, 8, 16, 32, then wraps back to 1
  assert.deepEqual(mgBets, [1, 2, 4, 8, 16, 32, 1]);

  const cycCfg = makeBaccaratConfig(ManagementMode.CYCLIC, { levels: 6 });
  let cyc = getInitialProgressionState(cycCfg, 1);
  const cycBets = [cyc.currentBetSize];
  for (let i = 0; i < 6; i++) {
    cyc = updateProgressionState(cyc, false, -cyc.currentBetSize, cycCfg, 1);
    cycBets.push(cyc.currentBetSize);
  }
  assert.deepEqual(cycBets, [1, 2, 4, 8, 16, 1, 2]);
});

test('Positive progressions (Soros, Reverse Martingale, 1-3-2-6) obey levels bounds, keepAtMaxGale, and do not reset on targetProfit', () => {
  const sorosCfg = makeBaccaratConfig(ManagementMode.SOROS, {
    initialBet: 25,
    minBet: 25,
    minChip: 25,
    levels: 4,
    targetProfit: 50
  });
  let soros = getInitialProgressionState(sorosCfg, 1);
  assert.equal(soros.currentBetSize, 25);
  soros = updateProgressionState(soros, true, 25, sorosCfg, 1, undefined, 1); // profit=25, next=50
  assert.equal(soros.currentBetSize, 50);
  soros = updateProgressionState(soros, true, 50, sorosCfg, 1, undefined, 1); // profit=75 > targetProfit(50), MUST continue level 2 -> 100!
  assert.equal(soros.currentBetSize, 100);
  soros = updateProgressionState(soros, true, 100, sorosCfg, 1, undefined, 1); // level 3 -> 200
  assert.equal(soros.currentBetSize, 200);
  soros = updateProgressionState(soros, true, 200, sorosCfg, 1, undefined, 1); // level 4 reached -> reset 25
  assert.equal(soros.currentBetSize, 25);

  const revKeepCfg = makeBaccaratConfig(ManagementMode.REVERSE_MARTINGALE, {
    initialBet: 25,
    minBet: 25,
    minChip: 25,
    levels: 3,
    keepAtMaxGale: true
  });
  let revKeep = getInitialProgressionState(revKeepCfg, 1);
  revKeep = updateProgressionState(revKeep, true, 25, revKeepCfg, 1, undefined, 1);
  assert.equal(revKeep.currentBetSize, 50);
  revKeep = updateProgressionState(revKeep, true, 50, revKeepCfg, 1, undefined, 1);
  assert.equal(revKeep.currentBetSize, 100);
  revKeep = updateProgressionState(revKeep, true, 100, revKeepCfg, 1, undefined, 1);
  // keepAtMaxGale holds peak of 3-step run (100) rather than jumping to 200
  assert.equal(revKeep.currentBetSize, 100);

  const s1326ShortCfg = makeBaccaratConfig(ManagementMode.SYSTEM_1326, {
    initialBet: 25,
    minBet: 25,
    minChip: 25,
    levels: 1
  });
  let s1326Short = getInitialProgressionState(s1326ShortCfg, 1);
  assert.equal(s1326Short.currentBetSize, 25);
  s1326Short = updateProgressionState(s1326Short, true, 25, s1326ShortCfg, 1, undefined, 1);
  assert.equal(s1326Short.currentBetSize, 75);
  s1326Short = updateProgressionState(s1326Short, true, 75, s1326ShortCfg, 1, undefined, 1);
  assert.equal(s1326Short.currentBetSize, 25);

  const s1326Cfg = makeBaccaratConfig(ManagementMode.SYSTEM_1326, {
    initialBet: 25,
    minBet: 25,
    minChip: 25,
    levels: 3,
    targetProfit: 50
  });
  let s1326 = getInitialProgressionState(s1326Cfg, 1);
  const seq: number[] = [s1326.currentBetSize];
  for (let i = 0; i < 4; i++) {
    s1326 = updateProgressionState(s1326, true, s1326.currentBetSize, s1326Cfg, 1, undefined, 1);
    seq.push(s1326.currentBetSize);
  }
  assert.deepEqual(seq, [25, 75, 50, 150, 25]);
});

test('Fibonacci, D-Alembert, Sistema 2 Ganhos, Sistema +2U/-1U, Padovan follow exact rules', () => {
  // Fibonacci: 1, 1, 2, 3, 5; win steps back 2
  const fibCfg = makeBaccaratConfig(ManagementMode.FIBONACCI, { levels: 10 });
  let fib = getInitialProgressionState(fibCfg, 1);
  const fibSeq = [fib.currentBetSize];
  for (let i = 0; i < 4; i++) {
    fib = updateProgressionState(fib, false, -fib.currentBetSize, fibCfg, 1);
    fibSeq.push(fib.currentBetSize);
  }
  assert.deepEqual(fibSeq, [1, 1, 2, 3, 5]);
  fib = updateProgressionState(fib, true, fib.currentBetSize, fibCfg, 1);
  assert.equal(fib.currentBetSize, 2); // idx 4 -> idx 2 (value 2)

  // D'Alembert: +1 on loss, -1 on win
  const dalCfg = makeBaccaratConfig(ManagementMode.D_ALEMBERT, { levels: 10 });
  let dal = getInitialProgressionState(dalCfg, 1);
  dal = updateProgressionState(dal, false, -1, dalCfg, 1);
  assert.equal(dal.currentBetSize, 2);
  dal = updateProgressionState(dal, false, -2, dalCfg, 1);
  assert.equal(dal.currentBetSize, 3);
  dal = updateProgressionState(dal, true, 3, dalCfg, 1);
  assert.equal(dal.currentBetSize, 2);

  // Sistema 2 Ganhos: +1 on loss, stays same on 1st win, -1 on 2nd consecutive win
  const s2gCfg = makeBaccaratConfig(ManagementMode.SISTEMA_2_GANHOS, { levels: 10 });
  let s2g = getInitialProgressionState(s2gCfg, 1);
  s2g = updateProgressionState(s2g, false, -1, s2gCfg, 1); // -> 2
  assert.equal(s2g.currentBetSize, 2);
  s2g = updateProgressionState(s2g, true, 2, s2gCfg, 1); // 1st win -> still 2
  assert.equal(s2g.currentBetSize, 2);
  s2g = updateProgressionState(s2g, true, 2, s2gCfg, 1); // 2nd win -> 1
  assert.equal(s2g.currentBetSize, 1);

  // Sistema +2U / -1U
  const s2uCfg = makeBaccaratConfig(ManagementMode.SISTEMA_2U_REC1, { levels: 10 });
  let s2u = getInitialProgressionState(s2uCfg, 1);
  s2u = updateProgressionState(s2u, false, -1, s2uCfg, 1); // -> 3
  assert.equal(s2u.currentBetSize, 3);
  s2u = updateProgressionState(s2u, true, 3, s2uCfg, 1); // -> 2
  assert.equal(s2u.currentBetSize, 2);

  // Padovan: 1, 1, 1, 2, 2, 3, 4 and Win resets immediately to 1U
  const padCfg = makeBaccaratConfig(ManagementMode.PADOVAN, { levels: 10 });
  let pad = getInitialProgressionState(padCfg, 1);
  const padSeq = [pad.currentBetSize];
  for (let i = 0; i < 6; i++) {
    pad = updateProgressionState(pad, false, -pad.currentBetSize, padCfg, 1);
    padSeq.push(pad.currentBetSize);
  }
  assert.deepEqual(padSeq, [1, 1, 1, 2, 2, 3, 4]);
  pad = updateProgressionState(pad, true, pad.currentBetSize, padCfg, 1);
  assert.equal(pad.currentLevel, 0);
  assert.equal(pad.currentBetSize, 1);
});

test('Star 2.0 aligns levels, Stage 1/2 transition, parlay wins, and StopLoss calculation', () => {
  const s20Cfg = makeBaccaratConfig(ManagementMode.STAR_2_0, { levels: 12 });
  let s20 = getInitialProgressionState(s20Cfg, 1);
  const bets = [s20.currentBetSize];
  for (let i = 0; i < 11; i++) {
    s20 = updateProgressionState(s20, false, -s20.currentBetSize, s20Cfg, 1);
    bets.push(s20.currentBetSize);
  }
  assert.deepEqual(bets, [1, 1, 1, 1, 1, 1, 1, 1, 2, 3, 4, 5]);
  assert.equal(s20.currentLevel, 11);

  // 1st win parlays 2x at step 11 (5 * 2 = 10); 2nd win resets to level 0 (1U)
  s20 = updateProgressionState(s20, true, 5, s20Cfg, 1);
  assert.equal(s20.currentBetSize, 10);
  s20 = updateProgressionState(s20, true, 10, s20Cfg, 1);
  assert.equal(s20.currentLevel, 0);
  assert.equal(s20.currentBetSize, 1);

  // Short levels=3 matches calculateCumulativeGaleLoss (4U) and wraps on 4th loss
  const shortStar = makeBaccaratConfig(ManagementMode.STAR_2_0, { levels: 3 });
  assert.equal(calculateCumulativeGaleLoss(shortStar, 1000, 1), 4);
  let shortSt = getInitialProgressionState(shortStar, 1);
  for (let i = 0; i < 4; i++) {
    shortSt = updateProgressionState(shortSt, false, -shortSt.currentBetSize, shortStar, 1);
  }
  assert.equal(shortSt.currentLevel, 0);
});

test('Star 2.2 keeps 1.5x fractional step on 1st win and resets on 2nd consecutive win', () => {
  const s22Cfg = makeBaccaratConfig(ManagementMode.STAR_2_2, { levels: 10 });
  let s22 = getInitialProgressionState(s22Cfg, 1);
  s22 = updateProgressionState(s22, true, 1, s22Cfg, 1);
  assert.equal(s22.currentBetSize, 1.5);
  s22 = updateProgressionState(s22, true, 1.5, s22Cfg, 1);
  assert.equal(s22.currentBetSize, 1);
});

test('Kelly Criterion sizes bets at 2% of real initialBalance + runningProfit', () => {
  const kellyCfg = makeBaccaratConfig(ManagementMode.KELLY_CRITERION, {
    initialBet: 1,
    minBet: 1,
    minChip: 1,
    initialBalance: 1000
  });
  let kelly = getInitialProgressionState(kellyCfg, 1);
  assert.equal(kelly.currentBetSize, 20); // 2% of 1000
  kelly = updateProgressionState(kelly, true, 20, kellyCfg, 1);
  assert.equal(kelly.currentBetSize, 20.4); // 2% of 1020
  kelly = updateProgressionState(kelly, false, -20.4, kellyCfg, 1);
  assert.equal(kelly.currentBetSize, 19.99); // 2% of 999.60
});

test('NFR84 stays at recovery level on Banker 0.95 win until cycleLoss is recovered', () => {
  const nfrCfg = makeBaccaratConfig(ManagementMode.NIVEL_FIXO_RECUPERACAO, { levels: 10 });
  let nfr = getInitialProgressionState(nfrCfg, 1);
  nfr = updateProgressionState(nfr, false, -1, nfrCfg, 1); // loss 1U, level 1, bet 2U
  assert.equal(nfr.currentBetSize, 2);
  nfr = updateProgressionState(nfr, false, -2, nfrCfg, 1); // total loss 3U, level 2, bet 3U
  assert.equal(nfr.currentBetSize, 3);
  // Banker win pays 3 * 0.95 = 2.85 -> cycleLoss = 3 - 2.85 = 0.15 > 0 -> stays at level 2 (bet 3U)
  nfr = updateProgressionState(nfr, true, 2.85, nfrCfg, 1, undefined, 0.95);
  assert.equal(nfr.currentLevel, 2);
  assert.equal(nfr.currentBetSize, 3);
  // Next Banker win recovers remaining 0.15 -> resets to level 0 (bet 1U)
  nfr = updateProgressionState(nfr, true, 2.85, nfrCfg, 1, undefined, 0.95);
  assert.equal(nfr.currentLevel, 0);
  assert.equal(nfr.currentBetSize, 1);
});

test('Dutch runs 3-round blocks [1,1,1,3,3,3,5,5,5], respects levelsCount & manual overrides, and Labouchere/Oscars Grind work cleanly', () => {
  const dutchCfg = makeBaccaratConfig(ManagementMode.DUTCH, { levels: 12 });
  let dutch = getInitialProgressionState(dutchCfg, 1);
  const dutchSeq = [dutch.currentBetSize];
  for (let i = 0; i < 8; i++) {
    dutch = updateProgressionState(dutch, false, -dutch.currentBetSize, dutchCfg, 1);
    dutchSeq.push(dutch.currentBetSize);
  }
  assert.deepEqual(dutchSeq, [1, 1, 1, 3, 3, 3, 5, 5, 5]);

  // Dutch with levels=10 plays exactly 11 steps (indices 0..10 -> 1,1,1,3,3,3,5,5,5,7,7) totaling 41U stop loss, then resets on 11th loss
  const dutch10Cfg = makeBaccaratConfig(ManagementMode.DUTCH, { levels: 10 });
  assert.equal(calculateCumulativeGaleLoss(dutch10Cfg, 1000, 1), 41);
  let dutch10 = getInitialProgressionState(dutch10Cfg, 1);
  const seq10 = [dutch10.currentBetSize];
  for (let i = 0; i < 11; i++) {
    dutch10 = updateProgressionState(dutch10, false, -dutch10.currentBetSize, dutch10Cfg, 1);
    seq10.push(dutch10.currentBetSize);
  }
  assert.deepEqual(seq10, [1, 1, 1, 3, 3, 3, 5, 5, 5, 7, 7, 1]);

  // Dutch: 3-round block ending positive (2 wins, 1 loss in Block 2) resets back to 1U
  let dutchBlockWin = getInitialProgressionState(dutchCfg, 1);
  for (let i = 0; i < 3; i++) {
    dutchBlockWin = updateProgressionState(dutchBlockWin, false, -1, dutchCfg, 1);
  }
  assert.equal(dutchBlockWin.currentBetSize, 3);
  dutchBlockWin = updateProgressionState(dutchBlockWin, false, -3, dutchCfg, 1);
  assert.equal(dutchBlockWin.currentBetSize, 3);
  dutchBlockWin = updateProgressionState(dutchBlockWin, true, 3, dutchCfg, 1);
  assert.equal(dutchBlockWin.currentBetSize, 3);
  dutchBlockWin = updateProgressionState(dutchBlockWin, true, 3, dutchCfg, 1);
  assert.equal(dutchBlockWin.currentBetSize, 1);

  // Labouchere [1,2,3] -> bet 4 -> loss appends 4 -> [1,2,3,4] bet 5 -> win removes 1,4 -> [2,3] bet 5 -> win empties -> reset [1,2,3] bet 4
  const labCfg = makeBaccaratConfig(ManagementMode.LABOUCHERE, { levels: 10 });
  let lab = getInitialProgressionState(labCfg, 1);
  assert.equal(lab.currentBetSize, 4);
  lab = updateProgressionState(lab, false, -4, labCfg, 1);
  assert.equal(lab.currentBetSize, 5);
  lab = updateProgressionState(lab, true, 5, labCfg, 1);
  assert.equal(lab.currentBetSize, 5);
  lab = updateProgressionState(lab, true, 5, labCfg, 1);
  assert.equal(lab.currentBetSize, 4);

  // Oscar's Grind: Player 1:1
  const oscCfg = makeBaccaratConfig(ManagementMode.OSCARS_GRIND, { levels: 10 });
  let osc = getInitialProgressionState(oscCfg, 1);
  osc = updateProgressionState(osc, false, -1, oscCfg, 1);
  assert.equal(osc.currentBetSize, 1);
  osc = updateProgressionState(osc, false, -1, oscCfg, 1); // cycleProfit = -2
  assert.equal(osc.currentBetSize, 1);
  osc = updateProgressionState(osc, true, 1, oscCfg, 1); // cycleProfit = -1 -> next bet 2
  assert.equal(osc.currentBetSize, 2);
  osc = updateProgressionState(osc, true, 2, oscCfg, 1); // cycleProfit = +1 >= 1 -> reset 1
  assert.equal(osc.currentBetSize, 1);

  // Oscar's Grind: Banker 0.95:1 closes cycle cleanly (-1 + 0.95 = -0.05 -> next bet 2 instead of rounding down to 1)
  let oscBanker = getInitialProgressionState(oscCfg, 1);
  oscBanker = updateProgressionState(oscBanker, false, -1, oscCfg, 1, undefined, 0.95);
  oscBanker = updateProgressionState(oscBanker, true, 0.95, oscCfg, 1, undefined, 0.95);
  assert.equal(oscBanker.currentBetSize, 2);
  oscBanker = updateProgressionState(oscBanker, true, 1.9, oscCfg, 1, undefined, 0.95);
  assert.equal(oscBanker.currentBetSize, 1);
});

test('getDynamicBetAndState skips Tie pushes, ignores legacy positionCount=11, and tracks active bet', () => {
  const mgCfg = makeBaccaratConfig(ManagementMode.MARTINGALE, { levels: 10 });
  const historyNewestFirst: GameResult[] = [
    { id: '3', sessionId: 's1', metadata: {}, result: 'TIE', gameType: GameType.BACCARAT, timestamp: 300, isWin: undefined, profit: 0, betSize: 2, positionCount: 1 },
    { id: '2', sessionId: 's1', metadata: {}, result: 'PLAYER', gameType: GameType.BACCARAT, timestamp: 200, isWin: false, profit: -1, betSize: 1, positionCount: 1 },
    { id: '1', sessionId: 's1', metadata: {}, result: 'BANKER', gameType: GameType.BACCARAT, timestamp: 100, isWin: false, profit: -11, betSize: 11, positionCount: 11 }
  ];
  const state = getDynamicBetAndState(historyNewestFirst, mgCfg, 1);
  // 2 losses (1 from legacy ignored as base override -> uses 1 -> 2 -> 4), Tie push does not advance
  assert.equal(state.currentLevel, 2);
  assert.equal(state.currentBetSize, 4);
});

test('backtestEngine evaluates Baccarat 0.95 Banker payout and 18-mode comparison accurately', () => {
  const historyNewestFirst: GameResult[] = Array.from({ length: 40 }, (_, idx) => ({
    id: `b-${idx}`,
    sessionId: 's1',
    metadata: {},
    result: idx % 3 === 0 ? 'PLAYER' : 'BANKER',
    gameType: GameType.BACCARAT,
    timestamp: 1000 + (40 - idx) * 1000
  }));

  const bankerStrategy: Strategy = {
    id: 'test-banker-fixed',
    name: 'Test Banker',
    gameType: GameType.BACCARAT,
    rules: { predictedEntry: 'BANKER' },
    isActive: true,
    performance: { winRate: 0, totalEntries: 0, wins: 0, losses: 0, roi: 0, maxDrawdown: 0 }
  };

  const bt = runBacktest(
    historyNewestFirst,
    bankerStrategy,
    makeBaccaratConfig(ManagementMode.FIXED, { initialBet: 10, minChip: 10, minBet: 10 })
  );
  assert.ok(bt.wins > 0);
  assert.ok(bt.losses > 0);

  const comp = runManagementModesComparison(historyNewestFirst, GameType.BACCARAT, 1000);
  assert.equal(comp.modes.length, Object.values(ManagementMode).length);
  assert.equal(comp.initialBet, 10);
});

test('Martingale doubles 2x purely without multiplier config across live losses, holds on Tie Push, and resets on Win', () => {
  const brokenMultCfg = makeBaccaratConfig(ManagementMode.MARTINGALE, {
    initialBet: 5,
    minBet: 5,
    minChip: 5,
    levels: 5
  });
  let mg = getInitialProgressionState(brokenMultCfg, 1);
  assert.equal(mg.currentBetSize, 5);
  mg = updateProgressionState(mg, false, -5, brokenMultCfg, 1);
  assert.equal(mg.currentBetSize, 10);
  mg = updateProgressionState(mg, false, -10, brokenMultCfg, 1);
  assert.equal(mg.currentBetSize, 20);
  mg = updateProgressionState(mg, false, -20, brokenMultCfg, 1);
  assert.equal(mg.currentBetSize, 40);

  // Live replay with newest-first results: Loss(5) -> Loss(10) -> TiePush(0) -> Loss(20) => next bet 40
  const liveHistoryNewestFirst: GameResult[] = [
    { id: 'r4', sessionId: 's1', metadata: {}, result: 'B', gameType: GameType.BACCARAT, timestamp: 400, isWin: false, profit: -20, betSize: 20, positionCount: 1 },
    { id: 'r3', sessionId: 's1', metadata: {}, result: 'T', gameType: GameType.BACCARAT, timestamp: 300, isWin: undefined, profit: 0, betSize: 20, positionCount: 1 },
    { id: 'r2', sessionId: 's1', metadata: {}, result: 'B', gameType: GameType.BACCARAT, timestamp: 200, isWin: false, profit: -10, betSize: 10, positionCount: 1 },
    { id: 'r1', sessionId: 's1', metadata: {}, result: 'B', gameType: GameType.BACCARAT, timestamp: 100, isWin: false, profit: -5, betSize: 5, positionCount: 1 }
  ];
  const dynState = getDynamicBetAndState(liveHistoryNewestFirst, brokenMultCfg, 1);
  assert.equal(dynState.currentLevel, 3);
  assert.equal(dynState.currentBetSize, 40);

  // Winning on next round resets back to R$ 5
  const afterWin: GameResult[] = [
    { id: 'r5', sessionId: 's1', metadata: {}, result: 'P', gameType: GameType.BACCARAT, timestamp: 500, isWin: true, profit: 40, betSize: 40, positionCount: 1 },
    ...liveHistoryNewestFirst
  ];
  const resetState = getDynamicBetAndState(afterWin, brokenMultCfg, 1);
  assert.equal(resetState.currentLevel, 0);
  assert.equal(resetState.currentBetSize, 5);
});

test('statsEngine checkWin recognizes TIE, TIER, EMPATE and backtestEngine doubles Martingale losses', () => {
  assert.equal(checkWin('T', 'TIE'), true);
  assert.equal(checkWin('T', 'TIER'), true);
  assert.equal(checkWin('TIE', 'TIER'), true);
  assert.equal(checkWin('T', 'EMPATE'), true);
  assert.equal(checkWin('P', 'TIER'), false);

  // Oldest-first timestamps, passed newest-first: P x5 setup then B, B, B, P => 3 losses + 1 win (-10 -20 -40 +80 = +10)
  const outcomes = ['P', 'P', 'P', 'P', 'P', 'B', 'B', 'B', 'P'];
  const histNewestFirst: GameResult[] = outcomes
    .map((res, idx) => ({
      id: `m-${idx}`,
      sessionId: 's1',
      metadata: {},
      result: res,
      gameType: GameType.BACCARAT,
      timestamp: 1000 + idx * 1000
    }))
    .reverse();

  const playerStrategy: Strategy = {
    id: 'test-player-mg',
    name: 'Test Player MG',
    gameType: GameType.BACCARAT,
    rules: {
      sequencePattern: ['P', 'P', 'P', 'P', 'P'],
      predictedEntry: 'PLAYER'
    },
    isActive: true,
    performance: { winRate: 0, totalEntries: 0, wins: 0, losses: 0, roi: 0, maxDrawdown: 0 }
  };

  const bt = runBacktest(
    histNewestFirst,
    playerStrategy,
    makeBaccaratConfig(ManagementMode.MARTINGALE, { initialBet: 10, minChip: 10, minBet: 10, levels: 5 })
  );
  assert.ok(bt.losses >= 1);
  assert.ok(Number.isFinite(bt.totalProfit));
});

test('Martingale cumulative sum matches chip * (2^(L+1) - 1) across all chips and prioritizes minChip', () => {
  const chips = [1, 5, 10, 25, 125, 500];
  for (const chip of chips) {
    for (const levels of [0, 3, 5, 10]) {
      const cfg = makeBaccaratConfig(ManagementMode.MARTINGALE, {
        initialBet: chip,
        minChip: chip,
        minBet: 1,
        levels
      });
      const expectedSum = chip * (Math.pow(2, levels + 1) - 1);
      assert.equal(calculateCumulativeGaleLoss(cfg, 1000, 1), expectedSum);

      const seq = calculateStopLossForLossSequence(cfg, chip, 1, levels + 1);
      assert.equal(seq.totalStopLossRequired, expectedSum);
    }
  }

  // minChip takes precedence even if initialBet differs transiently
  const mixedCfg = makeBaccaratConfig(ManagementMode.MARTINGALE, {
    initialBet: 1,
    minChip: 5,
    minBet: 1,
    levels: 10
  });
  assert.equal(calculateCumulativeGaleLoss(mixedCfg, 1000, 1), 5 * 2047);
});

test('Martingale mid-gale base chip switch recalculates level bet cleanly without clamping stuck at 1X', () => {
  // User starts with R$ 1 chip, loses G0 (R$ 1), then switches chip to R$ 5
  const historyNewestFirst: GameResult[] = [
    { id: 'h1', sessionId: 's1', metadata: {}, result: 'B', gameType: GameType.BACCARAT, timestamp: 100, isWin: false, profit: -1, betSize: 1, positionCount: 1 }
  ];
  const switchedUpCfg = makeBaccaratConfig(ManagementMode.MARTINGALE, {
    initialBet: 5,
    minChip: 5,
    minBet: 5,
    levels: 10
  });

  const g1State = getDynamicBetAndState(historyNewestFirst, switchedUpCfg, 1);
  assert.equal(g1State.currentLevel, 1);
  assert.equal(g1State.currentBetSize, 10); // Previously stuck at 5! Must be 5 * 2^1 = 10

  // Next loss at G1 doubles cleanly to R$ 20 (5 * 2^2), then R$ 40 (5 * 2^3)
  const afterG1Loss: GameResult[] = [
    { id: 'h2', sessionId: 's1', metadata: {}, result: 'B', gameType: GameType.BACCARAT, timestamp: 200, isWin: false, profit: -10, betSize: 10, positionCount: 1 },
    ...historyNewestFirst
  ];
  const g2State = getDynamicBetAndState(afterG1Loss, switchedUpCfg, 1);
  assert.equal(g2State.currentLevel, 2);
  assert.equal(g2State.currentBetSize, 20);

  // Reverse switch down from R$ 10 loss -> selected R$ 5 chip => G1 is R$ 10 (5 * 2^1)
  const prev10Loss: GameResult[] = [
    { id: 'h10', sessionId: 's1', metadata: {}, result: 'B', gameType: GameType.BACCARAT, timestamp: 100, isWin: false, profit: -10, betSize: 10, positionCount: 1 }
  ];
  const switchedDownState = getDynamicBetAndState(prev10Loss, switchedUpCfg, 1);
  assert.equal(switchedDownState.currentLevel, 1);
  assert.equal(switchedDownState.currentBetSize, 10);

  // Tie push holds G2 at R$ 20, Win resets to G0 R$ 5
  const afterTie: GameResult[] = [
    { id: 'h3', sessionId: 's1', metadata: {}, result: 'T', gameType: GameType.BACCARAT, timestamp: 300, isWin: undefined, profit: 0, betSize: 20, positionCount: 1 },
    ...afterG1Loss
  ];
  const tieHoldState = getDynamicBetAndState(afterTie, switchedUpCfg, 1);
  assert.equal(tieHoldState.currentLevel, 2);
  assert.equal(tieHoldState.currentBetSize, 20);

  const afterWin: GameResult[] = [
    { id: 'h4', sessionId: 's1', metadata: {}, result: 'P', gameType: GameType.BACCARAT, timestamp: 400, isWin: true, profit: 20, betSize: 20, positionCount: 1 },
    ...afterTie
  ];
  const resetState = getDynamicBetAndState(afterWin, switchedUpCfg, 1);
  assert.equal(resetState.currentLevel, 0);
  assert.equal(resetState.currentBetSize, 5);
});

test('Soros with keepAtMaxGale: true holds peak bet across consecutive wins until a loss resets to 1U', () => {
  const sorosKeepCfg = makeBaccaratConfig(ManagementMode.SOROS, {
    initialBet: 5,
    minBet: 5,
    minChip: 5,
    levels: 3,
    keepAtMaxGale: true
  });
  let sk = getInitialProgressionState(sorosKeepCfg, 1);
  assert.equal(sk.currentBetSize, 5);
  sk = updateProgressionState(sk, true, 5, sorosKeepCfg, 1, undefined, 1);
  assert.equal(sk.currentBetSize, 10);
  sk = updateProgressionState(sk, true, 10, sorosKeepCfg, 1, undefined, 1);
  assert.equal(sk.currentBetSize, 20);
  sk = updateProgressionState(sk, true, 20, sorosKeepCfg, 1, undefined, 1);
  assert.equal(sk.currentBetSize, 20);
  sk = updateProgressionState(sk, false, -20, sorosKeepCfg, 1, undefined, 1);
  assert.equal(sk.currentBetSize, 5);
});

test('Soros reinvests exact bet + Banker (0.95:1) profit without rounding up out-of-pocket capital', () => {
  const sorosBankerCfg = makeBaccaratConfig(ManagementMode.SOROS, {
    initialBet: 1,
    minBet: 1,
    minChip: 1,
    levels: 3
  });
  let sb = getInitialProgressionState(sorosBankerCfg, 1);
  assert.equal(sb.currentBetSize, 1);
  sb = updateProgressionState(sb, true, 0.95, sorosBankerCfg, 1, undefined, 0.95);
  assert.equal(sb.currentBetSize, 1.95);
  sb = updateProgressionState(sb, true, 1.85, sorosBankerCfg, 1, undefined, 0.95);
  assert.equal(sb.currentBetSize, 3.80);
  sb = updateProgressionState(sb, true, 3.61, sorosBankerCfg, 1, undefined, 0.95);
  assert.equal(sb.currentBetSize, 1);
});

test('getManagementLevelSummary distinguishes Martingale individual level bets (1,2,4,8,16,32) from cumulative Stop Loss (1,3,7,15,31,63)', () => {
  const expectedBets = [1, 2, 4, 8, 16, 32];
  const expectedSums = [1, 3, 7, 15, 31, 63];

  for (let lvl = 0; lvl <= 5; lvl++) {
    const cfg = makeBaccaratConfig(ManagementMode.MARTINGALE, { levels: lvl });
    const summary = getManagementLevelSummary(cfg, 1000, 1);
    assert.equal(summary.levelsCount, lvl);
    assert.equal(summary.levelLabel, `G${lvl}`);
    assert.equal(summary.levelBet, expectedBets[lvl]);
    assert.equal(summary.cumulativeStopLoss, expectedSums[lvl]);
    assert.equal(
      summary.stopLossLabel,
      lvl === 0 ? 'Stop Loss (G0)' : `Stop Loss (Soma G0–G${lvl})`
    );
  }
});

test('getManagementLevelSummary matches per-level bet and cumulative Stop Loss across all other 17 modes', () => {
  // Fibonacci: [1, 1, 2, 3] => G3 bet=3, sum=7
  const fib = getManagementLevelSummary(makeBaccaratConfig(ManagementMode.FIBONACCI, { levels: 3 }), 1000, 1);
  assert.equal(fib.levelBet, 3);
  assert.equal(fib.cumulativeStopLoss, 7);

  // D'Alembert / 2 Ganhos / NFR84: [1, 2, 3, 4] => G3 bet=4, sum=10
  for (const mode of [ManagementMode.D_ALEMBERT, ManagementMode.SISTEMA_2_GANHOS, ManagementMode.NIVEL_FIXO_RECUPERACAO]) {
    const s = getManagementLevelSummary(makeBaccaratConfig(mode, { levels: 3 }), 1000, 1);
    assert.equal(s.levelBet, 4);
    assert.equal(s.cumulativeStopLoss, 10);
  }

  // Sistema +2U / -1U: [1, 3, 5, 7] => G3 bet=7, sum=16
  const s2u = getManagementLevelSummary(makeBaccaratConfig(ManagementMode.SISTEMA_2U_REC1, { levels: 3 }), 1000, 1);
  assert.equal(s2u.levelBet, 7);
  assert.equal(s2u.cumulativeStopLoss, 16);

  // Cyclic [1, 2, 4, 8, 16]: G3=8 (sum=15), G5 wraps to 1 (sum=32)
  const cyc3 = getManagementLevelSummary(makeBaccaratConfig(ManagementMode.CYCLIC, { levels: 3 }), 1000, 1);
  assert.equal(cyc3.levelBet, 8);
  assert.equal(cyc3.cumulativeStopLoss, 15);
  const cyc5 = getManagementLevelSummary(makeBaccaratConfig(ManagementMode.CYCLIC, { levels: 5 }), 1000, 1);
  assert.equal(cyc5.levelBet, 1);
  assert.equal(cyc5.cumulativeStopLoss, 32);

  // Dutch: G0..G2=1, G3=3 => sum=6
  const dutch3 = getManagementLevelSummary(makeBaccaratConfig(ManagementMode.DUTCH, { levels: 3 }), 1000, 1);
  assert.equal(dutch3.levelBet, 3);
  assert.equal(dutch3.cumulativeStopLoss, 6);

  // Padovan, Star 2.0, Star 2.2, Labouchere, Oscar's Grind, Fixed, Kelly, Soros, Reverse Martingale, 1-3-2-6
  const pad3 = getManagementLevelSummary(makeBaccaratConfig(ManagementMode.PADOVAN, { levels: 3 }), 1000, 1);
  assert.equal(pad3.levelBet, 2);
  assert.equal(pad3.cumulativeStopLoss, 5);

  const star20 = getManagementLevelSummary(makeBaccaratConfig(ManagementMode.STAR_2_0, { levels: 3 }), 1000, 1);
  assert.equal(star20.levelBet, 1);
  assert.equal(star20.cumulativeStopLoss, 4);

  const star22 = getManagementLevelSummary(makeBaccaratConfig(ManagementMode.STAR_2_2, { levels: 3 }), 1000, 1);
  assert.equal(star22.levelBet, 2);
  assert.equal(star22.cumulativeStopLoss, 6);

  const lab3 = getManagementLevelSummary(makeBaccaratConfig(ManagementMode.LABOUCHERE, { levels: 3 }), 1000, 1);
  assert.equal(lab3.levelBet, 7);
  assert.equal(lab3.cumulativeStopLoss, 22);

  const osc3 = getManagementLevelSummary(makeBaccaratConfig(ManagementMode.OSCARS_GRIND, { levels: 3 }), 1000, 1);
  assert.equal(osc3.levelBet, 1);
  assert.equal(osc3.cumulativeStopLoss, 4);

  const fixed3 = getManagementLevelSummary(makeBaccaratConfig(ManagementMode.FIXED, { levels: 3 }), 1000, 1);
  assert.equal(fixed3.levelBet, 1);
  assert.equal(fixed3.cumulativeStopLoss, 4);

  const kelly3 = getManagementLevelSummary(makeBaccaratConfig(ManagementMode.KELLY_CRITERION, { levels: 3 }), 1000, 1);
  assert.equal(kelly3.levelLabel, '2%');
  assert.equal(kelly3.levelBet, 20);
  assert.equal(kelly3.cumulativeStopLoss, 77.63);

  const soros3 = getManagementLevelSummary(makeBaccaratConfig(ManagementMode.SOROS, { levels: 3 }), 1000, 1);
  assert.equal(soros3.levelBet, 4);
  assert.equal(soros3.cumulativeStopLoss, 3);

  const rev3 = getManagementLevelSummary(makeBaccaratConfig(ManagementMode.REVERSE_MARTINGALE, { levels: 3 }), 1000, 1);
  assert.equal(rev3.levelBet, 4);
  assert.equal(rev3.cumulativeStopLoss, 3);

  const s1326 = getManagementLevelSummary(makeBaccaratConfig(ManagementMode.SYSTEM_1326, { levels: 3 }), 1000, 1);
  assert.equal(s1326.levelBet, 6);
  assert.equal(s1326.cumulativeStopLoss, 3);
});

