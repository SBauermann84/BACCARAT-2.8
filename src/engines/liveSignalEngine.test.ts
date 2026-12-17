import test from 'node:test';
import assert from 'node:assert/strict';
import { GameResult, GameType, ManagementMode } from '../types';
import {
  detectBaccaratShoeRegime,
  evaluateLiveStrategyCooldowns,
  rankAndFilterLiveBaccaratSignals,
  resolveSmartRecoveryFallbackTarget,
  LiveSignalCandidate
} from './liveSignalEngine';
import {
  evaluateMinedPatternTrigger,
  getInitialMinedBaccaratStrategies,
  mineBaccaratPatterns
} from './baccaratPatternMiningEngine';
import {
  evaluateLiveManagementHealth,
  resolveAutoBestManagementModeTransition
} from './autoManagementSync';

const makeRound = (
  idx: number,
  result: 'P' | 'B' | 'T',
  opts?: { isWin?: boolean; profit?: number; strategyId?: string; betTarget?: string }
): GameResult => ({
  id: `r-${idx}`,
  sessionId: 'test',
  gameType: GameType.BACCARAT,
  result,
  timestamp: 1_700_000_000_000 + idx * 1000,
  metadata: {
    ...(opts?.strategyId ? { strategyId: opts.strategyId } : {}),
    ...(opts?.betTarget ? { betTarget: opts.betTarget } : {})
  },
  isWin: opts?.isWin,
  profit: opts?.profit ?? 0,
  betSize: opts?.isWin !== undefined ? 1 : undefined
});

test('Expanded 22 mined Baccarat patterns trigger accurately on Dragon Breaks, Mirror 1-2-1, Post-Tie, and Derived Road Blues', () => {
  const initial = getInitialMinedBaccaratStrategies();
  assert.equal(initial.length, 22);

  // Dragon break Banker: 4 Bankers -> PLAYER (newest-first)
  const fourBankers = [makeRound(4, 'B'), makeRound(3, 'B'), makeRound(2, 'B'), makeRound(1, 'B')];
  assert.equal(evaluateMinedPatternTrigger('bigroad_dragon_break_banker', fourBankers), 'PLAYER');

  // Dragon break Player: 4 Players -> BANKER
  const fourPlayers = [makeRound(4, 'P'), makeRound(3, 'P'), makeRound(2, 'P'), makeRound(1, 'P')];
  assert.equal(evaluateMinedPatternTrigger('bigroad_dragon_break_player', fourPlayers), 'BANKER');

  // Mirror 1-2-1: chrono P-B-B-P -> PLAYER (newest-first: P, B, B, P)
  const mirrorPB = [makeRound(4, 'P'), makeRound(3, 'B'), makeRound(2, 'B'), makeRound(1, 'P')];
  assert.equal(evaluateMinedPatternTrigger('bigroad_mirror_121', mirrorPB), 'PLAYER');

  // Post-Tie momentum: chrono B-B-T -> BANKER (newest-first: T, B, B)
  const postTieB = [makeRound(3, 'T'), makeRound(2, 'B'), makeRound(1, 'B')];
  assert.equal(evaluateMinedPatternTrigger('bead_post_tie_momentum', postTieB), 'BANKER');

  // Incremental mineBaccaratPatterns runs cleanly across all 22 patterns and counts occurrences
  const chronoSeq: Array<'P' | 'B' | 'T'> = [
    'B', 'B', 'B', 'B', 'P', 'B', 'B', 'P', 'P', 'T', 'P',
    'P', 'P', 'P', 'P', 'B', 'P', 'B', 'P', 'B', 'P', 'B',
    'B', 'P', 'P', 'B', 'B', 'T', 'B', 'P', 'B', 'P', 'B',
    'P', 'B', 'P', 'B', 'P', 'B', 'P', 'B', 'P', 'B', 'P'
  ];
  const histNewest = chronoSeq.map((r, i) => makeRound(i + 1, r)).reverse();
  const mined = mineBaccaratPatterns(histNewest, 55, { maxWindow: 100, maxEvalRounds: 100 });
  assert.equal(mined.length, 22);
  assert.ok(mined.find((m) => m.id === 'bigroad_dragon_break_banker')!.totalOccurrences >= 1);
  assert.ok(mined.find((m) => m.id === 'bead_post_tie_momentum')!.totalOccurrences >= 2);
});

