import { EvolvedManagementDNA, EvolvedManagementMode, GameResult, ManagementConfig, ManagementMode } from '../types';
import { getInitialProgressionState, ProgressionState } from './progressionEngine';
import { safeStorage } from '../utils/safeStorage';

export const MODES18_MIN_CHIP_STORAGE_KEY = 'modes18_tableMinChip_v1';
export const MODES18_BANKROLL_STORAGE_KEY = 'modes18_comparisonBankroll_v1';
export const MODES18_ADAPT_STORAGE_KEY = 'modes18_adaptToBankroll_v1';
export const MODES18_ENTRY_PCT_STORAGE_KEY = 'modes18_entryPct_v1';
export const MODES18_SOURCE_MODE_STORAGE_KEY = 'modes18_sourceMode_v1';
export const MODES18_PARAMS_CHANGED_EVENT = 'modes18-params-changed';

export interface Modes18SyncParams {
  bankrollAmount: number;
  tableMinChip: number;
  adaptToBankroll: boolean;
  entryPct: number;
  sourceMode: string;
}

export interface RankedModeCandidate {
  mode: ManagementMode;
  label: string;
  score: number;
  avgProfit?: number;
  recentAvgProfit?: number;
  recentScore?: number;
  positiveRate?: number;
  stopLossRate?: number;
  winRate10?: number;
  evolvedModeId?: string;
  evolvedModeName?: string;
  evolvedManagementDna?: EvolvedManagementDNA;
}

export interface LiveManagementHealth {
  entriesSinceSwitch: number;
  winsSinceSwitch: number;
  lossesSinceSwitch: number;
  winRatePct: number;
  netProfitSinceSwitch: number;
  drawdownPct: number;
  consecutiveLosses: number;
  isUnderperforming: boolean;
  reason: string | null;
}

export function getModes18SyncParams(
  fallbackBankroll: number = 1000,
  fallbackMinChip: number = 1
): Modes18SyncParams {
  const safeDefaultBankroll = Number.isFinite(fallbackBankroll) && fallbackBankroll >= 10 ? fallbackBankroll : 1000;
  const snapToRegisteredTableChip = (val: number): number => {
    const registered = [1, 5, 10, 25, 125, 500];
    if (!Number.isFinite(val) || val < 1) return 1;
    let best = registered[0];
    let bestDiff = Math.abs(val - best);
    for (const c of registered) {
      const diff = Math.abs(val - c);
      if (diff < bestDiff) {
        best = c;
        bestDiff = diff;
      }
    }
    return best;
  };
  const safeDefaultChip = snapToRegisteredTableChip(fallbackMinChip);

  const storedBankrollRaw = safeStorage.getItem(MODES18_BANKROLL_STORAGE_KEY);
  const storedBankroll = storedBankrollRaw !== null ? Number(storedBankrollRaw) : NaN;
  const bankrollAmount = Number.isFinite(storedBankroll) && storedBankroll >= 10
    ? storedBankroll
    : safeDefaultBankroll;

  const storedChipRaw = safeStorage.getItem(MODES18_MIN_CHIP_STORAGE_KEY);
  const storedChip = storedChipRaw !== null ? Number(storedChipRaw) : NaN;
  const tableMinChip = Number.isFinite(storedChip) && storedChip >= 0.5
    ? snapToRegisteredTableChip(storedChip)
    : safeDefaultChip;

  const storedAdaptRaw = safeStorage.getItem(MODES18_ADAPT_STORAGE_KEY);
  const adaptToBankroll = storedAdaptRaw === 'false' ? false : true;

  const storedEntryPctRaw = safeStorage.getItem(MODES18_ENTRY_PCT_STORAGE_KEY);
  const storedEntryPct = storedEntryPctRaw !== null ? Number(storedEntryPctRaw) : NaN;
  const entryPct = Number.isFinite(storedEntryPct) && storedEntryPct >= 1
    ? Math.max(1, Math.min(10, Math.round(storedEntryPct)))
    : 1;

  const storedSource = safeStorage.getItem(MODES18_SOURCE_MODE_STORAGE_KEY);
  const sourceMode = storedSource && storedSource.trim().length > 0 ? storedSource.trim() : 'COMBINED';

  return {
    bankrollAmount,
    tableMinChip,
    adaptToBankroll,
    entryPct,
    sourceMode
  };
}

