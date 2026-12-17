import { AdaptiveSensitivity, GameResult, GameType, ManagementConfig, ManagementMode, Strategy } from '../types';
import {
  AdaptiveLog,
  dynamicStrategyEngine
} from './dynamicStrategyEngine';
import {
  convertMinedPatternsToStrategies,
  mineBaccaratPatterns
} from './baccaratPatternMiningEngine';
import {
  runManagementModesComparison,
  StrategyBaseSummary
} from './backtestEngine';
import {
  CustomStrategySuggestion,
  isPerformanceUnderperforming,
  normalizeEntryTarget,
  runAutoEvolutionAndSuggestions
} from './strategyEvolutionEngine';

export interface UnifiedCalibrationRequest {
  history: GameResult[];
  strategies: Strategy[];
  managementConfig: ManagementConfig;
  bankrollAmount: number;
  minWinRate: number;
  minSamples: number;
  adaptiveSensitivity: AdaptiveSensitivity;
  isAdaptiveIAEnabled: boolean;
  autoEvolutionEnabled: boolean;
  smartAdaptive3to6Enabled?: boolean;
  deletedSystemStrategyIds?: string[];
}

export interface UnifiedCalibrationResult {
  updatedStrategies: Strategy[];
  strategySummaries: StrategyBaseSummary[];
  adaptiveLogs: AdaptiveLog[];
  customSuggestions: CustomStrategySuggestion[];
  historyCount: number;
  strategiesChanged: boolean;
}

function strategySignature(list: Strategy[]): string {
  return list
    .map((s) => {
      const p = s.performance;
      return [
        s.id,
        s.isActive ? '1' : '0',
        s.name,
        p?.winRate ?? 0,
        p?.totalEntries ?? 0,
        p?.wins ?? 0,
        p?.losses ?? 0,
        p?.roi ?? 0,
        p?.recentWinRate ?? 0,
        p?.recentEntries ?? 0,
        p?.bestManagementMode ?? '',
        p?.bestManagementLabel ?? '',
        (s.management?.mode as string) ?? '',
        (s.rules?.progressionMode as string) ?? '',
        s.rules?.predictedEntry ?? '',
        s.rules?.invertTarget ? '1' : '0',
        s.rules?.delayThreshold ?? '',
        s.rules?.autoPausedByEvolution ? '1' : '0'
      ].join('|');
    })
    .join(';;');
}

const VALID_MANAGEMENT_MODES = new Set<string>(Object.values(ManagementMode));

function applySummaryPerformanceAndIdealMode(s: Strategy, sum: StrategyBaseSummary): Strategy {
  const idealMode = sum.bestManagementMode && VALID_MANAGEMENT_MODES.has(sum.bestManagementMode)
    ? sum.bestManagementMode
    : undefined;

  let nextManagement = s.management;
  if (idealMode && nextManagement && !VALID_MANAGEMENT_MODES.has(nextManagement.mode as string)) {
    nextManagement = {
      ...nextManagement,
      mode: idealMode
    };
  }

  let nextRules = s.rules;
  if (idealMode && nextRules?.progressionMode !== undefined && !VALID_MANAGEMENT_MODES.has(nextRules.progressionMode as string)) {
    nextRules = {
      ...nextRules,
      progressionMode: idealMode
    };
  }

  return {
    ...s,
    rules: nextRules,
    ...(nextManagement ? { management: nextManagement } : {}),
    performance: {
      ...(s.performance || { maxDrawdown: 0 }),
      winRate: sum.winRate,
      totalEntries: sum.totalEntries,
      wins: sum.wins,
      losses: sum.losses,
      roi: sum.roi,
      recentWinRate: sum.recentWinRate,
      recentRoi: sum.recentRoi,
      recentEntries: sum.recentEntries,
      recentWins: sum.recentWins,
      recentLosses: sum.recentLosses,
      maxDrawdown: sum.totalEntries > 0 ? Number((sum.losses * 1.2).toFixed(1)) : 0,
      bestManagementMode: sum.bestManagementMode,
      bestManagementLabel: sum.bestManagementLabel,
      topManagementModes: sum.topManagementModes
    }
  };
}

