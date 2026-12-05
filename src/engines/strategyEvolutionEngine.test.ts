import test from 'node:test';
import assert from 'node:assert/strict';
import { GameResult, GameType, ManagementConfig, ManagementMode, RiskProfile, Strategy } from '../types';
import {
  evaluateSystemStrategyVariantsOnChrono,
  runAutoEvolutionAndSuggestions
} from './strategyEvolutionEngine';
import { runUnifiedCalibration } from './unifiedCalibration';
import { sanitizeStrategiesForWorker } from './managementComparisonAsync';
import { evaluateSystemBaccaratSignalAt } from './baccaratSystemRules';

function makeBaccaratHistoryNewestFirst(chronologicalOutcomes: Array<'P' | 'B' | 'T'>): GameResult[] {
  const baseTs = 1_700_000_000_000;
  const chrono = chronologicalOutcomes.map((res, idx) => ({
    id: `evo-${idx}`,
    gameType: GameType.BACCARAT,
    result: res,
    timestamp: baseTs + idx * 1000,
    sessionId: 'evo-test-sess',
    metadata: {}
  }));
  return [...chrono].reverse();
}

const defaultMgmt: ManagementConfig = {
  mode: ManagementMode.MARTINGALE,
  profile: RiskProfile.MODERATE,
  initialBet: 10,
  levels: 6,
  gameTarget: GameType.BACCARAT
};

test('adaptive strategy evolves target from PLAYER to BANKER when PLAYER underperforms and BANKER passes on full history', () => {
  // Sequence P-P followed by B 9 times and P 1 time -> BANKER has 90% WR, PLAYER has 10% WR
  const chrono: Array<'P' | 'B' | 'T'> = [];
  for (let i = 0; i < 9; i++) {
    chrono.push('P', 'P', 'B', 'T');
  }
  chrono.push('P', 'P', 'P', 'T');

  const history = makeBaccaratHistoryNewestFirst(chrono);

  const adaptivePlayer: Strategy = {
    id: 'adaptive-baccarat-p-p-p',
    name: 'IA [2R]: P→P → Player',
    gameType: GameType.BACCARAT,
    isActive: true,
    rules: {
      sequencePattern: ['P', 'P'],
      patternLength: 2,
      predictedEntry: 'PLAYER',
      bets: [{ type: 'even_chance', target: 'player', amount: 1 }]
    },
    performance: { winRate: 10, totalEntries: 10, wins: 1, losses: 9, roi: -80, maxDrawdown: 10 }
  };

  const res = runAutoEvolutionAndSuggestions({
    strategies: [adaptivePlayer],
    history,
    minWinRate: 67,
    minSamples: 5,
    autoEvolutionEnabled: true
  });

  assert.equal(res.strategies.length, 1);
  assert.equal(res.strategies[0].id, 'adaptive-baccarat-b-p-p');
  assert.equal(res.strategies[0].rules.predictedEntry, 'BANKER');
  assert.equal(res.strategies[0].performance.winRate, 90);
  assert.ok(res.logs.some((l) => l.type === 'evolution' && l.strategyId === 'adaptive-baccarat-b-p-p'));
  assert.equal(res.prunedIds.length, 0);
});

test('adaptive strategy is pruned cleanly when no target meets thresholds', () => {
  // Sequence P-B followed by 5 P and 5 B -> 50% both sides (< 67%)
  const chrono: Array<'P' | 'B' | 'T'> = [];
  for (let i = 0; i < 5; i++) {
    chrono.push('P', 'B', 'P', 'T');
  }
  for (let i = 0; i < 5; i++) {
    chrono.push('P', 'B', 'B', 'T');
  }

  const history = makeBaccaratHistoryNewestFirst(chrono);

  const adaptive: Strategy = {
    id: 'adaptive-baccarat-p-p-b',
    name: 'IA [2R]: P→B → Player',
    gameType: GameType.BACCARAT,
    isActive: true,
    rules: {
      sequencePattern: ['P', 'B'],
      patternLength: 2,
      predictedEntry: 'PLAYER',
      bets: [{ type: 'even_chance', target: 'player', amount: 1 }]
    },
    performance: { winRate: 50, totalEntries: 10, wins: 5, losses: 5, roi: 0, maxDrawdown: 6 }
  };

  const res = runAutoEvolutionAndSuggestions({
    strategies: [adaptive],
    history,
    minWinRate: 67,
    minSamples: 5,
    autoEvolutionEnabled: true
  });

  assert.equal(res.strategies.length, 0);
  assert.deepEqual(res.prunedIds, ['adaptive-baccarat-p-p-b']);
  assert.ok(res.logs.some((l) => l.type === 'pruning' && l.strategyId === 'adaptive-baccarat-p-p-b'));
});

