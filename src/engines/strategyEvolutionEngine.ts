import { GameResult, GameType, Strategy } from '../types';
import type { AdaptiveLog } from './dynamicStrategyEngine';
import type { StrategyBaseSummary } from './backtestEngine';
import { normalizeBaccaratOutcome } from './strategyEngine';
import {
  BaccaratShortTarget,
  evaluateSystemBaccaratSignalAt,
  formatSystemAdaptiveModeLabel,
  invertBaccaratShortTarget,
  isBaccaratSystemStrategyId,
  normalizeDelayThreshold
} from './baccaratSystemRules';

export type BaccaratEntryTarget = 'PLAYER' | 'BANKER' | 'TIE';

export interface SequenceTargetEvaluation {
  target: BaccaratEntryTarget;
  totalEntries: number;
  wins: number;
  losses: number;
  pushes: number;
  winRate: number;
  roi: number;
}

export interface SystemVariantEvaluation {
  invertTarget: boolean;
  delayThreshold: number;
  modeLabel: string;
  totalEntries: number;
  wins: number;
  losses: number;
  pushes: number;
  winRate: number;
  roi: number;
}

export interface CustomStrategySuggestion {
  strategyId: string;
  strategyName: string;
  actionType: 'switch_target' | 'pause';
  title: string;
  description: string;
  currentTarget?: BaccaratEntryTarget;
  recommendedTarget?: BaccaratEntryTarget;
  currentWinRate: number;
  currentRoi: number;
  projectedWinRate?: number;
  projectedRoi?: number;
  totalEntries: number;
}

export interface EvolutionPassInput {
  strategies: Strategy[];
  history: GameResult[];
  summariesById?: Map<string, StrategyBaseSummary>;
  minWinRate: number;
  minSamples: number;
  autoEvolutionEnabled: boolean;
  smartAdaptive3to6Enabled?: boolean;
  deletedSystemStrategyIds?: string[];
  now?: number;
}

export interface EvolutionPassResult {
  strategies: Strategy[];
  logs: AdaptiveLog[];
  customSuggestions: CustomStrategySuggestion[];
  evolvedIds: string[];
  prunedIds: string[];
}

export function normalizeEntryTarget(raw?: unknown): BaccaratEntryTarget | null {
  const s = String(raw || '').toUpperCase().trim();
  if (!s) return null;
  if (s === 'P' || s === 'PLAYER' || s === 'JOGADOR' || s === 'J') return 'PLAYER';
  if (s === 'B' || s === 'BANKER' || s === 'BANCA' || s === 'BANQUEIRO') return 'BANKER';
  if (s === 'T' || s === 'TIE' || s === 'TIER' || s === 'EMPATE' || s === 'E') return 'TIE';
  return null;
}

export function formatTargetDisplay(target: BaccaratEntryTarget): string {
  if (target === 'PLAYER') return 'Player';
  if (target === 'BANKER') return 'Banker';
  return 'Tie (Tier 8:1)';
}

export function toChronologicalBaccaratHistory(history: GameResult[]): GameResult[] {
  const safe = Array.isArray(history) ? history : [];
  const filtered = safe.filter((h) => !h.gameType || h.gameType === GameType.BACCARAT);
  if (filtered.length === 0) return [];
  const firstTs = filtered[0]?.timestamp || 0;
  const lastTs = filtered[filtered.length - 1]?.timestamp || 0;
  if (firstTs > 0 && lastTs > 0 && firstTs !== lastTs) {
    return [...filtered].sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
  }
  return [...filtered].reverse();
}

export function toChronologicalBaccaratOutcomes(history: GameResult[]): Array<'P' | 'B' | 'T'> {
  return toChronologicalBaccaratHistory(history).map((h) => normalizeBaccaratOutcome(h.result));
}

function buildTargetEvaluationsFromCounts(
  nextP: number,
  nextB: number,
  nextT: number
): SequenceTargetEvaluation[] {
  const decisivePB = nextP + nextB;
  const totalAll = decisivePB + nextT;

  const wrP = decisivePB > 0 ? Number(((nextP / decisivePB) * 100).toFixed(1)) : 0;
  const roiP = decisivePB > 0 ? Number((((nextP - nextB) / decisivePB) * 100).toFixed(1)) : 0;

  const wrB = decisivePB > 0 ? Number(((nextB / decisivePB) * 100).toFixed(1)) : 0;
  const roiB = decisivePB > 0 ? Number((((nextB * 0.95 - nextP) / decisivePB) * 100).toFixed(1)) : 0;

  const wrT = totalAll > 0 ? Number(((nextT / totalAll) * 100).toFixed(1)) : 0;
  const roiT = totalAll > 0 ? Number((((nextT * 8 - decisivePB) / totalAll) * 100).toFixed(1)) : 0;

  return [
    {
      target: 'PLAYER',
      totalEntries: decisivePB,
      wins: nextP,
      losses: nextB,
      pushes: nextT,
      winRate: wrP,
      roi: roiP
    },
    {
      target: 'BANKER',
      totalEntries: decisivePB,
      wins: nextB,
      losses: nextP,
      pushes: nextT,
      winRate: wrB,
      roi: roiB
    },
    {
      target: 'TIE',
      totalEntries: totalAll,
      wins: nextT,
      losses: decisivePB,
      pushes: 0,
      winRate: wrT,
      roi: roiT
    }
  ];
}

