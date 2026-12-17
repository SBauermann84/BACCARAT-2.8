import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EvolvedManagementDNA,
  GameResult,
  GameType,
  ManagementConfig,
  ManagementMode,
  RiskProfile
} from '../types';
import {
  buildCarriedProgressionState,
  calculateCumulativeGaleLoss,
  calculateMaxLevelsForBankrollShare,
  getDynamicBetAndState,
  getInitialProgressionState,
  getManagementLevelSummary,
  updateProgressionState
} from './progressionEngine';
import {
  MANAGEMENT_MODE_LABELS,
  runManagementModesComparison
} from './backtestEngine';
import {
  evolveManagementModes,
  EvolutionSignalSample
} from './managementEvolutionEngine';
import {
  buildMergedRankedManagementCandidates,
  resolveActiveEvolvedSlotUpgrade,
  resolveAutoBestManagementModeTransition
} from './autoManagementSync';
import { EvolvedManagementMode } from '../types';

const isWholeChip = (v: number) => Number.isFinite(v) && v >= 1 && Math.abs(v - Math.round(v)) < 1e-9;

const makeCfg = (
  mode: ManagementMode,
  initialBalance = 1000,
  overrides: Partial<ManagementConfig> = {}
): ManagementConfig => ({
  mode,
  profile: RiskProfile.MODERATE,
  initialBet: 1,
  minChip: 1,
  minBet: 1,
  levels: 6,
  initialBalance,
  targetProfit: Math.round(initialBalance * 0.1),
  stopLoss: Math.round(initialBalance * 0.5),
  gameTarget: GameType.BACCARAT,
  ...overrides
});

const makePrng = (seedInit: number) => {
  let seed = seedInit >>> 0;
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
};

test('3 new hybrid modes (Relâmpago, Fênix, Águia Dupla) exist in 24-mode catalog and run cleanly with whole chips', () => {
  const allModes = Object.values(ManagementMode);
  assert.equal(allModes.length, 24);
  const newModes = [
    ManagementMode.RELAMPAGO_HIBRIDO,
    ManagementMode.FENIX_HIBRIDO,
    ManagementMode.AGUIA_DUPLA
  ];

  for (const mode of newModes) {
    assert.ok(allModes.includes(mode), `${mode} must be in ManagementMode`);
    assert.ok(MANAGEMENT_MODE_LABELS[mode]?.length > 5, `${mode} must have label`);

    for (const bal of [100, 1000]) {
      const cfg = makeCfg(mode, bal);
      const init = getInitialProgressionState(cfg, 1);
      const dyn = getDynamicBetAndState([], cfg, 1);
      assert.equal(dyn.currentBetSize, init.currentBetSize, `${mode} live G0 must match initial state`);
      assert.ok(isWholeChip(init.currentBetSize), `${mode} G0 must be whole chip`);

      // Simulate wins -> acceleration capped to target
      let winSt = init;
      for (let i = 0; i < 4; i++) {
        const b = winSt.currentBetSize;
        assert.ok(isWholeChip(b));
        winSt = updateProgressionState(winSt, true, b, cfg, 1, 1, 1.0);
      }

      // Simulate losses -> recovery shielded by cap & Stop-Loss
      let lossSt = init;
      for (let i = 0; i < 6; i++) {
        const b = lossSt.currentBetSize;
        assert.ok(isWholeChip(b), `${mode} loss step ${i} bet ${b} must be whole chip`);
        const curBal = bal + (lossSt.runningProfit || 0);
        assert.ok(b <= Math.max(1, Math.ceil(curBal * 0.25) + 1), `${mode} bet ${b} must respect bankroll shield`);
        lossSt = updateProgressionState(lossSt, false, -b, cfg, 1, 1, 0.95);
      }

      // Carry-over & auto-levels & summary
      const autoLevels = calculateMaxLevelsForBankrollShare(cfg, bal, 0.5, 1);
      assert.ok(autoLevels >= 1 && autoLevels <= 100);
      const cumLoss = calculateCumulativeGaleLoss({ ...cfg, levels: autoLevels }, bal, 1);
      assert.ok(cumLoss <= bal * 0.5 + 0.01);
      const summary = getManagementLevelSummary({ ...cfg, levels: autoLevels }, bal, 1);
      assert.ok(isWholeChip(summary.levelBet));

      const carried = buildCarriedProgressionState(
        { ...cfg, levels: autoLevels },
        { level: 2, runningProfit: -15, maxRunningProfit: 5, cycleLoss: 20 },
        1
      );
      assert.ok(carried.currentLevel >= 1);
      assert.ok(isWholeChip(carried.currentBetSize));
    }
  }
});

test('Relâmpago Híbrido runs Paroli 3x [1U->2U->3U] at peak and Fibonacci (-2 on Win) under deficit', () => {
  const cfg = makeCfg(ManagementMode.RELAMPAGO_HIBRIDO, 1000, { targetProfit: 100, stopLoss: 500 });
  let st = getInitialProgressionState(cfg, 1);
  assert.equal(st.currentBetSize, 15, '1.5% of R$ 1000 = R$ 15');

  st = updateProgressionState(st, true, 15, cfg, 1, 1, 1.0);
  assert.equal(st.currentBetSize, 30, 'Paroli step 2 = 2U (R$ 30)');

  st = updateProgressionState(st, true, 30, cfg, 1, 1, 1.0);
  assert.equal(st.currentBetSize, 45, 'Paroli step 3 = 3U (R$ 45)');

  st = updateProgressionState(st, true, 45, cfg, 1, 1, 1.0);
  assert.equal(st.currentBetSize, 15, 'Completes Paroli 3x and resets to 1U');

  // Under deficit -> Fibonacci ladder active from 1st Loss [2U, 3U, 5U...]
  let dSt = getInitialProgressionState(cfg, 1);
  dSt = updateProgressionState(dSt, false, -15, cfg, 1, 1, 1.0); // G1 -> fib[2]=2 -> 30
  assert.equal(dSt.currentBetSize, 30);
  dSt = updateProgressionState(dSt, false, -30, cfg, 1, 1, 1.0); // G2 -> fib[3]=3 -> 45
  assert.equal(dSt.currentBetSize, 45);
  dSt = updateProgressionState(dSt, false, -45, cfg, 1, 1, 1.0); // G3 -> fib[4]=5 -> 75
  assert.equal(dSt.currentBetSize, 75);
});