test('system strategy evolves polarity (invertTarget) when inverted side passes and default fails', () => {
  // Build deterministic outcomes where system-baccarat-trends fires on P bias, and actual reverts to B most times
  // First 6 P's create recentP >= recentB + 4; then alternate B/P heavily biased against follow-trend
  // Let's craft a sequence where recentP >= recentB + 4 triggers 'P' continuously while actuals are mostly 'B'
  const chrono: Array<'P' | 'B' | 'T'> = [];
  for (let cycle = 0; cycle < 4; cycle++) {
    chrono.push('P', 'P', 'P', 'P', 'P', 'P', 'P', 'P', 'P', 'P');
    // Now recentP is high; inject B's while recentP >= recentB + 4 still holds for ~3 steps
    chrono.push('B', 'B', 'B', 'B', 'B', 'B');
  }

  const variants = evaluateSystemStrategyVariantsOnChrono(chrono, 'system-baccarat-trends');
  const defaultVar = variants.find((v) => !v.invertTarget)!;
  const invertedVar = variants.find((v) => v.invertTarget)!;

  assert.ok(defaultVar.totalEntries >= 5);
  // Ensure one side wins more; pick history tailored so inverted side clearly passes >= 67%
  const crafted: Array<'P' | 'B' | 'T'> = [];
  for (let k = 0; k < 5; k++) {
    // Warm window to recentP - recentB >= 4, then immediately drop B (inverted hits!) and reset via T/mixed
    crafted.push('P', 'P', 'P', 'P', 'P', 'P', 'P', 'B', 'B', 'B', 'T', 'T', 'B', 'B', 'B', 'B', 'B', 'B', 'B', 'B');
  }
  const craftedVariants = evaluateSystemStrategyVariantsOnChrono(crafted, 'system-baccarat-trends');
  const defV = craftedVariants.find((v) => !v.invertTarget)!;
  const invV = craftedVariants.find((v) => v.invertTarget)!;

  assert.ok(invV.winRate > defV.winRate || defV.winRate > invV.winRate);

  // Build a guaranteed strongly inverted delay history for system-baccarat-delay:
  // 10 B's then P -> at thresholds 4..8, next is mostly B (80% inverted wins at threshold 6, <=20% normal)
  const delayChrono: Array<'P' | 'B' | 'T'> = [];
  for (let k = 0; k < 8; k++) {
    delayChrono.push('B', 'B', 'B', 'B', 'B', 'B', 'B', 'B', 'B', 'B', 'P');
  }
  const historyDelay = makeBaccaratHistoryNewestFirst(delayChrono);
  const sysDelay: Strategy = {
    id: 'system-baccarat-delay',
    name: 'Análise de Frequência e Assertividade (Baccarat)',
    gameType: GameType.BACCARAT,
    isActive: true,
    isSystem: true,
    rules: { bets: [] },
    performance: { winRate: 0, totalEntries: 0, wins: 0, losses: 0, roi: 0, maxDrawdown: 0 }
  };

  const res = runAutoEvolutionAndSuggestions({
    strategies: [sysDelay],
    history: historyDelay,
    minWinRate: 67,
    minSamples: 5,
    autoEvolutionEnabled: true
  });

  assert.equal(res.strategies.length, 1, 'System strategy is never deleted');
  const updatedSys = res.strategies[0];
  assert.equal(updatedSys.isActive, true);
  assert.equal(updatedSys.rules.invertTarget, true);
  assert.ok(updatedSys.performance.winRate >= 67);
  assert.ok(String(updatedSys.rules.adaptiveModeLabel || '').includes('Invertido'));
  assert.ok(res.logs.some((l) => l.type === 'evolution' && l.strategyId === 'system-baccarat-delay'));
});

