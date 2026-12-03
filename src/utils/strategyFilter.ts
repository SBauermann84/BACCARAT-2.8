export interface StrategyThresholdMetrics {
  winRate: number;
  totalEntries: number;
}

export function strategyMeetsThresholds(
  item: StrategyThresholdMetrics,
  minWinRate: number,
  minSamples: number
): boolean {
  const safeMinWinRate = Number.isFinite(Number(minWinRate))
    ? Math.max(0, Math.min(100, Number(minWinRate)))
    : 0;
  const safeMinSamples = Number.isFinite(Number(minSamples))
    ? Math.max(0, Math.min(5000, Math.round(Number(minSamples))))
    : 0;

  return (item.winRate ?? 0) >= safeMinWinRate && (item.totalEntries ?? 0) >= safeMinSamples;
}

export function filterStrategiesByThresholds<T extends StrategyThresholdMetrics>(
  items: T[],
  minWinRate: number,
  minSamples: number
): T[] {
  return items.filter(item => strategyMeetsThresholds(item, minWinRate, minSamples));
}

export function filterSignalsByStrategyThresholds<T extends { strategyId?: string }>(
  signals: T[],
  evaluatedById: Map<string, StrategyThresholdMetrics>,
  activeStrategyIds: Set<string>,
  minWinRate: number,
  minSamples: number
): T[] {
  return signals.filter(sig => {
    if (!sig.strategyId || !activeStrategyIds.has(sig.strategyId)) return false;
    const evalStrat = evaluatedById.get(sig.strategyId);
    if (!evalStrat) return false;
    return strategyMeetsThresholds(evalStrat, minWinRate, minSamples);
  });
}