const VALID_MANAGEMENT_MODES = new Set<string>(Object.values(ManagementMode));

const LOSS_RECOVERY_MODES = new Set<string>([
  ManagementMode.TITAN_HIBRIDO,
  ManagementMode.APEX_KELLY_SOROS,
  ManagementMode.SOBERANO_HIBRIDO,
  ManagementMode.RELAMPAGO_HIBRIDO,
  ManagementMode.FENIX_HIBRIDO,
  ManagementMode.AGUIA_DUPLA,
  ManagementMode.STAR_2_0,
  ManagementMode.FIBONACCI,
  ManagementMode.OSCAR_GRID_ULTIMATE,
  ManagementMode.KELLY_CRITERION,
  ManagementMode.D_ALEMBERT,
  ManagementMode.OSCARS_GRIND,
  ManagementMode.LABOUCHERE,
  ManagementMode.MARTINGALE,
  ManagementMode.PADOVAN,
  ManagementMode.STAR_2_2,
  ManagementMode.DUTCH,
  ManagementMode.NIVEL_FIXO_RECUPERACAO,
  ManagementMode.SISTEMA_2U_REC1
]);

function areNumberArraysClose(a?: number[], b?: number[], eps: number = 0.001): boolean {
  if (!Array.isArray(a) || !Array.isArray(b)) return false;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (Math.abs((a[i] || 0) - (b[i] || 0)) > eps) return false;
  }
  return true;
}

/**
 * Returns true ONLY when the active management progression cycle is completely zeroed
 * (at G0 / initial hand, with no active recovery deficit, streak, or multi-round block).
 */
export function isCycleZeroedForModeSwitch(
  state: ProgressionState,
  config: ManagementConfig,
  positionCount?: number
): boolean {
  if (!state || !config) return true;

  const runningProfit = Number(state.runningProfit || 0);
  const maxRunningProfit = Number(state.maxRunningProfit || 0);
  if ((maxRunningProfit - runningProfit) > 0.001) return false;
  if (runningProfit < -0.001) return false;

  if (config.mode === ManagementMode.OSCAR_GRID_ULTIMATE) {
    return (
      (state.currentLevel || 0) === 0 &&
      (state.consecutiveWins || 0) === 0 &&
      (state.cycleUnitsBalance || 0) >= -1e-6 &&
      (state.cycleLoss || 0) <= 0.001
    );
  }

  if ((state.currentLevel || 0) > 0) return false;
  if ((state.consecutiveWins || 0) > 0) return false;
  if ((state.cycleLoss || 0) > 0.001) return false;
  if ((state.cycleUnitsBalance || 0) < -1e-6) return false;
  if ((state.fibIndex || 0) > 0) return false;
  if ((state.systemUnits || 1) > 1) return false;
  if ((state.dutchBlockRounds || 0) > 0) return false;
  if (Math.abs(state.dutchBlockProfit || 0) > 0.001) return false;
  if ((state.labouchereLossSteps || 0) > 0) return false;

  if (config.mode === ManagementMode.OSCARS_GRIND) {
    if (Math.abs(state.cycleProfit || 0) > 0.001) return false;
  } else if (config.mode === ManagementMode.LABOUCHERE) {
    const initialLab = getInitialProgressionState(config, positionCount).labouchereList;
    if (Array.isArray(state.labouchereList) && !areNumberArraysClose(state.labouchereList, initialLab)) {
      return false;
    }
  }

  return true;
}

/**
 * Evaluates live session performance under the currently active management mode
 * (considering decisive rounds strictly after the last mode switch anchor).
 * Detects when the active mode is bleeding bankroll or failing to recover so Auto 1º IA
 * can proactively switch to a better-adapted mode while carrying over recovery level.
 */