export function runUnifiedCalibration(req: UnifiedCalibrationRequest): UnifiedCalibrationResult {
  const safeStrategies = Array.isArray(req.strategies) ? req.strategies : [];
  const relevantHistory = (Array.isArray(req.history) ? req.history : [])
    .filter((h) => !h.gameType || h.gameType === GameType.BACCARAT)
    .slice(0, 20000);

  const historyCount = relevantHistory.length;
  const minWinRate = Number.isFinite(Number(req.minWinRate)) ? Number(req.minWinRate) : 70;
  const minSamples = Math.max(0, Math.round(Number(req.minSamples) || 0));
  const bankrollAmount = Math.max(10, Number(req.bankrollAmount) || 1000);
  const deletedSet = new Set(req.deletedSystemStrategyIds || []);

  if (historyCount < 6) {
    let resetList = safeStrategies;
    let changed = false;
    if (historyCount === 0) {
      resetList = safeStrategies.map((s) => {
        if ((s.performance?.totalEntries || 0) > 0 || s.performance?.bestManagementLabel) {
          changed = true;
          return {
            ...s,
            performance: {
              winRate: 0,
              totalEntries: 0,
              wins: 0,
              losses: 0,
              roi: 0,
              maxDrawdown: 0
            }
          };
        }
        return s;
      });
    }
    return {
      updatedStrategies: resetList,
      strategySummaries: [],
      adaptiveLogs: [],
      customSuggestions: [],
      historyCount,
      strategiesChanged: changed
    };
  }

  const prevById = new Map<string, Strategy>(safeStrategies.map((s) => [s.id, s]));

  // 1. Re-mine Baccarat road & N-gram patterns over 100% of accumulated history (up to 20,000 rounds, preserving manual pauses)
  const minedPatterns = mineBaccaratPatterns(relevantHistory, minWinRate, {
    maxWindow: historyCount,
    maxEvalRounds: historyCount
  });
  const minedStratsRaw = convertMinedPatternsToStrategies(minedPatterns).filter((ms) => !deletedSet.has(ms.id));
  const mergedMinedStrats: Strategy[] = minedStratsRaw.map((ms) => {
    const prev = prevById.get(ms.id);
    if (!prev) return ms;
    const wasManuallyPaused = prev.isActive === false && !prev.rules?.autoPausedByEvolution;
    const nextIsActive = wasManuallyPaused
      ? false
      : prev.rules?.autoPausedByEvolution
        ? prev.isActive
        : ms.isActive;
    return {
      ...ms,
      isActive: nextIsActive,
      rules: {
        ...ms.rules,
        ...(prev.rules?.autoPausedByEvolution !== undefined
          ? { autoPausedByEvolution: prev.rules.autoPausedByEvolution }
          : {})
      },
      performance: {
        ...ms.performance,
        ...(prev.performance?.bestManagementMode
          ? {
              bestManagementMode: prev.performance.bestManagementMode,
              bestManagementLabel: prev.performance.bestManagementLabel,
              topManagementModes: prev.performance.topManagementModes
            }
          : {})
      }
    };
  });

  const nonMined = safeStrategies.filter((s) => !s.id.startsWith('mined-baccarat-'));
  let workingStrategies: Strategy[] = [...nonMined, ...mergedMinedStrats];
  const adaptiveLogs: AdaptiveLog[] = [];

  // 2. Discover & calibrate Adaptive IA strategies across full accumulated history
  const smartAdaptive3to6Enabled = req.smartAdaptive3to6Enabled === true;
  if (req.isAdaptiveIAEnabled) {
    const adaptiveRes = dynamicStrategyEngine.analyzeAndGenerateStrategies(
      relevantHistory,
      workingStrategies,
      GameType.BACCARAT,
      req.managementConfig,
      minWinRate,
      req.adaptiveSensitivity || 'auto',
      minSamples,
      relevantHistory.length,
      smartAdaptive3to6Enabled
    );

    const evolutionGate = Math.max(5, Math.min(5000, Math.round(minSamples || 1)));
    const workingIndexById = new Map<string, number>();
    workingStrategies.forEach((s, idx) => workingIndexById.set(s.id, idx));

    const acceptedNewLogIds = new Set<string>();
    adaptiveRes.newStrategies.forEach((ns) => {
      if (deletedSet.has(ns.id)) return;
      const existingIdx = workingIndexById.get(ns.id);
      if (existingIdx !== undefined) {
        const existing = workingStrategies[existingIdx];
        workingStrategies[existingIdx] = {
          ...existing,
          name: ns.name,
          rules: {
            ...(existing.rules || {}),
            ...(ns.rules || {})
          },
          performance: {
            ...ns.performance,
            ...(existing.performance?.bestManagementMode
              ? {
                  bestManagementMode: existing.performance.bestManagementMode,
                  bestManagementLabel: existing.performance.bestManagementLabel,
                  topManagementModes: existing.performance.topManagementModes
                }
              : {})
          }
        };
        acceptedNewLogIds.add(ns.id);
      } else {
        // Prevent prune-recreate ping-pong when auto-evolution is enabled
        if (req.autoEvolutionEnabled) {
          const newEntries = ns.performance?.totalEntries || 0;
          const newWr = ns.performance?.winRate || 0;
          const newRoi = ns.performance?.roi || 0;
          const newTarget = normalizeEntryTarget(ns.rules?.predictedEntry);
          const recentWr = ns.performance?.recentWinRate || 0;
          const recentRoi = ns.performance?.recentRoi || 0;
          const recentEntries = ns.performance?.recentEntries || 0;
          const patLen = Number(ns.rules?.patternLength || ns.rules?.sequencePattern?.length || 0);
          const hotRecentPass =
            smartAdaptive3to6Enabled &&
            recentEntries >= 3 &&
            recentRoi > 0 &&
            newWr >= 45 &&
            recentWr >= Math.min(minWinRate, patLen >= 3 && patLen <= 4 ? 62 : 64);
          if (!hotRecentPass && isPerformanceUnderperforming(newTarget, newEntries, newWr, newRoi, minWinRate, evolutionGate)) {
            return;
          }
        }
        workingStrategies.push(ns);
        workingIndexById.set(ns.id, workingStrategies.length - 1);
        acceptedNewLogIds.add(ns.id);
      }
    });

    adaptiveRes.logs.forEach((lg) => {
      if (acceptedNewLogIds.has(lg.strategyId)) {
        adaptiveLogs.push(lg);
      }
    });
  }

  // 3. Evaluate ALL Baccarat strategies (system, adaptive, mined, custom) on FULL accumulated history + all 18 management modes
  const baccaratOnly = workingStrategies.filter((s) => s.gameType === GameType.BACCARAT);
  const comp = runManagementModesComparison(
    relevantHistory,
    GameType.BACCARAT,
    bankrollAmount,
    {
      strategies: baccaratOnly,
      sourceMode: 'AI_ONLY',
      includePausedStrategies: true,
      includeZeroEntrySummaries: true,
      skipGlobalModeSimulation: true,
      fastStrategyRanking: true
    }
  );

  const summaryById = new Map<string, StrategyBaseSummary>(
    comp.strategySummaries.map((s) => [s.id, s])
  );

  workingStrategies = workingStrategies.map((s) => {
    if (s.gameType !== GameType.BACCARAT) return s;
    const sum = summaryById.get(s.id);
    if (!sum) return s;
    return applySummaryPerformanceAndIdealMode(s, sum);
  });

  // 4. Run optional Auto-Evolution / Pruning (for Adaptive, System, Mined) & Custom Suggestions
  const evoResult = runAutoEvolutionAndSuggestions({
    strategies: workingStrategies,
    history: relevantHistory,
    summariesById: summaryById,
    minWinRate,
    minSamples,
    autoEvolutionEnabled: req.autoEvolutionEnabled,
    smartAdaptive3to6Enabled,
    deletedSystemStrategyIds: req.deletedSystemStrategyIds
  });

  let finalStrategies = evoResult.strategies;
  adaptiveLogs.push(...evoResult.logs);

  // Re-score best management modes for any evolved strategies so summaries stay 100% in sync
  if (evoResult.evolvedIds.length > 0) {
    const evolvedSet = new Set(evoResult.evolvedIds);
    const evolvedTargets = finalStrategies.filter((s) => evolvedSet.has(s.id));
    if (evolvedTargets.length > 0) {
      const evolvedComp = runManagementModesComparison(
        relevantHistory,
        GameType.BACCARAT,
        bankrollAmount,
        {
          strategies: evolvedTargets,
          sourceMode: 'AI_ONLY',
          includePausedStrategies: true,
          includeZeroEntrySummaries: true,
          skipGlobalModeSimulation: true,
          fastStrategyRanking: true
        }
      );
      for (const es of evolvedComp.strategySummaries) {
        summaryById.set(es.id, es);
      }
      finalStrategies = finalStrategies.map((s) => {
        if (!evolvedSet.has(s.id)) return s;
        const es = summaryById.get(s.id);
        if (!es) return s;
        return applySummaryPerformanceAndIdealMode(s, es);
      });
    }
  }

  const survivingIds = new Set(finalStrategies.map((s) => s.id));
  const finalSummaries = Array.from(summaryById.values()).filter((sum) => survivingIds.has(sum.id));

  const strategiesChanged = strategySignature(safeStrategies) !== strategySignature(finalStrategies);

  return {
    updatedStrategies: finalStrategies,
    strategySummaries: finalSummaries,
    adaptiveLogs,
    customSuggestions: evoResult.customSuggestions,
    historyCount,
    strategiesChanged
  };
}