export function evaluateSequenceTargetsOnChrono(
  outcomesChrono: Array<'P' | 'B' | 'T'>,
  sequencePattern: Array<string>
): SequenceTargetEvaluation[] {
  if (!Array.isArray(sequencePattern) || sequencePattern.length === 0 || outcomesChrono.length <= sequencePattern.length) {
    return buildTargetEvaluationsFromCounts(0, 0, 0);
  }

  const seq = sequencePattern.map((item) => normalizeBaccaratOutcome(item));
  const seqLen = seq.length;
  let nextP = 0;
  let nextB = 0;
  let nextT = 0;

  for (let i = seqLen; i < outcomesChrono.length; i++) {
    let matched = true;
    for (let k = 0; k < seqLen; k++) {
      if (outcomesChrono[i - seqLen + k] !== seq[k]) {
        matched = false;
        break;
      }
    }
    if (!matched) continue;

    const next = outcomesChrono[i];
    if (next === 'P') nextP++;
    else if (next === 'B') nextB++;
    else nextT++;
  }

  return buildTargetEvaluationsFromCounts(nextP, nextB, nextT);
}

export function evaluateBaccaratPatternTargetsOnChrono(
  outcomesChrono: Array<'P' | 'B' | 'T'>,
  pattern: Array<{ r: number; c: number; type: string }>
): SequenceTargetEvaluation[] {
  if (!Array.isArray(pattern) || pattern.length === 0 || outcomesChrono.length < 3) {
    return buildTargetEvaluationsFromCounts(0, 0, 0);
  }

  const signalCell = pattern.find((p) => p.type === '?');
  const otherCells = pattern.filter((p) => p.type !== '?');
  if (!signalCell || otherCells.length === 0) {
    return buildTargetEvaluationsFromCounts(0, 0, 0);
  }

  const grid = new Map<string, 'P' | 'B' | 'T'>();
  for (let i = 0; i < outcomesChrono.length; i++) {
    const r = i % 6;
    const c = Math.floor(i / 6);
    grid.set(`${r},${c}`, outcomesChrono[i]);
  }

  let anchorCell = otherCells[0];
  let maxPatternIdx = anchorCell.r + anchorCell.c * 6;
  for (let idx = 1; idx < otherCells.length; idx++) {
    const cellIdx = otherCells[idx].r + otherCells[idx].c * 6;
    if (cellIdx > maxPatternIdx) {
      maxPatternIdx = cellIdx;
      anchorCell = otherCells[idx];
    }
  }

  const normalizedOthers = otherCells.map((p) => ({
    dr: p.r - anchorCell.r,
    dc: p.c - anchorCell.c,
    expected: normalizeBaccaratOutcome(p.type)
  }));
  const sigDr = signalCell.r - anchorCell.r;
  const sigDc = signalCell.c - anchorCell.c;

  let nextP = 0;
  let nextB = 0;
  let nextT = 0;

  for (let i = 0; i < outcomesChrono.length; i++) {
    const curR = i % 6;
    const curC = Math.floor(i / 6);
    let matched = true;
    for (let k = 0; k < normalizedOthers.length; k++) {
      const cell = normalizedOthers[k];
      if (grid.get(`${curR + cell.dr},${curC + cell.dc}`) !== cell.expected) {
        matched = false;
        break;
      }
    }
    if (!matched) continue;

    const sigR = curR + sigDr;
    const sigC = curC + sigDc;
    const sigIdx = sigR + sigC * 6;
    // Only count if signal occurs strictly after anchor and within recorded outcomes
    if (sigIdx <= i || sigIdx >= outcomesChrono.length) continue;
    const nextVal = grid.get(`${sigR},${sigC}`);
    if (nextVal === 'P') nextP++;
    else if (nextVal === 'B') nextB++;
    else if (nextVal === 'T') nextT++;
  }

  return buildTargetEvaluationsFromCounts(nextP, nextB, nextT);
}