export function evaluateLiveManagementHealth(params: {
  history: GameResult[];
  initialBalance: number;
  afterRoundId?: string;
  afterTimestamp?: number;
}): LiveManagementHealth {
  const history = Array.isArray(params.history) ? params.history : [];
  const safeBaseBalance = Math.max(10, Number(params.initialBalance) || 100);

  let startIndex = history.length - 1;
  if (params.afterRoundId) {
    const anchorIdx = history.findIndex((h) => h.id === params.afterRoundId);
    if (anchorIdx !== -1) {
      startIndex = anchorIdx - 1;
    }
  }
  const hasTimestampAnchor =
    startIndex === history.length - 1 &&
    Number.isFinite(Number(params.afterTimestamp)) &&
    Number(params.afterTimestamp) > 0;
  const anchorTs = hasTimestampAnchor ? Number(params.afterTimestamp) : 0;

  let entriesSinceSwitch = 0;
  let winsSinceSwitch = 0;
  let lossesSinceSwitch = 0;
  let netProfitSinceSwitch = 0;
  let peakProfit = 0;
  let consecutiveLosses = 0;

  for (let i = startIndex; i >= 0; i--) {
    const h = history[i];
    if (!h) continue;
    if (hasTimestampAnchor && Number(h.timestamp || 0) <= anchorTs) continue;
    if (h.isWin === undefined || h.isWin === null) continue;

    entriesSinceSwitch++;
    const p = Number(h.profit || 0);
    netProfitSinceSwitch = Number((netProfitSinceSwitch + p).toFixed(2));
    if (netProfitSinceSwitch > peakProfit) {
      peakProfit = netProfitSinceSwitch;
    }

    if (h.isWin === true) {
      winsSinceSwitch++;
      consecutiveLosses = 0;
    } else {
      lossesSinceSwitch++;
      consecutiveLosses++;
    }
  }

  const winRatePct = entriesSinceSwitch > 0
    ? Number(((winsSinceSwitch / entriesSinceSwitch) * 100).toFixed(1))
    : 0;
  const drawdownFromPeak = Math.max(0, Number((peakProfit - netProfitSinceSwitch).toFixed(2)));
  const drawdownPct = Number(((drawdownFromPeak / safeBaseBalance) * 100).toFixed(1));

  let isUnderperforming = false;
  let reason: string | null = null;

  if (entriesSinceSwitch >= 3 && consecutiveLosses >= 3 && netProfitSinceSwitch < 0 && drawdownPct >= 2.5) {
    isUnderperforming = true;
    reason = `${consecutiveLosses} perdas seguidas (-${drawdownPct.toFixed(1)}% da banca)`;
  } else if (entriesSinceSwitch >= 4 && drawdownPct >= 7 && netProfitSinceSwitch < 0) {
    isUnderperforming = true;
    reason = `Queda de ${drawdownPct.toFixed(1)}% da banca nesta gestão`;
  } else if (entriesSinceSwitch >= 5 && winRatePct < 45 && netProfitSinceSwitch < 0) {
    isUnderperforming = true;
    reason = `Aproveitamento baixo (${winRatePct.toFixed(1)}%) com prejuízo na sessão`;
  }

  return {
    entriesSinceSwitch,
    winsSinceSwitch,
    lossesSinceSwitch,
    winRatePct,
    netProfitSinceSwitch,
    drawdownPct,
    consecutiveLosses,
    isUnderperforming,
    reason
  };
}

export type AutoBestModeSyncStatus =
  | 'disabled'
  | 'no_candidate'
  | 'already_active'
  | 'deferred_mid_cycle'
  | 'applied'
  | 'adaptive_failover';

export interface AutoBestModeTransitionResult {
  shouldApply: boolean;
  nextMode: ManagementMode | null;
  nextEvolvedModeId?: string | null;
  nextEvolvedModeName?: string | null;
  nextEvolvedManagementDna?: EvolvedManagementDNA | null;
  status: AutoBestModeSyncStatus;
  reason?: string | null;
}