test('system strategy auto-pauses when no variant passes and auto-reactivates upon recovery (without touching manual pauses)', () => {
  // Balanced ~50/50 at every delay threshold (4..8) so NO delayThreshold/invertTarget variant reaches >= 75%
  const splitChrono: Array<'P' | 'B' | 'T'> = [];
  for (let k = 0; k < 5; k++) {
    splitChrono.push('B', 'B', 'B', 'B', 'P');
    splitChrono.push('B', 'B', 'B', 'B', 'B', 'P');
    splitChrono.push('B', 'B', 'B', 'B', 'B', 'B', 'P');
    splitChrono.push('B', 'B', 'B', 'B', 'B', 'B', 'B', 'P');
    splitChrono.push('B', 'B', 'B', 'B', 'B', 'B', 'B', 'B', 'P');
    splitChrono.push('B', 'B', 'B', 'B', 'B', 'B', 'B', 'B', 'B', 'P');
  }
  const splitHistory = makeBaccaratHistoryNewestFirst(splitChrono);

  const sysDelayActive: Strategy = {
    id: 'system-baccarat-delay',
    name: 'Análise de Frequência e Assertividade (Baccarat)',
    gameType: GameType.BACCARAT,
    isActive: true,
    isSystem: true,
    rules: { bets: [] },
    performance: { winRate: 0, totalEntries: 0, wins: 0, losses: 0, roi: 0, maxDrawdown: 0 }
  };

  const manualPausedTrend: Strategy = {
    id: 'system-baccarat-trends',
    name: 'Análise de Tendência Quente/Fria (Baccarat)',
    gameType: GameType.BACCARAT,
    isActive: false,
    isSystem: true,
    rules: { bets: [] }, // No autoPausedByEvolution flag -> manual pause!
    performance: { winRate: 0, totalEntries: 0, wins: 0, losses: 0, roi: 0, maxDrawdown: 0 }
  };

  const pausedRes = runAutoEvolutionAndSuggestions({
    strategies: [sysDelayActive, manualPausedTrend],
    history: splitHistory,
    minWinRate: 80,
    minSamples: 5,
    autoEvolutionEnabled: true
  });

  const pausedDelay = pausedRes.strategies.find((s) => s.id === 'system-baccarat-delay')!;
  const stillManualTrend = pausedRes.strategies.find((s) => s.id === 'system-baccarat-trends')!;
  assert.equal(pausedDelay.isActive, false);
  assert.equal(pausedDelay.rules.autoPausedByEvolution, true);
  assert.equal(stillManualTrend.isActive, false);
  assert.ok(pausedRes.logs.some((l) => l.type === 'pruning' && l.strategyId === 'system-baccarat-delay'));

  // Now inject strong recovery for system-baccarat-delay (many 6-streak B -> B hits -> inverted >= 80%)
  const recoveredChrono: Array<'P' | 'B' | 'T'> = [...splitChrono];
  for (let k = 0; k < 25; k++) {
    recoveredChrono.push('B', 'B', 'B', 'B', 'B', 'B', 'B', 'B', 'P');
  }
  const recoveredHistory = makeBaccaratHistoryNewestFirst(recoveredChrono);

  const reactivatedRes = runAutoEvolutionAndSuggestions({
    strategies: [pausedDelay, stillManualTrend],
    history: recoveredHistory,
    minWinRate: 75,
    minSamples: 5,
    autoEvolutionEnabled: true
  });

  const reactivatedDelay = reactivatedRes.strategies.find((s) => s.id === 'system-baccarat-delay')!;
  const manualAfter = reactivatedRes.strategies.find((s) => s.id === 'system-baccarat-trends')!;
  assert.equal(reactivatedDelay.isActive, true);
  assert.equal(reactivatedDelay.rules.autoPausedByEvolution, false);
  assert.equal(manualAfter.isActive, false, 'Manual pause must never be overridden by auto-evolution');
  assert.ok(reactivatedRes.logs.some((l) => l.type === 'evolution' && l.strategyId === 'system-baccarat-delay'));
});