export function evaluateSystemStrategyVariantsOnChrono(
  outcomesChrono: Array<'P' | 'B' | 'T'>,
  strategyId: string
): SystemVariantEvaluation[] {
  const isDelay = strategyId === 'system-baccarat-delay';
  const delayThresholds = isDelay ? [4, 5, 6, 7, 8] : [6];
  const invertOptions = [false, true];

  const accumulators: Array<{
    invertTarget: boolean;
    delayThreshold: number;
    wins: number;
    losses: number;
    pushes: number;
    netUnits: number;
  }> = [];

  for (const delayThreshold of delayThresholds) {
    for (const invertTarget of invertOptions) {
      accumulators.push({
        invertTarget,
        delayThreshold,
        wins: 0,
        losses: 0,
        pushes: 0,
        netUnits: 0
      });
    }
  }

  if (outcomesChrono.length < 6) {
    return accumulators.map((acc) => ({
      invertTarget: acc.invertTarget,
      delayThreshold: acc.delayThreshold,
      modeLabel: formatSystemAdaptiveModeLabel(strategyId, acc.invertTarget, acc.delayThreshold),
      totalEntries: 0,
      wins: 0,
      losses: 0,
      pushes: 0,
      winRate: 0,
      roi: 0
    }));
  }

  const outcomeStr = outcomesChrono.join('');
  const ngramCounts = new Map<string, { P: number; B: number; T: number }>();
  let pDelay = 0;
  let bDelay = 0;
  let recentP = 0;
  let recentB = 0;

  const recordOutcome = (
    acc: (typeof accumulators)[number],
    pred: BaccaratShortTarget | null,
    actual: 'P' | 'B' | 'T'
  ) => {
    if (!pred) return;
    if (pred === 'T') {
      if (actual === 'T') {
        acc.wins++;
        acc.netUnits += 8;
      } else {
        acc.losses++;
        acc.netUnits -= 1;
      }
      return;
    }
    if (actual === 'T') {
      acc.pushes++;
      return;
    }
    if (actual === pred) {
      acc.wins++;
      acc.netUnits += pred === 'B' ? 0.95 : 1;
    } else {
      acc.losses++;
      acc.netUnits -= 1;
    }
  };

  for (let i = 0; i < outcomesChrono.length; i++) {
    const actual = outcomesChrono[i];

    if (i >= 2) {
      if (isDelay) {
        for (let aIdx = 0; aIdx < accumulators.length; aIdx++) {
          const acc = accumulators[aIdx];
          const pred = evaluateSystemBaccaratSignalAt(
            strategyId,
            acc.invertTarget,
            acc.delayThreshold,
            outcomeStr,
            i,
            ngramCounts,
            pDelay,
            bDelay,
            recentP,
            recentB
          );
          recordOutcome(acc, pred, actual);
        }
      } else {
        const rawPred = evaluateSystemBaccaratSignalAt(
          strategyId,
          false,
          6,
          outcomeStr,
          i,
          ngramCounts,
          pDelay,
          bDelay,
          recentP,
          recentB
        );
        const invPred = rawPred ? invertBaccaratShortTarget(rawPred) : null;
        recordOutcome(accumulators[0], rawPred, actual);
        recordOutcome(accumulators[1], invPred, actual);
      }
    }

    // Advance O(1) incremental N-grams and sliding window counters
    for (let len = 2; len <= 6; len++) {
      if (i < len) continue;
      const key = outcomeStr.slice(i - len, i);
      let entry = ngramCounts.get(key);
      if (!entry) {
        entry = { P: 0, B: 0, T: 0 };
        ngramCounts.set(key, entry);
      }
      entry[actual]++;
    }

    pDelay = actual === 'P' ? 0 : pDelay + 1;
    bDelay = actual === 'B' ? 0 : bDelay + 1;
    if (actual === 'P') recentP++;
    if (actual === 'B') recentB++;
    if (i >= 20) {
      const dropped = outcomesChrono[i - 20];
      if (dropped === 'P') recentP = Math.max(0, recentP - 1);
      if (dropped === 'B') recentB = Math.max(0, recentB - 1);
    }
  }

  return accumulators.map((acc) => {
    const totalEntries = acc.wins + acc.losses;
    const winRate = totalEntries > 0 ? Number(((acc.wins / totalEntries) * 100).toFixed(1)) : 0;
    const roi = totalEntries > 0 ? Number(((acc.netUnits / totalEntries) * 100).toFixed(1)) : 0;
    return {
      invertTarget: acc.invertTarget,
      delayThreshold: acc.delayThreshold,
      modeLabel: formatSystemAdaptiveModeLabel(strategyId, acc.invertTarget, acc.delayThreshold),
      totalEntries,
      wins: acc.wins,
      losses: acc.losses,
      pushes: acc.pushes,
      winRate,
      roi
    };
  });
}