export function getRankedCandidateKey(candidate: {
  mode?: ManagementMode | string | null;
  evolvedModeId?: string | null;
}): string {
  if (candidate.evolvedModeId && candidate.evolvedModeId.trim().length > 0) {
    return `evolved:${candidate.evolvedModeId}`;
  }
  return String(candidate.mode || '');
}

const HYBRID_POSITIVE_UPGRADABLE_MODES = new Set<string>([
  ManagementMode.SOROS,
  ManagementMode.REVERSE_MARTINGALE,
  ManagementMode.SYSTEM_1326,
  ManagementMode.OSCARS_GRIND,
  ManagementMode.OSCAR_GRID_ULTIMATE
]);

export function isCandidateRecoveryCapable(
  candidate: RankedModeCandidate,
  _hybridPositiveEnabled: boolean = true
): boolean {
  if (candidate.evolvedManagementDna) {
    return (
      candidate.evolvedManagementDna.category !== 'positive' &&
      candidate.evolvedManagementDna.negativeCurve !== 'flat_reset'
    );
  }
  if (HYBRID_POSITIVE_UPGRADABLE_MODES.has(candidate.mode)) {
    return true;
  }
  return LOSS_RECOVERY_MODES.has(candidate.mode);
}

/**
 * Merges the official 24 built-in modes with validated AI-evolved management modes
 * into a single head-to-head ranked candidate pool for Auto 1º IA.
 */
export function buildMergedRankedManagementCandidates(
  builtInModes: RankedModeCandidate[],
  evolvedModes?: EvolvedManagementMode[],
  includeEvolved: boolean = true
): RankedModeCandidate[] {
  const pool: RankedModeCandidate[] = [];

  if (Array.isArray(builtInModes)) {
    for (const m of builtInModes) {
      if (!m || !VALID_MANAGEMENT_MODES.has(m.mode)) continue;
      pool.push({
        mode: m.mode,
        label: m.label,
        score: m.score,
        avgProfit: m.avgProfit,
        recentAvgProfit: m.recentAvgProfit,
        recentScore: m.recentScore,
        positiveRate: m.positiveRate,
        stopLossRate: m.stopLossRate,
        winRate10: m.winRate10
      });
    }
  }

  if (includeEvolved && Array.isArray(evolvedModes) && evolvedModes.length > 0) {
    for (const em of evolvedModes) {
      if (!em || !em.id || !em.dna || !em.metrics) continue;
      const isEligible =
        em.metrics.validatedOutOfSample ||
        (Number.isFinite(em.metrics.score) && em.metrics.score > 0 && em.metrics.stopLossRate <= 35);
      if (!isEligible) continue;
      pool.push({
        mode: ManagementMode.TITAN_HIBRIDO,
        label: em.name,
        score: em.metrics.score,
        avgProfit: em.metrics.avgProfit,
        recentAvgProfit: em.metrics.avgProfit,
        recentScore: em.metrics.validationScore,
        positiveRate: em.metrics.positiveRate,
        stopLossRate: em.metrics.stopLossRate,
        winRate10: em.metrics.winRate10,
        evolvedModeId: em.id,
        evolvedModeName: em.name,
        evolvedManagementDna: em.dna
      });
    }
  }

  pool.sort((a, b) => {
    const scoreDiff = (b.score ?? -Infinity) - (a.score ?? -Infinity);
    if (Math.abs(scoreDiff) > 0.05) return scoreDiff;
    const recentDiff = (b.recentScore ?? b.score ?? -Infinity) - (a.recentScore ?? a.score ?? -Infinity);
    if (Math.abs(recentDiff) > 0.05) return recentDiff;
    return (a.stopLossRate ?? 100) - (b.stopLossRate ?? 100);
  });

  return pool.slice(0, 10);
}