test('detectBaccaratShoeRegime accurately classifies STREAK, CHOP, and BALANCED shoes', () => {
  const streakHist = ['B', 'B', 'B', 'B', 'P', 'P', 'P', 'B', 'B', 'B'].map((r, i) => makeRound(10 - i, r as 'P' | 'B'));
  assert.equal(detectBaccaratShoeRegime(streakHist).regime, 'STREAK');

  const chopHist = ['P', 'B', 'P', 'B', 'P', 'B', 'P', 'B', 'P', 'B'].map((r, i) => makeRound(10 - i, r as 'P' | 'B'));
  assert.equal(detectBaccaratShoeRegime(chopHist).regime, 'CHOP');

  const balancedHist = ['P', 'P', 'B', 'B', 'P', 'B', 'B', 'P', 'P', 'B'].map((r, i) => makeRound(10 - i, r as 'P' | 'B'));
  assert.equal(detectBaccaratShoeRegime(balancedHist).regime, 'BALANCED');
});

test('rankAndFilterLiveBaccaratSignals blocks cold losing strategies, prefers proven Bayes depth over 2W/0L noise, and boosts confluence', () => {
  // Live history (newest-first): strat-cold just lost 2 rounds in a row on the table!
  const hist: GameResult[] = [
    makeRound(6, 'B', { isWin: false, profit: -1, strategyId: 'strat-cold', betTarget: 'PLAYER' }),
    makeRound(5, 'B', { isWin: false, profit: -1, strategyId: 'strat-cold', betTarget: 'PLAYER' }),
    makeRound(4, 'B', { isWin: true, profit: 0.95, strategyId: 'strat-solid', betTarget: 'BANKER' }),
    makeRound(3, 'P'),
    makeRound(2, 'B'),
    makeRound(1, 'B')
  ];

  const cooldowns = evaluateLiveStrategyCooldowns(hist);
  assert.equal(cooldowns.byStrategyId.get('strat-cold')?.isCoolingDown, true);
  assert.equal(cooldowns.byStrategyId.get('strat-solid')?.isCoolingDown, false);

  const candidates: LiveSignalCandidate[] = [
    {
      type: 'strong',
      patternName: 'Cold Fake 99%',
      confidence: 99,
      entry: 'PLAYER',
      source: 'strategy',
      strategyId: 'strat-cold',
      strategyWinRate: 85,
      strategyWins: 17,
      strategyLosses: 3,
      strategyTotalEntries: 20,
      strategyRoi: 70
    },
    {
      type: 'strong',
      patternName: 'Tiny 2W/0L Noise',
      confidence: 100,
      entry: 'PLAYER',
      source: 'strategy',
      strategyId: 'strat-tiny',
      strategyWinRate: 100,
      strategyWins: 2,
      strategyLosses: 0,
      strategyTotalEntries: 2,
      strategyRoi: 100
    },
    {
      type: 'moderate',
      patternName: 'Proven Solid Banker',
      confidence: 72,
      entry: 'BANKER',
      source: 'strategy',
      strategyId: 'strat-solid',
      strategyWinRate: 72,
      strategyWins: 18,
      strategyLosses: 7,
      strategyTotalEntries: 25,
      strategyRoi: 40.4
    },
    {
      type: 'moderate',
      patternName: 'Confluent Banker Road',
      confidence: 70,
      entry: 'BANKER',
      source: 'strategy',
      strategyId: 'strat-banker-2',
      strategyWinRate: 70,
      strategyWins: 14,
      strategyLosses: 6,
      strategyTotalEntries: 20,
      strategyRoi: 36.5
    }
  ];

  const ranked = rankAndFilterLiveBaccaratSignals(candidates, hist);
  // 1. Cold strategy must be suppressed when healthy signals exist
  assert.equal(ranked.some((s) => s.strategyId === 'strat-cold'), false);
  // 2. Proven confluent BANKER strategies must crush tiny 2W/0L noise
  assert.equal(ranked[0].entry, 'BANKER');
  assert.equal(ranked[0].confluenceCount, 2);
  assert.ok(ranked[0].patternName.includes('Confluência 2x'));

  // 3. When ONLY a lone cold strategy triggers, circuit breaker returns [] instead of bleeding bankroll
  const onlyCold = rankAndFilterLiveBaccaratSignals([candidates[0]], hist);
  assert.equal(onlyCold.length, 0);
});