test('custom strategies are never silently mutated and receive switch_target or pause suggestions', () => {
  // Custom sequence P-P -> BANKER wins 8/9 (~88.9%), PLAYER loses 8/9 (~11.1%)
  const chrono: Array<'P' | 'B' | 'T'> = [];
  for (let i = 0; i < 8; i++) {
    chrono.push('P', 'P', 'B', 'T');
  }
  chrono.push('P', 'P', 'P', 'T');

  // Custom pause case: 50/50 sequence P-B-P -> P (5 times) and P-B-P -> B (5 times), separated by T so no T follows P-B-P
  const pauseChrono: Array<'P' | 'B' | 'T'> = [];
  for (let i = 0; i < 5; i++) {
    pauseChrono.push('P', 'B', 'P', 'P', 'T');
    pauseChrono.push('P', 'B', 'P', 'B', 'T');
  }

  const history = makeBaccaratHistoryNewestFirst([...chrono, ...pauseChrono]);

  const customSwitch: Strategy = {
    id: 'custom-switch-1',
    name: 'Minha P-P Jogador',
    gameType: GameType.BACCARAT,
    isActive: true,
    rules: {
      sequencePattern: ['P', 'P'],
      predictedEntry: 'PLAYER',
      bets: [{ type: 'even_chance', target: 'player', amount: 1 }]
    },
    performance: { winRate: 11.1, totalEntries: 9, wins: 1, losses: 8, roi: -77.8, maxDrawdown: 9 }
  };

  const customPause: Strategy = {
    id: 'custom-pause-2',
    name: 'Minha P-B-P Empatada',
    gameType: GameType.BACCARAT,
    isActive: true,
    rules: {
      sequencePattern: ['P', 'B', 'P'],
      predictedEntry: 'PLAYER',
      bets: [{ type: 'even_chance', target: 'player', amount: 1 }]
    },
    performance: { winRate: 50, totalEntries: 10, wins: 5, losses: 5, roi: 0, maxDrawdown: 6 }
  };

  const res = runAutoEvolutionAndSuggestions({
    strategies: [customSwitch, customPause],
    history,
    minWinRate: 67,
    minSamples: 5,
    autoEvolutionEnabled: true
  });

  // Never mutated
  assert.equal(res.strategies[0].rules.predictedEntry, 'PLAYER');
  assert.equal(res.strategies[0].isActive, true);
  assert.equal(res.strategies[1].rules.predictedEntry, 'PLAYER');
  assert.equal(res.strategies[1].isActive, true);

  const suggSwitch = res.customSuggestions.find((s) => s.strategyId === 'custom-switch-1');
  const suggPause = res.customSuggestions.find((s) => s.strategyId === 'custom-pause-2');
  assert.ok(suggSwitch);
  assert.equal(suggSwitch!.actionType, 'switch_target');
  assert.equal(suggSwitch!.recommendedTarget, 'BANKER');
  assert.ok((suggSwitch!.projectedWinRate || 0) >= 85);

  assert.ok(suggPause);
  assert.equal(suggPause!.actionType, 'pause');
});

test('autoEvolutionEnabled=false leaves adaptive and system strategies untouched', () => {
  const chrono: Array<'P' | 'B' | 'T'> = [];
  for (let i = 0; i < 8; i++) chrono.push('P', 'P', 'B', 'T');
  const history = makeBaccaratHistoryNewestFirst(chrono);

  const adaptive: Strategy = {
    id: 'adaptive-baccarat-p-p-p',
    name: 'IA [2R]: P→P → Player',
    gameType: GameType.BACCARAT,
    isActive: true,
    rules: {
      sequencePattern: ['P', 'P'],
      predictedEntry: 'PLAYER',
      bets: [{ type: 'even_chance', target: 'player', amount: 1 }]
    },
    performance: { winRate: 0, totalEntries: 8, wins: 0, losses: 8, roi: -100, maxDrawdown: 8 }
  };

  const res = runAutoEvolutionAndSuggestions({
    strategies: [adaptive],
    history,
    minWinRate: 67,
    minSamples: 5,
    autoEvolutionEnabled: false
  });

  assert.equal(res.strategies.length, 1);
  assert.equal(res.strategies[0].id, 'adaptive-baccarat-p-p-p');
  assert.equal(res.evolvedIds.length, 0);
  assert.equal(res.prunedIds.length, 0);
});

