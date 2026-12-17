import { GameResult } from '../types';
import { normalizeBaccaratOutcome } from './strategyEngine';

export type BaccaratShoeRegime = 'STREAK' | 'CHOP' | 'BALANCED';

export interface ShoeRegimeAnalysis {
  regime: BaccaratShoeRegime;
  alternationRate: number;
  currentStreakSide: 'PLAYER' | 'BANKER' | null;
  currentStreakLen: number;
  lastDecisiveSide: 'PLAYER' | 'BANKER' | null;
  recentPlayerCount: number;
  recentBankerCount: number;
  decisiveSampleCount: number;
}

export interface StrategyLiveHealth {
  strategyId: string;
  recentEntries: number;
  recentWins: number;
  recentLosses: number;
  recentWinRate: number;
  consecutiveLosses: number;
  isCoolingDown: boolean;
  cooldownReason: string | null;
}

export interface LiveSignalCandidate {
  type: 'strong' | 'moderate';
  patternName: string;
  confidence: number;
  entry: string;
  source: string;
  strategyId?: string;
  strategyName?: string;
  winRate?: number;
  strategyWinRate?: number;
  strategyWins?: number;
  strategyLosses?: number;
  strategyRoi?: number;
  strategyTotalEntries?: number;
  strategyMaxDrawdown?: number;
  strategyRecentWinRate?: number;
  strategyRecentRoi?: number;
  strategyRecentEntries?: number;
  patternLength?: number;
  unitsRequired?: number;
  entryNumbers?: number[];
  rules?: any;
  confluenceCount?: number;
  opposingCount?: number;
  roadConfluence?: boolean;
  shoeRegime?: BaccaratShoeRegime;
  liveQualityScore?: number;
  [key: string]: any;
}

function normalizeEntry(entry?: unknown): 'PLAYER' | 'BANKER' | 'TIE' | null {
  const s = String(entry || '').toUpperCase().trim();
  if (!s) return null;
  if (s === 'B' || s.includes('BANKER') || s.includes('BANCA') || s.includes('BANQUEIRO')) return 'BANKER';
  if (s === 'T' || s.includes('TIE') || s.includes('TIER') || s.includes('EMPATE')) return 'TIE';
  if (s === 'P' || s.includes('PLAYER') || s.includes('JOGADOR')) return 'PLAYER';
  return null;
}

/**
 * Classifies the active Baccarat shoe regime over the last 12 decisive (P/B) rounds.
 * - STREAK: low alternation (<= 35%) or active 3+ streak
 * - CHOP: high alternation (>= 65%)
 * - BALANCED: mixed transitions
 */
export function detectBaccaratShoeRegime(historyNewestFirst: GameResult[]): ShoeRegimeAnalysis {
  const safe = Array.isArray(historyNewestFirst) ? historyNewestFirst : [];
  const decisive: Array<'P' | 'B'> = [];

  for (let i = 0; i < safe.length && decisive.length < 12; i++) {
    const out = normalizeBaccaratOutcome(safe[i]?.result);
    if (out === 'P' || out === 'B') {
      decisive.push(out);
    }
  }

  if (decisive.length === 0) {
    return {
      regime: 'BALANCED',
      alternationRate: 0.5,
      currentStreakSide: null,
      currentStreakLen: 0,
      lastDecisiveSide: null,
      recentPlayerCount: 0,
      recentBankerCount: 0,
      decisiveSampleCount: 0
    };
  }

  const lastChar = decisive[0];
  const lastDecisiveSide: 'PLAYER' | 'BANKER' = lastChar === 'B' ? 'BANKER' : 'PLAYER';
  let currentStreakLen = 1;
  for (let i = 1; i < decisive.length; i++) {
    if (decisive[i] === lastChar) currentStreakLen++;
    else break;
  }

  let transitions = 0;
  let switches = 0;
  let recentPlayerCount = 0;
  let recentBankerCount = 0;
  for (let i = 0; i < decisive.length; i++) {
    if (decisive[i] === 'P') recentPlayerCount++;
    else recentBankerCount++;
    if (i > 0) {
      transitions++;
      if (decisive[i] !== decisive[i - 1]) switches++;
    }
  }

  const alternationRate = transitions > 0 ? switches / transitions : 0.5;
  let regime: BaccaratShoeRegime = 'BALANCED';
  if (currentStreakLen >= 3 || (transitions >= 5 && alternationRate <= 0.35)) {
    regime = 'STREAK';
  } else if (transitions >= 5 && alternationRate >= 0.65) {
    regime = 'CHOP';
  }

  return {
    regime,
    alternationRate: Number(alternationRate.toFixed(3)),
    currentStreakSide: currentStreakLen >= 2 ? lastDecisiveSide : null,
    currentStreakLen,
    lastDecisiveSide,
    recentPlayerCount,
    recentBankerCount,
    decisiveSampleCount: decisive.length
  };
}