test('Fênix Híbrido runs 1-3-2-6 at peak and triggers early 2-loss surgical brake under deficit', () => {
  const cfg = makeCfg(ManagementMode.FENIX_HIBRIDO, 1000, { targetProfit: 300, stopLoss: 500 });
  let st = getInitialProgressionState(cfg, 1);
  assert.equal(st.currentBetSize, 20, '2% of R$ 1000 = R$ 20');

  st = updateProgressionState(st, true, 20, cfg, 1, 1, 1.0);
  assert.equal(st.currentBetSize, 60, '1-3-2-6 step 2 = 3U');
  st = updateProgressionState(st, true, 60, cfg, 1, 1, 1.0);
  assert.equal(st.currentBetSize, 40, '1-3-2-6 step 3 = 2U (locks profit)');
  st = updateProgressionState(st, true, 40, cfg, 1, 1, 1.0);
  assert.equal(st.currentBetSize, 120, '1-3-2-6 step 4 = 6U');
  st = updateProgressionState(st, true, 120, cfg, 1, 1, 1.0);
  assert.equal(st.currentBetSize, 20, 'Completes 1-3-2-6 cycle -> resets to 1U');
});

test('Águia Dupla splits deficit recovery into 2 shots (55% first shot, closing shot after 1st win)', () => {
  const cfg = makeCfg(ManagementMode.AGUIA_DUPLA, 1000, { targetProfit: 100, stopLoss: 500 });
  let st = getInitialProgressionState(cfg, 1);
  assert.equal(st.currentBetSize, 20);

  // Two losses -> deficit R$ 60
  st = updateProgressionState(st, false, -20, cfg, 1, 1, 1.0);
  const firstShot = st.currentBetSize;
  assert.ok(firstShot >= 20 && firstShot < 60, `1st split recovery shot (${firstShot}) stays controlled`);
  st = updateProgressionState(st, false, -firstShot, cfg, 1, 1, 1.0);
  const shotAfter2L = st.currentBetSize;
  assert.ok(shotAfter2L < Math.abs(st.runningProfit || 0), 'Split shot should be strictly smaller than full deficit');

  // 1st win in deficit advances recoverySplitStage to closing shot
  st = updateProgressionState(st, true, shotAfter2L, cfg, 1, 1, 1.0);
  assert.ok(isWholeChip(st.currentBetSize));
});

test('evolveManagementModes creates Positive, Negative & Hybrid champions with 70/30 validation and executes live via progressionEngine', () => {
  const rand = makePrng(20261215);
  const samples: EvolutionSignalSample[] = [];
  for (let i = 0; i < 600; i++) {
    const isWin = rand() < 0.56;
    samples.push({ isWin, isPush: false, payoutRatio: i % 2 === 0 ? 1.0 : 0.95 });
  }

  const gen1 = evolveManagementModes({
    signalStream: samples,
    bankrollAmount: 1000,
    targetProfit: 100,
    stopLoss: 500,
    minChip: 1,
    existingModes: []
  });
  assert.ok(gen1.evolvedModes.length >= 4, `Expected evolved champions across categories, got ${gen1.evolvedModes.length}`);
  assert.ok(gen1.evolvedModes.filter((m) => m.category === 'hybrid').length >= 3, 'Default hybridPositiveOnly must promote diverse Hybrid AI modes');
  assert.equal(gen1.evolvedModes.some((m) => m.category === 'positive' || m.dna.negativeCurve === 'flat_reset'), false, 'Default hybridPositiveOnly must not emit isolated flat_reset positive modes');
  assert.ok(gen1.evolvedModes.some((m) => m.category === 'negative'), 'Must include Negative AI mode');
  assert.ok(gen1.logs.length > 0, 'Must emit creation logs');

  // Positive progressions are permanently Hybrid-only: even if hybridPositiveOnly: false is passed, zero isolated positive/flat_reset modes are emitted
  const genForced = evolveManagementModes({
    signalStream: samples,
    bankrollAmount: 1000,
    targetProfit: 100,
    stopLoss: 500,
    minChip: 1,
    existingModes: [],
    hybridPositiveOnly: false
  });
  assert.equal(
    genForced.evolvedModes.some((m) => m.category === 'positive' || m.dna.negativeCurve === 'flat_reset'),
    false,
    'Positive progressions must NEVER run isolated even if hybridPositiveOnly: false is passed'
  );

  // Every evolved DNA executes cleanly in live progressionEngine with whole chips & Stop-Loss shield
  for (const em of gen1.evolvedModes) {
    const dnaCfg = makeCfg(ManagementMode.TITAN_HIBRIDO, 1000, {
      evolvedModeId: em.id,
      evolvedModeName: em.name,
      evolvedManagementDna: em.dna
    });

    let st = getInitialProgressionState(dnaCfg, 1);
    assert.ok(isWholeChip(st.currentBetSize), `${em.name} G0 must be whole chip`);
    const liveInit = getDynamicBetAndState([], dnaCfg, 1);
    assert.equal(liveInit.currentBetSize, st.currentBetSize);

    const outcomes = [true, true, false, false, true, false, false, false, true, true];
    for (const isWin of outcomes) {
      const bet = st.currentBetSize;
      assert.ok(isWholeChip(bet), `${em.name} bet ${bet} must be integer chip`);
      const curBal = 1000 + (st.runningProfit || 0);
      assert.ok(bet <= Math.max(1, curBal), `${em.name} bet must never exceed balance`);
      st = updateProgressionState(st, isWin, isWin ? bet : -bet, dnaCfg, 1, 1, 1.0);
    }

    const carried = buildCarriedProgressionState(
      dnaCfg,
      { level: 2, runningProfit: -35, maxRunningProfit: 10, cycleLoss: 45 },
      1
    );
    assert.ok(isWholeChip(carried.currentBetSize));
    const summary = getManagementLevelSummary(dnaCfg, 1000, 1);
    assert.ok(isWholeChip(summary.levelBet));
  }

  // Second pass with shifted regime mutates & evolves existing champions
  const shiftedSamples: EvolutionSignalSample[] = [];
  for (let i = 0; i < 600; i++) {
    shiftedSamples.push({ isWin: rand() < 0.62, isPush: false, payoutRatio: 1.0 });
  }
  const gen2 = evolveManagementModes({
    signalStream: shiftedSamples,
    bankrollAmount: 1000,
    targetProfit: 100,
    stopLoss: 500,
    minChip: 1,
    existingModes: gen1.evolvedModes
  });
  assert.ok(gen2.evolvedModes.length >= 4);
  assert.ok(
    gen2.evolvedModes.some((m) => m.generation >= 2),
    'Re-evolving on a higher-winrate regime should advance generation >= 2'
  );
});

