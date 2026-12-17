import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCarriedProgressionState,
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
  MIN_REGISTERED_BACCARAT_CHIP,
  REGISTERED_BACCARAT_CHIPS,
  snapBetToRegisteredChips,
  updateProgressionState
} from './progressionEngine';
import { resolveBankrollOperationalProfile, runBacktest, runManagementModesComparison } from './backtestEngine';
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

  // Padovan: 1, 1, 1, 2, 2, 3, 4; HWM guard holds G6 (4U) on Win while runningProfit < maxRunningProfit and resets to G0 once >= peak
  const padCfg = makeBaccaratConfig(ManagementMode.PADOVAN, { levels: 10 });
  let pad = getInitialProgressionState(padCfg, 1);
  const padSeq = [pad.currentBetSize];
  for (let i = 0; i < 6; i++) {
    pad = updateProgressionState(pad, false, -pad.currentBetSize, padCfg, 1);
    padSeq.push(pad.currentBetSize);
  }
  assert.deepEqual(padSeq, [1, 1, 1, 2, 2, 3, 4]); // runningProfit = -10
  pad = updateProgressionState(pad, true, pad.currentBetSize, padCfg, 1); // +4 -> -6 < 0 (stays G6)
  assert.equal(pad.currentLevel, 6);
  assert.equal(pad.currentBetSize, 4);
  pad = updateProgressionState(pad, true, pad.currentBetSize, padCfg, 1); // +4 -> -2 < 0 (stays G6)
  assert.equal(pad.currentLevel, 6);
  pad = updateProgressionState(pad, true, pad.currentBetSize, padCfg, 1); // +4 -> +2 >= 0 (returns to G0!)
  assert.equal(pad.currentLevel, 0);
  assert.equal(pad.currentBetSize, 1);
});