/**
 * Evaluates live-table execution health per strategyId (newest-first session history).
 * Flags strategies that hit 2+ consecutive live losses or <45% win rate over 4+ live entries
 * so a cold strategy stops firing losing signals on the current shoe.
 */
export function evaluateLiveStrategyCooldowns(
  historyNewestFirst: GameResult[]
): {
  byStrategyId: Map<string, StrategyLiveHealth>;
  tableConsecutiveLosses: number;
} {
  const safe = Array.isArray(historyNewestFirst) ? historyNewestFirst : [];
  const byStrategyId = new Map<string, StrategyLiveHealth>();
  let tableConsecutiveLosses = 0;
  let tableStreakBroken = false;

  // Group recent executed bets per strategyId (newest-first, up to 8 recent decisive bets per strategy)
  const recordsByStrat = new Map<string, boolean[]>();

  for (let i = 0; i < safe.length; i++) {
    const h = safe[i];
    if (!h || h.isWin === undefined || h.isWin === null) continue;

    if (!tableStreakBroken) {
      if (h.isWin === false) tableConsecutiveLosses++;
      else tableStreakBroken = true;
    }

    const stratId = typeof h.metadata?.strategyId === 'string' && h.metadata.strategyId.trim().length > 0
      ? h.metadata.strategyId.trim()
      : null;
    if (!stratId) continue;

    let arr = recordsByStrat.get(stratId);
    if (!arr) {
      arr = [];
      recordsByStrat.set(stratId, arr);
    }
    if (arr.length < 8) {
      arr.push(h.isWin === true);
    }
  }

  recordsByStrat.forEach((resultsNewestFirst, strategyId) => {
    const recentEntries = resultsNewestFirst.length;
    let recentWins = 0;
    let recentLosses = 0;
    let consecutiveLosses = 0;
    let streakOpen = true;

    for (let i = 0; i < resultsNewestFirst.length; i++) {
      if (resultsNewestFirst[i]) {
        recentWins++;
        streakOpen = false;
      } else {
        recentLosses++;
        if (streakOpen) consecutiveLosses++;
      }
    }

    const recentWinRate = recentEntries > 0 ? Number(((recentWins / recentEntries) * 100).toFixed(1)) : 0;
    let isCoolingDown = false;
    let cooldownReason: string | null = null;

    if (consecutiveLosses >= 2) {
      isCoolingDown = true;
      cooldownReason = `${consecutiveLosses} perdas seguidas na mesa atual`;
    } else if (recentEntries >= 4 && recentWinRate < 45) {
      isCoolingDown = true;
      cooldownReason = `baixa assertividade recente na mesa (${recentWinRate}%)`;
    }

    byStrategyId.set(strategyId, {
      strategyId,
      recentEntries,
      recentWins,
      recentLosses,
      recentWinRate,
      consecutiveLosses,
      isCoolingDown,
      cooldownReason
    });
  });

  return { byStrategyId, tableConsecutiveLosses };
}

/**
 * Ranks and filters live Baccarat signals using:
 * 1. Live Cold-Strategy Circuit Breaker (blocks strategies losing repeatedly on the current table)
 * 2. Empirical Bayes shrunk win rate (stops 2W/0L noise or inflated static confidence from dominating)
 * 3. Multi-Strategy Confluence Consensus (boosts aligned signals, penalizes split contradictions)
 * 4. Active Shoe Regime Alignment (STREAK vs CHOP vs BALANCED)
 */