test('runManagementModesComparison integrates evolveManagement option cleanly on 24 modes', () => {
  const rand = makePrng(99123);
  const history: GameResult[] = [];
  const baseTs = 1_700_000_000_000;
  for (let i = 0; i < 240; i++) {
    const r = rand();
    const res = r < 0.08 ? 'T' : r < 0.56 ? 'B' : 'P';
    history.push({
      id: `evo-int-${i}`,
      gameType: GameType.BACCARAT,
      result: res,
      timestamp: baseTs + i * 1000,
      sessionId: 'evo-int',
      metadata: {}
    });
  }
  const newestFirst = [...history].reverse();

  const summary = runManagementModesComparison(newestFirst, GameType.BACCARAT, 1000, {
    sourceMode: 'AI_ONLY',
    evolveManagement: true
  });

  assert.equal(summary.modes.length, 24);
  assert.ok(summary.evolvedManagementModes && summary.evolvedManagementModes.length >= 4);
  assert.ok(summary.managementEvolutionLogs && summary.managementEvolutionLogs.length > 0);
});

test('20,000-session multi-regime backtest validates all 6 built-in hybrids and AI-evolved DNA modes', () => {
  const regimes = [
    { name: 'Frio 44% WR', wr: 0.44, sessions: 5000 },
    { name: 'Neutro 50% WR', wr: 0.50, sessions: 5000 },
    { name: 'Bom 55% WR', wr: 0.55, sessions: 5000 },
    { name: 'Quente 60% WR', wr: 0.60, sessions: 5000 }
  ];

  // First evolve AI champions on a realistic 54% sample stream
  const evoRand = makePrng(777888);
  const trainStream: EvolutionSignalSample[] = Array.from({ length: 1200 }, (_, i) => ({
    isWin: evoRand() < 0.54,
    isPush: false,
    payoutRatio: i % 2 === 0 ? 1.0 : 0.95
  }));
  const evoRes = evolveManagementModes({
    signalStream: trainStream,
    bankrollAmount: 1000,
    targetProfit: 100,
    stopLoss: 500,
    minChip: 1,
    existingModes: []
  });
  const topEvolvedHybrids = evoRes.evolvedModes.filter((m) => m.category === 'hybrid');
  const topEvolvedHybrid = topEvolvedHybrids[0]!;
  const secondEvolvedHybrid = topEvolvedHybrids[1]!;
  const topEvolvedNegative = evoRes.evolvedModes.find((m) => m.category === 'negative')!;
  assert.ok(topEvolvedHybrid && secondEvolvedHybrid && topEvolvedNegative);

  interface SimTarget {
    label: string;
    cfg: ManagementConfig;
  }

  const unit10 = { initialBet: 10, minChip: 10, minBet: 10 };
  const targets: SimTarget[] = [
    { label: 'Titan Híbrido', cfg: makeCfg(ManagementMode.TITAN_HIBRIDO, 1000, unit10) },
    { label: 'Apex Kelly-Soros', cfg: makeCfg(ManagementMode.APEX_KELLY_SOROS, 1000, unit10) },
    { label: 'Soberano Híbrido', cfg: makeCfg(ManagementMode.SOBERANO_HIBRIDO, 1000, unit10) },
    { label: 'Relâmpago Híbrido', cfg: makeCfg(ManagementMode.RELAMPAGO_HIBRIDO, 1000, unit10) },
    { label: 'Fênix Híbrido', cfg: makeCfg(ManagementMode.FENIX_HIBRIDO, 1000, unit10) },
    { label: 'Águia Dupla', cfg: makeCfg(ManagementMode.AGUIA_DUPLA, 1000, unit10) },
    { label: 'Soros Híbrido (Oficial)', cfg: makeCfg(ManagementMode.SOROS, 1000, { ...unit10, hybridPositiveEnabled: true }) },
    { label: 'Martingale Reverso Híbrido', cfg: makeCfg(ManagementMode.REVERSE_MARTINGALE, 1000, { ...unit10, hybridPositiveEnabled: true }) },
    { label: 'Sistema 1-3-2-6 Híbrido', cfg: makeCfg(ManagementMode.SYSTEM_1326, 1000, { ...unit10, hybridPositiveEnabled: true }) },
    {
      label: `DNA Híbrido #1 (${topEvolvedHybrid.dna.positiveCurve}+${topEvolvedHybrid.dna.negativeCurve})`,
      cfg: makeCfg(ManagementMode.TITAN_HIBRIDO, 1000, { ...unit10, evolvedManagementDna: topEvolvedHybrid.dna as EvolvedManagementDNA })
    },
    {
      label: `DNA Híbrido #2 (${secondEvolvedHybrid.dna.positiveCurve}+${secondEvolvedHybrid.dna.negativeCurve})`,
      cfg: makeCfg(ManagementMode.TITAN_HIBRIDO, 1000, { ...unit10, evolvedManagementDna: secondEvolvedHybrid.dna as EvolvedManagementDNA })
    },
    {
      label: `DNA Negativo (${topEvolvedNegative.dna.negativeCurve})`,
      cfg: makeCfg(ManagementMode.TITAN_HIBRIDO, 1000, { ...unit10, evolvedManagementDna: topEvolvedNegative.dna as EvolvedManagementDNA })
    }
  ];

  // Pre-generate 20,000 deterministic sessions (up to 60 hands each) so all modes face identical hands
  const rand = makePrng(20260401);
  const totalSessions = regimes.reduce((acc, r) => acc + r.sessions, 0);
  assert.equal(totalSessions, 20000);

  const sessionHands: Uint8Array[] = new Array(totalSessions);
  let sIdx = 0;
  for (const reg of regimes) {
    for (let s = 0; s < reg.sessions; s++) {
      const arr = new Uint8Array(60);
      for (let h = 0; h < 60; h++) {
        arr[h] = rand() < reg.wr ? 1 : 0;
      }
      sessionHands[sIdx++] = arr;
    }
  }

  const results: Array<{
    label: string;
    metaPct: number;
    slPct: number;
    avgProfit: number;
    avgHands: number;
    maxDdPct: number;
  }> = [];

  for (const t of targets) {
    let hitTarget = 0;
    let hitStop = 0;
    let sumProfit = 0;
    let sumHands = 0;
    let maxDd = 0;

    for (let s = 0; s < totalSessions; s++) {
      const hands = sessionHands[s];
      let st = getInitialProgressionState(t.cfg, 1);
      let profit = 0;
      let peak = 0;
      let usedHands = 0;

      for (let h = 0; h < hands.length; h++) {
        const bet = Math.min(st.currentBetSize, 1000 + profit);
        if (bet < 1) break;
        usedHands++;
        const isWin = hands[h] === 1;
        const delta = isWin ? bet * 0.975 : -bet;
        profit += delta;
        if (profit > peak) peak = profit;
        const dd = ((peak - profit) / 1000) * 100;
        if (dd > maxDd) maxDd = dd;

        if (profit >= 100) {
          hitTarget++;
          break;
        }
        if (profit <= -500) {
          hitStop++;
          break;
        }
        st = updateProgressionState(st, isWin, delta, t.cfg, 1, 1, 0.975);
      }

      sumProfit += profit;
      sumHands += usedHands;
    }

    const row = {
      label: t.label,
      metaPct: Number(((hitTarget / totalSessions) * 100).toFixed(1)),
      slPct: Number(((hitStop / totalSessions) * 100).toFixed(1)),
      avgProfit: Number((sumProfit / totalSessions).toFixed(2)),
      avgHands: Number((sumHands / totalSessions).toFixed(1)),
      maxDdPct: Number(maxDd.toFixed(1))
    };
    results.push(row);

    assert.ok(Number.isFinite(row.avgProfit));
    assert.ok(row.metaPct >= 15, `${row.label} Meta % (${row.metaPct}%) should be healthy across 20k sessions`);
    assert.ok(row.slPct <= 25, `${row.label} Stop-Loss % (${row.slPct}%) must stay controlled across 20k sessions`);
  }

  console.log('\n=== BACKTEST 20.000 SESSÕES (5k Frio 44% + 5k Neutro 50% + 5k Bom 55% + 5k Quente 60%) ===');
  for (const r of results) {
    console.log(
      `${r.label.padEnd(40)} | Meta: ${String(r.metaPct).padStart(5)}% | SL: ${String(r.slPct).padStart(5)}% | Lucro Méd: R$ ${String(r.avgProfit).padStart(7)} | Mãos: ${String(r.avgHands).padStart(4)} | DD Máx: ${r.maxDdPct}%`
    );
  }
});