test('resolveSmartRecoveryFallbackTarget adapts to STREAK and CHOP regimes instead of blindly repeating losing side', () => {
  // Active Banker dragon streak -> follow BANKER even if last bet was losing PLAYER
  const dragonBanker = [
    makeRound(4, 'B', { isWin: false, profit: -1, betTarget: 'PLAYER' }),
    makeRound(3, 'B'),
    makeRound(2, 'B'),
    makeRound(1, 'B')
  ];
  assert.equal(resolveSmartRecoveryFallbackTarget(dragonBanker, 'PLAYER'), 'BANKER');

  // Active chop alternating P-B-P-B-P-B (newest is B) -> invert to PLAYER
  const chopNewestB = ['B', 'P', 'B', 'P', 'B', 'P', 'B', 'P'].map((r, i) => makeRound(8 - i, r as 'P' | 'B'));
  assert.equal(resolveSmartRecoveryFallbackTarget(chopNewestB, 'BANKER'), 'PLAYER');
});

test('evaluateLiveManagementHealth catches 3% 1%-chip loss streaks and 7.2% drawdown, and fail-over prioritizes loss-recovery modes', () => {
  // 3 consecutive losses of R$ 1 on R$ 100 bankroll = -3% drawdown -> now detected!
  const threeLosses = [
    makeRound(3, 'P', { isWin: false, profit: -1 }),
    makeRound(2, 'P', { isWin: false, profit: -1 }),
    makeRound(1, 'P', { isWin: false, profit: -1 })
  ];
  const health3 = evaluateLiveManagementHealth({ history: threeLosses, initialBalance: 100 });
  assert.equal(health3.isUnderperforming, true);

  // Also verify -7.2% drawdown (R$ 100 -> R$ 92.80) triggers underperformance protection
  const drawdown72 = [
    makeRound(6, 'B', { isWin: false, profit: -2.2 }),
    makeRound(5, 'P', { isWin: true, profit: 1.0 }),
    makeRound(4, 'B', { isWin: false, profit: -2.0 }),
    makeRound(3, 'B', { isWin: false, profit: -2.0 }),
    makeRound(2, 'P', { isWin: true, profit: 1.0 }),
    makeRound(1, 'B', { isWin: false, profit: -3.0 })
  ];
  const health72 = evaluateLiveManagementHealth({ history: drawdown72, initialBalance: 100 });
  assert.equal(health72.isUnderperforming, true);

  // Mid-deficit recovery MUST block switching even if underperforming
  const deferred = resolveAutoBestManagementModeTransition({
    enabled: true,
    bestRankedMode: ManagementMode.SYSTEM_1326,
    currentMode: ManagementMode.SYSTEM_1326,
    isCycleZeroed: false,
    hasUnrecoveredLoss: true,
    liveHealth: health3,
    rankedModes: [
      { mode: ManagementMode.SYSTEM_1326, label: 'Sistema 1-3-2-6', score: 62, recentScore: 65, winRate10: 50, stopLossRate: 15 },
      { mode: ManagementMode.SOROS, label: 'Soros', score: 60, recentScore: 63, winRate10: 48, stopLossRate: 18 },
      { mode: ManagementMode.STAR_2_0, label: 'Estrela 2-0', score: 58, recentScore: 59, winRate10: 82, stopLossRate: 16 },
      { mode: ManagementMode.FIBONACCI, label: 'Fibonacci', score: 50, recentScore: 52, winRate10: 76, stopLossRate: 20 }
    ]
  });
  assert.equal(deferred.shouldApply, false);
  assert.equal(deferred.status, 'deferred_mid_cycle');

  // Once recovered at G0 -> Deficit fail-over chooses recovery mode (STAR_2_0 / FIBONACCI) over positive-progression (SYSTEM_1326 / SOROS)
  const transition = resolveAutoBestManagementModeTransition({
    enabled: true,
    bestRankedMode: ManagementMode.SYSTEM_1326,
    currentMode: ManagementMode.SYSTEM_1326,
    isCycleZeroed: true,
    hasUnrecoveredLoss: false,
    liveHealth: health3,
    rankedModes: [
      { mode: ManagementMode.SYSTEM_1326, label: 'Sistema 1-3-2-6', score: 62, recentScore: 65, winRate10: 50, stopLossRate: 15 },
      { mode: ManagementMode.SOROS, label: 'Soros', score: 60, recentScore: 63, winRate10: 48, stopLossRate: 18 },
      { mode: ManagementMode.STAR_2_0, label: 'Estrela 2-0', score: 58, recentScore: 59, winRate10: 82, stopLossRate: 16 },
      { mode: ManagementMode.FIBONACCI, label: 'Fibonacci', score: 50, recentScore: 52, winRate10: 76, stopLossRate: 20 }
    ]
  });

  assert.equal(transition.shouldApply, true);
  assert.equal(transition.status, 'adaptive_failover');
  assert.equal(transition.nextMode, ManagementMode.STAR_2_0);
});