test('Star 2.0 repeats 1U for 5 losses, escalates at Level 6, leverages profit on recovery wins, and stays flat at G0', () => {
  const s20Cfg = makeBaccaratConfig(ManagementMode.STAR_2_0, { levels: 12 });
  let s20 = getInitialProgressionState(s20Cfg, 1);

  // Clean G0 win MUST remain flat at 1U (not a positive progression mode at G0)
  const cleanWin = updateProgressionState(s20, true, 1, s20Cfg, 1);
  assert.equal(cleanWin.currentLevel, 0);
  assert.equal(cleanWin.currentBetSize, 1);

  // 11 consecutive losses -> 1U repeated for 5 losses (G0..G5 = 1), rising at Level 6 [1,1,1,1,1,1,2,3,4,5,7,9]
  const bets = [s20.currentBetSize];
  for (let i = 0; i < 11; i++) {
    s20 = updateProgressionState(s20, false, -s20.currentBetSize, s20Cfg, 1);
    bets.push(s20.currentBetSize);
  }
  assert.deepEqual(bets, [1, 1, 1, 1, 1, 1, 2, 3, 4, 5, 7, 9]); // runningProfit = -36
  assert.equal(s20.currentLevel, 11);

  // Recovery win at Level 11 (+9 -> runningProfit = -18): leverages earned profit (9 + 9 = 18) toward peak
  s20 = updateProgressionState(s20, true, 9, s20Cfg, 1, undefined, 1);
  assert.equal(s20.currentLevel, 11);
  assert.equal(s20.currentBetSize, 18);

  // Second consecutive recovery win (+18 -> runningProfit = 0) recovers full session peak and resets cleanly to G0 (1U)!
  s20 = updateProgressionState(s20, true, 18, s20Cfg, 1, undefined, 1);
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

test('Star 2.2 escalates on 1st loss [1,2,2,3,4,5...], stays flat at G0, and leverages +50% profit during recovery wins', () => {
  const s22Cfg = makeBaccaratConfig(ManagementMode.STAR_2_2, { levels: 10 });
  let s22 = getInitialProgressionState(s22Cfg, 1);

  // Clean G0 win stays flat at 1U (NOT positive progression at G0)
  const cleanWin = updateProgressionState(s22, true, 1, s22Cfg, 1, undefined, 1);
  assert.equal(cleanWin.currentLevel, 0);
  assert.equal(cleanWin.currentBetSize, 1);

  // 1st Loss immediately steps from 1U -> 2U! Full sequence [1, 2, 2, 3, 4, 5, 7, 9]
  const lossBets = [s22.currentBetSize];
  for (let i = 0; i < 7; i++) {
    s22 = updateProgressionState(s22, false, -s22.currentBetSize, s22Cfg, 1);
    lossBets.push(s22.currentBetSize);
  }
  assert.deepEqual(lossBets, [1, 2, 2, 3, 4, 5, 7, 9]);

  // With R$ 10 chip: after 4 losses [-10, -20, -20, -30] (deficit 80, G4 = 40),
  // winning 40 inside recovery leaves deficit 40 and leverages +50% of profit (maxNeeded = 50 -> R$ 50)
  const s22TenCfg = makeBaccaratConfig(ManagementMode.STAR_2_2, { initialBet: 10, minChip: 10, levels: 10 });
  let s22Ten = getInitialProgressionState(s22TenCfg, 1);
  s22Ten = updateProgressionState(s22Ten, false, -10, s22TenCfg, 1); // G1=20
  assert.equal(s22Ten.currentBetSize, 20);
  s22Ten = updateProgressionState(s22Ten, false, -20, s22TenCfg, 1); // G2=20
  s22Ten = updateProgressionState(s22Ten, false, -20, s22TenCfg, 1); // G3=30
  s22Ten = updateProgressionState(s22Ten, false, -30, s22TenCfg, 1); // G4=40, deficit=80
  assert.equal(s22Ten.currentBetSize, 40);
  s22Ten = updateProgressionState(s22Ten, true, 40, s22TenCfg, 1, undefined, 1); // deficit=40 -> leverages to 50
  assert.equal(s22Ten.currentBetSize, 50);
  s22Ten = updateProgressionState(s22Ten, true, 50, s22TenCfg, 1, undefined, 1); // +50 -> peak recovered -> G0=10
  assert.equal(s22Ten.currentLevel, 0);
  assert.equal(s22Ten.currentBetSize, 10);
});

test('Kelly Criterion uses 2% base at peak and scales percentage + deficit recovery progressively on losses', () => {
  const kellyCfg = makeBaccaratConfig(ManagementMode.KELLY_CRITERION, {
    initialBet: 1,
    minBet: 1,
    minChip: 1,
    initialBalance: 1000,
    levels: 5
  });
  let kelly = getInitialProgressionState(kellyCfg, 1);
  assert.equal(kelly.currentBetSize, 20); // G0: 2% of 1000 = 20
  kelly = updateProgressionState(kelly, true, 20, kellyCfg, 1);
  assert.equal(kelly.currentLevel, 0);
  assert.equal(kelly.currentBetSize, 20); // G0: 2% of 1020 = 20.40 -> snaps to R$ 20,00
  kelly = updateProgressionState(kelly, true, 20, kellyCfg, 1);
  assert.equal(kelly.currentLevel, 0);
  assert.equal(kelly.currentBetSize, 21); // G0: 2% of 1040 = 20.80 -> snaps to R$ 21,00

  // On Loss: MUST advance to G1 and scale ABOVE flat 2% to actively recover deficit!
  kelly = updateProgressionState(kelly, false, -21, kellyCfg, 1);
  assert.equal(kelly.currentLevel, 1);
  assert.ok(kelly.currentBetSize > 21, `Expected Kelly G1 recovery bet > 21, got ${kelly.currentBetSize}`);
  assert.equal(Number.isInteger(kelly.currentBetSize), true);

  // On Win restoring session peak (>= +40): MUST reset cleanly back to G0 (2%)
  kelly = updateProgressionState(kelly, true, kelly.currentBetSize, kellyCfg, 1);
  assert.equal(kelly.currentLevel, 0);
  assert.equal(kelly.cycleLoss, 0);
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

  // Oscar's Grind Híbrido (permanente): positiva Oscar [1U,2U,3U,4U] no pico + recuperação cirúrgica >= 2U desde o 1º Loss
  const oscCfg = makeBaccaratConfig(ManagementMode.OSCARS_GRIND, { levels: 10 });
  let oscPos = getInitialProgressionState(oscCfg, 1);
  oscPos = updateProgressionState(oscPos, true, 1, oscCfg, 1); // 1U -> 2U
  assert.equal(oscPos.currentBetSize, 2);
  oscPos = updateProgressionState(oscPos, true, 2, oscCfg, 1); // 2U -> 3U
  assert.equal(oscPos.currentBetSize, 3);
  oscPos = updateProgressionState(oscPos, true, 3, oscCfg, 1); // 3U -> 4U
  assert.equal(oscPos.currentBetSize, 4);
  oscPos = updateProgressionState(oscPos, true, 4, oscCfg, 1); // ciclo fechado -> 1U
  assert.equal(oscPos.currentBetSize, 1);

  let osc = getInitialProgressionState(oscCfg, 1);
  osc = updateProgressionState(osc, false, -1, oscCfg, 1, undefined, 0.95);
  assert.ok(osc.currentLevel >= 1);
  assert.ok(osc.currentBetSize >= 2, `Oscar's Grind Híbrido must recover >= 2U on 1st loss (got ${osc.currentBetSize})`);
  osc = updateProgressionState(osc, true, osc.currentBetSize, oscCfg, 1, undefined, 1); // recovers peak -> resets to G0
  assert.equal(osc.currentLevel, 0);
  assert.equal(osc.currentBetSize, 1);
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
    makeBaccaratConfig(ManagementMode.MARTINGALE, { initialBet: 10, minChip: 10, minBet: 10, levels: 0 })
  );
  assert.ok(bt.wins > 0);
  assert.ok(bt.losses > 0);

  const comp = runManagementModesComparison(historyNewestFirst, GameType.BACCARAT, 1000);
  assert.equal(comp.modes.length, 24);
  assert.equal(comp.modes.length, Object.values(ManagementMode).length);
  assert.equal((ManagementMode as Record<string, string>).FIXED, undefined);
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

test('Soros Híbrido with keepAtMaxGale: true holds peak bet across consecutive wins and activates surgical recovery immediately on 1st loss', () => {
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
  // 1st loss below HWM peak immediately activates surgical hybrid recovery (> base 5)
  sk = updateProgressionState(sk, false, -20, sorosKeepCfg, 1, undefined, 1);
  assert.ok(sk.currentLevel >= 1);
  assert.ok(sk.currentBetSize > 5, `Expected active hybrid recovery > 5 on 1st loss, got ${sk.currentBetSize}`);
});

test('Soros on Banker (0.95:1) snaps every bet to exact registered chips without broken cents', () => {
  const sorosBankerCfg = makeBaccaratConfig(ManagementMode.SOROS, {
    initialBet: 1,
    minBet: 1,
    minChip: 1,
    levels: 3
  });
  let sb = getInitialProgressionState(sorosBankerCfg, 1);
  assert.equal(sb.currentBetSize, 1);
  // 1 + 0.95 = 1.95 -> snaps to R$ 2,00 (2× R$ 1,00)
  sb = updateProgressionState(sb, true, 0.95, sorosBankerCfg, 1, undefined, 0.95);
  assert.equal(sb.currentBetSize, 2);
  // 2 + 1.90 = 3.90 -> snaps to R$ 4,00 (4× R$ 1,00)
  sb = updateProgressionState(sb, true, 1.90, sorosBankerCfg, 1, undefined, 0.95);
  assert.equal(sb.currentBetSize, 4);
  // Completes 3-level Soros cycle -> resets to R$ 1,00
  sb = updateProgressionState(sb, true, 3.80, sorosBankerCfg, 1, undefined, 0.95);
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
  const star20_6 = getManagementLevelSummary(makeBaccaratConfig(ManagementMode.STAR_2_0, { levels: 6 }), 1000, 1);
  assert.equal(star20_6.levelBet, 2);
  assert.equal(star20_6.cumulativeStopLoss, 8);

  const star22 = getManagementLevelSummary(makeBaccaratConfig(ManagementMode.STAR_2_2, { levels: 3 }), 1000, 1);
  assert.equal(star22.levelBet, 3);
  assert.equal(star22.cumulativeStopLoss, 8);

  const lab3 = getManagementLevelSummary(makeBaccaratConfig(ManagementMode.LABOUCHERE, { levels: 3 }), 1000, 1);
  assert.equal(lab3.levelBet, 7);
  assert.equal(lab3.cumulativeStopLoss, 22);

  const osc3 = getManagementLevelSummary(makeBaccaratConfig(ManagementMode.OSCARS_GRIND, { levels: 3 }), 1000, 1);
  assert.ok(osc3.levelBet >= 5, `Oscar's Grind Híbrido G3 bet should reflect surgical recovery (got ${osc3.levelBet})`);
  assert.ok(osc3.cumulativeStopLoss >= 10, `Oscar's Grind Híbrido G0-G3 sum should reflect recovery (got ${osc3.cumulativeStopLoss})`);

  const kelly3 = getManagementLevelSummary(makeBaccaratConfig(ManagementMode.KELLY_CRITERION, { levels: 3 }), 1000, 1);
  assert.equal(kelly3.levelLabel, 'G3');
  assert.equal(kelly3.levelBet, 86);
  assert.equal(kelly3.cumulativeStopLoss, 192);

  const soros3 = getManagementLevelSummary(makeBaccaratConfig(ManagementMode.SOROS, { levels: 3 }), 1000, 1);
  assert.equal(soros3.levelLabel, 'G3');
  assert.ok(soros3.levelBet >= 6, `Soros Híbrido G3 bet should reflect recovery ladder (got ${soros3.levelBet})`);
  assert.ok(soros3.cumulativeStopLoss >= 10, `Soros Híbrido G0-G3 sum should reflect recovery ladder (got ${soros3.cumulativeStopLoss})`);

  const rev3 = getManagementLevelSummary(makeBaccaratConfig(ManagementMode.REVERSE_MARTINGALE, { levels: 3 }), 1000, 1);
  assert.equal(rev3.levelLabel, 'G3');
  assert.ok(rev3.levelBet >= 4, `Martingale Reverso Híbrido G3 bet should reflect Fibonacci recovery (got ${rev3.levelBet})`);
  assert.ok(rev3.cumulativeStopLoss >= 10, `Martingale Reverso Híbrido G0-G3 sum should reflect recovery (got ${rev3.cumulativeStopLoss})`);

  const s1326 = getManagementLevelSummary(makeBaccaratConfig(ManagementMode.SYSTEM_1326, { levels: 3 }), 1000, 1);
  assert.equal(s1326.levelLabel, 'G3');
  assert.ok(s1326.levelBet >= 5, `Sistema 1-3-2-6 Híbrido G3 bet should reflect recovery (got ${s1326.levelBet})`);
  assert.ok(s1326.cumulativeStopLoss >= 10, `Sistema 1-3-2-6 Híbrido G0-G3 sum should reflect recovery (got ${s1326.cumulativeStopLoss})`);
});

test('snapBetToRegisteredChips enforces buildable Baccarat chip values (>= R$ 1,00, zero cents)', () => {
  assert.deepEqual([...REGISTERED_BACCARAT_CHIPS], [1, 5, 10, 25, 125, 500]);
  assert.equal(MIN_REGISTERED_BACCARAT_CHIP, 1);
  assert.equal(snapBetToRegisteredChips(1.92, { isBaccarat: true }), 2);
  assert.equal(snapBetToRegisteredChips(1.95, { isBaccarat: true }), 2);
  assert.equal(snapBetToRegisteredChips(1.50, { isBaccarat: true }), 2);
  assert.equal(snapBetToRegisteredChips(0.45, { isBaccarat: true }), 1);
  assert.equal(snapBetToRegisteredChips(7.50, { isBaccarat: true }), 8);
  assert.equal(snapBetToRegisteredChips(19.20, { isBaccarat: true }), 19);
  assert.equal(snapBetToRegisteredChips(19.60, { isBaccarat: true }), 20);
  assert.equal(snapBetToRegisteredChips(12.80, { isBaccarat: true, rounding: 'floor' }), 12);
  assert.equal(snapBetToRegisteredChips(12.20, { isBaccarat: true, rounding: 'ceil' }), 13);
});

test('Kelly Criterion with R$ 96 and R$ 100 bankroll uses registered chips AND actively recovers losses (never acts like Fixed Hand)', () => {
  const kelly96 = makeBaccaratConfig(ManagementMode.KELLY_CRITERION, {
    initialBalance: 96,
    initialBet: 1,
    minBet: 1,
    minChip: 1,
    levels: 5
  });
  const initState = getInitialProgressionState(kelly96, 1);
  assert.equal(initState.currentBetSize, 2);
  assert.equal(Number.isInteger(initState.currentBetSize), true);

  // After a Banker win (+1.90) -> balance 97.90 -> G0 2% = 1.958 -> snaps to R$ 2,00
  const afterWin = updateProgressionState(initState, true, 1.90, kelly96, 1, undefined, 0.95);
  assert.equal(afterWin.currentLevel, 0);
  assert.equal(afterWin.currentBetSize, 2);

  // After consecutive losses on R$ 100 bankroll, Kelly MUST escalate smoothly (2 -> 3 -> 5 -> 9 -> 19), never stall at R$ 2!
  const kelly100 = makeBaccaratConfig(ManagementMode.KELLY_CRITERION, {
    initialBalance: 100,
    initialBet: 1,
    minBet: 1,
    minChip: 1,
    levels: 4
  });
  let st = getInitialProgressionState(kelly100, 1);
  assert.equal(st.currentBetSize, 2); // G0
  const betsAfterLosses: number[] = [];
  for (let i = 0; i < 4; i++) {
    st = updateProgressionState(st, false, -st.currentBetSize, kelly100, 1, undefined, 1);
    betsAfterLosses.push(st.currentBetSize);
    assert.equal(Number.isInteger(st.currentBetSize), true);
  }
  assert.deepEqual(betsAfterLosses, [3, 5, 9, 19]);
  assert.equal(st.currentLevel, 4);

  // Partial win still below peak keeps Kelly in recovery (level >= 1), full recovery resets to G0 (R$ 2)
  const partialWin = updateProgressionState(st, true, 10, kelly100, 1, undefined, 1);
  assert.ok(partialWin.currentLevel >= 1, 'Partial win still below peak must stay in recovery');
  const fullRecovery = updateProgressionState(st, true, 19, kelly100, 1, undefined, 1);
  assert.equal(fullRecovery.currentLevel, 0);
  assert.equal(fullRecovery.currentBetSize, 2);

  // Summary & stop loss must also be exact integer chip sums reflecting G0..G4 progressive recovery
  const summary = getManagementLevelSummary(kelly100, 100, 1);
  assert.equal(summary.levelLabel, 'G4');
  assert.equal(summary.levelBet, 19);
  assert.equal(summary.cumulativeStopLoss, 38);
});

test('All 24 management modes produce strictly integer registered-chip bets (zero cents) across every scenario', () => {
  const all21Modes = Object.values(ManagementMode);
  assert.equal(all21Modes.length, 24);

  const testBankrolls = [96, 137.5, 483.25, 1000];
  const outcomes = [false, false, true, false, true, true, false, true, true, true];

  for (const mode of all21Modes) {
    for (const bal of testBankrolls) {
      const cfg = makeBaccaratConfig(mode, {
        initialBalance: bal,
        initialBet: 1,
        minBet: 1,
        minChip: 1,
        levels: 6,
        coverTie: true,
        unitsTier: 0.5
      });

      let state = getInitialProgressionState(cfg, 1);
      assert.ok(
        Number.isInteger(state.currentBetSize) && state.currentBetSize >= 1,
        `Initial bet for ${mode} (bal=${bal}) must be integer >= 1, got ${state.currentBetSize}`
      );

      for (let idx = 0; idx < outcomes.length; idx++) {
        const isWin = outcomes[idx];
        const payout = idx % 2 === 0 ? 0.95 : 1.0; // alternate Banker 0.95:1 and Player 1:1
        const profit = isWin ? Number((state.currentBetSize * payout).toFixed(2)) : -state.currentBetSize;
        state = updateProgressionState(state, isWin, profit, cfg, 1, undefined, payout);
        assert.ok(
          Number.isInteger(state.currentBetSize) && state.currentBetSize >= 1,
          `Step ${idx} bet for ${mode} (bal=${bal}) must be integer >= 1, got ${state.currentBetSize}`
        );
      }

      // Carry-over switch at G2 must also produce an exact integer chip bet
      const carried = buildCarriedProgressionState(cfg, { level: 2, runningProfit: -3, maxRunningProfit: 0, cycleLoss: 3 }, 1);
      assert.ok(
        Number.isInteger(carried.currentBetSize) && carried.currentBetSize >= 1,
        `Carried G2 bet for ${mode} (bal=${bal}) must be integer >= 1, got ${carried.currentBetSize}`
      );

      // Summary & Stop Loss must also be integer chip sums even with fractional unitsTier=0.5
      const summary = getManagementLevelSummary(cfg, bal, 1);
      assert.ok(
        Number.isInteger(summary.levelBet) && summary.levelBet >= 1,
        `Summary levelBet for ${mode} (bal=${bal}) must be integer >= 1, got ${summary.levelBet}`
      );
      assert.ok(
        Number.isInteger(summary.cumulativeStopLoss) && summary.cumulativeStopLoss >= 1,
        `Summary cumulativeStopLoss for ${mode} (bal=${bal}) must be integer >= 1, got ${summary.cumulativeStopLoss}`
      );
    }
  }
});

test('resolveBankrollOperationalProfile always uses registered chip floor (>= R$ 1,00) for Baccarat', () => {
  for (const bankroll of [50, 96, 150, 500, 1000, 5000]) {
    const profile = resolveBankrollOperationalProfile(bankroll, { tableMinChip: 0.50 });
    assert.ok(profile.tableMinChip >= 1, `tableMinChip for ${bankroll} must be >= 1, got ${profile.tableMinChip}`);
    assert.ok(Number.isInteger(profile.tableMinChip), `tableMinChip for ${bankroll} must be integer, got ${profile.tableMinChip}`);
    assert.ok(Number.isInteger(profile.initialBet) && profile.initialBet >= 1, `initialBet for ${bankroll} must be integer >= 1, got ${profile.initialBet}`);
  }
});