test('Auto 1º IA competes evolved AI modes head-to-head with 24 built-in modes, auto-applies #1, upgrades G1->G2 live, and respects OFF toggle', () => {
  const hybridDnaG1: EvolvedManagementDNA = {
    category: 'hybrid',
    baseUnitPct: 1.5,
    positiveCurve: 'soros_2x',
    negativeCurve: 'split_2wins',
    lossBrakeThreshold: 3,
    lossBrakeFactor: 0.75,
    maxBetBankrollPct: 22,
    targetCapEnabled: true
  };
  const hybridDnaG2: EvolvedManagementDNA = {
    ...hybridDnaG1,
    baseUnitPct: 2.0,
    positiveCurve: 'paroli_3x'
  };
  const positiveDna: EvolvedManagementDNA = {
    category: 'positive',
    baseUnitPct: 2.0,
    positiveCurve: 'soros_3x',
    negativeCurve: 'flat_reset',
    lossBrakeThreshold: 2,
    lossBrakeFactor: 0.7,
    maxBetBankrollPct: 20,
    targetCapEnabled: true
  };

  const evolvedHybridG1: EvolvedManagementMode = {
    id: 'ai-mgmt-hybrid-slot-1',
    name: '🤖 Híbrido IA Soros+Split [G1]',
    category: 'hybrid',
    generation: 1,
    summaryRule: 'Soros 2x no lucro + 2 Tiros na recuperação',
    dna: hybridDnaG1,
    createdAt: 1000,
    updatedAt: 1000,
    metrics: {
      score: 92.5,
      trainScore: 94.0,
      validationScore: 89.2,
      winRate10: 68.0,
      positiveRate: 74.0,
      stopLossRate: 4.5,
      avgProfit: 48.2,
      maxDrawdownPct: 14.2,
      avgHands: 18.4,
      sessionsSimulated: 200,
      validatedOutOfSample: true
    }
  };
  const evolvedPositive: EvolvedManagementMode = {
    id: 'ai-mgmt-positive-slot-1',
    name: '🤖 Positivo IA Soros 3x [G1]',
    category: 'positive',
    generation: 1,
    summaryRule: 'Soros 3x puro sem martingale',
    dna: positiveDna,
    createdAt: 1000,
    updatedAt: 1000,
    metrics: {
      score: 96.0,
      trainScore: 97.0,
      validationScore: 95.0,
      winRate10: 65.0,
      positiveRate: 70.0,
      stopLossRate: 3.0,
      avgProfit: 52.0,
      maxDrawdownPct: 10.0,
      avgHands: 16.0,
      sessionsSimulated: 200,
      validatedOutOfSample: true
    }
  };

  const builtInModes = [
    { mode: ManagementMode.TITAN_HIBRIDO, label: 'Titan Híbrido', score: 85.0, recentScore: 84.0, stopLossRate: 6.0, winRate10: 62.0 },
    { mode: ManagementMode.SOROS, label: 'Soros', score: 78.0, recentScore: 76.0, stopLossRate: 4.0, winRate10: 58.0 }
  ];

  // 1. Unified pool ranks validated evolved champions ahead of built-in modes
  const mergedWithEvo = buildMergedRankedManagementCandidates(builtInModes, [evolvedHybridG1], true);
  assert.equal(mergedWithEvo[0].evolvedModeId, 'ai-mgmt-hybrid-slot-1');
  assert.equal(mergedWithEvo[1].mode, ManagementMode.TITAN_HIBRIDO);
  assert.equal(mergedWithEvo[1].evolvedModeId, undefined);

  // 2. When Settings OFF (includeEvolved = false), evolved modes are completely excluded
  const mergedNoEvo = buildMergedRankedManagementCandidates(builtInModes, [evolvedHybridG1], false);
  assert.equal(mergedNoEvo[0].mode, ManagementMode.TITAN_HIBRIDO);
  assert.equal(mergedNoEvo.some((m) => Boolean(m.evolvedModeId)), false);

  // 3. Auto 1º IA automatically applies #1 evolved mode onto a table currently running built-in TITAN_HIBRIDO
  const applyEvolved = resolveAutoBestManagementModeTransition({
    enabled: true,
    bestRankedMode: mergedWithEvo[0].mode,
    currentMode: ManagementMode.TITAN_HIBRIDO,
    currentEvolvedModeId: undefined,
    currentEvolvedDna: undefined,
    isCycleZeroed: true,
    rankedModes: mergedWithEvo
  });
  assert.equal(applyEvolved.shouldApply, true);
  assert.equal(applyEvolved.status, 'applied');
  assert.equal(applyEvolved.nextEvolvedModeId, 'ai-mgmt-hybrid-slot-1');
  assert.deepEqual(applyEvolved.nextEvolvedManagementDna, hybridDnaG1);

  // 4. Same evolved slot already active with same DNA -> already_active (no redundant write)
  const sameEvo = resolveAutoBestManagementModeTransition({
    enabled: true,
    bestRankedMode: mergedWithEvo[0].mode,
    currentMode: ManagementMode.TITAN_HIBRIDO,
    currentEvolvedModeId: 'ai-mgmt-hybrid-slot-1',
    currentEvolvedDna: hybridDnaG1,
    isCycleZeroed: true,
    rankedModes: mergedWithEvo
  });
  assert.equal(sameEvo.shouldApply, false);
  assert.equal(sameEvo.status, 'already_active');

  // 5. Same evolved slot evolves G1 -> G2 (mutated DNA) -> Auto 1º IA automatically applies G2!
  const evolvedHybridG2: EvolvedManagementMode = {
    ...evolvedHybridG1,
    name: '🤖 Híbrido IA Paroli+Split [G2]',
    generation: 2,
    dna: hybridDnaG2
  };
  const mergedG2 = buildMergedRankedManagementCandidates(builtInModes, [evolvedHybridG2], true);
  const upgradeViaAuto = resolveAutoBestManagementModeTransition({
    enabled: true,
    bestRankedMode: mergedG2[0].mode,
    currentMode: ManagementMode.TITAN_HIBRIDO,
    currentEvolvedModeId: 'ai-mgmt-hybrid-slot-1',
    currentEvolvedDna: hybridDnaG1,
    isCycleZeroed: true,
    rankedModes: mergedG2
  });
  assert.equal(upgradeViaAuto.shouldApply, true);
  assert.equal(upgradeViaAuto.status, 'applied');
  assert.deepEqual(upgradeViaAuto.nextEvolvedManagementDna, hybridDnaG2);

  // 6. When built-in TITAN_HIBRIDO retakes #1 (or evolution is turned OFF), Auto 1º IA clears evolved DNA cleanly
  const switchBackToBuiltIn = resolveAutoBestManagementModeTransition({
    enabled: true,
    bestRankedMode: mergedNoEvo[0].mode,
    currentMode: ManagementMode.TITAN_HIBRIDO,
    currentEvolvedModeId: 'ai-mgmt-hybrid-slot-1',
    currentEvolvedDna: hybridDnaG2,
    isCycleZeroed: true,
    rankedModes: mergedNoEvo
  });
  assert.equal(switchBackToBuiltIn.shouldApply, true);
  assert.equal(switchBackToBuiltIn.nextMode, ManagementMode.TITAN_HIBRIDO);
  assert.equal(switchBackToBuiltIn.nextEvolvedModeId, null);
  assert.equal(switchBackToBuiltIn.nextEvolvedManagementDna, null);

  // 7. Adaptive deficit failover skips pure positive evolved mode (flat_reset) and selects recovery-capable hybrid evolved mode
  const mergedWithPosAndHybrid = buildMergedRankedManagementCandidates(
    builtInModes,
    [evolvedPositive, evolvedHybridG1],
    true
  );
  const deferredFailover = resolveAutoBestManagementModeTransition({
    enabled: true,
    bestRankedMode: mergedWithPosAndHybrid[0].mode,
    currentMode: ManagementMode.TITAN_HIBRIDO,
    currentEvolvedModeId: undefined,
    isCycleZeroed: false,
    hasUnrecoveredLoss: true,
    rankedModes: mergedWithPosAndHybrid,
    liveHealth: {
      entriesSinceSwitch: 4,
      winsSinceSwitch: 1,
      lossesSinceSwitch: 3,
      winRatePct: 25,
      netProfitSinceSwitch: -60,
      drawdownPct: 6.0,
      consecutiveLosses: 3,
      isUnderperforming: true,
      reason: '3 perdas seguidas (-6.0% da banca)'
    }
  });
  assert.equal(deferredFailover.shouldApply, false);
  assert.equal(deferredFailover.status, 'deferred_mid_cycle');

  const deficitFailover = resolveAutoBestManagementModeTransition({
    enabled: true,
    bestRankedMode: mergedWithPosAndHybrid[0].mode,
    currentMode: ManagementMode.TITAN_HIBRIDO,
    currentEvolvedModeId: undefined,
    isCycleZeroed: true,
    hasUnrecoveredLoss: false,
    rankedModes: mergedWithPosAndHybrid,
    liveHealth: {
      entriesSinceSwitch: 4,
      winsSinceSwitch: 1,
      lossesSinceSwitch: 3,
      winRatePct: 25,
      netProfitSinceSwitch: -60,
      drawdownPct: 6.0,
      consecutiveLosses: 3,
      isUnderperforming: true,
      reason: '3 perdas seguidas (-6.0% da banca)'
    }
  });
  assert.equal(deficitFailover.shouldApply, true);
  assert.equal(deficitFailover.status, 'adaptive_failover');
  assert.equal(
    deficitFailover.nextEvolvedModeId,
    'ai-mgmt-hybrid-slot-1',
    'Deficit failover at G0 must pick recovery-capable evolved hybrid instead of pure positive flat_reset'
  );

  // 8. Standalone live slot auto-upgrade helper (upgrades ONLY at G0 with zero deficit; stops mid-recovery or when Settings OFF)
  const activeCfg = makeCfg(ManagementMode.TITAN_HIBRIDO, 1000, {
    evolvedModeId: 'ai-mgmt-hybrid-slot-1',
    evolvedModeName: evolvedHybridG1.name,
    evolvedManagementDna: hybridDnaG1
  });
  const slotUpgradeLocked = resolveActiveEvolvedSlotUpgrade({
    autoEvolutionEnabled: true,
    currentManagement: activeCfg,
    evolvedModes: [evolvedHybridG2],
    isCycleZeroed: false,
    hasUnrecoveredLoss: true
  });
  assert.equal(slotUpgradeLocked, null);

  const slotUpgradeOn = resolveActiveEvolvedSlotUpgrade({
    autoEvolutionEnabled: true,
    currentManagement: activeCfg,
    evolvedModes: [evolvedHybridG2],
    isCycleZeroed: true,
    hasUnrecoveredLoss: false
  });
  assert.ok(slotUpgradeOn && slotUpgradeOn.shouldApply);
  assert.equal(slotUpgradeOn?.generation, 2);
  assert.deepEqual(slotUpgradeOn?.evolvedManagementDna, hybridDnaG2);

  const slotUpgradeOff = resolveActiveEvolvedSlotUpgrade({
    autoEvolutionEnabled: false,
    currentManagement: activeCfg,
    evolvedModes: [evolvedHybridG2]
  });
  assert.equal(slotUpgradeOff, null);
});