test('runUnifiedCalibration evaluates full accumulated history (>300 rounds) immediately when saving a custom strategy', () => {
  // Build 480 rounds:
  // First 160 chronological rounds contain 20 exact P-P -> B occurrences (isolated by T)
  // Last 320 chronological rounds contain ZERO P-P occurrences (alternating P-B-T),
  // so any 300-round cap would report 0 entries!
  const chrono: Array<'P' | 'B' | 'T'> = [];
  for (let i = 0; i < 20; i++) {
    chrono.push('P', 'P', 'B', 'T'); // 80 rounds, 20 P->P->B hits
  }
  for (let i = 0; i < 40; i++) {
    chrono.push('P', 'B', 'P', 'B', 'P', 'B', 'P', 'B', 'T', 'B'); // 400 rounds without P->P
  }
  const history = makeBaccaratHistoryNewestFirst(chrono);
  assert.equal(history.length, 480);

  const brandNewCustomStrategy: Strategy = {
    id: 'custom-user-pp-banker',
    name: 'Minha P-P Banca',
    gameType: GameType.BACCARAT,
    isActive: true,
    rules: {
      sequencePattern: ['P', 'P'],
      predictedEntry: 'BANKER',
      bets: [{ type: 'even_chance', target: 'banker', amount: 1 }]
    },
    performance: { winRate: 0, totalEntries: 0, wins: 0, losses: 0, roi: 0, maxDrawdown: 0 }
  };

  const calib = runUnifiedCalibration({
    history,
    strategies: [brandNewCustomStrategy],
    managementConfig: defaultMgmt,
    bankrollAmount: 500,
    minWinRate: 67,
    minSamples: 15,
    adaptiveSensitivity: 'auto',
    isAdaptiveIAEnabled: true,
    autoEvolutionEnabled: true,
    deletedSystemStrategyIds: []
  });

  const calibratedCustom = calib.updatedStrategies.find((s) => s.id === 'custom-user-pp-banker');
  assert.ok(calibratedCustom, 'Saved custom strategy must remain present');
  assert.equal(calibratedCustom!.performance.totalEntries, 20, 'Must test across full >300 history immediately');
  assert.equal(calibratedCustom!.performance.wins, 20);
  assert.equal(calibratedCustom!.performance.winRate, 100);
  assert.ok(calibratedCustom!.performance.roi > 90);
  assert.ok(calibratedCustom!.performance.bestManagementLabel, 'Should populate bestManagementLabel');
});

test('sanitizeStrategiesForWorker preserves adaptive system metadata fields', () => {
  const sys: Strategy = {
    id: 'system-baccarat-delay',
    name: 'Delay',
    gameType: GameType.BACCARAT,
    isActive: false,
    isSystem: true,
    rules: {
      invertTarget: true,
      delayThreshold: 5,
      adaptiveModeLabel: 'Contra-Atraso (≥5R · Invertido)',
      autoPausedByEvolution: true,
      roadSource: 'big_road',
      patternLength: 3
    },
    performance: { winRate: 70, totalEntries: 10, wins: 7, losses: 3, roi: 40, maxDrawdown: 3 }
  };

  const sanitized = sanitizeStrategiesForWorker([sys]);
  assert.equal(sanitized[0].rules.invertTarget, true);
  assert.equal(sanitized[0].rules.delayThreshold, 5);
  assert.equal(sanitized[0].rules.adaptiveModeLabel, 'Contra-Atraso (≥5R · Invertido)');
  assert.equal(sanitized[0].rules.autoPausedByEvolution, true);
  assert.equal(sanitized[0].rules.roadSource, 'big_road');
  assert.equal(sanitized[0].rules.patternLength, 3);
});

