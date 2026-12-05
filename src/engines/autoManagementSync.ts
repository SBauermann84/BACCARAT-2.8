import { ManagementConfig, ManagementMode } from '../types';
import { getInitialProgressionState, ProgressionState } from './progressionEngine';
import { safeStorage } from '../utils/safeStorage';

export const MODES18_MIN_CHIP_STORAGE_KEY = 'modes18_tableMinChip_v1';
export const MODES18_BANKROLL_STORAGE_KEY = 'modes18_comparisonBankroll_v1';
export const MODES18_ADAPT_STORAGE_KEY = 'modes18_adaptToBankroll_v1';
export const MODES18_SOURCE_MODE_STORAGE_KEY = 'modes18_sourceMode_v1';
export const MODES18_PARAMS_CHANGED_EVENT = 'modes18-params-changed';

export interface Modes18SyncParams {
  bankrollAmount: number;
  tableMinChip: number;
  adaptToBankroll: boolean;
  sourceMode: string;
}

export function getModes18SyncParams(
  fallbackBankroll: number = 1000,
  fallbackMinChip: number = 1
): Modes18SyncParams {
  const safeDefaultBankroll = Number.isFinite(fallbackBankroll) && fallbackBankroll >= 10 ? fallbackBankroll : 1000;
  const safeDefaultChip = Number.isFinite(fallbackMinChip) && fallbackMinChip >= 0.5 ? fallbackMinChip : 1;

  const storedBankrollRaw = safeStorage.getItem(MODES18_BANKROLL_STORAGE_KEY);
  const storedBankroll = storedBankrollRaw !== null ? Number(storedBankrollRaw) : NaN;
  const bankrollAmount = Number.isFinite(storedBankroll) && storedBankroll >= 10
    ? storedBankroll
    : safeDefaultBankroll;

  const storedChipRaw = safeStorage.getItem(MODES18_MIN_CHIP_STORAGE_KEY);
  const storedChip = storedChipRaw !== null ? Number(storedChipRaw) : NaN;
  const tableMinChip = Number.isFinite(storedChip) && storedChip >= 0.5
    ? storedChip
    : safeDefaultChip;

  const storedAdaptRaw = safeStorage.getItem(MODES18_ADAPT_STORAGE_KEY);
  const adaptToBankroll = storedAdaptRaw === 'false' ? false : true;

  const storedSource = safeStorage.getItem(MODES18_SOURCE_MODE_STORAGE_KEY);
  const sourceMode = storedSource && storedSource.trim().length > 0 ? storedSource.trim() : 'COMBINED';

  return {
    bankrollAmount,
    tableMinChip,
    adaptToBankroll,
    sourceMode
  };
}

const VALID_MANAGEMENT_MODES = new Set<string>(Object.values(ManagementMode));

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

  if (config.mode === ManagementMode.KELLY_CRITERION) {
    return true;
  }

  if (config.mode === ManagementMode.OSCAR_GRID_ULTIMATE) {
    return (state.cycleUnitsBalance || 0) >= -1e-6 && (state.cycleLoss || 0) <= 0.001;
  }

  if ((state.currentLevel || 0) > 0) return false;
  if ((state.consecutiveWins || 0) > 0) return false;
  if ((state.cycleLoss || 0) > 0.001) return false;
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

export type AutoBestModeSyncStatus =
  | 'disabled'
  | 'no_candidate'
  | 'already_active'
  | 'deferred_mid_cycle'
  | 'applied';

export interface AutoBestModeTransitionResult {
  shouldApply: boolean;
  nextMode: ManagementMode | null;
  status: AutoBestModeSyncStatus;
}

export function resolveAutoBestManagementModeTransition(params: {
  enabled: boolean;
  bestRankedMode: ManagementMode | string | null | undefined;
  currentMode: ManagementMode | string | undefined;
  isCycleZeroed: boolean;
}): AutoBestModeTransitionResult {
  if (!params.enabled) {
    return {
      shouldApply: false,
      nextMode: null,
      status: 'disabled'
    };
  }

  const candidate = params.bestRankedMode as string | undefined;
  if (!candidate || !VALID_MANAGEMENT_MODES.has(candidate)) {
    return {
      shouldApply: false,
      nextMode: null,
      status: 'no_candidate'
    };
  }

  const nextMode = candidate as ManagementMode;
  if (params.currentMode === nextMode) {
    return {
      shouldApply: false,
      nextMode,
      status: 'already_active'
    };
  }

  if (!params.isCycleZeroed) {
    return {
      shouldApply: false,
      nextMode,
      status: 'deferred_mid_cycle'
    };
  }

  return {
    shouldApply: true,
    nextMode,
    status: 'applied'
  };
}