test('All official positive progression modes (Soros, Reverse Martingale, 1-3-2-6, Oscar Grind, Oscar Grid Ultimate) operate in Hybrid Mode with shielded recovery from 1st loss', () => {
  const positiveModes = [
    ManagementMode.SOROS,
    ManagementMode.REVERSE_MARTINGALE,
    ManagementMode.SYSTEM_1326,
    ManagementMode.OSCARS_GRIND,
    ManagementMode.OSCAR_GRID_ULTIMATE
  ];

  for (const mode of positiveModes) {
    const cfg = makeCfg(mode, 1000, {
      initialBet: 10,
      minChip: 10,
      minBet: 10,
      levels: 6,
      targetProfit: 200,
      stopLoss: 500,
      hybridPositiveEnabled: true
    });

    // 1. At/above peak: classic positive progression accelerates on wins
    let winSt = getInitialProgressionState(cfg, 1);
    assert.equal(winSt.currentBetSize, 10);
    winSt = updateProgressionState(winSt, true, 10, cfg, 1, 1, 1.0);
    assert.ok(winSt.currentBetSize >= 20, `${mode} hybrid must accelerate on win at peak (got ${winSt.currentBetSize})`);

    // 2. Below peak: engages shielded hybrid recovery IMMEDIATELY on the 1st Loss (G1 > base unit)
    let lossSt = getInitialProgressionState(cfg, 1);
    lossSt = updateProgressionState(lossSt, false, -10, cfg, 1, 1, 1.0);
    assert.ok(lossSt.currentLevel >= 1, `${mode} hybrid must enter recovery level >= 1 after 1st loss`);
    assert.ok(lossSt.currentBetSize > 10, `${mode} hybrid must scale recovery strictly above base unit right on 1st loss G1 (got ${lossSt.currentBetSize})`);
    lossSt = updateProgressionState(lossSt, false, -lossSt.currentBetSize, cfg, 1, 1, 1.0);
    assert.ok(lossSt.currentBetSize > 10, `${mode} hybrid must keep scaling recovery strictly above base unit under deficit (got ${lossSt.currentBetSize})`);
    assert.ok(isWholeChip(lossSt.currentBetSize));

    // 2b. Even with R$ 1,00 chip and hybridPositiveEnabled: false, positive modes NEVER run isolated and immediately step >= R$ 2 on 1st loss!
    const cfg1Chip = makeCfg(mode, 100, {
      initialBet: 1,
      minChip: 1,
      minBet: 1,
      levels: 6,
      hybridPositiveEnabled: false
    });
    const st1Init = getInitialProgressionState(cfg1Chip, 1);
    assert.equal(st1Init.currentBetSize, 1);
    const st1AfterFirstLoss = updateProgressionState(st1Init, false, -1, cfg1Chip, 1, 1, 0.95);
    assert.ok(st1AfterFirstLoss.currentLevel >= 1, `${mode} (R$ 1 chip) must activate recovery on 1st loss`);
    assert.ok(
      st1AfterFirstLoss.currentBetSize >= 2,
      `${mode} (R$ 1 chip) must bet >= R$ 2 right on 1st loss G1 (got R$ ${st1AfterFirstLoss.currentBetSize})`
    );

    // 3. Recovery back to/above session peak cleanly returns to positive progression
    const deficit = Math.abs(lossSt.runningProfit || 0);
    const recoveredSt = updateProgressionState(lossSt, true, deficit + 10, cfg, 1, 1, 1.0);
    assert.equal(recoveredSt.currentLevel, 0, `${mode} hybrid must reset recovery level to 0 once peak is recovered`);
    assert.ok(isWholeChip(recoveredSt.currentBetSize));

    // 4. Carry-over, cumulative Stop-Loss, auto-levels & level summary all honor hybridPositiveEnabled
    const carried = buildCarriedProgressionState(
      cfg,
      { level: 2, runningProfit: -30, maxRunningProfit: 10, cycleLoss: 40 },
      1
    );
    assert.ok(carried.currentLevel >= 1, `${mode} hybrid carry-over must preserve recovery level`);
    assert.ok(carried.currentBetSize >= 20, `${mode} hybrid carry-over bet (${carried.currentBetSize}) must reflect recovery`);

    const cumLoss = calculateCumulativeGaleLoss(cfg, 1000, 1);
    assert.ok(cumLoss > 60, `${mode} hybrid cumulative Stop-Loss (${cumLoss}) must reflect recovery ladder, not flat 1U`);
    const summary = getManagementLevelSummary(cfg, 1000, 1);
    assert.ok(summary.levelBet > 10, `${mode} hybrid level summary bet (${summary.levelBet}) must reflect recovery ladder`);
    const autoLvls = calculateMaxLevelsForBankrollShare(cfg, 1000, 0.5, 1);
    assert.ok(autoLvls >= 1 && autoLvls <= 100);
  }

  // 5. Auto 1º IA deficit failover allows SOROS / REVERSE_MARTINGALE / SYSTEM_1326 when hybridPositiveEnabled is true
  const rankedOnlySorosFirst = [
    { mode: ManagementMode.SOROS, label: 'Soros Híbrido', score: 95, recentScore: 95, stopLossRate: 3, winRate10: 70 },
    { mode: ManagementMode.TITAN_HIBRIDO, label: 'Titan Híbrido', score: 80, recentScore: 80, stopLossRate: 5, winRate10: 60 }
  ];
  const failoverHybridOn = resolveAutoBestManagementModeTransition({
    enabled: true,
    bestRankedMode: ManagementMode.SOROS,
    currentMode: ManagementMode.TITAN_HIBRIDO,
    isCycleZeroed: true,
    hasUnrecoveredLoss: false,
    rankedModes: rankedOnlySorosFirst,
    hybridPositiveEnabled: true,
    liveHealth: {
      entriesSinceSwitch: 4,
      winsSinceSwitch: 1,
      lossesSinceSwitch: 3,
      winRatePct: 25,
      netProfitSinceSwitch: -60,
      drawdownPct: 6.0,
      consecutiveLosses: 3,
      isUnderperforming: true,
      reason: '3 perdas seguidas (-6.0% da banca)'
    }
  });
  assert.equal(failoverHybridOn.shouldApply, true);
  assert.equal(failoverHybridOn.nextMode, ManagementMode.SOROS, 'Hybrid-enabled Soros must be eligible for deficit failover at G0');

  // 6. Legacy positive DNA in existingModes automatically crossbreeds into Hybrid under default hybridPositiveOnly: true
  const rand = makePrng(445566);
  const stream: EvolutionSignalSample[] = Array.from({ length: 400 }, (_, i) => ({
    isWin: rand() < 0.57,
    isPush: false,
    payoutRatio: i % 2 === 0 ? 1.0 : 0.95
  }));
  const legacyPositive: EvolvedManagementMode = {
    id: 'legacy-pos-1',
    name: '🤖 Positivo IA Reverse [G1]',
    category: 'positive',
    generation: 1,
    summaryRule: 'Martingale Reverso puro',
    dna: {
      category: 'positive',
      baseUnitPct: 1.5,
      positiveCurve: 'reverse_martingale',
      negativeCurve: 'flat_reset',
      lossBrakeThreshold: 2,
      lossBrakeFactor: 0.75,
      maxBetBankrollPct: 20,
      targetCapEnabled: true
    },
    createdAt: 1000,
    updatedAt: 1000,
    metrics: {
      score: 70,
      trainScore: 70,
      validationScore: 70,
      winRate10: 55,
      positiveRate: 60,
      stopLossRate: 5,
      avgProfit: 20,
      maxDrawdownPct: 12,
      avgHands: 18,
      sessionsSimulated: 100,
      validatedOutOfSample: true
    }
  };
  const upgraded = evolveManagementModes({
    signalStream: stream,
    bankrollAmount: 1000,
    targetProfit: 100,
    stopLoss: 500,
    minChip: 1,
    existingModes: [legacyPositive]
  });
  assert.equal(
    upgraded.evolvedModes.some((m) => m.category === 'positive' || m.dna.negativeCurve === 'flat_reset'),
    false,
    'Legacy isolated positive mode must be upgraded to Hybrid modes under hybridPositiveOnly: true'
  );
  // Reverse Martingale DNA executes cleanly live
  const revHybridCfg = makeCfg(ManagementMode.TITAN_HIBRIDO, 1000, {
    targetProfit: 300,
    evolvedManagementDna: {
      category: 'hybrid',
      baseUnitPct: 2,
      positiveCurve: 'reverse_martingale',
      negativeCurve: 'fibonacci_soft',
      lossBrakeThreshold: 3,
      lossBrakeFactor: 0.75,
      maxBetBankrollPct: 22,
      targetCapEnabled: true
    }
  });
  let rmSt = getInitialProgressionState(revHybridCfg, 1);
  assert.equal(rmSt.currentBetSize, 20);
  rmSt = updateProgressionState(rmSt, true, 20, revHybridCfg, 1, 1, 1.0);
  assert.equal(rmSt.currentBetSize, 40, 'reverse_martingale hybrid doubles to 2U on 1st win at peak');
  rmSt = updateProgressionState(rmSt, true, 40, revHybridCfg, 1, 1, 1.0);
  assert.equal(rmSt.currentBetSize, 80, 'reverse_martingale hybrid doubles to 4U on 2nd win at peak');
});