export function doesPerformancePassThreshold(
  target: BaccaratEntryTarget | null,
  totalEntries: number,
  winRate: number,
  roi: number,
  minWinRate: number,
  evolutionGate: number
): boolean {
  if (totalEntries < evolutionGate) return false;
  if (target === 'TIE') {
    const tieMinWr = Math.min(minWinRate, 20);
    return winRate >= tieMinWr && roi > 0;
  }
  return winRate >= minWinRate && roi > 0;
}

export function isPerformanceUnderperforming(
  target: BaccaratEntryTarget | null,
  totalEntries: number,
  winRate: number,
  roi: number,
  minWinRate: number,
  evolutionGate: number
): boolean {
  if (totalEntries < evolutionGate) return false;
  return !doesPerformancePassThreshold(target, totalEntries, winRate, roi, minWinRate, evolutionGate);
}

export function runAutoEvolutionAndSuggestions(input: EvolutionPassInput): EvolutionPassResult {
  const {
    strategies,
    history,
    summariesById,
    minWinRate,
    minSamples,
    autoEvolutionEnabled,
    smartAdaptive3to6Enabled = false,
    deletedSystemStrategyIds = [],
    now = Date.now()
  } = input;

  const evolutionGate = Math.max(5, Math.min(5000, Math.round(Number(minSamples) || 1)));
  const outcomesChrono = toChronologicalBaccaratOutcomes(history);
  const hasRecentShoeWindow = outcomesChrono.length >= 24;
  const recentChrono = hasRecentShoeWindow
    ? outcomesChrono.slice(-(smartAdaptive3to6Enabled ? 120 : 48))
    : outcomesChrono;
  const deletedSet = new Set(deletedSystemStrategyIds);

  const isColdInRecentShoe = (recentEntries: number, recentWr: number, recentRoi: number): boolean =>
    hasRecentShoeWindow && recentEntries >= 6 && recentWr < 44 && recentRoi < 0;

  const isHotInRecentShoe = (
    target: BaccaratEntryTarget | null,
    recentEntries: number,
    recentWr: number,
    recentRoi: number,
    overallWr: number,
    patternLength?: number
  ): boolean => {
    if (!smartAdaptive3to6Enabled || !hasRecentShoeWindow) return false;
    if (recentEntries < 3 || recentRoi <= 0) return false;
    if (target === 'TIE') {
      return recentWr >= Math.min(minWinRate, 20) && recentRoi > 0;
    }
    const isShortMedium = patternLength !== undefined && patternLength >= 3 && patternLength <= 4;
    const minRecentWr = isShortMedium ? Math.min(minWinRate, 62) : Math.min(minWinRate, 64);
    return recentWr >= minRecentWr && overallWr >= 45;
  };

  const nextStrategies: Strategy[] = [];
  const logs: AdaptiveLog[] = [];
  const customSuggestions: CustomStrategySuggestion[] = [];
  const evolvedIds: string[] = [];
  const prunedIds: string[] = [];

  // Track active/resulting IDs so evolved adaptive IDs do not collide
  const reservedIds = new Set(strategies.map((s) => s.id));

  for (let i = 0; i < strategies.length; i++) {
    const strat = strategies[i];
    if (strat.gameType !== GameType.BACCARAT) {
      nextStrategies.push(strat);
      continue;
    }

    const summary = summariesById?.get(strat.id);
    const totalEntries = summary ? summary.totalEntries : (strat.performance?.totalEntries || 0);
    const winRate = summary ? summary.winRate : (strat.performance?.winRate || 0);
    const wins = summary ? summary.wins : (strat.performance?.wins || 0);
    const losses = summary ? summary.losses : (strat.performance?.losses || 0);
    const roi = summary ? summary.roi : (strat.performance?.roi || 0);

    // 1. SYSTEM STRATEGIES (trends, probability, historical-base, delay)
    if (isBaccaratSystemStrategyId(strat.id)) {
      if (!autoEvolutionEnabled || outcomesChrono.length < 6) {
        nextStrategies.push(strat);
        continue;
      }

      const curInvert = Boolean(strat.rules?.invertTarget);
      const curDelay = normalizeDelayThreshold(strat.rules?.delayThreshold);
      const variants = evaluateSystemStrategyVariantsOnChrono(outcomesChrono, strat.id);
      const recentVariants = hasRecentShoeWindow
        ? evaluateSystemStrategyVariantsOnChrono(recentChrono, strat.id)
        : variants;

      const curVariant =
        variants.find(
          (v) =>
            v.invertTarget === curInvert &&
            (strat.id !== 'system-baccarat-delay' || v.delayThreshold === curDelay)
        ) || variants[0];
      const curRecentVariant =
        recentVariants.find(
          (v) =>
            v.invertTarget === curInvert &&
            (strat.id !== 'system-baccarat-delay' || v.delayThreshold === curDelay)
        ) || curVariant;

      const passingVariants = variants
        .filter((v) => doesPerformancePassThreshold('PLAYER', v.totalEntries, v.winRate, v.roi, minWinRate, evolutionGate))
        .sort((a, b) => {
          if (b.winRate !== a.winRate) return b.winRate - a.winRate;
          if (b.roi !== a.roi) return b.roi - a.roi;
          if (a.invertTarget !== b.invertTarget) return a.invertTarget ? 1 : -1;
          return b.totalEntries - a.totalEntries;
        });

      const bestRecentPassing = hasRecentShoeWindow
        ? recentVariants
            .filter((v) => v.totalEntries >= 5 && v.winRate >= Math.max(56, minWinRate - 6) && v.roi > 0)
            .sort((a, b) => {
              if (b.winRate !== a.winRate) return b.winRate - a.winRate;
              return b.roi - a.roi;
            })[0]
        : undefined;

      const bestPassing = passingVariants[0];

      if (strat.isActive) {
        const failedOverall = Boolean(
          curVariant &&
            isPerformanceUnderperforming('PLAYER', curVariant.totalEntries, curVariant.winRate, curVariant.roi, minWinRate, evolutionGate)
        );
        const failedRecentShoe = Boolean(
          curRecentVariant &&
            isColdInRecentShoe(curRecentVariant.totalEntries, curRecentVariant.winRate, curRecentVariant.roi)
        );

        if (failedOverall || failedRecentShoe) {
          const chosenUpgrade = bestPassing || (failedRecentShoe ? bestRecentPassing : undefined);
          if (
            chosenUpgrade &&
            (chosenUpgrade.invertTarget !== curInvert ||
              (strat.id === 'system-baccarat-delay' && chosenUpgrade.delayThreshold !== curDelay))
          ) {
            const fullMatchingVariant =
              variants.find(
                (v) =>
                  v.invertTarget === chosenUpgrade.invertTarget &&
                  (strat.id !== 'system-baccarat-delay' || v.delayThreshold === chosenUpgrade.delayThreshold)
              ) || chosenUpgrade;
            evolvedIds.push(strat.id);
            logs.push({
              id: `log-evo-sys-${strat.id}-${now}-${i}`,
              timestamp: now,
              strategyId: strat.id,
              strategyName: strat.name,
              type: 'evolution',
              description: failedRecentShoe && !failedOverall
                ? `IA adaptou "${strat.name}" para ${chosenUpgrade.modeLabel} após queda no sapato atual (${curRecentVariant?.winRate}% recente → ${chosenUpgrade.winRate}%).`
                : `IA evoluiu "${strat.name}" para ${chosenUpgrade.modeLabel}: ${curVariant.winRate}% (${curVariant.roi >= 0 ? '+' : ''}${curVariant.roi}%) → ${chosenUpgrade.winRate}% (${chosenUpgrade.roi >= 0 ? '+' : ''}${chosenUpgrade.roi}% ROI).`,
              oldWinRate: curVariant.winRate,
              newWinRate: fullMatchingVariant.winRate
            });

            nextStrategies.push({
              ...strat,
              isActive: true,
              rules: {
                ...(strat.rules || {}),
                invertTarget: chosenUpgrade.invertTarget,
                ...(strat.id === 'system-baccarat-delay' ? { delayThreshold: chosenUpgrade.delayThreshold } : {}),
                adaptiveModeLabel: chosenUpgrade.modeLabel,
                autoPausedByEvolution: false
              },
              performance: {
                ...(strat.performance || { maxDrawdown: 0 }),
                winRate: fullMatchingVariant.winRate,
                totalEntries: fullMatchingVariant.totalEntries,
                wins: fullMatchingVariant.wins,
                losses: fullMatchingVariant.losses,
                roi: fullMatchingVariant.roi,
                maxDrawdown: Number((fullMatchingVariant.losses * 1.2).toFixed(1))
              }
            });
            continue;
          }

          // No passing variant -> auto-pause cleanly (system strategies are NEVER deleted)
          prunedIds.push(strat.id);
          logs.push({
            id: `log-prune-sys-${strat.id}-${now}-${i}`,
            timestamp: now,
            strategyId: strat.id,
            strategyName: strat.name,
            type: 'pruning',
            description: failedRecentShoe && !failedOverall
              ? `IA pausou "${strat.name}" por sequência fria no sapato atual (${curRecentVariant?.winRate}% nas últimas ${curRecentVariant?.totalEntries} entradas).`
              : `IA pausou automaticamente "${strat.name}" (${curVariant.winRate}% em ${curVariant.totalEntries} amostras · ROI ${curVariant.roi >= 0 ? '+' : ''}${curVariant.roi}% abaixo do corte ≥${minWinRate}%).`,
            oldWinRate: curVariant.winRate,
            newWinRate: curVariant.winRate
          });

          nextStrategies.push({
            ...strat,
            isActive: false,
            rules: {
              ...(strat.rules || {}),
              autoPausedByEvolution: true,
              adaptiveModeLabel: curVariant.modeLabel
            }
          });
          continue;
        }
      } else if (strat.rules?.autoPausedByEvolution === true && bestPassing) {
        // Auto-reactivate only strategies previously auto-paused by evolution (never override manual user pause)
        evolvedIds.push(strat.id);
        logs.push({
          id: `log-reactivate-sys-${strat.id}-${now}-${i}`,
          timestamp: now,
          strategyId: strat.id,
          strategyName: strat.name,
          type: 'evolution',
          description: `IA reativou "${strat.name}" em ${bestPassing.modeLabel} após recuperação histórica (${bestPassing.winRate}% WR · ${bestPassing.totalEntries} amostras).`,
          oldWinRate: curVariant?.winRate || winRate,
          newWinRate: bestPassing.winRate
        });

        nextStrategies.push({
          ...strat,
          isActive: true,
          rules: {
            ...(strat.rules || {}),
            invertTarget: bestPassing.invertTarget,
            ...(strat.id === 'system-baccarat-delay' ? { delayThreshold: bestPassing.delayThreshold } : {}),
            adaptiveModeLabel: bestPassing.modeLabel,
            autoPausedByEvolution: false
          },
          performance: {
            ...(strat.performance || { maxDrawdown: 0 }),
            winRate: bestPassing.winRate,
            totalEntries: bestPassing.totalEntries,
            wins: bestPassing.wins,
            losses: bestPassing.losses,
            roi: bestPassing.roi,
            maxDrawdown: Number((bestPassing.losses * 1.2).toFixed(1))
          }
        });
        continue;
      }

      nextStrategies.push(strat);
      continue;
    }

    // 2. ADAPTIVE STRATEGIES (adaptive-baccarat-*)
    if (strat.id.startsWith('adaptive-baccarat-')) {
      if (!autoEvolutionEnabled || outcomesChrono.length < 6) {
        nextStrategies.push(strat);
        continue;
      }

      const seq: string[] | undefined = Array.isArray(strat.rules?.sequencePattern)
        ? strat.rules.sequencePattern
        : undefined;
      const curTarget = normalizeEntryTarget(strat.rules?.predictedEntry) || 'BANKER';

      let failedRecentAdaptive = false;
      let hotRecentAdaptive = false;
      let recentSeqEvalsCache: SequenceTargetEvaluation[] | null = null;
      if (hasRecentShoeWindow && seq && seq.length > 0) {
        recentSeqEvalsCache = evaluateSequenceTargetsOnChrono(recentChrono, seq);
        const curRecentSeq = recentSeqEvalsCache.find((ev) => ev.target === curTarget);
        if (curRecentSeq) {
          if (isColdInRecentShoe(curRecentSeq.totalEntries, curRecentSeq.winRate, curRecentSeq.roi)) {
            failedRecentAdaptive = true;
          } else if (isHotInRecentShoe(curTarget, curRecentSeq.totalEntries, curRecentSeq.winRate, curRecentSeq.roi, winRate, seq.length)) {
            hotRecentAdaptive = true;
          }
        }
      }

      const overallUnderperforming = isPerformanceUnderperforming(curTarget, totalEntries, winRate, roi, minWinRate, evolutionGate);
      if ((overallUnderperforming && !hotRecentAdaptive) || failedRecentAdaptive) {
        if (seq && seq.length > 0) {
          const seqKey = seq.map((x) => normalizeBaccaratOutcome(x)).join('-');
          const evaluations = evaluateSequenceTargetsOnChrono(outcomesChrono, seq);
          const passingAlts = evaluations
            .filter((ev) => {
              if (ev.target === curTarget) return false;
              if (doesPerformancePassThreshold(ev.target, ev.totalEntries, ev.winRate, ev.roi, minWinRate, evolutionGate)) {
                return true;
              }
              if (smartAdaptive3to6Enabled && recentSeqEvalsCache) {
                const recAlt = recentSeqEvalsCache.find((r) => r.target === ev.target);
                if (recAlt && isHotInRecentShoe(ev.target, recAlt.totalEntries, recAlt.winRate, recAlt.roi, ev.winRate, seq.length)) {
                  return true;
                }
              }
              return false;
            })
            .sort((a, b) => {
              if (smartAdaptive3to6Enabled && recentSeqEvalsCache) {
                const recA = recentSeqEvalsCache.find((r) => r.target === a.target);
                const recB = recentSeqEvalsCache.find((r) => r.target === b.target);
                const scoreA = (recA?.winRate ?? a.winRate) * 0.65 + a.winRate * 0.35;
                const scoreB = (recB?.winRate ?? b.winRate) * 0.65 + b.winRate * 0.35;
                if (scoreB !== scoreA) return scoreB - scoreA;
              }
              if (b.winRate !== a.winRate) return b.winRate - a.winRate;
              return b.roi - a.roi;
            });

          const bestAlt = passingAlts[0];
          if (bestAlt) {
            const prefix = bestAlt.target === 'PLAYER' ? 'p' : bestAlt.target === 'BANKER' ? 'b' : 't';
            const candidateId = `adaptive-baccarat-${prefix}-${seqKey.toLowerCase()}`;

            if (!deletedSet.has(candidateId) && !reservedIds.has(candidateId)) {
              reservedIds.delete(strat.id);
              reservedIds.add(candidateId);
              evolvedIds.push(candidateId);

              const targetLabel = formatTargetDisplay(bestAlt.target);
              const evolvedName = `IA [${seq.length}R]: ${seqKey.replace(/-/g, '→')} → ${targetLabel}`;

              logs.push({
                id: `log-evo-adapt-${strat.id}-${now}-${i}`,
                timestamp: now,
                strategyId: candidateId,
                strategyName: evolvedName,
                type: 'evolution',
                description: `IA evoluiu padrão [${seqKey.replace(/-/g, '→')}]: alvo alterado de ${formatTargetDisplay(curTarget)} (${winRate}% · ROI ${roi >= 0 ? '+' : ''}${roi}%) para ${targetLabel} (${bestAlt.winRate}% · ROI ${bestAlt.roi >= 0 ? '+' : ''}${bestAlt.roi}%).`,
                oldWinRate: winRate,
                newWinRate: bestAlt.winRate
              });

              nextStrategies.push({
                ...strat,
                id: candidateId,
                name: evolvedName,
                isActive: true,
                rules: {
                  ...(strat.rules || {}),
                  sequencePattern: seq.map((x) => normalizeBaccaratOutcome(x)),
                  patternLength: seq.length,
                  predictedEntry: bestAlt.target,
                  adaptiveModeLabel: `Alvo Evoluído (${targetLabel})`,
                  bets: [
                    {
                      type: 'even_chance',
                      target: bestAlt.target.toLowerCase(),
                      amount: 1
                    }
                  ]
                },
                performance: {
                  winRate: bestAlt.winRate,
                  totalEntries: bestAlt.totalEntries,
                  wins: bestAlt.wins,
                  losses: bestAlt.losses,
                  roi: bestAlt.roi,
                  maxDrawdown: Number((bestAlt.losses * 1.2).toFixed(1))
                }
              });
              continue;
            }
          }
        }

        // Prune underperforming adaptive strategy cleanly (never touch deletedSystemStrategyIds)
        reservedIds.delete(strat.id);
        prunedIds.push(strat.id);
        logs.push({
          id: `log-prune-adapt-${strat.id}-${now}-${i}`,
          timestamp: now,
          strategyId: strat.id,
          strategyName: strat.name,
          type: 'pruning',
          description: `IA podou estratégia adaptativa "${strat.name}" por queda de rendimento (${winRate}% em ${totalEntries} amostras · ROI ${roi >= 0 ? '+' : ''}${roi}%).`,
          oldWinRate: winRate,
          newWinRate: winRate
        });
        continue;
      }

      nextStrategies.push(strat);
      continue;
    }

    // 3. MINED STRATEGIES (mined-baccarat-*)
    if (strat.id.startsWith('mined-baccarat-')) {
      if (!autoEvolutionEnabled || outcomesChrono.length < 6) {
        nextStrategies.push(strat);
        continue;
      }

      const curTarget = normalizeEntryTarget(strat.rules?.predictedEntry) || 'BANKER';
      if (strat.isActive && isPerformanceUnderperforming(curTarget, totalEntries, winRate, roi, minWinRate, evolutionGate)) {
        prunedIds.push(strat.id);
        logs.push({
          id: `log-prune-mined-${strat.id}-${now}-${i}`,
          timestamp: now,
          strategyId: strat.id,
          strategyName: strat.name,
          type: 'pruning',
          description: `IA pausou padrão minerado "${strat.name}" (${winRate}% em ${totalEntries} amostras · ROI ${roi >= 0 ? '+' : ''}${roi}%).`,
          oldWinRate: winRate,
          newWinRate: winRate
        });
        nextStrategies.push({
          ...strat,
          isActive: false,
          rules: {
            ...(strat.rules || {}),
            autoPausedByEvolution: true
          }
        });
        continue;
      }

      if (
        !strat.isActive &&
        strat.rules?.autoPausedByEvolution === true &&
        doesPerformancePassThreshold(curTarget, totalEntries, winRate, roi, minWinRate, evolutionGate)
      ) {
        evolvedIds.push(strat.id);
        logs.push({
          id: `log-reactivate-mined-${strat.id}-${now}-${i}`,
          timestamp: now,
          strategyId: strat.id,
          strategyName: strat.name,
          type: 'evolution',
          description: `IA reativou padrão minerado "${strat.name}" após recuperação (${winRate}% em ${totalEntries} amostras).`,
          oldWinRate: winRate,
          newWinRate: winRate
        });
        nextStrategies.push({
          ...strat,
          isActive: true,
          rules: {
            ...(strat.rules || {}),
            autoPausedByEvolution: false
          }
        });
        continue;
      }

      nextStrategies.push(strat);
      continue;
    }

    // 4. CUSTOM USER STRATEGIES (never mutate automatically; generate non-destructive suggestions)
    nextStrategies.push(strat);
    if (!strat.isActive) continue;

    const rawTarget =
      strat.rules?.predictedEntry ||
      strat.rules?.target ||
      strat.rules?.bets?.[0]?.target ||
      strat.rules?.bets?.[0]?.type;
    const curTarget = normalizeEntryTarget(rawTarget);

    if (isPerformanceUnderperforming(curTarget, totalEntries, winRate, roi, minWinRate, evolutionGate)) {
      let bestSwitch: SequenceTargetEvaluation | null = null;

      if (Array.isArray(strat.rules?.sequencePattern) && strat.rules.sequencePattern.length > 0 && outcomesChrono.length >= 6) {
        const targetEvals = evaluateSequenceTargetsOnChrono(outcomesChrono, strat.rules.sequencePattern);
        bestSwitch =
          targetEvals
            .filter(
              (ev) =>
                ev.target !== curTarget &&
                doesPerformancePassThreshold(ev.target, ev.totalEntries, ev.winRate, ev.roi, minWinRate, evolutionGate) &&
                (ev.winRate > winRate || ev.roi > roi)
            )
            .sort((a, b) => {
              if (b.winRate !== a.winRate) return b.winRate - a.winRate;
              return b.roi - a.roi;
            })[0] || null;
      } else if (Array.isArray(strat.rules?.baccaratPattern) && strat.rules.baccaratPattern.length > 0 && outcomesChrono.length >= 6) {
        const targetEvals = evaluateBaccaratPatternTargetsOnChrono(outcomesChrono, strat.rules.baccaratPattern);
        bestSwitch =
          targetEvals
            .filter(
              (ev) =>
                ev.target !== curTarget &&
                doesPerformancePassThreshold(ev.target, ev.totalEntries, ev.winRate, ev.roi, minWinRate, evolutionGate) &&
                (ev.winRate > winRate || ev.roi > roi)
            )
            .sort((a, b) => {
              if (b.winRate !== a.winRate) return b.winRate - a.winRate;
              return b.roi - a.roi;
            })[0] || null;
      }

      if (bestSwitch) {
        const recLabel = formatTargetDisplay(bestSwitch.target);
        customSuggestions.push({
          strategyId: strat.id,
          strategyName: strat.name,
          actionType: 'switch_target',
          title: `Sugestão IA: Trocar alvo para ${recLabel}`,
          description: `No histórico completo (${bestSwitch.totalEntries} amostras), apontar para ${recLabel} atinge ${bestSwitch.winRate}% de win rate (ROI ${bestSwitch.roi >= 0 ? '+' : ''}${bestSwitch.roi}%) vs ${winRate}% atual.`,
          currentTarget: curTarget || undefined,
          recommendedTarget: bestSwitch.target,
          currentWinRate: winRate,
          currentRoi: roi,
          projectedWinRate: bestSwitch.winRate,
          projectedRoi: bestSwitch.roi,
          totalEntries
        });
      } else {
        customSuggestions.push({
          strategyId: strat.id,
          strategyName: strat.name,
          actionType: 'pause',
          title: 'Sugestão IA: Pausar estratégia',
          description: `Desempenho atual de ${winRate}% (${wins}W/${losses}L · ROI ${roi >= 0 ? '+' : ''}${roi}%) está abaixo da meta de ${minWinRate}% no histórico completo. Nenhum alvo alternativo superou o corte.`,
          currentTarget: curTarget || undefined,
          currentWinRate: winRate,
          currentRoi: roi,
          totalEntries
        });
      }
    }
  }

  return {
    strategies: nextStrategies,
    logs,
    customSuggestions,
    evolvedIds,
    prunedIds
  };
}