export interface EvolvedSlotUpgradeResult {
  shouldApply: boolean;
  evolvedModeId: string;
  evolvedModeName: string;
  evolvedManagementDna: EvolvedManagementDNA;
  generation: number;
}

/**
 * Checks whether the currently active evolved management slot on the live table
 * has received a newer generation / mutated DNA from background evolution.
 */
export function resolveActiveEvolvedSlotUpgrade(params: {
  autoEvolutionEnabled: boolean;
  currentManagement: ManagementConfig | undefined;
  evolvedModes: EvolvedManagementMode[] | undefined;
  isCycleZeroed?: boolean;
  hasUnrecoveredLoss?: boolean;
}): EvolvedSlotUpgradeResult | null {
  if (!params.autoEvolutionEnabled) return null;
  if (params.hasUnrecoveredLoss === true || params.isCycleZeroed === false) return null;
  const curId = params.currentManagement?.evolvedModeId;
  if (!curId || !params.currentManagement?.evolvedManagementDna) return null;
  if (!Array.isArray(params.evolvedModes) || params.evolvedModes.length === 0) return null;

  const updated = params.evolvedModes.find((m) => m.id === curId);
  if (!updated || !updated.dna) return null;

  const dnaChanged =
    JSON.stringify(updated.dna) !== JSON.stringify(params.currentManagement.evolvedManagementDna);
  const nameChanged = updated.name !== params.currentManagement.evolvedModeName;
  if (!dnaChanged && !nameChanged) return null;

  return {
    shouldApply: true,
    evolvedModeId: updated.id,
    evolvedModeName: updated.name,
    evolvedManagementDna: updated.dna,
    generation: updated.generation
  };
}