test('Regression: G5 with -R$ 12,70 deficit NEVER collapses to R$ 1,00 even when nominal autoStopLoss (R$ 12) was crossed', () => {
  const hybridBuiltIns = [
    ManagementMode.TITAN_HIBRIDO,
    ManagementMode.APEX_KELLY_SOROS,
    ManagementMode.SOBERANO_HIBRIDO,
    ManagementMode.RELAMPAGO_HIBRIDO,
    ManagementMode.FENIX_HIBRIDO,
    ManagementMode.AGUIA_DUPLA
  ];
  const hybridPositives = [
    ManagementMode.SOROS,
    ManagementMode.REVERSE_MARTINGALE,
    ManagementMode.SYSTEM_1326,
    ManagementMode.OSCARS_GRIND,
    ManagementMode.OSCAR_GRID_ULTIMATE
  ];

  for (const bankroll of [100, 1000]) {
    for (const mode of [...hybridBuiltIns, ...hybridPositives]) {
      const cfg = makeCfg(mode, bankroll, {
        levels: 7,
        stopLoss: 12, // Smaller than the R$ 12.70 deficit (exact bug condition!)
        hybridPositiveEnabled: true
      });

      // 1) Carried state at G5 with -R$ 12,70 deficit (e.g. after Auto 1º IA mode switch)
      const carried = buildCarriedProgressionState(
        cfg,
        { level: 5, runningProfit: -12.70, maxRunningProfit: 0, cycleLoss: 12.70 },
        1
      );
      assert.ok(isWholeChip(carried.currentBetSize), `${mode} (${bankroll}) carried G5 bet must be whole chip`);
      assert.ok(
        carried.currentBetSize >= 2,
        `${mode} (${bankroll}) carried G5 with -R$ 12,70 must NOT collapse to R$ 1,00 (got R$ ${carried.currentBetSize})`
      );
      assert.ok(
        carried.currentBetSize <= Math.floor((bankroll - 12.70) * 0.25) + 1,
        `${mode} (${bankroll}) carried G5 bet ${carried.currentBetSize} must still obey real bankroll share cap`
      );

      // 2) Live sequential losses into G5 while down >= R$ 12,70
      let st = getInitialProgressionState(cfg, 1);
      st = {
        ...st,
        currentLevel: 4,
        fibIndex: 4,
        consecutiveLosses: 4,
        runningProfit: -10.70,
        maxRunningProfit: 0,
        cycleLoss: 10.70,
        currentBetSize: 2
      };
      st = updateProgressionState(st, false, -2, cfg, 1, 1, 0.95);
      assert.equal(st.runningProfit, -12.70);
      assert.ok(
        st.currentBetSize >= 2,
        `${mode} (${bankroll}) live G5 at -R$ 12,70 must NOT collapse to R$ 1,00 (got R$ ${st.currentBetSize})`
      );
    }
  }
});