export function rankAndFilterLiveBaccaratSignals<T extends LiveSignalCandidate>(
  rawSignals: T[],
  historyNewestFirst: GameResult[],
  options?: { smartAdaptive3to6Enabled?: boolean }
): T[] {
  if (!Array.isArray(rawSignals) || rawSignals.length === 0) return [];

  const smartAdaptive3to6Enabled = options?.smartAdaptive3to6Enabled === true;
  const regimeInfo = detectBaccaratShoeRegime(historyNewestFirst);
  const { byStrategyId } = evaluateLiveStrategyCooldowns(historyNewestFirst);

  type Annotated = {
    sig: T;
    target: 'PLAYER' | 'BANKER' | 'TIE' | null;
    isCoolingDown: boolean;
    health?: StrategyLiveHealth;
    baseQuality: number;
  };

  const annotated: Annotated[] = rawSignals.map((sig) => {
    const target = normalizeEntry(sig.entry);
    const health = sig.strategyId ? byStrategyId.get(sig.strategyId) : undefined;
    const isCoolingDown = Boolean(health?.isCoolingDown);

    const wins = Number(sig.strategyWins ?? 0);
    const losses = Number(sig.strategyLosses ?? 0);
    const total = Number(sig.strategyTotalEntries ?? (wins + losses));
    const roi = Number(sig.strategyRoi ?? 0);
    const isTie = target === 'TIE';

    // Empirical Bayes shrunk assertiveness (prior 3W/3L = 50% for P/B; ROI-anchored for Tie)
    let bayesQuality: number;
    if (isTie) {
      const tiePrior = total > 0 ? ((wins + 0.5) / (total + 5)) * 100 : 12;
      bayesQuality = Math.min(88, 46 + tiePrior * 0.9 + Math.max(-12, Math.min(24, roi * 0.12)));
    } else if (total > 0) {
      bayesQuality = ((wins + 3) / (total + 6)) * 100;
    } else {
      bayesQuality = Math.min(62, Math.max(48, Number(sig.strategyWinRate ?? sig.confidence ?? 55)));
    }

    const roiAdjustment = isTie
      ? 0
      : Math.max(-14, Math.min(18, roi * 0.32));

    // Small sample confidence stabilization: reward proven sample depth smoothly
    const sampleDepthBonus = total > 0 ? Math.min(8, Math.sqrt(total) * 1.1) : 0;

    // Shoe regime alignment bonus/penalty
    let regimeAdjustment = 0;
    if ((target === 'PLAYER' || target === 'BANKER') && regimeInfo.lastDecisiveSide) {
      const isFollowingLast = target === regimeInfo.lastDecisiveSide;
      if (regimeInfo.regime === 'STREAK') {
        regimeAdjustment = isFollowingLast ? 5.5 : -5.5;
      } else if (regimeInfo.regime === 'CHOP') {
        regimeAdjustment = !isFollowingLast ? 5.5 : -5.5;
      } else if (target === 'BANKER') {
        // Subtle house-edge tie-break in balanced shoe (Banker 1.06% vs Player 1.24%)
        regimeAdjustment = 0.6;
      }
    }

    // Live session bonus if this exact strategy is hot on the current table
    let liveBonus = 0;
    if (health && !health.isCoolingDown && health.recentEntries >= 2) {
      if (health.recentWinRate >= 65) liveBonus = 6;
      else if (health.recentWinRate >= 55) liveBonus = 2.5;
    }

    // Recent-shoe momentum bonus when Smart 3R-6R + Sapato Atual mode is enabled
    let recentShoeBonus = 0;
    if (smartAdaptive3to6Enabled && !isTie) {
      const recEntries = Number(sig.strategyRecentEntries ?? 0);
      const recWr = Number(sig.strategyRecentWinRate ?? 0);
      const recRoi = Number(sig.strategyRecentRoi ?? 0);
      if (recEntries >= 3) {
        if (recWr >= 68 && recRoi > 0) recentShoeBonus = 8;
        else if (recWr >= 60 && recRoi > 0) recentShoeBonus = 4.5;
        else if (recEntries >= 6 && recWr < 46) recentShoeBonus = -6;
      }
    }

    const baseQuality = bayesQuality + roiAdjustment + sampleDepthBonus + regimeAdjustment + liveBonus + recentShoeBonus;

    return {
      sig,
      target,
      isCoolingDown,
      health,
      baseQuality
    };
  });

  // Circuit breaker: drop cooling-down strategies whenever healthy candidates exist;
  // if ONLY cooling-down strategies triggered, require >=2 independent strategies agreeing on the same side.
  const healthy = annotated.filter((item) => !item.isCoolingDown);
  let pool: Annotated[];
  if (healthy.length > 0) {
    pool = healthy;
  } else {
    const countBySide = new Map<string, number>();
    for (const item of annotated) {
      if (!item.target) continue;
      countBySide.set(item.target, (countBySide.get(item.target) || 0) + 1);
    }
    pool = annotated.filter((item) => item.target && (countBySide.get(item.target) || 0) >= 2);
    if (pool.length === 0) {
      return [];
    }
  }

  // Count independent strategy confluence per target side + track official Roads & 3R/4R presence
  const sideStrategies = new Map<'PLAYER' | 'BANKER' | 'TIE', Set<string>>();
  const roadSides = new Set<'PLAYER' | 'BANKER' | 'TIE'>();
  const shortMedSeqSides = new Set<'PLAYER' | 'BANKER' | 'TIE'>();

  const isOfficialRoadSignal = (sig: T): boolean =>
    Boolean(
      (sig.strategyId && sig.strategyId.startsWith('mined-baccarat-')) ||
      sig.rules?.minedId ||
      sig.rules?.roadSource
    );

  const isShortMediumSeqSignal = (sig: T): boolean => {
    const len = Number(
      sig.patternLength ??
      sig.rules?.patternLength ??
      (Array.isArray(sig.rules?.sequencePattern) ? sig.rules.sequencePattern.length : 0)
    );
    return len >= 3 && len <= 4;
  };

  for (let i = 0; i < pool.length; i++) {
    const item = pool[i];
    if (!item.target) continue;
    let set = sideStrategies.get(item.target);
    if (!set) {
      set = new Set<string>();
      sideStrategies.set(item.target, set);
    }
    set.add(item.sig.strategyId || `${item.sig.patternName}-${i}`);
    if (isOfficialRoadSignal(item.sig)) roadSides.add(item.target);
    if (isShortMediumSeqSignal(item.sig)) shortMedSeqSides.add(item.target);
  }

  const pCount = sideStrategies.get('PLAYER')?.size || 0;
  const bCount = sideStrategies.get('BANKER')?.size || 0;
  const tCount = sideStrategies.get('TIE')?.size || 0;

  const scored = pool.map((item) => {
    const agreeCount =
      item.target === 'PLAYER' ? pCount : item.target === 'BANKER' ? bCount : item.target === 'TIE' ? tCount : 1;
    const opposingCount =
      item.target === 'PLAYER' ? bCount : item.target === 'BANKER' ? pCount : 0;

    // Multi-strategy confluence boost vs contradiction penalty
    const confluenceBonus = agreeCount >= 2 ? Math.min(20, (agreeCount - 1) * 7.5) : 0;
    const conflictPenalty = opposingCount > 0
      ? (opposingCount >= agreeCount ? 9 : 4)
      : 0;
    const cooldownPenalty = item.isCoolingDown ? 15 : 0;

    // Smart 3R-6R Road + 3R/4R Confluence Bonus & extreme-delay contradiction guard
    let roadConfluenceBonus = 0;
    let hasRoad3to4Confluence = false;
    if (smartAdaptive3to6Enabled && (item.target === 'PLAYER' || item.target === 'BANKER')) {
      const hasRoadOnSide = roadSides.has(item.target);
      const hasShortMedOnSide = shortMedSeqSides.has(item.target);
      if (hasRoadOnSide && hasShortMedOnSide) {
        hasRoad3to4Confluence = true;
        roadConfluenceBonus = 9;
      } else if (hasShortMedOnSide && isShortMediumSeqSignal(item.sig) && regimeInfo.regime !== 'BALANCED') {
        const alignedWithRegime =
          (regimeInfo.regime === 'STREAK' && item.target === regimeInfo.lastDecisiveSide) ||
          (regimeInfo.regime === 'CHOP' && item.target !== regimeInfo.lastDecisiveSide);
        if (alignedWithRegime) {
          roadConfluenceBonus = 4;
        }
      }

      // Guard: if an extreme delay signal opposes an active Road + 3R/4R confluence on the other side, penalize it
      const oppositeSide = item.target === 'PLAYER' ? 'BANKER' : 'PLAYER';
      if (
        item.sig.strategyId === 'system-baccarat-delay' &&
        roadSides.has(oppositeSide) &&
        shortMedSeqSides.has(oppositeSide)
      ) {
        roadConfluenceBonus -= 6;
      }
    }

    const liveQualityScore = Number((item.baseQuality + confluenceBonus + roadConfluenceBonus - conflictPenalty - cooldownPenalty).toFixed(2));
    const displayConfidence = Math.min(96, Math.max(50, Math.round(liveQualityScore)));
    const hasConfluenceTag = String(item.sig.patternName || '').includes('Confluência');
    const enrichedPatternName =
      hasRoad3to4Confluence && !hasConfluenceTag
        ? `${item.sig.patternName} · Confluência Estradas + 3R/4R (${agreeCount}x)`
        : agreeCount >= 2 && !hasConfluenceTag
          ? `${item.sig.patternName} · Confluência ${agreeCount}x`
          : item.sig.patternName;

    return {
      ...item.sig,
      patternName: enrichedPatternName,
      confidence: displayConfidence,
      type: (displayConfidence >= 76 || agreeCount >= 2 || hasRoad3to4Confluence ? 'strong' : 'moderate') as 'strong' | 'moderate',
      confluenceCount: agreeCount,
      opposingCount,
      roadConfluence: hasRoad3to4Confluence,
      shoeRegime: regimeInfo.regime,
      liveQualityScore
    };
  });

  scored.sort((a, b) => {
    if ((b.liveQualityScore ?? 0) !== (a.liveQualityScore ?? 0)) {
      return (b.liveQualityScore ?? 0) - (a.liveQualityScore ?? 0);
    }
    if ((b.confluenceCount ?? 1) !== (a.confluenceCount ?? 1)) {
      return (b.confluenceCount ?? 1) - (a.confluenceCount ?? 1);
    }
    return (b.strategyWinRate ?? 0) - (a.strategyWinRate ?? 0);
  });

  return scored;
}