export function resolveAutoBestManagementModeTransition(params: {
  enabled: boolean;
  bestRankedMode: ManagementMode | string | null | undefined;
  currentMode: ManagementMode | string | undefined;
  currentEvolvedModeId?: string | null;
  currentEvolvedDna?: EvolvedManagementDNA | null;
  isCycleZeroed: boolean;
  hasUnrecoveredLoss?: boolean;
  allowMidCycleSwitch?: boolean;
  hybridPositiveEnabled?: boolean;
  rankedModes?: RankedModeCandidate[];
  liveHealth?: LiveManagementHealth | null;
  demotedModes?: Iterable<ManagementMode | string>;
}): AutoBestModeTransitionResult {
  if (!params.enabled) {
    return {
      shouldApply: false,
      nextMode: null,
      nextEvolvedModeId: null,
      nextEvolvedModeName: null,
      nextEvolvedManagementDna: null,
      status: 'disabled',
      reason: null
    };
  }

  const demotedSet = new Set<string>(params.demotedModes ? Array.from(params.demotedModes) : []);
  const validRanked = Array.isArray(params.rankedModes)
    ? params.rankedModes.filter((m) => m && VALID_MANAGEMENT_MODES.has(m.mode))
    : [];

  const currentKey = getRankedCandidateKey({
    mode: params.currentMode,
    evolvedModeId: params.currentEvolvedModeId
  });

  const toTargetFields = (c: RankedModeCandidate) => ({
    nextMode: c.mode,
    nextEvolvedModeId: c.evolvedModeId ?? null,
    nextEvolvedModeName: c.evolvedModeName ?? null,
    nextEvolvedManagementDna: c.evolvedManagementDna ?? null
  });

  // Management MUST ONLY change at zeroed initial entry (G0) with zero unrecovered loss.
  const canSwitchNow =
    params.hasUnrecoveredLoss !== true &&
    (params.isCycleZeroed || params.allowMidCycleSwitch === true);

  // 1. Live Underperformance Fail-Over: if the currently active mode is actively losing on the live table,
  // schedule switch to the best recovery-capable alternative mode — applied ONLY once G0 & balance recovery is complete.
  if (
    params.liveHealth?.isUnderperforming &&
    params.currentMode &&
    VALID_MANAGEMENT_MODES.has(params.currentMode)
  ) {
    const alternatives = validRanked.filter((m) => getRankedCandidateKey(m) !== currentKey);
    if (alternatives.length > 0) {
      const freshAlternatives = alternatives.filter((m) => !demotedSet.has(getRankedCandidateKey(m)));
      const basePool = freshAlternatives.length > 0 ? freshAlternatives : alternatives;
      const inDeficit = (params.liveHealth.netProfitSinceSwitch ?? 0) < 0;
      const recoveryPool = inDeficit
        ? basePool.filter((m) => isCandidateRecoveryCapable(m, params.hybridPositiveEnabled === true))
        : [];
      const pool = recoveryPool.length > 0 ? recoveryPool : basePool;

      const computeRecoveryRank = (m: RankedModeCandidate): number => {
        const rec = m.recentScore ?? m.score;
        const win10 = m.winRate10 ?? 0;
        const stopPenalty = m.stopLossRate ?? 0;
        return rec + win10 * 0.15 - stopPenalty * 0.2;
      };

      const bestAlt = [...pool].sort((a, b) => {
        const rankDiff = computeRecoveryRank(b) - computeRecoveryRank(a);
        if (Math.abs(rankDiff) > 0.05) return rankDiff;
        return b.score - a.score;
      })[0];

      if (bestAlt && getRankedCandidateKey(bestAlt) !== currentKey) {
        if (!canSwitchNow) {
          return {
            shouldApply: false,
            ...toTargetFields(bestAlt),
            status: 'deferred_mid_cycle',
            reason: params.liveHealth.reason
          };
        }
        return {
          shouldApply: true,
          ...toTargetFields(bestAlt),
          status: 'adaptive_failover',
          reason: params.liveHealth.reason
        };
      }
    }
  }

  // 2. Standard Unified #1 Selection (24 Official Modes + Validated AI-Evolved Modes head-to-head)
  let chosen: RankedModeCandidate | null = null;
  if (validRanked.length > 0) {
    const nonDemoted = validRanked.find((m) => !demotedSet.has(getRankedCandidateKey(m)));
    chosen = nonDemoted || validRanked[0];
  } else if (params.bestRankedMode && VALID_MANAGEMENT_MODES.has(params.bestRankedMode)) {
    chosen = {
      mode: params.bestRankedMode as ManagementMode,
      label: String(params.bestRankedMode),
      score: 0
    };
  }

  if (!chosen || !VALID_MANAGEMENT_MODES.has(chosen.mode)) {
    return {
      shouldApply: false,
      nextMode: null,
      nextEvolvedModeId: null,
      nextEvolvedModeName: null,
      nextEvolvedManagementDna: null,
      status: 'no_candidate',
      reason: null
    };
  }

  const chosenKey = getRankedCandidateKey(chosen);
  if (chosenKey === currentKey) {
    if (
      chosen.evolvedManagementDna &&
      JSON.stringify(chosen.evolvedManagementDna) !== JSON.stringify(params.currentEvolvedDna || null)
    ) {
      if (!canSwitchNow) {
        return {
          shouldApply: false,
          ...toTargetFields(chosen),
          status: 'deferred_mid_cycle',
          reason: 'Nova geração IA aguardando recuperação para G0'
        };
      }
      return {
        shouldApply: true,
        ...toTargetFields(chosen),
        status: 'applied',
        reason: 'Modo IA evoluído para nova geração'
      };
    }
    return {
      shouldApply: false,
      ...toTargetFields(chosen),
      status: 'already_active',
      reason: null
    };
  }

  if (!canSwitchNow) {
    return {
      shouldApply: false,
      ...toTargetFields(chosen),
      status: 'deferred_mid_cycle',
      reason: null
    };
  }

  return {
    shouldApply: true,
    ...toTargetFields(chosen),
    status: 'applied',
    reason: chosen.evolvedModeId ? 'Novo líder IA Evoluído nos 24+ Modos' : 'Novo líder nos 24 Modos IA'
  };
}