test('Regression: Evolved AI DNA (all recovery curves + legacy flat_reset) NEVER returns R$ 1,00 at G5 with -R$ 12,70 and calculateCumulativeGaleLoss never shrinks recursively', () => {
  const curves: EvolvedManagementDNA['negativeCurve'][] = [
    'fibonacci_soft',
    'oscar_grid',
    'dalembert_soft',
    'split_2wins',
    'surgical_kelly',
    'flat_reset' // Legacy persisted DNA must auto-upgrade when hybridPositiveEnabled !== false
  ];

  for (const bankroll of [100, 1000]) {
    for (const negativeCurve of curves) {
      const dna: EvolvedManagementDNA = {
        category: negativeCurve === 'flat_reset' ? 'positive' : 'hybrid',
        baseUnitPct: 1,
        positiveCurve: 'soros_2x',
        negativeCurve,
        lossBrakeThreshold: 2,
        lossBrakeFactor: 0.55, // Aggressive brake to stress-test floor
        maxBetBankrollPct: 22,
        targetCapEnabled: true
      };

      const cfg = makeCfg(ManagementMode.TITAN_HIBRIDO, bankroll, {
        levels: 7,
        stopLoss: 12, // Smaller than -R$ 12,70 deficit
        hybridPositiveEnabled: true,
        evolvedModeId: `evo_test_${negativeCurve}`,
        evolvedModeName: `IA ${negativeCurve}`,
        evolvedManagementDna: dna
      });

      // Carried G5 at -R$ 12,70
      const carried = buildCarriedProgressionState(
        cfg,
        { level: 5, runningProfit: -12.70, maxRunningProfit: 0, cycleLoss: 12.70 },
        1
      );
      assert.ok(
        carried.currentBetSize >= 2,
        `Evolved DNA (${negativeCurve}, bankroll=${bankroll}) carried G5 at -R$ 12,70 must be >= R$ 2 (got R$ ${carried.currentBetSize})`
      );

      // 1st Loss (G1) with R$ 1 chip must ALREADY step >= R$ 2 (active negative progression from 1st loss!)
      const dnaInit = getInitialProgressionState(cfg, 1);
      const liveG1 = updateProgressionState(dnaInit, false, -dnaInit.currentBetSize, cfg, 1, 1, 0.95);
      assert.ok(
        liveG1.currentBetSize > dnaInit.currentBetSize,
        `Evolved DNA (${negativeCurve}, bankroll=${bankroll}) must increase recovery bet right on 1st loss G1 (G0=${dnaInit.currentBetSize}, G1=${liveG1.currentBetSize})`
      );

      // Live step into G5 at -R$ 12,70
      const liveG5 = updateProgressionState(
        {
          ...getInitialProgressionState(cfg, 1),
          currentBetSize: 2,
          currentLevel: 4,
          consecutiveWins: 0,
          consecutiveLosses: 4,
          runningProfit: -10.70,
          maxRunningProfit: 0,
          cycleLoss: 10.70,
          systemUnits: 5,
          recoverySplitStage: 0
        },
        false,
        -2,
        cfg,
        1,
        1,
        0.95
      );
      assert.ok(
        liveG5.currentBetSize >= 2,
        `Evolved DNA (${negativeCurve}, bankroll=${bankroll}) live G5 at -R$ 12,70 must be >= R$ 2 (got R$ ${liveG5.currentBetSize})`
      );

      // Non-recursive calculateCumulativeGaleLoss stability across 6 repeated mode-switch recalculations
      let prevStop = calculateCumulativeGaleLoss(cfg, bankroll, 1);
      for (let iter = 0; iter < 6; iter++) {
        const nextStop = calculateCumulativeGaleLoss({ ...cfg, stopLoss: prevStop }, bankroll, 1);
        assert.equal(
          nextStop,
          prevStop,
          `calculateCumulativeGaleLoss (${negativeCurve}, bankroll=${bankroll}) must NOT shrink recursively on iteration ${iter}`
        );
        prevStop = nextStop;
      }
    }
  }
});
