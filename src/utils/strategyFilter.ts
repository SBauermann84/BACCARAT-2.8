export interface StrategyThresholdMetrics {
  winRate: number;
  totalEntries: number;
  roi?: number;
  recentWinRate?: number;
  recentEntries?: number;
  recentRoi?: number;
  patternLength?: number;
}

export function strategyMeetsThresholds(
  item: StrategyThresholdMetrics,
  minWinRate: number,
  minSamples: number,
  smartAdaptive3to6Enabled: boolean = false
): boolean {
  const safeMinWinRate = Number.isFinite(Number(minWinRate))
    ? Math.max(0, Math.min(100, Number(minWinRate)))
    : 0;
  const safeMinSamples = Number.isFinite(Number(minSamples))
    ? Math.max(0, Math.min(5000, Math.round(Number(minSamples))))
    : 0;

  const totalEntries = item.totalEntries ?? 0;
  const fullPass = (item.winRate ?? 0) >= safeMinWinRate && totalEntries >= safeMinSamples;
  if (fullPass || !smartAdaptive3to6Enabled) {
    return fullPass;
  }

  // Smart 3R-6R + Sapato Atual mode:
  // Short/medium sequences (3R/4R) accumulate hundreds of historical entries and naturally converge
  // near ~50-56% over thousands of rounds, even when strongly hot (65-80%+) in the current shoe.
  // Require proven total sample depth (>= safeMinSamples), active recent-shoe sample depth,
  // strong recent win rate, and positive net ROI (after Banker 5% commission).
  if (totalEntries < safeMinSamples) return false;

  const recentEntries = item.recentEntries ?? 0;
  const recentWinRate = item.recentWinRate ?? 0;
  const recentRoi = item.recentRoi ?? 0;
  const minRecentEntries = Math.min(Math.max(4, Math.ceil(safeMinSamples * 0.3)), 10);
  if (recentEntries < minRecentEntries || recentRoi <= 0) return false;

  const isShortOrMediumPattern =
    item.patternLength !== undefined && item.patternLength >= 3 && item.patternLength <= 4;
  // Calibrated recent-shoe win rate gate: for 3R/4R allow >= min(safeMinWinRate, 62%) when net ROI > 0;
  // for 5R/6R and system/mined strategies allow >= min(safeMinWinRate, 64%) on the active shoe.
  const calibratedRecentMinWr = isShortOrMediumPattern
    ? Math.min(safeMinWinRate, 62)
    : Math.min(safeMinWinRate, 64);

  return recentWinRate >= calibratedRecentMinWr && (item.winRate ?? 0) >= 45;
}

export function filterStrategiesByThresholds<T extends StrategyThresholdMetrics>(
  items: T[],
  minWinRate: number,
  minSamples: number,
  smartAdaptive3to6Enabled: boolean = false
): T[] {
  return items.filter(item =>
    strategyMeetsThresholds(item, minWinRate, minSamples, smartAdaptive3to6Enabled)
  );
}

export function filterSignalsByStrategyThresholds<T extends { strategyId?: string }>(
  signals: T[],
  evaluatedById: Map<string, StrategyThresholdMetrics>,
  activeStrategyIds: Set<string>,
  minWinRate: number,
  minSamples: number,
  smartAdaptive3to6Enabled: boolean = false
): T[] {
  return signals.filter(sig => {
    if (!sig.strategyId || !activeStrategyIds.has(sig.strategyId)) return false;
    const evalStrat = evaluatedById.get(sig.strategyId);
    if (!evalStrat) return false;
    return strategyMeetsThresholds(evalStrat, minWinRate, minSamples, smartAdaptive3to6Enabled);
  });
}