test('evaluateSystemBaccaratSignalAt parity with invertTarget', () => {
  const ngramCounts = new Map<string, { P: number; B: number; T: number }>();
  const sigNormal = evaluateSystemBaccaratSignalAt('system-baccarat-delay', false, 6, 'BBBBBB', 6, ngramCounts, 6, 0, 0, 6);
  const sigInv = evaluateSystemBaccaratSignalAt('system-baccarat-delay', true, 6, 'BBBBBB', 6, ngramCounts, 6, 0, 0, 6);
  assert.equal(sigNormal, 'P');
  assert.equal(sigInv, 'B');
});

test('runUnifiedCalibration performance stays well under 300ms on 2,000+ rounds', () => {
  const chrono: Array<'P' | 'B' | 'T'> = [];
  const pattern: Array<'P' | 'B' | 'T'> = ['P', 'B', 'P', 'P', 'B', 'B', 'T', 'P', 'B', 'B', 'P', 'T'];
  for (let i = 0; i < 180; i++) {
    chrono.push(...pattern);
  }
  const history = makeBaccaratHistoryNewestFirst(chrono); // 2,160 rounds

  const sysList: Strategy[] = [
    {
      id: 'system-baccarat-trends',
      name: 'Tendências',
      gameType: GameType.BACCARAT,
      isActive: true,
      isSystem: true,
      rules: { bets: [] },
      performance: { winRate: 0, totalEntries: 0, wins: 0, losses: 0, roi: 0, maxDrawdown: 0 }
    },
    {
      id: 'system-baccarat-probability',
      name: 'Probabilidades',
      gameType: GameType.BACCARAT,
      isActive: true,
      isSystem: true,
      rules: { bets: [] },
      performance: { winRate: 0, totalEntries: 0, wins: 0, losses: 0, roi: 0, maxDrawdown: 0 }
    },
    {
      id: 'system-baccarat-historical-base',
      name: 'Base Histórica',
      gameType: GameType.BACCARAT,
      isActive: true,
      isSystem: true,
      rules: { bets: [] },
      performance: { winRate: 0, totalEntries: 0, wins: 0, losses: 0, roi: 0, maxDrawdown: 0 }
    },
    {
      id: 'system-baccarat-delay',
      name: 'Atraso',
      gameType: GameType.BACCARAT,
      isActive: true,
      isSystem: true,
      rules: { bets: [] },
      performance: { winRate: 0, totalEntries: 0, wins: 0, losses: 0, roi: 0, maxDrawdown: 0 }
    }
  ];

  // Warmup once
  runUnifiedCalibration({
    history,
    strategies: sysList,
    managementConfig: defaultMgmt,
    bankrollAmount: 1000,
    minWinRate: 67,
    minSamples: 15,
    adaptiveSensitivity: 'auto',
    isAdaptiveIAEnabled: true,
    autoEvolutionEnabled: true
  });

  const t0 = performance.now();
  const res = runUnifiedCalibration({
    history,
    strategies: sysList,
    managementConfig: defaultMgmt,
    bankrollAmount: 1000,
    minWinRate: 67,
    minSamples: 15,
    adaptiveSensitivity: 'auto',
    isAdaptiveIAEnabled: true,
    autoEvolutionEnabled: true
  });
  const elapsed = performance.now() - t0;

  assert.ok(res.historyCount >= 2000);
  assert.ok(elapsed < 300, `Expected calibration on 2160 rounds < 300ms, got ${elapsed.toFixed(1)}ms`);
});