/**
 * Smart regime-aware target fallback when already inside an active recovery cycle (G1+)
 * and no strong pattern triggered on the current round.
 * Avoids blindly repeating a losing side or hardcoding 'PLAYER'.
 */
export function resolveSmartRecoveryFallbackTarget(
  historyNewestFirst: GameResult[],
  lastBetTarget?: 'PLAYER' | 'BANKER' | 'TIE' | null
): 'PLAYER' | 'BANKER' {
  const regime = detectBaccaratShoeRegime(historyNewestFirst);

  if (regime.lastDecisiveSide) {
    if (regime.regime === 'STREAK') {
      return regime.lastDecisiveSide;
    }
    if (regime.regime === 'CHOP') {
      return regime.lastDecisiveSide === 'BANKER' ? 'PLAYER' : 'BANKER';
    }
  }

  // In balanced shoe: if the very last executed round was a LOSS on lastBetTarget,
  // avoid stubbornly repeating the losing side when Banker edge or last winner aligns better.
  const lastExecuted = Array.isArray(historyNewestFirst)
    ? historyNewestFirst.find((h) => h && h.isWin !== undefined && h.isWin !== null)
    : undefined;
  if (lastExecuted && lastExecuted.isWin === false && (lastBetTarget === 'PLAYER' || lastBetTarget === 'BANKER')) {
    return lastBetTarget === 'PLAYER' ? 'BANKER' : (regime.lastDecisiveSide || 'BANKER');
  }

  if (lastBetTarget === 'PLAYER' || lastBetTarget === 'BANKER') {
    return lastBetTarget;
  }

  // Mathematical edge default in Baccarat (Banker 45.86% vs Player 44.62%)
  return 'BANKER';
}