test('runUnifiedCalibration keeps untested legacy fixed mode untouched and resolves tested strategies via 18-mode evaluation', () => {
  // Too few entries for 'untested-fixed' (sequence ['T','T','T'] never appears)
  // Many winning entries for 'tested-fixed' (sequence ['P','P'] -> 'B' hits 100%, rewarding positive progression / non-Martingale)
  const chrono: Array<'P' | 'B' | 'T'> = [];
  for (let i = 0; i < 20; i++) {
    chrono.push('P', 'P', 'B');
  }
  const history = makeBaccaratHistoryNewestFirst(chrono);

  const testedLegacyStrat: Strategy = {
    id: 'tested-fixed',
    name: 'Tested Legacy Fixed',
    gameType: GameType.BACCARAT,
    isActive: true,
    rules: {
      progressionMode: 'fixed' as unknown as ManagementMode,
      sequencePattern: ['P', 'P'],
      predictedEntry: 'BANKER',
      bets: [{ type: 'even_chance', target: 'banker', amount: 1 }]
    },
    management: {
      mode: 'fixed' as unknown as ManagementMode,
      profile: RiskProfile.MODERATE,
      initialBet: 10,
      levels: 5,
      gameTarget: GameType.BACCARAT
    },
    performance: { winRate: 0, totalEntries: 0, wins: 0, losses: 0, roi: 0, maxDrawdown: 0 }
  };

  const untestedLegacyStrat: Strategy = {
    id: 'untested-fixed',
    name: 'Untested Legacy Fixed',
    gameType: GameType.BACCARAT,
    isActive: true,
    rules: {
      progressionMode: 'fixed' as unknown as ManagementMode,
      sequencePattern: ['T', 'T', 'T'],
      predictedEntry: 'BANKER',
      bets: [{ type: 'even_chance', target: 'banker', amount: 1 }]
    },
    management: {
      mode: 'fixed' as unknown as ManagementMode,
      profile: RiskProfile.MODERATE,
      initialBet: 10,
      levels: 5,
      gameTarget: GameType.BACCARAT
    },
    performance: { winRate: 0, totalEntries: 0, wins: 0, losses: 0, roi: 0, maxDrawdown: 0 }
  };

  // Verify worker sanitization retains 'fixed' and progressionMode/management intact
  const sanitized = sanitizeStrategiesForWorker([testedLegacyStrat, untestedLegacyStrat]);
  assert.equal((sanitized[0].management?.mode as string), 'fixed');
  assert.equal((sanitized[0].rules?.progressionMode as string), 'fixed');

  const res = runUnifiedCalibration({
    history,
    strategies: [testedLegacyStrat, untestedLegacyStrat],
    managementConfig: defaultMgmt,
    bankrollAmount: 1000,
    minWinRate: 60,
    minSamples: 5,
    adaptiveSensitivity: 'auto',
    isAdaptiveIAEnabled: false,
    autoEvolutionEnabled: false
  });

  const resolvedTested = res.updatedStrategies.find(s => s.id === 'tested-fixed');
  const resolvedUntested = res.updatedStrategies.find(s => s.id === 'untested-fixed');

  assert.ok(resolvedTested, 'Tested strategy must be returned');
  assert.ok(resolvedUntested, 'Untested strategy must be returned');

  // Untested strategy must NOT be blindly coerced to Martingale
  assert.equal(
    (resolvedUntested!.management?.mode as string),
    'fixed',
    'Untested legacy strategy must preserve "fixed" instead of blind Martingale coercion'
  );
  assert.equal(
    (resolvedUntested!.rules?.progressionMode as string),
    'fixed',
    'Untested legacy rules.progressionMode must preserve "fixed"'
  );

  // Tested strategy resolves strictly to its tested #1 ideal mode across all 18 modes (which on a 100% WR streak is NOT Martingale)
  const sum = res.strategySummaries.find(s => s.id === 'tested-fixed');
  assert.ok(sum && sum.bestManagementMode, '18-mode calibration must produce bestManagementMode for tested strategy');
  assert.ok(sum!.topManagementModes && sum!.topManagementModes.length === 3, 'Must populate Top 3 ideal modes');
  assert.notEqual(
    sum!.bestManagementMode,
    ManagementMode.MARTINGALE,
    `High-accuracy winning streak should pick a compounding/positive ideal mode instead of Martingale, got ${sum!.bestManagementMode}`
  );
  assert.equal(resolvedTested!.management?.mode, sum!.bestManagementMode);
  assert.equal(resolvedTested!.rules?.progressionMode, sum!.bestManagementMode);
  assert.equal(resolvedTested!.performance.bestManagementMode, sum!.bestManagementMode);
  assert.deepEqual(resolvedTested!.performance.topManagementModes, sum!.topManagementModes);
});

