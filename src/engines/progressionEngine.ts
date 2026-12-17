import { GameResult, ManagementConfig, ManagementMode, GameType, ProgressionCarryOver } from '../types';
import { detectRegionalSector, REGIONAL_SECTOR_UNITS } from '../constants';
import {
  computeNextDynamicOscarLevel,
  getOscarGridUnitsForLevel,
  normalizeSignedRoundNetUnits,
  OscarGridCycleStatus,
  roundUnits
} from './oscarGridUltimateEngine';
import {
  computeDnaNextBet,
  getDnaBaseUnit,
  getInitialDnaRuntimeState,
  stepDnaRuntimeState
} from './managementEvolutionEngine';

export const REGISTERED_BACCARAT_CHIPS: readonly number[] = [1.00, 5.00, 10.00, 25.00, 125.00, 500.00];
export const MIN_REGISTERED_BACCARAT_CHIP = 1.00;
export const ALLOWED_CHIPS = [0.10, 0.20, 0.50, 1.00, 2.00, 2.50, 5.00, 10.00, 20.00, 25.00, 50.00, 100.00, 125.00, 200.00, 250.00, 500.00];

/**
 * Snaps any raw bet value to an exact amount physically buildable with the app's registered chips.
 * For Baccarat, registered chips are [1, 5, 10, 25, 125, 500] (minimum R$ 1,00 -> whole R$ integers >= floor).
 * Never returns impossible fractional cent bets like R$ 1.92, R$ 1.95, or R$ 1.50.
 */
export const snapBetToRegisteredChips = (
  rawBet: number,
  options?: {
    isBaccarat?: boolean;
    minChip?: number;
    minBet?: number;
    maxBet?: number;
    rounding?: 'nearest' | 'ceil' | 'floor';
  }
): number => {
  const isBaccarat = options?.isBaccarat !== false;
  const rounding = options?.rounding || 'nearest';

  if (isBaccarat) {
    const step = MIN_REGISTERED_BACCARAT_CHIP;
    const minBetFloor = options?.minBet !== undefined && Number.isFinite(options.minBet) && options.minBet > 0
      ? Math.max(step, Math.ceil((options.minBet - 1e-9) / step) * step)
      : step;
    const maxBetCap = options?.maxBet !== undefined && Number.isFinite(options.maxBet) && options.maxBet > 0
      ? Math.max(minBetFloor, Math.floor((options.maxBet + 1e-9) / step) * step)
      : undefined;

    if (!Number.isFinite(rawBet) || rawBet <= 0) {
      return minBetFloor;
    }

    let snapped: number;
    if (rounding === 'ceil') {
      snapped = Math.ceil((rawBet - 1e-9) / step) * step;
    } else if (rounding === 'floor') {
      snapped = Math.floor((rawBet + 1e-9) / step) * step;
    } else {
      snapped = Math.round((rawBet + 1e-9) / step) * step;
    }

    if (snapped < minBetFloor) snapped = minBetFloor;
    if (maxBetCap !== undefined && snapped > maxBetCap) snapped = maxBetCap;
    return Math.round(snapped);
  }

  // Roulette path: snap to configured base chip step (e.g., 0.10 or 1.00)
  const step = options?.minChip !== undefined && Number.isFinite(options.minChip) && options.minChip > 0
    ? options.minChip
    : 0.10;
  const minBetFloor = options?.minBet !== undefined && Number.isFinite(options.minBet) && options.minBet > 0
    ? options.minBet
    : step;
  if (!Number.isFinite(rawBet) || rawBet <= 0) {
    return Number(minBetFloor.toFixed(2));
  }
  let snapped: number;
  if (rounding === 'ceil') {
    snapped = Math.ceil((rawBet - 1e-9) / step) * step;
  } else if (rounding === 'floor') {
    snapped = Math.floor((rawBet + 1e-9) / step) * step;
  } else {
    snapped = Math.round((rawBet + 1e-9) / step) * step;
  }
  if (snapped < minBetFloor) snapped = minBetFloor;
  if (options?.maxBet !== undefined && Number.isFinite(options.maxBet) && options.maxBet > 0 && snapped > options.maxBet) {
    snapped = options.maxBet;
  }
  return Number(snapped.toFixed(2));
};

export const getOptimalChipSize = (
  targetBaseBet: number,
  positionCount: number,
  isBaccarat: boolean = false,
  minBet?: number,
  maxBet?: number,
  minChip?: number
): number => {
  const N = Math.max(1, positionCount);
  if (isBaccarat) {
    const raw = minChip !== undefined && minChip > 0
      ? minChip
      : (targetBaseBet && targetBaseBet > 0 ? targetBaseBet : MIN_REGISTERED_BACCARAT_CHIP);
    return snapBetToRegisteredChips(raw, {
      isBaccarat: true,
      minChip: MIN_REGISTERED_BACCARAT_CHIP,
      minBet,
      maxBet,
      rounding: 'nearest'
    });
  }

  // For Roulette, minChip (the base chip selected in Ultra-Fast Keyboard Entry, e.g. R$ 1.00) is the unit value per number/position.
  let chip = minChip !== undefined && minChip > 0 
    ? minChip 
    : (targetBaseBet && targetBaseBet > 0 ? targetBaseBet : 0.10);
    
  if (minBet !== undefined && minBet > 0 && (chip * N) < minBet) {
    chip = Number((minBet / N).toFixed(2));
  }
  return Number(chip.toFixed(2));
};

export const MAX_MANAGEMENT_LEVELS = 100;

export const clampManagementLevels = (levels?: number): number => {
  const num = Number(levels);
  if (levels === undefined || levels === null || isNaN(num)) return 10;
  return Math.max(0, Math.min(MAX_MANAGEMENT_LEVELS, Math.floor(num)));
};

export const safeRoundMoney = (val: number): number => {
  if (!Number.isFinite(val)) return Number.MAX_SAFE_INTEGER;
  if (Math.abs(val) < 1e12) {
    const rounded = Math.round((val + (val >= 0 ? 1e-9 : -1e-9)) * 100) / 100;
    return rounded === 0 ? 0 : rounded;
  }
  return Math.round(val);
};

const PRECOMPUTED_SEQ_LEN = 205;

const buildFibonacciSequence = (targetLen: number): number[] => {
  const len = Math.max(2, targetLen);
  const seq = [1, 1];
  for (let i = 2; i < len; i++) {
    seq.push(seq[i - 1] + seq[i - 2]);
  }
  return seq;
};

const buildPadovanSequence = (targetLen: number): number[] => {
  const len = Math.max(3, targetLen);
  const seq = [1, 1, 1];
  for (let i = 3; i < len; i++) {
    seq.push(seq[i - 2] + seq[i - 3]);
  }
  return seq;
};

const buildStar22Sequence = (targetLen: number): number[] => {
  const len = Math.max(4, targetLen);
  // Star 2.2: sobe já no 1º Loss ([1, 2, 2, 3, 4, 5, 7, 9, 12...])
  const seq = [1, 2, 2, 3];
  for (let i = 4; i < len; i++) {
    seq.push(seq[i - 2] + seq[i - 3]);
  }
  return seq;
};

const buildStar20Sequence = (targetLen: number): number[] => {
  const len = Math.max(10, targetLen);
  // Star 2.0: repete 1U por 5 perdas seguidas (G0..G5 = 1U) antes de começar a aumentar no Nível 6 ([1,1,1,1,1,1,2,3,4,5...])
  const seq = [1, 1, 1, 1, 1, 1, 2, 3, 4, 5];
  for (let i = 10; i < len; i++) {
    seq.push(seq[i - 2] + seq[i - 3]);
  }
  return seq;
};

const CACHED_FIB_SEQ = buildFibonacciSequence(PRECOMPUTED_SEQ_LEN);
const CACHED_PADOVAN_SEQ = buildPadovanSequence(PRECOMPUTED_SEQ_LEN);
const CACHED_STAR22_SEQ = buildStar22Sequence(PRECOMPUTED_SEQ_LEN);
const CACHED_STAR20_SEQ = buildStar20Sequence(PRECOMPUTED_SEQ_LEN);

export const generateFibonacciSequence = (length: number): number[] => {
  const targetLen = Math.max(2, length);
  return targetLen <= CACHED_FIB_SEQ.length ? CACHED_FIB_SEQ.slice(0, targetLen) : buildFibonacciSequence(targetLen);
};

export const generatePadovanSequence = (length: number): number[] => {
  const targetLen = Math.max(3, length);
  return targetLen <= CACHED_PADOVAN_SEQ.length ? CACHED_PADOVAN_SEQ.slice(0, targetLen) : buildPadovanSequence(targetLen);
};

export const generateStar22Sequence = (length: number): number[] => {
  const targetLen = Math.max(4, length);
  return targetLen <= CACHED_STAR22_SEQ.length ? CACHED_STAR22_SEQ.slice(0, targetLen) : buildStar22Sequence(targetLen);
};

export const generateStar20Sequence = (length: number): number[] => {
  const targetLen = Math.max(12, length);
  return targetLen <= CACHED_STAR20_SEQ.length ? CACHED_STAR20_SEQ.slice(0, targetLen) : buildStar20Sequence(targetLen);
};

export const getProtectionUnitsForConfig = (
  config?: ManagementConfig,
  isBaccarat: boolean = true
): number => {
  if (!config) return 0;
  if (isBaccarat) {
    if (!config.coverTie) return 0;
    const val = config.unitsTier;
    return val !== undefined && Number.isFinite(val) && val > 0 ? val : 0;
  }
  if (!config.coverZero) return 0;
  const val = config.unitsZero;
  return val !== undefined && Number.isFinite(val) && val > 0 ? val : 1.0;
};

export interface ProgressionState {
  currentBetSize: number;
  consecutiveWins: number;
  currentLevel: number;
  fibIndex?: number;
  runningProfit?: number;
  maxRunningProfit?: number;
  labouchereList?: number[];
  cycleProfit?: number;
  cycleLoss?: number;
  sequenceBaseBet?: number;
  systemUnits?: number;
  dutchBlockRounds?: number;
  dutchBlockProfit?: number;
  labouchereLossSteps?: number;
  cycleUnitsBalance?: number;
  consecutiveLosses?: number;
  recoverySplitStage?: number;
}

/**
 * Computes a Stop-Loss-shielded bet for the 3 validated Hybrid Management Modes
 * (Titan Híbrido, Apex Kelly-Soros, Soberano Híbrido).
 * Enforces registered Baccarat chips (whole R$ >= floor), per-hand bankroll % cap,
 * and remaining Stop-Loss budget shield.
 */
const clampHybridShieldedBet = (params: {
  rawBet: number;
  maxBankrollPct: number;
  startingBankroll: number;
  runningProfit: number;
  initialBet: number;
  initialChip: number;
  isBaccarat: boolean;
  config: ManagementConfig;
}): number => {
  const { rawBet, maxBankrollPct, startingBankroll, runningProfit, initialBet, initialChip, isBaccarat, config } = params;
  const safeBase = Math.max(isBaccarat ? MIN_REGISTERED_BACCARAT_CHIP : 0.01, initialBet);
  const currentBalance = Math.max(safeBase, safeRoundMoney(startingBankroll + runningProfit));
  const configuredStopLoss = config.stopLoss && config.stopLoss > 0
    ? config.stopLoss
    : safeRoundMoney(startingBankroll * 0.45);
  const stopLossFloor = Math.max(safeBase, safeRoundMoney(startingBankroll - configuredStopLoss));
  const rawStopHeadroom = currentBalance - stopLossFloor;
  // While real headroom (> safeBase) exists above the Stop-Loss floor, protect the Stop-Loss cleanly.
  // If the player already crossed a nominal Stop-Loss (e.g., Auto-Pause OFF or small G0-G5 auto sum)
  // and continues playing with real bankroll remaining, fall back to real bankroll safety caps
  // instead of clamping every G5+ recovery bet down to R$ 1,00.
  const remainingRiskBudget = rawStopHeadroom > safeBase
    ? Math.max(safeBase, isBaccarat ? Math.floor(rawStopHeadroom) : safeRoundMoney(rawStopHeadroom))
    : currentBalance;
  const maxShareBet = Math.max(
    safeBase,
    isBaccarat ? Math.floor(currentBalance * maxBankrollPct) : safeRoundMoney(currentBalance * maxBankrollPct)
  );
  const userMaxCap = config.maxBet && config.maxBet > 0 ? config.maxBet : Number.POSITIVE_INFINITY;
  const hardCap = Math.max(safeBase, Math.min(currentBalance, remainingRiskBudget, maxShareBet, userMaxCap));
  const boundedRaw = Math.min(Number.isFinite(rawBet) && rawBet > 0 ? rawBet : safeBase, hardCap);

  if (isBaccarat) {
    const minFloor = Math.max(MIN_REGISTERED_BACCARAT_CHIP, Math.ceil(Math.max(safeBase, config.minBet || 0) - 1e-9));
    const maxCap = Math.max(minFloor, Math.floor(hardCap + 1e-9));
    let snapped = Math.round(boundedRaw + 1e-9);
    if (snapped < minFloor) snapped = minFloor;
    if (snapped > maxCap) snapped = maxCap;
    return snapped;
  }

  return snapBetToRegisteredChips(boundedRaw, {
    isBaccarat: false,
    minChip: initialChip,
    minBet: Math.max(safeBase, config.minBet || 0),
    maxBet: hardCap,
    rounding: 'nearest'
  });
};

const getHybridPctUnit = (params: {
  pct: number;
  startingBankroll: number;
  initialBet: number;
  initialChip: number;
  isBaccarat: boolean;
  config: ManagementConfig;
}): number => {
  const { pct, startingBankroll, initialBet, initialChip, isBaccarat, config } = params;
  const raw = Math.max(
    initialBet,
    isBaccarat ? Math.round(startingBankroll * pct) : safeRoundMoney(startingBankroll * pct)
  );
  if (isBaccarat) {
    const minFloor = Math.max(MIN_REGISTERED_BACCARAT_CHIP, Math.ceil(Math.max(initialBet, config.minBet || 0) - 1e-9));
    let snapped = Math.round(raw + 1e-9);
    if (snapped < minFloor) snapped = minFloor;
    if (config.maxBet && config.maxBet > 0) {
      const maxCap = Math.max(minFloor, Math.floor(config.maxBet + 1e-9));
      if (snapped > maxCap) snapped = maxCap;
    }
    return snapped;
  }
  return snapBetToRegisteredChips(raw, {
    isBaccarat: false,
    minChip: initialChip,
    minBet: Math.max(initialBet, config.minBet || 0),
    maxBet: config.maxBet,
    rounding: 'nearest'
  });
};

const getHybridTwoPctUnit = (params: {
  startingBankroll: number;
  initialBet: number;
  initialChip: number;
  isBaccarat: boolean;
  config: ManagementConfig;
}): number => getHybridPctUnit({ ...params, pct: 0.02 });

const isNonFlatG0Config = (config: ManagementConfig): boolean =>
  Boolean(config.evolvedManagementDna) ||
  config.mode === ManagementMode.LABOUCHERE ||
  config.mode === ManagementMode.KELLY_CRITERION ||
  config.mode === ManagementMode.TITAN_HIBRIDO ||
  config.mode === ManagementMode.APEX_KELLY_SOROS ||
  config.mode === ManagementMode.RELAMPAGO_HIBRIDO ||
  config.mode === ManagementMode.FENIX_HIBRIDO ||
  config.mode === ManagementMode.AGUIA_DUPLA;

/**
 * Dynamic Kelly Criterion with progressive percentage + session-deficit recovery.
 * - At G0 (no deficit): 2% of current bankroll (min = baseUnit).
 * - At recovery levels G1..GN (when below session peak): scales percentage progressively
 *   (3.5% -> 5.5% -> 7.5% -> 9.5%... up to 25%) and sizes proportionally to the session deficit
 *   so small bankrolls (e.g. R$ 100) actively recover instead of stalling like Fixed Hand.
 * - Always capped safely at <= 30% of current bankroll and snapped to registered chips.
 */
export function calculateKellyDynamicBet(params: {
  bankrollVal: number;
  level: number;
  deficit: number;
  baseUnit: number;
  isBaccarat: boolean;
  minChip: number;
  minBet: number;
  maxBet?: number;
  payoutRatio?: number;
}): { bet: number; fractionPct: number } {
  const safeBase = Math.max(params.isBaccarat ? MIN_REGISTERED_BACCARAT_CHIP : 0.01, Number(params.baseUnit) || 1);
  const safeBankroll = Math.max(safeBase, Number(params.bankrollVal) || 0);
  const safeLevel = Math.max(0, Math.floor(params.level || 0));
  const safeDeficit = Math.max(0, Number(params.deficit) || 0);
  const safePayout = Math.max(0.85, Number(params.payoutRatio) || 1);

  const levelPct = safeLevel === 0
    ? 0.02
    : Math.min(0.25, 0.02 + safeLevel * 0.015 + Math.max(0, safeLevel - 1) * 0.005);

  const pctBet = safeBankroll * levelPct;
  let rawBet = Math.max(safeBase, pctBet);

  if (safeLevel > 0 || safeDeficit > 0.001) {
    const effectiveLvl = Math.max(1, safeLevel);
    const recoveryShare = Math.min(1.0, 0.35 + effectiveLvl * 0.15);
    const deficitBet = ((safeDeficit + safeBase) * recoveryShare) / safePayout;
    rawBet = Math.max(rawBet, deficitBet);
    // Guarantee upward progression step on recovery levels even for small bankrolls
    const minRecoveryBump = safeBase * (1 + effectiveLvl * 0.5);
    rawBet = Math.max(rawBet, minRecoveryBump);
  }

  const bankrollRiskCap = Math.max(params.minBet || 0, safeBase, safeBankroll * 0.30);
  rawBet = Math.min(rawBet, bankrollRiskCap);

  const snapped = snapBetToRegisteredChips(rawBet, {
    isBaccarat: params.isBaccarat,
    minChip: params.minChip,
    minBet: Math.max(safeBase, params.minBet || 0),
    maxBet: params.maxBet,
    rounding: 'nearest'
  });

  const effectivePct = safeBankroll > 0
    ? Number(((snapped / safeBankroll) * 100).toFixed(1))
    : Number((levelPct * 100).toFixed(1));
  return { bet: snapped, fractionPct: effectivePct };
}

export const getInitialProgressionState = (config: ManagementConfig, positionCount?: number): Required<ProgressionState> => {
  const isBaccarat = config.gameTarget === GameType.BACCARAT;
  const N = positionCount || (isBaccarat ? 1 : 11);
  const initialChip = getOptimalChipSize(
    config.initialBet || (isBaccarat ? 1.00 : 0.10),
    N,
    isBaccarat,
    config.minBet,
    config.maxBet,
    config.minChip
  );
  const initialBet = safeRoundMoney(initialChip * N);
  const startBet = initialBet;

  const defaultLabSequence = (config.customLabouchereSequence && config.customLabouchereSequence.length > 0)
    ? config.customLabouchereSequence.map(v => safeRoundMoney(v * startBet))
    : [initialBet, safeRoundMoney(initialBet * 2), safeRoundMoney(initialBet * 3)];

  let initialModeBet = startBet;
  if (config.evolvedManagementDna) {
    const startingBankroll = (config as any).initialBalance && (config as any).initialBalance > 0
      ? (config as any).initialBalance
      : Math.max(1000, initialBet * 100);
    const dnaMin = Math.max(initialBet, config.minBet || 1);
    const dnaUnit = getDnaBaseUnit(config.evolvedManagementDna, startingBankroll, dnaMin);
    initialModeBet = snapBetToRegisteredChips(dnaUnit, {
      isBaccarat,
      minChip: isBaccarat ? MIN_REGISTERED_BACCARAT_CHIP : initialChip,
      minBet: dnaMin,
      maxBet: config.maxBet,
      rounding: 'nearest'
    });
  } else if (config.mode === ManagementMode.LABOUCHERE) {
    initialModeBet = defaultLabSequence.length === 1
      ? defaultLabSequence[0]
      : safeRoundMoney(defaultLabSequence[0] + defaultLabSequence[defaultLabSequence.length - 1]);
  } else if (
    config.mode === ManagementMode.KELLY_CRITERION ||
    config.mode === ManagementMode.APEX_KELLY_SOROS
  ) {
    const startingBankroll = (config as any).initialBalance && (config as any).initialBalance > 0
      ? (config as any).initialBalance
      : Math.max(1000, initialBet * 100);
    initialModeBet = calculateKellyDynamicBet({
      bankrollVal: startingBankroll,
      level: 0,
      deficit: 0,
      baseUnit: initialBet,
      isBaccarat,
      minChip: initialChip,
      minBet: Math.max(initialBet, config.minBet || 0),
      maxBet: config.maxBet
    }).bet;
  } else if (
    config.mode === ManagementMode.TITAN_HIBRIDO ||
    config.mode === ManagementMode.FENIX_HIBRIDO ||
    config.mode === ManagementMode.AGUIA_DUPLA
  ) {
    const startingBankroll = (config as any).initialBalance && (config as any).initialBalance > 0
      ? (config as any).initialBalance
      : Math.max(1000, initialBet * 100);
    initialModeBet = getHybridTwoPctUnit({
      startingBankroll,
      initialBet,
      initialChip,
      isBaccarat,
      config
    });
  } else if (config.mode === ManagementMode.RELAMPAGO_HIBRIDO) {
    const startingBankroll = (config as any).initialBalance && (config as any).initialBalance > 0
      ? (config as any).initialBalance
      : Math.max(1000, initialBet * 100);
    initialModeBet = getHybridPctUnit({
      pct: 0.015,
      startingBankroll,
      initialBet,
      initialChip,
      isBaccarat,
      config
    });
  }

  return {
    currentBetSize: initialModeBet,
    consecutiveWins: 0,
    currentLevel: 0,
    fibIndex: 0,
    runningProfit: 0,
    maxRunningProfit: 0,
    labouchereList: defaultLabSequence,
    cycleProfit: 0,
    cycleLoss: 0,
    sequenceBaseBet: startBet,
    systemUnits: 1,
    dutchBlockRounds: 0,
    dutchBlockProfit: 0,
    labouchereLossSteps: 0,
    cycleUnitsBalance: 0,
    consecutiveLosses: 0,
    recoverySplitStage: 0
  };
};

/**
 * Builds a progression state for a newly selected management mode while preserving
 * the active recovery level (clamped to the new mode's configured max levels) and
 * the session High-Water Mark (runningProfit & maxRunningProfit) across mode switches.
 */
export const buildCarriedProgressionState = (
  config: ManagementConfig,
  carryOver: ProgressionCarryOver,
  positionCount?: number,
  overrideInitialChip?: number
): Required<ProgressionState> => {
  const isBaccarat = config.gameTarget === GameType.BACCARAT;
  const N = positionCount || (isBaccarat ? 1 : 11);
  const initialChip = overrideInitialChip !== undefined
    ? overrideInitialChip
    : getOptimalChipSize(
        config.initialBet || (isBaccarat ? 1.00 : 0.10),
        N,
        isBaccarat,
        config.minBet,
        config.maxBet,
        config.minChip
      );
  const initialBet = safeRoundMoney(initialChip * N);
  const baseState = getInitialProgressionState(config, positionCount);
  baseState.sequenceBaseBet = initialBet;

  const levelsCount = clampManagementLevels(config.levels);
  const rawLevel = Math.max(0, Math.floor(Number(carryOver.level) || 0));
  const clampedLevel = Math.min(levelsCount, rawLevel);
  const runningProfit = safeRoundMoney(Number(carryOver.runningProfit) || 0);
  const maxRunningProfit = safeRoundMoney(Math.max(Number(carryOver.maxRunningProfit) || 0, runningProfit));
  const deficit = Math.max(0, safeRoundMoney(maxRunningProfit - runningProfit));
  const effectiveCycleLoss = deficit > 0.001
    ? deficit
    : Math.max(0, safeRoundMoney(Number(carryOver.cycleLoss) || 0));

  const state: Required<ProgressionState> = {
    ...baseState,
    runningProfit,
    maxRunningProfit,
    cycleLoss: effectiveCycleLoss,
    sequenceBaseBet: initialBet
  };

  if (config.evolvedManagementDna) {
    const effectiveDna =
      config.evolvedManagementDna.negativeCurve === 'flat_reset'
        ? { ...config.evolvedManagementDna, category: 'hybrid' as const, negativeCurve: 'surgical_kelly' as const }
        : config.evolvedManagementDna;
    const startingBankroll = (config as any).initialBalance && (config as any).initialBalance > 0
      ? (config as any).initialBalance
      : Math.max(1000, initialBet * 100);
    const dnaMin = Math.max(initialBet, config.minBet || 1);
    const targetProfit = config.targetProfit && config.targetProfit > 0 ? config.targetProfit : startingBankroll * 0.10;
    const stopLoss = config.stopLoss && config.stopLoss > 0 ? config.stopLoss : startingBankroll * 0.50;
    state.currentLevel = clampedLevel;
    state.consecutiveLosses = clampedLevel;
    state.systemUnits = Math.max(1, 1 + clampedLevel);
    state.recoverySplitStage = 0;
    const nextBet = computeDnaNextBet(
      effectiveDna,
      {
        currentBetSize: state.currentBetSize,
        currentLevel: clampedLevel,
        consecutiveWins: 0,
        consecutiveLosses: clampedLevel,
        runningProfit,
        maxRunningProfit,
        cycleLoss: effectiveCycleLoss,
        systemUnits: state.systemUnits,
        recoverySplitStage: 0
      },
      startingBankroll,
      targetProfit,
      stopLoss,
      dnaMin
    );
    state.currentBetSize = snapBetToRegisteredChips(nextBet, {
      isBaccarat,
      minChip: isBaccarat ? MIN_REGISTERED_BACCARAT_CHIP : initialChip,
      minBet: dnaMin,
      maxBet: config.maxBet,
      rounding: 'nearest'
    });
    return state;
  }

  if (clampedLevel === 0 && deficit <= 0.001) {
    if (!isNonFlatG0Config(config)) {
      state.currentBetSize = initialBet;
    } else if (
      config.mode === ManagementMode.KELLY_CRITERION ||
      config.mode === ManagementMode.APEX_KELLY_SOROS
    ) {
      const startingBankroll = (config as any).initialBalance && (config as any).initialBalance > 0
        ? (config as any).initialBalance
        : Math.max(1000, initialBet * 100);
      const bankrollVal = Math.max(initialBet, startingBankroll + runningProfit);
      state.currentBetSize = calculateKellyDynamicBet({
        bankrollVal,
        level: 0,
        deficit: 0,
        baseUnit: initialBet,
        isBaccarat,
        minChip: initialChip,
        minBet: Math.max(initialBet, config.minBet || 0),
        maxBet: config.maxBet
      }).bet;
    } else if (
      config.mode === ManagementMode.TITAN_HIBRIDO ||
      config.mode === ManagementMode.FENIX_HIBRIDO ||
      config.mode === ManagementMode.AGUIA_DUPLA
    ) {
      const startingBankroll = (config as any).initialBalance && (config as any).initialBalance > 0
        ? (config as any).initialBalance
        : Math.max(1000, initialBet * 100);
      state.currentBetSize = getHybridTwoPctUnit({
        startingBankroll,
        initialBet,
        initialChip,
        isBaccarat,
        config
      });
    } else if (config.mode === ManagementMode.RELAMPAGO_HIBRIDO) {
      const startingBankroll = (config as any).initialBalance && (config as any).initialBalance > 0
        ? (config as any).initialBalance
        : Math.max(1000, initialBet * 100);
      state.currentBetSize = getHybridPctUnit({
        pct: 0.015,
        startingBankroll,
        initialBet,
        initialChip,
        isBaccarat,
        config
      });
    }
    return state;
  }

  let currentBet = initialBet;
  switch (config.mode) {
    case ManagementMode.MARTINGALE:
      state.currentLevel = clampedLevel;
      currentBet = initialBet * Math.pow(2, clampedLevel);
      break;

    case ManagementMode.SOROS: {
      if (deficit > 0.001) {
        const startingBankroll = (config as any).initialBalance && (config as any).initialBalance > 0
          ? (config as any).initialBalance
          : Math.max(1000, initialBet * 100);
        const effPayout = isBaccarat ? 0.95 : 1;
        const brake = clampedLevel >= 3 ? 0.70 : 1.0;
        const minRecoveryFloor = initialBet + (isBaccarat ? MIN_REGISTERED_BACCARAT_CHIP : initialChip);
        state.currentLevel = Math.max(1, clampedLevel);
        state.consecutiveLosses = Math.max(1, clampedLevel);
        currentBet = clampHybridShieldedBet({
          rawBet: Math.max(minRecoveryFloor, Math.ceil(((deficit * brake) / effPayout) + initialBet * 0.50)),
          maxBankrollPct: 0.24,
          startingBankroll,
          runningProfit,
          initialBet,
          initialChip,
          isBaccarat,
          config
        });
      } else {
        const sorosLvl = levelsCount > 0 ? Math.min(clampedLevel, levelsCount - 1) : 0;
        state.currentLevel = sorosLvl;
        currentBet = initialBet * Math.pow(2, sorosLvl);
      }
      break;
    }

    case ManagementMode.REVERSE_MARTINGALE: {
      if (deficit > 0.001) {
        const startingBankroll = (config as any).initialBalance && (config as any).initialBalance > 0
          ? (config as any).initialBalance
          : Math.max(1000, initialBet * 100);
        const fibLvl = Math.max(1, clampedLevel);
        const brake = fibLvl >= 3 ? 0.72 : 1.0;
        const minRecoveryFloor = initialBet + (isBaccarat ? MIN_REGISTERED_BACCARAT_CHIP : initialChip);
        const fibUnit = CACHED_FIB_SEQ[Math.min(CACHED_FIB_SEQ.length - 1, fibLvl + 1)] || 2;
        state.currentLevel = fibLvl;
        state.fibIndex = fibLvl;
        state.consecutiveLosses = fibLvl;
        currentBet = clampHybridShieldedBet({
          rawBet: Math.max(minRecoveryFloor, initialBet * fibUnit * brake),
          maxBankrollPct: 0.22,
          startingBankroll,
          runningProfit,
          initialBet,
          initialChip,
          isBaccarat,
          config
        });
      } else {
        const revLvl = levelsCount > 0 ? Math.min(clampedLevel, levelsCount - 1) : 0;
        state.currentLevel = revLvl;
        state.consecutiveWins = revLvl;
        currentBet = initialBet * Math.pow(2, revLvl);
      }
      break;
    }

    case ManagementMode.SYSTEM_1326: {
      if (deficit > 0.001) {
        const startingBankroll = (config as any).initialBalance && (config as any).initialBalance > 0
          ? (config as any).initialBalance
          : Math.max(1000, initialBet * 100);
        const effPayout = isBaccarat ? 0.95 : 1;
        const brake = clampedLevel >= 2 ? 0.68 : 1.0;
        const minRecoveryFloor = initialBet + (isBaccarat ? MIN_REGISTERED_BACCARAT_CHIP : initialChip);
        state.currentLevel = Math.max(1, clampedLevel);
        state.consecutiveLosses = Math.max(1, clampedLevel);
        currentBet = clampHybridShieldedBet({
          rawBet: Math.max(minRecoveryFloor, Math.ceil(((deficit * brake) / effPayout) + initialBet * 0.45)),
          maxBankrollPct: 0.24,
          startingBankroll,
          runningProfit,
          initialBet,
          initialChip,
          isBaccarat,
          config
        });
      } else {
        const cycle = [1, 3, 2, 6];
        const maxStep = Math.min(3, levelsCount);
        const sLvl = Math.min(clampedLevel, maxStep);
        state.currentLevel = sLvl;
        state.consecutiveWins = sLvl;
        currentBet = initialBet * (cycle[sLvl] || 1);
      }
      break;
    }

    case ManagementMode.FIBONACCI:
      state.currentLevel = clampedLevel;
      state.fibIndex = clampedLevel;
      currentBet = initialBet * (CACHED_FIB_SEQ[clampedLevel] || 1);
      break;

    case ManagementMode.D_ALEMBERT:
    case ManagementMode.SISTEMA_2_GANHOS:
    case ManagementMode.NIVEL_FIXO_RECUPERACAO:
      state.currentLevel = clampedLevel;
      currentBet = initialBet * (1 + clampedLevel);
      break;

    case ManagementMode.CYCLIC: {
      const cycle = [1, 2, 4, 8, 16];
      state.currentLevel = clampedLevel;
      currentBet = initialBet * (cycle[clampedLevel % cycle.length] || 1);
      break;
    }

    case ManagementMode.SISTEMA_2U_REC1:
      state.currentLevel = clampedLevel;
      state.systemUnits = 1 + 2 * clampedLevel;
      currentBet = initialBet * state.systemUnits;
      break;

    case ManagementMode.OSCARS_GRIND: {
      if (deficit > 0.001) {
        const startingBankroll = (config as any).initialBalance && (config as any).initialBalance > 0
          ? (config as any).initialBalance
          : Math.max(1000, initialBet * 100);
        const effPayout = isBaccarat ? 0.95 : 1;
        const brake = clampedLevel >= 3 ? 0.72 : 1.0;
        const minRecoveryFloor = initialBet + (isBaccarat ? MIN_REGISTERED_BACCARAT_CHIP : initialChip);
        state.currentLevel = Math.max(1, clampedLevel);
        state.consecutiveLosses = Math.max(1, clampedLevel);
        state.cycleProfit = -deficit;
        currentBet = clampHybridShieldedBet({
          rawBet: Math.max(minRecoveryFloor, Math.ceil(((deficit * brake) / effPayout) + initialBet * 0.50)),
          maxBankrollPct: 0.24,
          startingBankroll,
          runningProfit,
          initialBet,
          initialChip,
          isBaccarat,
          config
        });
      } else {
        const maxPos = Math.max(0, Math.min(3, levelsCount));
        const oLvl = Math.min(clampedLevel, maxPos);
        state.currentLevel = oLvl;
        state.consecutiveWins = oLvl;
        state.cycleProfit = 0;
        currentBet = initialBet * (1 + oLvl);
      }
      break;
    }

    case ManagementMode.LABOUCHERE: {
      const labSeq = (config.customLabouchereSequence && config.customLabouchereSequence.length > 0)
        ? config.customLabouchereSequence.map(v => safeRoundMoney(v * initialBet))
        : [initialBet, safeRoundMoney(initialBet * 2), safeRoundMoney(initialBet * 3)];
      const list = [...labSeq];
      for (let i = 0; i < clampedLevel; i++) {
        const stepBet = list.length === 1 ? list[0] : safeRoundMoney(list[0] + list[list.length - 1]);
        list.push(stepBet);
      }
      state.labouchereList = list;
      state.labouchereLossSteps = clampedLevel;
      state.currentLevel = clampedLevel;
      currentBet = list.length === 1 ? list[0] : safeRoundMoney(list[0] + list[list.length - 1]);
      break;
    }

    case ManagementMode.KELLY_CRITERION: {
      const startingBankroll = (config as any).initialBalance && (config as any).initialBalance > 0
        ? (config as any).initialBalance
        : Math.max(1000, initialBet * 100);
      const bankrollVal = Math.max(initialBet, startingBankroll + runningProfit);
      state.currentLevel = clampedLevel;
      currentBet = calculateKellyDynamicBet({
        bankrollVal,
        level: clampedLevel,
        deficit: effectiveCycleLoss,
        baseUnit: initialBet,
        isBaccarat,
        minChip: initialChip,
        minBet: Math.max(initialBet, config.minBet || 0),
        maxBet: config.maxBet
      }).bet;
      break;
    }

    case ManagementMode.STAR_2_2:
      state.currentLevel = deficit > 0.001 ? Math.max(1, clampedLevel) : 0;
      currentBet = deficit > 0.001
        ? initialBet * (CACHED_STAR22_SEQ[state.currentLevel] || 2)
        : initialBet;
      break;

    case ManagementMode.STAR_2_0:
      state.currentLevel = deficit > 0.001 ? Math.max(1, clampedLevel) : 0;
      currentBet = deficit > 0.001
        ? initialBet * (CACHED_STAR20_SEQ[state.currentLevel] || 1)
        : initialBet;
      break;

    case ManagementMode.DUTCH: {
      const maxBlock = Math.floor(levelsCount / 3);
      const dutchLvl = Math.min(clampedLevel, maxBlock);
      state.currentLevel = dutchLvl;
      state.dutchBlockRounds = 0;
      state.dutchBlockProfit = 0;
      currentBet = initialBet * (1 + dutchLvl * 2);
      break;
    }

    case ManagementMode.PADOVAN:
      state.currentLevel = clampedLevel;
      currentBet = initialBet * (CACHED_PADOVAN_SEQ[clampedLevel] || 1);
      break;

    case ManagementMode.OSCAR_GRID_ULTIMATE: {
      const oscarLvl = Math.max(1, Math.min(100, Math.min(levelsCount, clampedLevel) + 1));
      state.currentLevel = oscarLvl - 1;
      const safeUnit = initialBet > 0 ? initialBet : 1;
      state.cycleUnitsBalance = deficit > 0.001 ? roundUnits(-deficit / safeUnit) : 0;
      state.cycleProfit = -deficit;
      const minRecoveryFloor = deficit > 0.001
        ? initialBet + (isBaccarat ? MIN_REGISTERED_BACCARAT_CHIP : initialChip)
        : initialBet;
      currentBet = Math.max(minRecoveryFloor, initialBet * getOscarGridUnitsForLevel(oscarLvl));
      break;
    }

    case ManagementMode.TITAN_HIBRIDO: {
      const startingBankroll = (config as any).initialBalance && (config as any).initialBalance > 0
        ? (config as any).initialBalance
        : Math.max(1000, initialBet * 100);
      const unit2 = getHybridTwoPctUnit({ startingBankroll, initialBet, initialChip, isBaccarat, config });
      state.currentLevel = clampedLevel;
      state.consecutiveLosses = clampedLevel;
      const frac = clampedLevel >= 3 ? 0.65 : (clampedLevel === 2 ? 0.85 : 1.0);
      const rawRec = Math.ceil((Math.max(effectiveCycleLoss, deficit) * frac + unit2) / 0.95);
      currentBet = clampHybridShieldedBet({
        rawBet: rawRec,
        maxBankrollPct: 0.26,
        startingBankroll,
        runningProfit,
        initialBet,
        initialChip,
        isBaccarat,
        config
      });
      break;
    }

    case ManagementMode.APEX_KELLY_SOROS: {
      const startingBankroll = (config as any).initialBalance && (config as any).initialBalance > 0
        ? (config as any).initialBalance
        : Math.max(1000, initialBet * 100);
      const bankrollVal = Math.max(initialBet, startingBankroll + runningProfit);
      state.currentLevel = clampedLevel;
      state.consecutiveLosses = clampedLevel;
      const kellyRaw = calculateKellyDynamicBet({
        bankrollVal,
        level: Math.max(1, clampedLevel),
        deficit: Math.max(effectiveCycleLoss, deficit),
        baseUnit: initialBet,
        isBaccarat,
        minChip: initialChip,
        minBet: Math.max(initialBet, config.minBet || 0),
        maxBet: config.maxBet
      }).bet;
      currentBet = clampHybridShieldedBet({
        rawBet: kellyRaw,
        maxBankrollPct: 0.30,
        startingBankroll,
        runningProfit,
        initialBet,
        initialChip,
        isBaccarat,
        config
      });
      break;
    }

    case ManagementMode.SOBERANO_HIBRIDO: {
      const startingBankroll = (config as any).initialBalance && (config as any).initialBalance > 0
        ? (config as any).initialBalance
        : Math.max(1000, initialBet * 100);
      const oscarLvl = Math.max(1, Math.min(100, Math.min(levelsCount, clampedLevel) + 1));
      state.currentLevel = oscarLvl - 1;
      const safeUnit = initialBet > 0 ? initialBet : 1;
      state.cycleUnitsBalance = deficit > 0.001 ? roundUnits(-deficit / safeUnit) : 0;
      state.cycleProfit = -deficit;
      const minRecoveryFloor = deficit > 0.001
        ? initialBet + (isBaccarat ? MIN_REGISTERED_BACCARAT_CHIP : initialChip)
        : initialBet;
      currentBet = clampHybridShieldedBet({
        rawBet: Math.max(minRecoveryFloor, initialBet * getOscarGridUnitsForLevel(oscarLvl)),
        maxBankrollPct: 0.25,
        startingBankroll,
        runningProfit,
        initialBet,
        initialChip,
        isBaccarat,
        config
      });
      break;
    }

    case ManagementMode.RELAMPAGO_HIBRIDO: {
      const startingBankroll = (config as any).initialBalance && (config as any).initialBalance > 0
        ? (config as any).initialBalance
        : Math.max(1000, initialBet * 100);
      const unit15 = getHybridPctUnit({ pct: 0.015, startingBankroll, initialBet, initialChip, isBaccarat, config });
      const fibIdx = Math.min(CACHED_FIB_SEQ.length - 1, Math.max(0, clampedLevel));
      state.currentLevel = clampedLevel;
      state.fibIndex = fibIdx;
      state.consecutiveLosses = clampedLevel;
      currentBet = clampHybridShieldedBet({
        rawBet: unit15 * (CACHED_FIB_SEQ[fibIdx] || 1),
        maxBankrollPct: 0.22,
        startingBankroll,
        runningProfit,
        initialBet,
        initialChip,
        isBaccarat,
        config
      });
      break;
    }

    case ManagementMode.FENIX_HIBRIDO: {
      const startingBankroll = (config as any).initialBalance && (config as any).initialBalance > 0
        ? (config as any).initialBalance
        : Math.max(1000, initialBet * 100);
      const unit2 = getHybridTwoPctUnit({ startingBankroll, initialBet, initialChip, isBaccarat, config });
      state.currentLevel = clampedLevel;
      state.consecutiveLosses = clampedLevel;
      const frac = clampedLevel >= 2 ? 0.72 : 0.95;
      const rawRec = Math.ceil((Math.max(effectiveCycleLoss, deficit) * frac + unit2 * 0.5) / 0.95);
      currentBet = clampHybridShieldedBet({
        rawBet: rawRec,
        maxBankrollPct: 0.24,
        startingBankroll,
        runningProfit,
        initialBet,
        initialChip,
        isBaccarat,
        config
      });
      break;
    }

    case ManagementMode.AGUIA_DUPLA: {
      const startingBankroll = (config as any).initialBalance && (config as any).initialBalance > 0
        ? (config as any).initialBalance
        : Math.max(1000, initialBet * 100);
      const unit2 = getHybridTwoPctUnit({ startingBankroll, initialBet, initialChip, isBaccarat, config });
      state.currentLevel = clampedLevel;
      state.consecutiveLosses = clampedLevel;
      state.recoverySplitStage = 0;
      const rawSplit = Math.max(unit2, Math.ceil((Math.max(effectiveCycleLoss, deficit) * 0.55 + unit2 * 0.25) / 0.95));
      currentBet = clampHybridShieldedBet({
        rawBet: rawSplit,
        maxBankrollPct: 0.22,
        startingBankroll,
        runningProfit,
        initialBet,
        initialChip,
        isBaccarat,
        config
      });
      break;
    }
  }

  const isDynamicChipMode =
    Boolean(config.evolvedManagementDna) ||
    config.mode === ManagementMode.SOROS ||
    config.mode === ManagementMode.OSCARS_GRIND ||
    config.mode === ManagementMode.KELLY_CRITERION ||
    config.mode === ManagementMode.STAR_2_2 ||
    config.mode === ManagementMode.TITAN_HIBRIDO ||
    config.mode === ManagementMode.APEX_KELLY_SOROS ||
    config.mode === ManagementMode.SOBERANO_HIBRIDO ||
    config.mode === ManagementMode.RELAMPAGO_HIBRIDO ||
    config.mode === ManagementMode.FENIX_HIBRIDO ||
    config.mode === ManagementMode.AGUIA_DUPLA;
  const roundingUnit = (isBaccarat || N === 1) ? initialChip : initialBet;
  if (isBaccarat) {
    const snapStep = isDynamicChipMode ? MIN_REGISTERED_BACCARAT_CHIP : roundingUnit;
    if (Number.isFinite(currentBet) && snapStep > 0) {
      currentBet = Math.max(
        isDynamicChipMode ? MIN_REGISTERED_BACCARAT_CHIP : roundingUnit,
        Math.round((currentBet + 1e-9) / snapStep) * snapStep
      );
    }
    currentBet = snapBetToRegisteredChips(currentBet, {
      isBaccarat: true,
      minChip: MIN_REGISTERED_BACCARAT_CHIP,
      minBet: config.minBet,
      maxBet: config.maxBet,
      rounding: 'nearest'
    });
  } else {
    if (!isDynamicChipMode && Number.isFinite(currentBet) && roundingUnit > 0) {
      currentBet = Math.max(roundingUnit, Math.round(currentBet / roundingUnit) * roundingUnit);
    }
    if (config.minBet !== undefined && config.minBet > 0) {
      currentBet = Math.max(config.minBet, currentBet);
    }
    if (config.maxBet !== undefined && config.maxBet > 0) {
      currentBet = Math.min(config.maxBet, currentBet);
    }
  }
  state.currentBetSize = safeRoundMoney(currentBet);

  return state;
};

/**
 * Calculates the total cumulative loss across all configured Gale levels based on the starting conditions.
 */
export const calculateCumulativeGaleLoss = (
  config: ManagementConfig,
  initialBalance: number = 1000,
  positionCount?: number
): number => {
  const isBaccarat = config.gameTarget === GameType.BACCARAT;
  const baseChip = config.minChip && config.minChip > 0 ? config.minChip : (config.initialBet && config.initialBet > 0 ? config.initialBet : (isBaccarat ? 1.00 : 0.10));
  const optimalBaccaratChip = isBaccarat
    ? getOptimalChipSize(config.initialBet || 1.00, 1, true, config.minBet, config.maxBet, config.minChip)
    : baseChip;
  
  let N = 1;
  if (positionCount !== undefined && positionCount > 0) {
    N = positionCount;
  } else if (isBaccarat) {
    N = 1;
  } else if (config.initialBet && config.initialBet > baseChip) {
    N = Math.max(1, Math.round(config.initialBet / baseChip));
  } else {
    N = 24; // Default to 24 numbers for roulette coverage
  }

  const levelsCount = clampManagementLevels(config.levels);
  const fibSequence = CACHED_FIB_SEQ;
  const padovanSequence = CACHED_PADOVAN_SEQ;
  const star22Seq = CACHED_STAR22_SEQ;
  const star20Seq = CACHED_STAR20_SEQ;

  if (config.evolvedManagementDna) {
    const effectiveDna =
      config.evolvedManagementDna.negativeCurve === 'flat_reset'
        ? { ...config.evolvedManagementDna, category: 'hybrid' as const, negativeCurve: 'surgical_kelly' as const }
        : config.evolvedManagementDna;
    const unitChip = isBaccarat ? optimalBaccaratChip : baseChip;
    const minUnitBet = safeRoundMoney(unitChip * N);
    const startBal = initialBalance > 0 ? initialBalance : 1000;
    const targetProfit = config.targetProfit && config.targetProfit > 0 ? config.targetProfit : startBal * 0.10;
    // Never feed config.stopLoss recursively back into stepDnaRuntimeState, otherwise
    // repeated mode switches shrink autoStopLoss progressively down toward R$ 1 x levels.
    const simStopLoss = Math.max(startBal * 0.50, minUnitBet * (levelsCount + 2));
    const protUnits = getProtectionUnitsForConfig(config, isBaccarat);
    let dnaState = getInitialDnaRuntimeState(effectiveDna, startBal, Math.max(minUnitBet, config.minBet || 1));
    let totalDnaLoss = 0;
    for (let i = 0; i <= levelsCount; i++) {
      const stepMain = snapBetToRegisteredChips(dnaState.currentBetSize, {
        isBaccarat,
        minChip: isBaccarat ? MIN_REGISTERED_BACCARAT_CHIP : unitChip,
        minBet: Math.max(minUnitBet, config.minBet || 0),
        maxBet: config.maxBet,
        rounding: 'nearest'
      });
      const protBet = protUnits > 0
        ? (isBaccarat
            ? snapBetToRegisteredChips((stepMain / N) * protUnits, { isBaccarat: true, rounding: 'nearest' })
            : safeRoundMoney((stepMain / N) * protUnits))
        : 0;
      const totalStep = stepMain + protBet;
      totalDnaLoss += totalStep;
      dnaState = stepDnaRuntimeState(
        effectiveDna,
        dnaState,
        false,
        -totalStep,
        startBal,
        targetProfit,
        simStopLoss,
        Math.max(minUnitBet, config.minBet || 1),
        levelsCount
      );
    }
    return safeRoundMoney(totalDnaLoss);
  }

  // Positive progressions are permanently Hybrid: compute cumulative loss across their paired negative recovery leg from G1.
  if (
    config.mode === ManagementMode.SOROS ||
    config.mode === ManagementMode.REVERSE_MARTINGALE ||
    config.mode === ManagementMode.SYSTEM_1326 ||
    config.mode === ManagementMode.OSCARS_GRIND
  ) {
    const unitChip = isBaccarat ? optimalBaccaratChip : baseChip;
    const stepBase = safeRoundMoney(unitChip * N);
    const protUnits = getProtectionUnitsForConfig(config, isBaccarat);
    const startBal = initialBalance > 0 ? initialBalance : Math.max(1000, stepBase * 100);
    const minRecoveryStep = stepBase + (isBaccarat ? MIN_REGISTERED_BACCARAT_CHIP : unitChip);
    let simBal = startBal;
    let simDeficit = 0;
    let totalHybridPosLoss = 0;
    const fibSeq = generateFibonacciSequence(levelsCount + 3);
    const effPayout = isBaccarat ? 0.95 : 1;
    for (let i = 0; i <= levelsCount; i++) {
      let rawMain = stepBase;
      if (i > 0) {
        const maxCap = Math.max(stepBase, simBal * (config.mode === ManagementMode.REVERSE_MARTINGALE ? 0.22 : 0.24));
        if (config.mode === ManagementMode.REVERSE_MARTINGALE) {
          const brake = i >= 3 ? 0.72 : 1.0;
          rawMain = Math.min(maxCap, Math.max(minRecoveryStep, stepBase * (fibSeq[Math.min(fibSeq.length - 1, i + 1)] || 2) * brake));
        } else if (config.mode === ManagementMode.SYSTEM_1326) {
          const brake = i >= 2 ? 0.68 : 1.0;
          rawMain = Math.min(maxCap, Math.max(minRecoveryStep, Math.ceil(((simDeficit * brake) / effPayout) + stepBase * 0.45)));
        } else if (config.mode === ManagementMode.OSCARS_GRIND) {
          const brake = i >= 3 ? 0.72 : 1.0;
          rawMain = Math.min(maxCap, Math.max(minRecoveryStep, Math.ceil(((simDeficit * brake) / effPayout) + stepBase * 0.50)));
        } else {
          const brake = i >= 3 ? 0.70 : 1.0;
          rawMain = Math.min(maxCap, Math.max(minRecoveryStep, Math.ceil(((simDeficit * brake) / effPayout) + stepBase * 0.50)));
        }
      }
      const mainStep = snapBetToRegisteredChips(Math.max(stepBase, rawMain), {
        isBaccarat,
        minChip: isBaccarat ? MIN_REGISTERED_BACCARAT_CHIP : unitChip,
        minBet: Math.max(stepBase, config.minBet || 0),
        maxBet: config.maxBet,
        rounding: 'nearest'
      });
      const protectionBet = protUnits > 0
        ? (isBaccarat
            ? snapBetToRegisteredChips(mainStep * protUnits, { isBaccarat: true, rounding: 'nearest' })
            : safeRoundMoney(unitChip * protUnits))
        : 0;
      totalHybridPosLoss += mainStep + protectionBet;
      simDeficit += mainStep + protectionBet;
      simBal = Math.max(stepBase, simBal - (mainStep + protectionBet));
    }
    return safeRoundMoney(totalHybridPosLoss);
  }

  if (
    config.mode === ManagementMode.KELLY_CRITERION ||
    config.mode === ManagementMode.APEX_KELLY_SOROS
  ) {
    const unitChip = isBaccarat ? optimalBaccaratChip : baseChip;
    const minUnitBet = safeRoundMoney(unitChip * N);
    let simBal = initialBalance > 0 ? initialBalance : 1000;
    const protUnits = getProtectionUnitsForConfig(config, isBaccarat);
    let totalKellyLoss = 0;
    for (let i = 0; i <= levelsCount; i++) {
      const kellyMain = calculateKellyDynamicBet({
        bankrollVal: simBal,
        level: i,
        deficit: totalKellyLoss,
        baseUnit: minUnitBet,
        isBaccarat,
        minChip: unitChip,
        minBet: Math.max(minUnitBet, config.minBet || 0),
        maxBet: config.maxBet
      }).bet;
      const protBet = protUnits > 0
        ? (isBaccarat
            ? snapBetToRegisteredChips((kellyMain / N) * protUnits, { isBaccarat: true, rounding: 'nearest' })
            : safeRoundMoney((kellyMain / N) * protUnits))
        : 0;
      const totalStep = kellyMain + protBet;
      totalKellyLoss += totalStep;
      simBal = Math.max(minUnitBet, simBal - totalStep);
    }
    return safeRoundMoney(totalKellyLoss);
  }

  if (config.mode === ManagementMode.TITAN_HIBRIDO) {
    const unitChip = isBaccarat ? optimalBaccaratChip : baseChip;
    const minUnitBet = safeRoundMoney(unitChip * N);
    const startBal = initialBalance > 0 ? initialBalance : 1000;
    const unit2 = getHybridTwoPctUnit({
      startingBankroll: startBal,
      initialBet: minUnitBet,
      initialChip: unitChip,
      isBaccarat,
      config
    });
    const protUnits = getProtectionUnitsForConfig(config, isBaccarat);
    let simBal = startBal;
    let totalTitanLoss = 0;
    for (let i = 0; i <= levelsCount; i++) {
      let stepMain = unit2;
      if (i > 0) {
        const frac = i >= 3 ? 0.65 : (i === 2 ? 0.85 : 1.0);
        const rawRec = Math.ceil((totalTitanLoss * frac + unit2) / 0.95);
        const maxShareBet = Math.max(minUnitBet, isBaccarat ? Math.floor(simBal * 0.26) : safeRoundMoney(simBal * 0.26));
        stepMain = snapBetToRegisteredChips(Math.min(rawRec, maxShareBet), {
          isBaccarat,
          minChip: isBaccarat ? MIN_REGISTERED_BACCARAT_CHIP : unitChip,
          minBet: Math.max(minUnitBet, config.minBet || 0),
          maxBet: config.maxBet ? Math.min(config.maxBet, maxShareBet) : maxShareBet,
          rounding: 'nearest'
        });
      }
      const protBet = protUnits > 0
        ? (isBaccarat
            ? snapBetToRegisteredChips((stepMain / N) * protUnits, { isBaccarat: true, rounding: 'nearest' })
            : safeRoundMoney((stepMain / N) * protUnits))
        : 0;
      const totalStep = stepMain + protBet;
      totalTitanLoss += totalStep;
      simBal = Math.max(minUnitBet, simBal - totalStep);
    }
    return safeRoundMoney(totalTitanLoss);
  }

  if (
    config.mode === ManagementMode.RELAMPAGO_HIBRIDO ||
    config.mode === ManagementMode.FENIX_HIBRIDO ||
    config.mode === ManagementMode.AGUIA_DUPLA
  ) {
    const unitChip = isBaccarat ? optimalBaccaratChip : baseChip;
    const minUnitBet = safeRoundMoney(unitChip * N);
    const startBal = initialBalance > 0 ? initialBalance : 1000;
    const basePct = config.mode === ManagementMode.RELAMPAGO_HIBRIDO ? 0.015 : 0.02;
    const maxPct = config.mode === ManagementMode.FENIX_HIBRIDO ? 0.24 : 0.22;
    const unitBase = getHybridPctUnit({
      pct: basePct,
      startingBankroll: startBal,
      initialBet: minUnitBet,
      initialChip: unitChip,
      isBaccarat,
      config
    });
    const protUnits = getProtectionUnitsForConfig(config, isBaccarat);
    let simBal = startBal;
    let totalHybridLoss = 0;
    for (let i = 0; i <= levelsCount; i++) {
      let rawMain = unitBase;
      if (i > 0) {
        if (config.mode === ManagementMode.RELAMPAGO_HIBRIDO) {
          rawMain = unitBase * (fibSequence[Math.min(i, fibSequence.length - 1)] || 1);
        } else if (config.mode === ManagementMode.FENIX_HIBRIDO) {
          const frac = i >= 2 ? 0.72 : 0.95;
          rawMain = Math.ceil((totalHybridLoss * frac + unitBase * 0.5) / 0.95);
        } else {
          rawMain = Math.max(unitBase, Math.ceil((totalHybridLoss * 0.55 + unitBase * 0.25) / 0.95));
        }
      }
      const maxShareBet = Math.max(minUnitBet, isBaccarat ? Math.floor(simBal * maxPct) : safeRoundMoney(simBal * maxPct));
      const stepMain = snapBetToRegisteredChips(Math.min(rawMain, maxShareBet), {
        isBaccarat,
        minChip: isBaccarat ? MIN_REGISTERED_BACCARAT_CHIP : unitChip,
        minBet: Math.max(minUnitBet, config.minBet || 0),
        maxBet: config.maxBet ? Math.min(config.maxBet, maxShareBet) : maxShareBet,
        rounding: 'nearest'
      });
      const protBet = protUnits > 0
        ? (isBaccarat
            ? snapBetToRegisteredChips((stepMain / N) * protUnits, { isBaccarat: true, rounding: 'nearest' })
            : safeRoundMoney((stepMain / N) * protUnits))
        : 0;
      const totalStep = stepMain + protBet;
      totalHybridLoss += totalStep;
      simBal = Math.max(minUnitBet, simBal - totalStep);
    }
    return safeRoundMoney(totalHybridLoss);
  }

  let totalInvested = 0;
  let labList = (config.customLabouchereSequence && config.customLabouchereSequence.length > 0)
    ? [...config.customLabouchereSequence]
    : [1, 2, 3];

  const effectiveBaseUnit = isBaccarat ? optimalBaccaratChip : baseChip;

  // Sum from level 0 (Base Entry) up to levelsCount (Gales)
  for (let i = 0; i <= levelsCount; i++) {
    let units = 1.0;

    switch (config.mode) {
      case ManagementMode.MARTINGALE:
        units = Math.pow(2, i);
        break;
      case ManagementMode.FIBONACCI:
        units = fibSequence[i] || fibSequence[fibSequence.length - 1];
        break;
      case ManagementMode.CYCLIC: {
        const cycle = [1, 2, 4, 8, 16];
        units = cycle[i % cycle.length] || 1;
        break;
      }
      case ManagementMode.SISTEMA_2_GANHOS:
      case ManagementMode.D_ALEMBERT:
      case ManagementMode.NIVEL_FIXO_RECUPERACAO:
        units = 1 + i;
        break;
      case ManagementMode.SISTEMA_2U_REC1:
        units = 1 + 2 * i;
        break;
      case ManagementMode.STAR_2_2:
        units = star22Seq[i] || star22Seq[star22Seq.length - 1];
        break;
      case ManagementMode.STAR_2_0:
        units = star20Seq[i] || star20Seq[star20Seq.length - 1];
        break;
      case ManagementMode.DUTCH: {
        const dutchIdx = Math.floor(i / 3);
        units = 1 + dutchIdx * 2;
        break;
      }
      case ManagementMode.PADOVAN:
        units = padovanSequence[i] || padovanSequence[padovanSequence.length - 1];
        break;
      case ManagementMode.OSCAR_GRID_ULTIMATE:
      case ManagementMode.SOBERANO_HIBRIDO:
        units = getOscarGridUnitsForLevel(i + 1);
        break;
      case ManagementMode.LABOUCHERE: {
        if (labList.length === 0) labList = [1, 2, 3];
        units = labList.length === 1 ? labList[0] : labList[0] + labList[labList.length - 1];
        labList.push(units);
        break;
      }
      default:
        units = 1 + i;
        break;
    }

    const levelChipValue = safeRoundMoney(effectiveBaseUnit * units);
    let mainBet = safeRoundMoney(levelChipValue * N);

    if (config.minBet !== undefined && config.minBet > 0) {
      mainBet = Math.max(config.minBet, mainBet);
    }
    if (config.maxBet !== undefined && config.maxBet > 0) {
      mainBet = Math.min(config.maxBet, mainBet);
    }

    const protUnits = getProtectionUnitsForConfig(config, isBaccarat);
    const protectionBet = protUnits > 0
      ? (isBaccarat
          ? snapBetToRegisteredChips(levelChipValue * protUnits, { isBaccarat: true, rounding: 'nearest' })
          : safeRoundMoney(levelChipValue * protUnits))
      : 0;

    const totalStepBet = mainBet + protectionBet;
    totalInvested += totalStepBet;
  }

  return safeRoundMoney(totalInvested);
};

/**
 * Computes the highest progression level (0..100) whose cumulative Stop Loss
 * fits within `bankrollShare` (default 0.5 = 50%) of `currentBalance`.
 * Applies uniformly across all 18 management modes.
 */
export const calculateMaxLevelsForBankrollShare = (
  config: ManagementConfig,
  currentBalance: number,
  bankrollShare: number = 0.5,
  positionCount?: number
): number => {
  const safeBalance = Number.isFinite(currentBalance) && currentBalance > 0 ? currentBalance : 0;
  if (safeBalance <= 0) return 0;

  const safeShare = Number.isFinite(bankrollShare) && bankrollShare > 0 ? bankrollShare : 0.5;
  const maxAllowedLoss = safeRoundMoney(safeBalance * safeShare);
  let bestLevel = 0;

  for (let lvl = 0; lvl <= MAX_MANAGEMENT_LEVELS; lvl++) {
    const cumulativeLoss = calculateCumulativeGaleLoss(
      { ...config, levels: lvl },
      safeBalance,
      positionCount
    );
    if (cumulativeLoss <= maxAllowedLoss + 1e-6) {
      bestLevel = lvl;
    } else {
      break;
    }
  }

  return bestLevel;
};

export interface ManagementLevelSummary {
  levelsCount: number;
  levelLabel: string;
  stopLossLabel: string;
  levelBet: number;
  cumulativeStopLoss: number;
}

export const getManagementLevelSummary = (
  config: ManagementConfig,
  initialBalance: number = 1000,
  positionCount?: number
): ManagementLevelSummary => {
  const isBaccarat = config.gameTarget === GameType.BACCARAT;
  const baseChip = config.minChip && config.minChip > 0
    ? config.minChip
    : (config.initialBet && config.initialBet > 0 ? config.initialBet : (isBaccarat ? 1.00 : 0.10));
  const optimalBaccaratChip = isBaccarat
    ? getOptimalChipSize(config.initialBet || 1.00, 1, true, config.minBet, config.maxBet, config.minChip)
    : baseChip;
  const effectiveBaseUnit = isBaccarat ? optimalBaccaratChip : baseChip;

  let N = 1;
  if (positionCount !== undefined && positionCount > 0) {
    N = positionCount;
  } else if (isBaccarat) {
    N = 1;
  } else if (config.initialBet && config.initialBet > baseChip) {
    N = Math.max(1, Math.round(config.initialBet / baseChip));
  } else {
    N = 24;
  }

  const levelsCount = clampManagementLevels(config.levels);
  const cumulativeStopLoss = calculateCumulativeGaleLoss(config, initialBalance, positionCount);
  const protUnits = getProtectionUnitsForConfig(config, isBaccarat);

  const clampStepBet = (units: number): number => {
    const levelChipValue = safeRoundMoney(effectiveBaseUnit * units);
    let mainBet = safeRoundMoney(levelChipValue * N);
    if (config.minBet !== undefined && config.minBet > 0) mainBet = Math.max(config.minBet, mainBet);
    if (config.maxBet !== undefined && config.maxBet > 0) mainBet = Math.min(config.maxBet, mainBet);
    const protectionBet = protUnits > 0
      ? (isBaccarat
          ? snapBetToRegisteredChips(levelChipValue * protUnits, { isBaccarat: true, rounding: 'nearest' })
          : safeRoundMoney(levelChipValue * protUnits))
      : 0;
    return safeRoundMoney(mainBet + protectionBet);
  };

  if (config.evolvedManagementDna) {
    const effectiveDna =
      config.evolvedManagementDna.negativeCurve === 'flat_reset'
        ? { ...config.evolvedManagementDna, category: 'hybrid' as const, negativeCurve: 'surgical_kelly' as const }
        : config.evolvedManagementDna;
    const minUnitBet = safeRoundMoney(effectiveBaseUnit * N);
    const startBal = initialBalance > 0 ? initialBalance : 1000;
    const targetProfit = config.targetProfit && config.targetProfit > 0 ? config.targetProfit : startBal * 0.10;
    const simStopLoss = Math.max(startBal * 0.50, minUnitBet * (levelsCount + 2));
    let dnaState = getInitialDnaRuntimeState(effectiveDna, startBal, Math.max(minUnitBet, config.minBet || 1));
    let lastMain = dnaState.currentBetSize;
    let lastProt = 0;
    for (let i = 0; i <= levelsCount; i++) {
      lastMain = snapBetToRegisteredChips(dnaState.currentBetSize, {
        isBaccarat,
        minChip: isBaccarat ? MIN_REGISTERED_BACCARAT_CHIP : effectiveBaseUnit,
        minBet: Math.max(minUnitBet, config.minBet || 0),
        maxBet: config.maxBet,
        rounding: 'nearest'
      });
      lastProt = protUnits > 0
        ? (isBaccarat
            ? snapBetToRegisteredChips((lastMain / N) * protUnits, { isBaccarat: true, rounding: 'nearest' })
            : safeRoundMoney((lastMain / N) * protUnits))
        : 0;
      dnaState = stepDnaRuntimeState(
        effectiveDna,
        dnaState,
        false,
        -(lastMain + lastProt),
        startBal,
        targetProfit,
        simStopLoss,
        Math.max(minUnitBet, config.minBet || 1),
        levelsCount
      );
    }
    return {
      levelsCount,
      levelLabel: levelsCount > 0 ? `G${levelsCount}` : `${effectiveDna.baseUnitPct}%`,
      stopLossLabel: levelsCount > 0 ? `Stop Loss (Soma G0–G${levelsCount})` : 'Stop Loss (G0)',
      levelBet: safeRoundMoney(lastMain + lastProt),
      cumulativeStopLoss
    };
  }

  if (
    config.mode === ManagementMode.SOROS ||
    config.mode === ManagementMode.REVERSE_MARTINGALE ||
    config.mode === ManagementMode.SYSTEM_1326 ||
    config.mode === ManagementMode.OSCARS_GRIND
  ) {
    const minUnitBet = safeRoundMoney(effectiveBaseUnit * N);
    const startBal = initialBalance > 0 ? initialBalance : Math.max(1000, minUnitBet * 100);
    const minRecoveryStep = minUnitBet + (isBaccarat ? MIN_REGISTERED_BACCARAT_CHIP : effectiveBaseUnit);
    let simBal = startBal;
    let simDeficit = 0;
    let lastMain = minUnitBet;
    let lastProt = 0;
    const fibSeq = generateFibonacciSequence(levelsCount + 3);
    const effPayout = isBaccarat ? 0.95 : 1;
    for (let i = 0; i <= levelsCount; i++) {
      let rawMain = minUnitBet;
      if (i > 0) {
        const maxCap = Math.max(minUnitBet, simBal * (config.mode === ManagementMode.REVERSE_MARTINGALE ? 0.22 : 0.24));
        if (config.mode === ManagementMode.REVERSE_MARTINGALE) {
          const brake = i >= 3 ? 0.72 : 1.0;
          rawMain = Math.min(maxCap, Math.max(minRecoveryStep, minUnitBet * (fibSeq[Math.min(fibSeq.length - 1, i + 1)] || 2) * brake));
        } else if (config.mode === ManagementMode.SYSTEM_1326) {
          const brake = i >= 2 ? 0.68 : 1.0;
          rawMain = Math.min(maxCap, Math.max(minRecoveryStep, Math.ceil(((simDeficit * brake) / effPayout) + minUnitBet * 0.45)));
        } else if (config.mode === ManagementMode.OSCARS_GRIND) {
          const brake = i >= 3 ? 0.72 : 1.0;
          rawMain = Math.min(maxCap, Math.max(minRecoveryStep, Math.ceil(((simDeficit * brake) / effPayout) + minUnitBet * 0.50)));
        } else {
          const brake = i >= 3 ? 0.70 : 1.0;
          rawMain = Math.min(maxCap, Math.max(minRecoveryStep, Math.ceil(((simDeficit * brake) / effPayout) + minUnitBet * 0.50)));
        }
      }
      lastMain = snapBetToRegisteredChips(Math.max(minUnitBet, rawMain), {
        isBaccarat,
        minChip: isBaccarat ? MIN_REGISTERED_BACCARAT_CHIP : effectiveBaseUnit,
        minBet: Math.max(minUnitBet, config.minBet || 0),
        maxBet: config.maxBet,
        rounding: 'nearest'
      });
      lastProt = protUnits > 0
        ? (isBaccarat
            ? snapBetToRegisteredChips(lastMain * protUnits, { isBaccarat: true, rounding: 'nearest' })
            : safeRoundMoney(effectiveBaseUnit * protUnits))
        : 0;
      simDeficit += lastMain + lastProt;
      simBal = Math.max(minUnitBet, simBal - (lastMain + lastProt));
    }
    return {
      levelsCount,
      levelLabel: levelsCount > 0 ? `G${levelsCount}` : 'G0',
      stopLossLabel: levelsCount > 0 ? `Stop Loss (Híbrido G0–G${levelsCount})` : 'Stop Loss (Híbrido G0)',
      levelBet: safeRoundMoney(lastMain + lastProt),
      cumulativeStopLoss
    };
  }

  if (
    config.mode === ManagementMode.KELLY_CRITERION ||
    config.mode === ManagementMode.APEX_KELLY_SOROS
  ) {
    const minUnitBet = safeRoundMoney(effectiveBaseUnit * N);
    let simBal = initialBalance > 0 ? initialBalance : 1000;
    let simDeficit = 0;
    let lastKellyMain = minUnitBet;
    let lastProtBet = 0;
    for (let i = 0; i <= levelsCount; i++) {
      lastKellyMain = calculateKellyDynamicBet({
        bankrollVal: simBal,
        level: i,
        deficit: simDeficit,
        baseUnit: minUnitBet,
        isBaccarat,
        minChip: effectiveBaseUnit,
        minBet: Math.max(minUnitBet, config.minBet || 0),
        maxBet: config.maxBet
      }).bet;
      lastProtBet = protUnits > 0
        ? (isBaccarat
            ? snapBetToRegisteredChips((lastKellyMain / N) * protUnits, { isBaccarat: true, rounding: 'nearest' })
            : safeRoundMoney((lastKellyMain / N) * protUnits))
        : 0;
      const stepTotal = lastKellyMain + lastProtBet;
      simDeficit += stepTotal;
      simBal = Math.max(minUnitBet, simBal - stepTotal);
    }
    return {
      levelsCount,
      levelLabel: levelsCount > 0 ? `G${levelsCount}` : '2%',
      stopLossLabel: levelsCount > 0 ? `Stop Loss (Soma G0–G${levelsCount})` : 'Stop Loss (G0)',
      levelBet: safeRoundMoney(lastKellyMain + lastProtBet),
      cumulativeStopLoss
    };
  }

  if (config.mode === ManagementMode.TITAN_HIBRIDO) {
    const minUnitBet = safeRoundMoney(effectiveBaseUnit * N);
    const startBal = initialBalance > 0 ? initialBalance : 1000;
    const unit2 = getHybridTwoPctUnit({
      startingBankroll: startBal,
      initialBet: minUnitBet,
      initialChip: effectiveBaseUnit,
      isBaccarat,
      config
    });
    let simBal = startBal;
    let simDeficit = 0;
    let lastStepMain = unit2;
    let lastProtBet = 0;
    for (let i = 0; i <= levelsCount; i++) {
      if (i === 0) {
        lastStepMain = unit2;
      } else {
        const frac = i >= 3 ? 0.65 : (i === 2 ? 0.85 : 1.0);
        const rawRec = Math.ceil((simDeficit * frac + unit2) / 0.95);
        const maxShareBet = Math.max(minUnitBet, isBaccarat ? Math.floor(simBal * 0.26) : safeRoundMoney(simBal * 0.26));
        lastStepMain = snapBetToRegisteredChips(Math.min(rawRec, maxShareBet), {
          isBaccarat,
          minChip: isBaccarat ? MIN_REGISTERED_BACCARAT_CHIP : effectiveBaseUnit,
          minBet: Math.max(minUnitBet, config.minBet || 0),
          maxBet: config.maxBet ? Math.min(config.maxBet, maxShareBet) : maxShareBet,
          rounding: 'nearest'
        });
      }
      lastProtBet = protUnits > 0
        ? (isBaccarat
            ? snapBetToRegisteredChips((lastStepMain / N) * protUnits, { isBaccarat: true, rounding: 'nearest' })
            : safeRoundMoney((lastStepMain / N) * protUnits))
        : 0;
      const stepTotal = lastStepMain + lastProtBet;
      simDeficit += stepTotal;
      simBal = Math.max(minUnitBet, simBal - stepTotal);
    }
    return {
      levelsCount,
      levelLabel: levelsCount > 0 ? `G${levelsCount}` : '2%',
      stopLossLabel: levelsCount > 0 ? `Stop Loss (Soma G0–G${levelsCount})` : 'Stop Loss (G0)',
      levelBet: safeRoundMoney(lastStepMain + lastProtBet),
      cumulativeStopLoss
    };
  }

  if (
    config.mode === ManagementMode.RELAMPAGO_HIBRIDO ||
    config.mode === ManagementMode.FENIX_HIBRIDO ||
    config.mode === ManagementMode.AGUIA_DUPLA
  ) {
    const minUnitBet = safeRoundMoney(effectiveBaseUnit * N);
    const startBal = initialBalance > 0 ? initialBalance : 1000;
    const basePct = config.mode === ManagementMode.RELAMPAGO_HIBRIDO ? 0.015 : 0.02;
    const maxPct = config.mode === ManagementMode.FENIX_HIBRIDO ? 0.24 : 0.22;
    const unitBase = getHybridPctUnit({
      pct: basePct,
      startingBankroll: startBal,
      initialBet: minUnitBet,
      initialChip: effectiveBaseUnit,
      isBaccarat,
      config
    });
    let simBal = startBal;
    let simDeficit = 0;
    let lastStepMain = unitBase;
    let lastProtBet = 0;
    for (let i = 0; i <= levelsCount; i++) {
      let rawMain = unitBase;
      if (i > 0) {
        if (config.mode === ManagementMode.RELAMPAGO_HIBRIDO) {
          rawMain = unitBase * (CACHED_FIB_SEQ[Math.min(i, CACHED_FIB_SEQ.length - 1)] || 1);
        } else if (config.mode === ManagementMode.FENIX_HIBRIDO) {
          const frac = i >= 2 ? 0.72 : 0.95;
          rawMain = Math.ceil((simDeficit * frac + unitBase * 0.5) / 0.95);
        } else {
          rawMain = Math.max(unitBase, Math.ceil((simDeficit * 0.55 + unitBase * 0.25) / 0.95));
        }
      }
      const maxShareBet = Math.max(minUnitBet, isBaccarat ? Math.floor(simBal * maxPct) : safeRoundMoney(simBal * maxPct));
      lastStepMain = snapBetToRegisteredChips(Math.min(rawMain, maxShareBet), {
        isBaccarat,
        minChip: isBaccarat ? MIN_REGISTERED_BACCARAT_CHIP : effectiveBaseUnit,
        minBet: Math.max(minUnitBet, config.minBet || 0),
        maxBet: config.maxBet ? Math.min(config.maxBet, maxShareBet) : maxShareBet,
        rounding: 'nearest'
      });
      lastProtBet = protUnits > 0
        ? (isBaccarat
            ? snapBetToRegisteredChips((lastStepMain / N) * protUnits, { isBaccarat: true, rounding: 'nearest' })
            : safeRoundMoney((lastStepMain / N) * protUnits))
        : 0;
      const stepTotal = lastStepMain + lastProtBet;
      simDeficit += stepTotal;
      simBal = Math.max(minUnitBet, simBal - stepTotal);
    }
    return {
      levelsCount,
      levelLabel: levelsCount > 0 ? `G${levelsCount}` : (config.mode === ManagementMode.RELAMPAGO_HIBRIDO ? '1.5%' : '2%'),
      stopLossLabel: levelsCount > 0 ? `Stop Loss (Soma G0–G${levelsCount})` : 'Stop Loss (G0)',
      levelBet: safeRoundMoney(lastStepMain + lastProtBet),
      cumulativeStopLoss
    };
  }

  const fibSequence = CACHED_FIB_SEQ;
  const padovanSequence = CACHED_PADOVAN_SEQ;
  const star22Seq = CACHED_STAR22_SEQ;
  const star20Seq = CACHED_STAR20_SEQ;

  let units = 1;
  switch (config.mode) {
    case ManagementMode.MARTINGALE:
      units = Math.pow(2, levelsCount);
      break;
    case ManagementMode.FIBONACCI:
      units = fibSequence[levelsCount] || fibSequence[fibSequence.length - 1];
      break;
    case ManagementMode.CYCLIC: {
      const cycle = [1, 2, 4, 8, 16];
      units = cycle[levelsCount % cycle.length] || 1;
      break;
    }
    case ManagementMode.SISTEMA_2_GANHOS:
    case ManagementMode.D_ALEMBERT:
    case ManagementMode.NIVEL_FIXO_RECUPERACAO:
      units = 1 + levelsCount;
      break;
    case ManagementMode.SISTEMA_2U_REC1:
      units = 1 + 2 * levelsCount;
      break;
    case ManagementMode.STAR_2_2:
      units = star22Seq[levelsCount] || star22Seq[star22Seq.length - 1];
      break;
    case ManagementMode.STAR_2_0:
      units = star20Seq[levelsCount] || star20Seq[star20Seq.length - 1];
      break;
    case ManagementMode.DUTCH:
      units = 1 + Math.floor(levelsCount / 3) * 2;
      break;
    case ManagementMode.PADOVAN:
      units = padovanSequence[levelsCount] || padovanSequence[padovanSequence.length - 1];
      break;
    case ManagementMode.OSCAR_GRID_ULTIMATE:
    case ManagementMode.SOBERANO_HIBRIDO:
      units = getOscarGridUnitsForLevel(levelsCount + 1);
      break;
    case ManagementMode.LABOUCHERE: {
      let labList = (config.customLabouchereSequence && config.customLabouchereSequence.length > 0)
        ? [...config.customLabouchereSequence]
        : [1, 2, 3];
      for (let i = 0; i <= levelsCount; i++) {
        if (labList.length === 0) labList = [1, 2, 3];
        units = labList.length === 1 ? labList[0] : labList[0] + labList[labList.length - 1];
        labList.push(units);
      }
      break;
    }
    default:
      units = 1 + levelsCount;
      break;
  }

  return {
    levelsCount,
    levelLabel: `G${levelsCount}`,
    stopLossLabel: levelsCount > 0 ? `Stop Loss (Soma G0–G${levelsCount})` : 'Stop Loss (G0)',
    levelBet: clampStepBet(units),
    cumulativeStopLoss
  };
};

export const calculatePayoutRatioForEntry = (entry: string | undefined, sig?: any): number | undefined => {
  if (!entry && !sig) return undefined;
  const ent = String(entry || '').toLowerCase();

  // 1. Structured Bets (rules.bets) - applicable to any multi-bet strategy (e.g. Mesa Híbrida, 2 Dúzias, etc.)
  if (sig && sig.rules?.bets && Array.isArray(sig.rules.bets) && sig.rules.bets.length > 0) {
    const bets = sig.rules.bets;
    const totalCost = bets.reduce((acc: number, b: any) => acc + (b.amount || 1), 0);
    if (totalCost > 0) {
      // Helper to dynamically get return multiplier of a roulette bet type
      const getPayoutMultiplierForType = (type: string, target?: any): number => {
        const t = String(type).toLowerCase().trim();
        if (t === 'dozen' || t === 'coluna' || t === 'column' || t === 'dúzia' || t === 'duzia') return 3;
        if (t === 'line' || t === 'lines' || t === 'linha' || t === 'seisena' || t === 'double_street' || t === 'double_streets') return 6;
        if (t === 'street' || t === 'rua') return 12;
        if (t === 'corner' || t === 'canto') return 9;
        if (t === 'split' || t === 'dividida' || t === 'cavalo') return 18;
        if (t === 'number' || t === 'pleno') return 36;
        if (t === 'color' || t === 'even_chance' || t === 'par' || t === 'ímpar' || t === 'impar' || t === 'red' || t === 'black' || t === 'high' || t === 'low') return 2;
        
        // Multi handles dynamic array coverages
        if (t === 'multi' && Array.isArray(target)) {
          if (target.length === 6) return 6;    // Rua Dupla
          if (target.length === 12) return 3;   // Dúzia / Coluna
          if (target.length === 3) return 12;   // Rua
          if (target.length === 4) return 9;    // Canto
          if (target.length === 2) return 18;   // Split
          if (target.length === 1) return 36;   // Pleno
        }
        return 3; // Standard fallback
      };

      // In a balanced/hedged strategy, we evaluate the minimum net return profile across all bet spots
      const minNetProfit = bets.reduce((min: number, b: any) => {
        const mult = getPayoutMultiplierForType(b.type, b.target);
        const grossReturn = (b.amount || 1) * mult;
        const net = grossReturn - totalCost;
        return net < min ? net : min;
      }, Infinity);

      if (minNetProfit > 0 && minNetProfit !== Infinity) {
        return Math.max(0.1, Number((minNetProfit / totalCost).toFixed(4)));
      }
    }
  }

  // 2. Terminal / S84 / TPA84 / Angel84 / Plenos strategies
  const isTerminalOrPleno = 
    sig?.isRacetrack || 
    sig?.isTpa84 || 
    sig?.isAngel84 ||
    ent.includes('terminal') ||
    (sig?.patternName && String(sig.patternName).toLowerCase().includes('terminal')) ||
    (sig?.strategyId && String(sig.strategyId).toLowerCase().includes('s84')) ||
    (sig?.strategyId && String(sig.strategyId).toLowerCase().includes('angel84')) ||
    (sig?.strategyId && String(sig.strategyId).toLowerCase().includes('tpa84'));

  if (isTerminalOrPleno) {
    const N = sig?.entryNumbers?.length || sig?.unitsRequired || 11;
    if (N > 0 && N < 36) {
      return (36 - N) / N;
    }
  }

  // 3. Regional Sectors (European racetrack bets)
  const sector = detectRegionalSector(sig || entry);
  if (sector === 'VOISINS') return 1.0;
  if (sector === 'TIERS') return 2.0;
  if (sector === 'ORPHELINS') return 2.6;
  if (sector === 'ZERO_SPIEL') return 3.5;

  if (ent.includes('híbrida') || ent.includes('hybrid') || ent.includes('hibrida')) {
    return 0.5; // Direct fallback to 0.5 ratio
  }

  // 4. Double Dozens or Double Columns (covert 24 numbers -> 0.5 net profit ratio)
  if (
    ent.includes('2 dúzia') || ent.includes('2 duzia') || ent.includes('2 coluna') ||
    ent.includes('1ª e 2ª') || ent.includes('2ª e 3ª') || ent.includes('1ª e 3ª') ||
    ent.includes('1ª e 2ª coluna') || ent.includes('2ª e 3ª coluna') || ent.includes('1ª e 3ª coluna')
  ) {
    return 0.5;
  }

  // 5. Single Dozens and Columns (2:1 payoff)
  if (ent.includes('dúzia') || ent.includes('duzia') || ent.includes('coluna') || ent.includes('1-12') || ent.includes('13-24') || ent.includes('25-36')) {
    return 2.0;
  }

  // 6. Baccarat entries (Tie 8:1, Banker 0.95:1, Player 1:1)
  if (ent === 'tie' || ent === 'empate' || ent === 'tier' || ent === 't') {
    return 8.0;
  }
  if (ent === 'banker' || ent === 'banca' || ent === 'banqueiro' || ent === 'b') {
    return 0.95;
  }
  if (ent === 'player' || ent === 'jogador' || ent === 'p') {
    return 1.0;
  }

  // 7. 1:1 simple chances
  if (
    ent === 'odd' || ent === 'even' || ent === 'red' || ent === 'black' || ent === 'high' || ent === 'low' ||
    ent === 'ímpar' || ent === 'impar' || ent === 'par' || ent === 'vermelho' || ent === 'preto' || ent === 'maior' || ent === 'menor'
  ) {
    return 1.0;
  }

  // 8. General fallback for Plenos / Numbers list
  if (sig && sig.entryNumbers && Array.isArray(sig.entryNumbers) && sig.entryNumbers.length > 0 && isTerminalOrPleno) {
    const N = sig.entryNumbers.length;
    if (N > 0 && N < 36) {
      return (36 - N) / N;
    }
  }

  return undefined;
};

/**
 * Calculates the exact recovery bet based specifically on the 'total initial strategy entry value'
 * (the sum of all chips bet on entry) and the accumulated loss, ensuring the payout covers the total loss.
 */
export const calculateStrategyTotalRecoveryBet = (
  cycleLoss: number,
  positionCount: number,
  initialBet: number, // Total initial bet of the strategy (sum of all chips)
  step: number,       // Passed as minimum chip/step or initialChip
  isBaccarat: boolean,
  level: number = 1,
  targetPayoutRatio?: number
): number => {
  if (cycleLoss <= 0) return initialBet;

  const N = Math.max(1, positionCount);
  const initialChip = step > 0 ? step : 0.10;

  if (isBaccarat) {
    // Baccarat pays 1:1, so RequiredBet = cycleLoss + initialBet (desired profit)
    const requiredBet = cycleLoss + initialBet;
    return Math.max(initialBet, Math.ceil(requiredBet / initialChip) * initialChip);
  } else {
    // Determine payout ratio
    let payoutRatio = 1;
    if (targetPayoutRatio !== undefined) {
      payoutRatio = targetPayoutRatio;
    } else {
      payoutRatio = N < 36 ? (36 - N) / N : 1;
    }

    const requiredBet = (cycleLoss + initialBet) / payoutRatio;
    const rawTarget = Math.max(initialBet, requiredBet);
    return Number(rawTarget.toFixed(2));
  }
};

/**
 * Calculates the exact recommended bet size to recover previous losses,
 * completely independent of the selected strategy, based on the accumulated loss
 * and the number of chips (positionCount) covered by the current strategy.
 */
export const calculateRecoveryBet = (
  cycleLoss: number,
  positionCount: number,
  initialBet: number,
  step: number,
  isBaccarat: boolean,
  level: number = 1,
  targetPayoutRatio?: number
): number => {
  return calculateStrategyTotalRecoveryBet(cycleLoss, positionCount, initialBet, step, isBaccarat, level, targetPayoutRatio);
};

export const updateProgressionState = (
  state: Required<ProgressionState>,
  win: boolean | undefined,
  profit: number | undefined,
  config: ManagementConfig,
  positionCount?: number,
  overrideInitialChip?: number,
  targetPayoutRatio?: number
): Required<ProgressionState> => {
  const isBaccarat = config.gameTarget === GameType.BACCARAT;
  const N = positionCount || (isBaccarat ? 1 : 11);
  const initialChip = overrideInitialChip !== undefined
    ? overrideInitialChip
    : getOptimalChipSize(
        config.initialBet || (isBaccarat ? 1.00 : 0.10),
        N,
        isBaccarat,
        config.minBet,
        config.maxBet,
        config.minChip
      );
  const initialBet = safeRoundMoney(initialChip * N);
  const levelsCount = clampManagementLevels(config.levels);
  const fibSequence = CACHED_FIB_SEQ;
  const padovanSequence = CACHED_PADOVAN_SEQ;
  const star22Seq = CACHED_STAR22_SEQ;
  const star20Seq = CACHED_STAR20_SEQ;

  let currentBet = state.currentBetSize;
  let consecutiveWins = state.consecutiveWins;
  let currentLevel = state.currentLevel;
  let fibIndex = state.fibIndex;

  const prevBet = state.currentBetSize;
  const prevLevel = state.currentLevel || 0;
  const prevFibIndex = state.fibIndex || 0;
  const prevSystemUnits = state.systemUnits !== undefined && state.systemUnits >= 1 ? state.systemUnits : 1;
  const prevLabouchereLossSteps = state.labouchereLossSteps || 0;
  const prevConsecutiveWinsBefore = state.consecutiveWins || 0;
  const prevRunningProfit = Math.round((state.runningProfit || 0) * 100) / 100;
  const prevMaxRunningProfit = Math.round((state.maxRunningProfit || 0) * 100) / 100;

  const effectiveProfit = profit !== undefined
    ? profit
    : (win === true ? currentBet * (targetPayoutRatio ?? 1) : (win === false ? -currentBet : 0));

  let runningProfit = Math.round((prevRunningProfit + effectiveProfit) * 100) / 100;
  let maxRunningProfit = prevMaxRunningProfit;

  let sequenceBaseBet = state.sequenceBaseBet !== undefined && state.sequenceBaseBet > 0
    ? state.sequenceBaseBet
    : state.currentBetSize;
  if (state.currentLevel === 0 && (state.consecutiveWins || 0) === 0 && (state.dutchBlockRounds || 0) === 0) {
    sequenceBaseBet = state.currentBetSize > 0 ? state.currentBetSize : initialBet;
  }

  const getDefaultLabSequence = (baseUnit: number) =>
    (config.customLabouchereSequence && config.customLabouchereSequence.length > 0)
      ? config.customLabouchereSequence.map(v => safeRoundMoney(v * baseUnit))
      : [baseUnit, safeRoundMoney(baseUnit * 2), safeRoundMoney(baseUnit * 3)];

  let labouchereList = config.mode === ManagementMode.LABOUCHERE
    ? ((state.labouchereList && state.labouchereList.length > 0)
        ? [...state.labouchereList]
        : getDefaultLabSequence(sequenceBaseBet))
    : state.labouchereList;
  let cycleProfit = state.cycleProfit !== undefined ? state.cycleProfit : 0;
  let cycleLoss = state.cycleLoss !== undefined ? state.cycleLoss : 0;
  let systemUnits = prevSystemUnits;
  let dutchBlockRounds = state.dutchBlockRounds !== undefined ? state.dutchBlockRounds : 0;
  let dutchBlockProfit = state.dutchBlockProfit !== undefined ? state.dutchBlockProfit : 0;
  let labouchereLossSteps = prevLabouchereLossSteps;
  let cycleUnitsBalance = state.cycleUnitsBalance !== undefined ? state.cycleUnitsBalance : 0;
  const prevConsecutiveWins = state.consecutiveWins || 0;
  const prevConsecutiveLosses = state.consecutiveLosses || 0;
  let consecutiveLosses = prevConsecutiveLosses;
  let recoverySplitStage = state.recoverySplitStage || 0;

  if (runningProfit > maxRunningProfit) {
    maxRunningProfit = runningProfit;
  }

  // Session High-Water Mark (HWM): while runningProfit < maxRunningProfit,
  // a recovery cycle (prevLevel > 0) must NOT return to initial G0 on a Win.
  const wasBelowPeak = prevRunningProfit < prevMaxRunningProfit - 0.001;
  const isBelowPeak = runningProfit < maxRunningProfit - 0.001;
  const sessionDeficit = isBelowPeak ? Math.max(0, Math.round((maxRunningProfit - runningProfit) * 100) / 100) : 0;

  // Handle Tie / Push (bet refunded, no win and no loss)
  if (win === undefined || (effectiveProfit === 0 && isBaccarat)) {
    return {
      currentBetSize: currentBet,
      consecutiveWins,
      currentLevel,
      fibIndex,
      runningProfit,
      maxRunningProfit,
      labouchereList,
      cycleProfit,
      cycleLoss,
      sequenceBaseBet,
      systemUnits,
      dutchBlockRounds,
      dutchBlockProfit,
      labouchereLossSteps,
      cycleUnitsBalance,
      consecutiveLosses,
      recoverySplitStage
    };
  }

  consecutiveLosses = win === false ? prevConsecutiveLosses + 1 : 0;

  const lostAmount = win === false ? (effectiveProfit < 0 ? Math.abs(effectiveProfit) : currentBet) : 0;
  const wonAmount = win === true ? (effectiveProfit > 0 ? effectiveProfit : currentBet * (targetPayoutRatio ?? 1)) : 0;

  if (config.evolvedManagementDna) {
    const effectiveDna =
      config.evolvedManagementDna.negativeCurve === 'flat_reset'
        ? { ...config.evolvedManagementDna, category: 'hybrid' as const, negativeCurve: 'surgical_kelly' as const }
        : config.evolvedManagementDna;
    const startingBankroll = (config as any).initialBalance && (config as any).initialBalance > 0
      ? (config as any).initialBalance
      : Math.max(1000, initialBet * 100);
    const targetProfit = config.targetProfit && config.targetProfit > 0 ? config.targetProfit : startingBankroll * 0.10;
    const stopLoss = config.stopLoss && config.stopLoss > 0 ? config.stopLoss : startingBankroll * 0.50;
    const dnaMin = Math.max(initialBet, config.minBet || 1);
    const nextDna = stepDnaRuntimeState(
      effectiveDna,
      {
        currentBetSize: prevBet,
        currentLevel: prevLevel,
        consecutiveWins: prevConsecutiveWins,
        consecutiveLosses: prevConsecutiveLosses,
        runningProfit: prevRunningProfit,
        maxRunningProfit: prevMaxRunningProfit,
        cycleLoss,
        systemUnits: prevSystemUnits,
        recoverySplitStage
      },
      win === true,
      effectiveProfit,
      startingBankroll,
      targetProfit,
      stopLoss,
      dnaMin,
      Math.max(1, levelsCount || 10)
    );
    currentBet = nextDna.currentBetSize;
    currentLevel = nextDna.currentLevel;
    consecutiveWins = nextDna.consecutiveWins;
    consecutiveLosses = nextDna.consecutiveLosses;
    runningProfit = nextDna.runningProfit;
    maxRunningProfit = nextDna.maxRunningProfit;
    cycleLoss = nextDna.cycleLoss;
    systemUnits = nextDna.systemUnits;
    recoverySplitStage = nextDna.recoverySplitStage;
  }
  else if (config.mode === ManagementMode.MARTINGALE) {
    // Martingale with Session HWM Guard: returns to G0 on Win only when runningProfit >= maxRunningProfit.
    if (win === true) {
      if (isBelowPeak && prevLevel > 0) {
        currentLevel = Math.min(levelsCount, prevLevel);
        currentBet = initialBet * Math.pow(2, currentLevel);
        cycleLoss = sessionDeficit;
      } else {
        currentBet = initialBet;
        currentLevel = 0;
        cycleLoss = 0;
      }
      consecutiveWins = 0;
    } else {
      cycleLoss += lostAmount;
      currentLevel += 1;
      if (currentLevel > levelsCount) {
        if (config.keepAtMaxGale) {
          currentLevel = levelsCount;
          currentBet = initialBet * Math.pow(2, currentLevel);
        } else {
          currentLevel = 0;
          cycleLoss = 0;
          currentBet = initialBet;
        }
      } else {
        currentBet = initialBet * Math.pow(2, currentLevel);
      }
      consecutiveWins = 0;
    }
  }
  else if (config.mode === ManagementMode.SOROS) {
    // Soros Híbrido (permanente): acelera Soros no lucro/pico e aciona recuperação cirúrgica desde o 1º Loss.
    if (isBelowPeak && sessionDeficit > 0.01) {
      const startingBankroll = (config as any).initialBalance && (config as any).initialBalance > 0
        ? (config as any).initialBalance
        : Math.max(1000, initialBet * 100);
      const effPayout = Math.max(0.95, Number(targetPayoutRatio) || (isBaccarat ? 0.95 : 1));
      const minRecoveryFloor = initialBet + (isBaccarat ? MIN_REGISTERED_BACCARAT_CHIP : initialChip);
      if (win === false) {
        currentLevel = prevLevel + 1;
        if (currentLevel > levelsCount) {
          currentLevel = config.keepAtMaxGale ? levelsCount : 0;
        }
      } else {
        currentLevel = Math.max(1, prevLevel - 1);
      }
      if (currentLevel === 0 && !config.keepAtMaxGale && win === false) {
        currentBet = initialBet;
      } else {
        const brake = consecutiveLosses >= 3 ? 0.70 : 1.0;
        currentBet = clampHybridShieldedBet({
          rawBet: Math.max(minRecoveryFloor, Math.ceil(((sessionDeficit * brake) / effPayout) + initialBet * 0.50)),
          maxBankrollPct: 0.24,
          startingBankroll,
          runningProfit,
          initialBet,
          initialChip,
          isBaccarat,
          config
        });
      }
      consecutiveWins = 0;
      cycleLoss = sessionDeficit;
    } else {
      // Positive leg (at or above HWM peak): compound bet + profit on win; reset cleanly when peak is just recovered.
      if (win === true) {
        if (wasBelowPeak && !isBelowPeak) {
          currentBet = initialBet;
          currentLevel = 0;
        } else {
          currentLevel += 1;
          if (levelsCount === 0 || currentLevel >= levelsCount) {
            if ((config.keepAtMaxGale || isBelowPeak) && levelsCount > 0) {
              currentLevel = levelsCount - 1;
            } else {
              currentBet = initialBet;
              currentLevel = 0;
            }
          } else {
            currentBet = currentBet + wonAmount;
          }
        }
      } else {
        currentBet = initialBet;
        currentLevel = 0;
      }
      consecutiveWins = 0;
      cycleLoss = isBelowPeak ? sessionDeficit : 0;
    }
  }
  else if (config.mode === ManagementMode.REVERSE_MARTINGALE) {
    // Martingale Reverso Híbrido (permanente): Parlay 2x no lucro/pico + Fibonacci Suave (-2W) desde o 1º Loss (G1 = 2U).
    if (isBelowPeak && sessionDeficit > 0.01) {
      const startingBankroll = (config as any).initialBalance && (config as any).initialBalance > 0
        ? (config as any).initialBalance
        : Math.max(1000, initialBet * 100);
      const minRecoveryFloor = initialBet + (isBaccarat ? MIN_REGISTERED_BACCARAT_CHIP : initialChip);
      if (win === false) {
        fibIndex = (prevFibIndex || 0) + 1;
        if (fibIndex > levelsCount) {
          fibIndex = config.keepAtMaxGale ? levelsCount : 0;
        }
      } else {
        fibIndex = Math.max(1, (prevFibIndex || 1) - 2);
      }
      currentLevel = fibIndex;
      if (fibIndex === 0 && !config.keepAtMaxGale && win === false) {
        currentBet = initialBet;
      } else {
        const brake = consecutiveLosses >= 3 ? 0.72 : 1.0;
        // +1 shift so G1 = fib[2] = 2U, G2 = 3U, G3 = 5U*brake... (active recovery from 1st loss)
        const fibUnit = fibSequence[Math.min(fibSequence.length - 1, Math.max(1, fibIndex) + 1)] || 2;
        currentBet = clampHybridShieldedBet({
          rawBet: Math.max(minRecoveryFloor, sequenceBaseBet * fibUnit * brake),
          maxBankrollPct: 0.22,
          startingBankroll,
          runningProfit,
          initialBet,
          initialChip,
          isBaccarat,
          config
        });
      }
      consecutiveWins = 0;
      cycleLoss = sessionDeficit;
    } else {
      fibIndex = 0;
      if (win === true) {
        if (wasBelowPeak && !isBelowPeak) {
          currentBet = initialBet;
          consecutiveWins = 0;
          currentLevel = 0;
        } else {
          consecutiveWins += 1;
          if (levelsCount === 0 || consecutiveWins >= levelsCount) {
            if ((config.keepAtMaxGale || isBelowPeak) && levelsCount > 0) {
              currentLevel = levelsCount - 1;
              consecutiveWins = levelsCount - 1;
              currentBet = sequenceBaseBet * Math.pow(2, currentLevel);
            } else {
              currentBet = initialBet;
              consecutiveWins = 0;
              currentLevel = 0;
            }
          } else {
            currentLevel = consecutiveWins;
            currentBet = sequenceBaseBet * Math.pow(2, currentLevel);
          }
        }
      } else {
        currentBet = initialBet;
        consecutiveWins = 0;
        currentLevel = 0;
      }
      cycleLoss = isBelowPeak ? sessionDeficit : 0;
    }
  }
  else if (config.mode === ManagementMode.SYSTEM_1326) {
    // Sistema 1-3-2-6 Híbrido (permanente): ciclo [1, 3, 2, 6] no lucro/pico + recuperação cirúrgica desde o 1º Loss.
    if (isBelowPeak && sessionDeficit > 0.01) {
      const startingBankroll = (config as any).initialBalance && (config as any).initialBalance > 0
        ? (config as any).initialBalance
        : Math.max(1000, initialBet * 100);
      const effPayout = Math.max(0.95, Number(targetPayoutRatio) || (isBaccarat ? 0.95 : 1));
      const minRecoveryFloor = initialBet + (isBaccarat ? MIN_REGISTERED_BACCARAT_CHIP : initialChip);
      if (win === false) {
        currentLevel = prevLevel + 1;
        if (currentLevel > levelsCount) {
          currentLevel = config.keepAtMaxGale ? levelsCount : 0;
        }
      } else {
        currentLevel = Math.max(1, prevLevel - 1);
      }
      if (currentLevel === 0 && !config.keepAtMaxGale && win === false) {
        currentBet = initialBet;
      } else {
        const brake = consecutiveLosses >= 2 ? 0.68 : 1.0;
        currentBet = clampHybridShieldedBet({
          rawBet: Math.max(minRecoveryFloor, Math.ceil(((sessionDeficit * brake) / effPayout) + initialBet * 0.45)),
          maxBankrollPct: 0.24,
          startingBankroll,
          runningProfit,
          initialBet,
          initialChip,
          isBaccarat,
          config
        });
      }
      consecutiveWins = 0;
      cycleLoss = sessionDeficit;
    } else {
      const cycle = [1, 3, 2, 6];
      const maxStep = Math.min(3, levelsCount);
      if (win === true) {
        if (wasBelowPeak && !isBelowPeak) {
          consecutiveWins = 0;
          currentLevel = 0;
          currentBet = initialBet;
        } else {
          consecutiveWins += 1;
          if (maxStep === 0 || consecutiveWins > maxStep) {
            if ((config.keepAtMaxGale || isBelowPeak) && maxStep > 0) {
              consecutiveWins = maxStep;
              currentLevel = maxStep;
              currentBet = sequenceBaseBet * cycle[maxStep];
            } else {
              consecutiveWins = 0;
              currentLevel = 0;
              currentBet = initialBet;
            }
          } else {
            currentLevel = consecutiveWins;
            currentBet = sequenceBaseBet * cycle[consecutiveWins];
          }
        }
      } else {
        consecutiveWins = 0;
        currentLevel = 0;
        currentBet = initialBet;
      }
      cycleLoss = isBelowPeak ? sessionDeficit : 0;
    }
  }
  else if (config.mode === ManagementMode.FIBONACCI) {
    // Classic Fibonacci: +1 index on loss, -2 indices on win; HWM guard prevents returning to G0 while below peak.
    if (win === false) {
      cycleLoss += lostAmount;
      fibIndex = (fibIndex || 0) + 1;
      if (fibIndex > levelsCount) {
        if (config.keepAtMaxGale) {
          fibIndex = levelsCount;
        } else {
          fibIndex = 0;
          cycleLoss = 0;
        }
      }
    } else {
      cycleLoss = Math.max(0, cycleLoss - wonAmount);
      fibIndex = Math.max(0, (fibIndex || 0) - 2);
      if (fibIndex === 0) {
        if (isBelowPeak && prevLevel > 0) {
          fibIndex = Math.min(levelsCount, prevFibIndex > 0 ? prevFibIndex : prevLevel);
          cycleLoss = sessionDeficit;
        } else {
          cycleLoss = 0;
        }
      }
    }
    currentLevel = fibIndex;
    currentBet = (currentLevel === 0 ? initialBet : sequenceBaseBet) * (fibSequence[fibIndex] || 1);
    consecutiveWins = 0;
  }
  else if (config.mode === ManagementMode.D_ALEMBERT) {
    // Classic D'Alembert: +1U on loss, -1U on win; HWM guard prevents returning to G0 while below peak.
    if (win === false) {
      cycleLoss += lostAmount;
      currentLevel += 1;
      if (currentLevel > levelsCount) {
        if (config.keepAtMaxGale) {
          currentLevel = levelsCount;
        } else {
          currentLevel = 0;
          cycleLoss = 0;
        }
      }
    } else {
      cycleLoss = Math.max(0, cycleLoss - wonAmount);
      currentLevel = Math.max(0, currentLevel - 1);
      if (currentLevel === 0) {
        if (isBelowPeak && prevLevel > 0) {
          currentLevel = Math.min(levelsCount, prevLevel);
          cycleLoss = sessionDeficit;
        } else {
          cycleLoss = 0;
        }
      }
    }
    currentBet = (currentLevel === 0 ? initialBet : sequenceBaseBet) * (1 + currentLevel);
    consecutiveWins = 0;
  }
  else if (config.mode === ManagementMode.CYCLIC) {
    // Classic Cyclic: Advance through [1, 2, 4, 8, 16] on loss; HWM guard holds level on win until >= peak.
    const cycle = [1, 2, 4, 8, 16];
    if (win === false) {
      cycleLoss += lostAmount;
      currentLevel += 1;
      if (currentLevel > levelsCount) {
        if (config.keepAtMaxGale) {
          currentLevel = levelsCount;
          currentBet = sequenceBaseBet * (cycle[currentLevel % cycle.length] || 1);
        } else {
          currentLevel = 0;
          cycleLoss = 0;
          currentBet = initialBet;
        }
      } else {
        currentBet = sequenceBaseBet * (cycle[currentLevel % cycle.length] || 1);
      }
    } else {
      if (isBelowPeak && prevLevel > 0) {
        currentLevel = Math.min(levelsCount, prevLevel);
        cycleLoss = sessionDeficit;
        currentBet = sequenceBaseBet * (cycle[currentLevel % cycle.length] || 1);
      } else {
        currentLevel = 0;
        cycleLoss = 0;
        currentBet = initialBet;
      }
    }
    consecutiveWins = 0;
  }
  else if (config.mode === ManagementMode.SISTEMA_2_GANHOS) {
    // Sistema 2 Ganhos: +1U on loss; hold bet on 1st win; -1U on 2 consecutive wins (blocked from G0 while below peak).
    if (win === false) {
      cycleLoss += lostAmount;
      consecutiveWins = 0;
      currentLevel += 1;
      if (currentLevel > levelsCount) {
        if (config.keepAtMaxGale) {
          currentLevel = levelsCount;
        } else {
          currentLevel = 0;
          cycleLoss = 0;
        }
      }
      currentBet = (currentLevel === 0 ? initialBet : sequenceBaseBet) * (1 + currentLevel);
    } else {
      cycleLoss = Math.max(0, cycleLoss - wonAmount);
      if (currentLevel === 0) {
        consecutiveWins = 0;
        currentBet = initialBet;
      } else {
        consecutiveWins += 1;
        if (consecutiveWins >= 2) {
          currentLevel = Math.max(0, currentLevel - 1);
          consecutiveWins = 0;
          if (currentLevel === 0) {
            if (isBelowPeak && prevLevel > 0) {
              currentLevel = Math.min(levelsCount, prevLevel);
              cycleLoss = sessionDeficit;
            } else {
              cycleLoss = 0;
            }
          }
        }
        currentBet = (currentLevel === 0 ? initialBet : sequenceBaseBet) * (1 + currentLevel);
      }
    }
  }
  else if (config.mode === ManagementMode.SISTEMA_2U_REC1) {
    // Sistema +2U / -1U: Loss adds +2U, Win subtracts -1U (blocked from G0 while below peak).
    const maxUnits = 1 + 2 * levelsCount;
    if (win === false) {
      cycleLoss += lostAmount;
      const nextUnits = systemUnits + 2;
      if (nextUnits > maxUnits) {
        if (config.keepAtMaxGale) {
          systemUnits = maxUnits;
        } else {
          systemUnits = 1;
          cycleLoss = 0;
        }
      } else {
        systemUnits = nextUnits;
      }
    } else {
      cycleLoss = Math.max(0, cycleLoss - wonAmount);
      systemUnits = Math.max(1, systemUnits - 1);
      if (systemUnits === 1) {
        if (isBelowPeak && prevLevel > 0) {
          systemUnits = Math.max(2, Math.min(maxUnits, prevSystemUnits));
          cycleLoss = sessionDeficit;
        } else {
          cycleLoss = 0;
        }
      }
    }
    currentLevel = systemUnits <= 1 ? 0 : Math.min(levelsCount, Math.ceil((systemUnits - 1) / 2));
    currentBet = (systemUnits === 1 ? initialBet : sequenceBaseBet) * systemUnits;
    consecutiveWins = 0;
  }
  else if (config.mode === ManagementMode.OSCARS_GRIND) {
    // Oscar's Grind Híbrido (permanente): acelera Oscar [1U, 2U, 3U, 4U] no lucro/pico + recuperação cirúrgica desde o 1º Loss.
    const startingBankroll = (config as any).initialBalance && (config as any).initialBalance > 0
      ? (config as any).initialBalance
      : Math.max(1000, initialBet * 100);
    const unit = sequenceBaseBet > 0 ? sequenceBaseBet : initialBet;
    const effPayout = Math.max(0.95, Number(targetPayoutRatio) || (isBaccarat ? 0.95 : 1));

    if (isBelowPeak && sessionDeficit > 0.01) {
      const minRecoveryFloor = initialBet + (isBaccarat ? MIN_REGISTERED_BACCARAT_CHIP : initialChip);
      if (win === false) {
        currentLevel = prevLevel + 1;
        if (currentLevel > levelsCount) {
          currentLevel = config.keepAtMaxGale ? levelsCount : 0;
        }
      } else {
        currentLevel = Math.max(1, prevLevel);
      }
      if (currentLevel === 0 && !config.keepAtMaxGale && win === false) {
        currentBet = initialBet;
        cycleProfit = 0;
        cycleLoss = 0;
      } else {
        const brake = consecutiveLosses >= 3 ? 0.72 : 1.0;
        currentBet = clampHybridShieldedBet({
          rawBet: Math.max(minRecoveryFloor, Math.ceil(((sessionDeficit * brake) / effPayout) + unit * 0.50)),
          maxBankrollPct: 0.24,
          startingBankroll,
          runningProfit,
          initialBet,
          initialChip,
          isBaccarat,
          config
        });
        cycleProfit = -sessionDeficit;
        cycleLoss = sessionDeficit;
      }
      consecutiveWins = 0;
    } else {
      // Positive Oscar leg at peak: 1U -> 2U -> 3U -> 4U (capped by levelsCount), then locks profit and returns to G0.
      cycleLoss = 0;
      if (win === true) {
        if (wasBelowPeak && !isBelowPeak) {
          consecutiveWins = 0;
          currentLevel = 0;
          cycleProfit = 0;
          currentBet = initialBet;
        } else {
          consecutiveWins = prevConsecutiveWins + 1;
          const maxPosSteps = Math.max(1, Math.min(4, levelsCount || 4));
          if (levelsCount === 0 || consecutiveWins >= maxPosSteps) {
            if ((config.keepAtMaxGale || isBelowPeak) && levelsCount > 0) {
              consecutiveWins = Math.max(0, maxPosSteps - 1);
              currentLevel = consecutiveWins;
              currentBet = clampHybridShieldedBet({
                rawBet: unit * (1 + currentLevel),
                maxBankrollPct: 0.22,
                startingBankroll,
                runningProfit,
                initialBet,
                initialChip,
                isBaccarat,
                config
              });
              cycleProfit = wonAmount;
            } else {
              consecutiveWins = 0;
              currentLevel = 0;
              cycleProfit = 0;
              currentBet = initialBet;
            }
          } else {
            currentLevel = consecutiveWins;
            cycleProfit = Math.max(0, cycleProfit + wonAmount);
            currentBet = clampHybridShieldedBet({
              rawBet: unit * (1 + consecutiveWins),
              maxBankrollPct: 0.22,
              startingBankroll,
              runningProfit,
              initialBet,
              initialChip,
              isBaccarat,
              config
            });
          }
        }
      } else {
        consecutiveWins = 0;
        currentLevel = 0;
        cycleProfit = 0;
        currentBet = initialBet;
      }
    }
  }
  else if (config.mode === ManagementMode.LABOUCHERE) {
    // Classic Labouchere: Bet = first + last; Win removes first & last; HWM guard blocks reset to G0 while below peak.
    const defaultSeq = getDefaultLabSequence(sequenceBaseBet);
    if (labouchereList.length === 0) {
      labouchereList = [...defaultSeq];
    }
    if (win === true) {
      labouchereLossSteps = Math.max(0, labouchereLossSteps - 1);
      if (labouchereList.length >= 2) {
        labouchereList.shift();
        labouchereList.pop();
      } else {
        labouchereList = [];
      }

      if (labouchereList.length === 0) {
        if (isBelowPeak && prevLevel > 0) {
          currentLevel = Math.min(levelsCount, prevLevel);
          labouchereLossSteps = currentLevel;
          cycleLoss = sessionDeficit;
          labouchereList = [Math.max(initialBet, prevBet)];
        } else {
          labouchereList = getDefaultLabSequence(initialBet);
          labouchereLossSteps = 0;
          currentLevel = 0;
          cycleLoss = 0;
        }
      } else {
        currentLevel = Math.min(levelsCount, labouchereLossSteps);
      }
    } else {
      cycleLoss += lostAmount;
      labouchereLossSteps += 1;
      if (labouchereLossSteps > levelsCount) {
        if (config.keepAtMaxGale) {
          labouchereLossSteps = levelsCount;
          currentLevel = levelsCount;
        } else {
          labouchereList = getDefaultLabSequence(initialBet);
          labouchereLossSteps = 0;
          currentLevel = 0;
          cycleLoss = 0;
        }
      } else {
        labouchereList.push(currentBet);
        currentLevel = labouchereLossSteps;
      }
    }
    currentBet = labouchereList.length === 1
      ? labouchereList[0]
      : safeRoundMoney(labouchereList[0] + labouchereList[labouchereList.length - 1]);
    consecutiveWins = 0;
  }
  else if (config.mode === ManagementMode.KELLY_CRITERION) {
    // Dynamic Kelly Criterion: 2% base at session peak; progressive percentage + deficit recovery on losses until HWM peak is restored.
    const startingBankroll = (config as any).initialBalance && (config as any).initialBalance > 0
      ? (config as any).initialBalance
      : Math.max(1000, initialBet * 100);
    const bankrollVal = Math.max(initialBet, startingBankroll + runningProfit);
    const prevCycleLoss = Math.max(0, cycleLoss);

    if (win === false) {
      cycleLoss = Math.max(safeRoundMoney(prevCycleLoss + lostAmount), sessionDeficit);
      currentLevel = prevLevel + 1;
      if (currentLevel > levelsCount) {
        if (config.keepAtMaxGale) {
          currentLevel = levelsCount;
        } else {
          currentLevel = 0;
          cycleLoss = 0;
        }
      }
    } else {
      const remainingCycleLoss = Math.max(0, safeRoundMoney(prevCycleLoss - wonAmount));
      if (!isBelowPeak) {
        currentLevel = 0;
        cycleLoss = 0;
      } else {
        cycleLoss = Math.max(remainingCycleLoss, sessionDeficit);
        // Step down smoothly if this win recovered >50% of the deficit, while staying >= G1 until full peak recovery
        if (prevLevel > 1 && prevCycleLoss > 0 && cycleLoss <= prevCycleLoss * 0.5) {
          currentLevel = Math.max(1, prevLevel - 1);
        } else {
          currentLevel = Math.min(levelsCount, Math.max(1, prevLevel));
        }
      }
    }

    currentBet = calculateKellyDynamicBet({
      bankrollVal,
      level: currentLevel,
      deficit: currentLevel > 0 ? cycleLoss : 0,
      baseUnit: initialBet,
      isBaccarat,
      minChip: initialChip,
      minBet: Math.max(initialBet, config.minBet || 0),
      maxBet: config.maxBet,
      payoutRatio: targetPayoutRatio && targetPayoutRatio > 0 ? targetPayoutRatio : 0.95
    }).bet;
    consecutiveWins = 0;
  }
  else if (config.mode === ManagementMode.NIVEL_FIXO_RECUPERACAO) {
    // NFR84: Advance level on Loss; stay at same level on Win while cycleLoss > 0 or below session peak.
    if (win === false) {
      cycleLoss += lostAmount;
      currentLevel += 1;
      if (currentLevel > levelsCount) {
        if (config.keepAtMaxGale) {
          currentLevel = levelsCount;
        } else {
          currentLevel = 0;
          cycleLoss = 0;
        }
      }
    } else {
      cycleLoss = Math.max(0, safeRoundMoney(cycleLoss - wonAmount));
      if (isBelowPeak) {
        cycleLoss = Math.max(cycleLoss, sessionDeficit);
      }
      if (cycleLoss <= 0 && !isBelowPeak) {
        currentLevel = 0;
        cycleLoss = 0;
      } else if (isBelowPeak && prevLevel > 0) {
        currentLevel = Math.min(levelsCount, prevLevel);
      }
    }
    currentBet = (currentLevel === 0 ? initialBet : sequenceBaseBet) * (1 + currentLevel);
    consecutiveWins = 0;
  }
  else if (config.mode === ManagementMode.STAR_2_2) {
    // Star 2.2: Recuperação negativa escalonada desde o 1º Loss [1, 2, 2, 3, 4, 5...];
    // Não multiplica no G0 (sem déficit). Quando vence dentro de um nível de recuperação, usa o lucro ganho (+50% suave)
    // para alavancar e concluir a recuperação até retomar o pico.
    const startingBankroll = (config as any).initialBalance && (config as any).initialBalance > 0
      ? (config as any).initialBalance
      : Math.max(1000, initialBet * 100);
    const effPayout = Math.max(0.95, Number(targetPayoutRatio) || (isBaccarat ? 0.95 : 1));

    if (win === false) {
      cycleLoss = Math.max(cycleLoss + lostAmount, sessionDeficit);
      consecutiveWins = 0;
      currentLevel += 1;
      if (currentLevel > levelsCount) {
        if (config.keepAtMaxGale) {
          currentLevel = levelsCount;
          currentBet = sequenceBaseBet * (star22Seq[currentLevel] || 2);
        } else {
          currentLevel = 0;
          cycleLoss = 0;
          currentBet = initialBet;
        }
      } else {
        currentBet = sequenceBaseBet * (star22Seq[currentLevel] || 2);
      }
    } else {
      if (!isBelowPeak && sessionDeficit <= 0.001) {
        // Sem déficit (ou pico recuperado): permanece na mão inicial (1U), sem progressão positiva no G0.
        consecutiveWins = 0;
        currentLevel = 0;
        cycleLoss = 0;
        currentBet = initialBet;
      } else {
        // Vitória dentro da recuperação: usa o lucro obtido (+50% suave) para alavancar até zerar o déficit
        consecutiveWins = prevConsecutiveWinsBefore + 1;
        cycleLoss = sessionDeficit;
        currentLevel = Math.max(1, Math.min(levelsCount, prevLevel));
        const seqVal = star22Seq[Math.min(currentLevel, star22Seq.length - 1)] || 2;
        const ladderBet = Math.max(initialBet, sequenceBaseBet * seqVal);
        const smoothProfitAdd = isBaccarat
          ? Math.max(MIN_REGISTERED_BACCARAT_CHIP, Math.round(wonAmount * 0.5))
          : Math.max(initialChip, Number((wonAmount * 0.5).toFixed(2)));
        const leveragedBet = Math.max(
          Number((ladderBet * 1.5).toFixed(2)),
          prevBet + smoothProfitAdd
        );
        const maxNeededToRecover = Math.ceil((sessionDeficit + initialBet) / effPayout);
        const maxBankrollCap = Math.max(ladderBet, startingBankroll * 0.25);
        currentBet = Math.min(
          maxBankrollCap,
          Math.max(ladderBet, Math.min(leveragedBet, maxNeededToRecover))
        );
      }
    }
  }
  else if (config.mode === ManagementMode.STAR_2_0) {
    // Star 2.0: Repete 1U por 5 perdas seguidas antes de aumentar no Nível 6 [1, 1, 1, 1, 1, 1, 2, 3, 4, 5...];
    // Não multiplica no G0 (sem déficit). Quando vence dentro de um nível de recuperação, usa o lucro ganho (2x / +100% lucro)
    // para alavancar e recuperar o saldo perdido até retomar o pico.
    const startingBankroll = (config as any).initialBalance && (config as any).initialBalance > 0
      ? (config as any).initialBalance
      : Math.max(1000, initialBet * 100);
    const effPayout = Math.max(0.95, Number(targetPayoutRatio) || (isBaccarat ? 0.95 : 1));

    if (win === false) {
      cycleLoss = Math.max(cycleLoss + lostAmount, sessionDeficit);
      consecutiveWins = 0;
      currentLevel += 1;
      if (currentLevel > levelsCount) {
        if (config.keepAtMaxGale) {
          currentLevel = levelsCount;
        } else {
          currentLevel = 0;
          cycleLoss = 0;
        }
      }
      const stepMult = star20Seq[Math.min(currentLevel, star20Seq.length - 1)] || 1;
      currentBet = (currentLevel === 0 ? initialBet : sequenceBaseBet) * stepMult;
    } else {
      if (!isBelowPeak && sessionDeficit <= 0.001) {
        // Sem déficit (ou pico recuperado): permanece na mão inicial (1U), sem progressão positiva no G0.
        consecutiveWins = 0;
        currentLevel = 0;
        cycleLoss = 0;
        currentBet = initialBet;
      } else {
        // Vitória dentro da recuperação: usa o lucro obtido (aposta + lucro ganho) para alavancar a recuperação até zerar o déficit
        consecutiveWins = prevConsecutiveWins + 1;
        cycleLoss = sessionDeficit;
        currentLevel = Math.max(1, Math.min(levelsCount, prevLevel));
        const stepMult = star20Seq[Math.min(currentLevel, star20Seq.length - 1)] || 1;
        const ladderBet = Math.max(initialBet, sequenceBaseBet * stepMult);
        const leveragedBet = Math.max(ladderBet * 2, prevBet + wonAmount);
        const maxNeededToRecover = Math.ceil((sessionDeficit + initialBet) / effPayout);
        const maxBankrollCap = Math.max(ladderBet, startingBankroll * 0.28);
        currentBet = Math.min(
          maxBankrollCap,
          Math.max(ladderBet, Math.min(leveragedBet, maxNeededToRecover))
        );
      }
    }
  }
  else if (config.mode === ManagementMode.DUTCH) {
    // Classic Dutch System: 3-round blocks on odd unit progression [1, 3, 5, 7, 9...]; HWM guard blocks reset to G0 while below peak.
    dutchBlockRounds += 1;
    dutchBlockProfit += effectiveProfit;
    if (win === false) {
      cycleLoss += lostAmount;
    } else {
      cycleLoss = Math.max(0, cycleLoss - wonAmount);
    }

    if (dutchBlockRounds >= 3) {
      const localBlockPositive = dutchBlockProfit > 0 || cycleLoss <= 0;
      dutchBlockRounds = 0;
      dutchBlockProfit = 0;
      if (localBlockPositive && !isBelowPeak) {
        currentLevel = 0;
        cycleLoss = 0;
        currentBet = initialBet;
      } else if (localBlockPositive && isBelowPeak && prevLevel > 0) {
        currentLevel = Math.min(Math.floor(levelsCount / 3), prevLevel);
        cycleLoss = sessionDeficit;
        currentBet = sequenceBaseBet * (1 + currentLevel * 2);
      } else {
        currentLevel += 1;
        if ((currentLevel * 3) > levelsCount) {
          if (config.keepAtMaxGale) {
            currentLevel = Math.floor(levelsCount / 3);
            currentBet = sequenceBaseBet * (1 + currentLevel * 2);
          } else {
            currentLevel = 0;
            cycleLoss = 0;
            currentBet = initialBet;
          }
        } else {
          currentBet = sequenceBaseBet * (1 + currentLevel * 2);
        }
      }
    } else {
      const nextRoundIndex = currentLevel * 3 + dutchBlockRounds;
      if (nextRoundIndex > levelsCount) {
        if (config.keepAtMaxGale) {
          dutchBlockRounds = Math.max(0, levelsCount - currentLevel * 3);
          const base = currentLevel === 0 ? initialBet : sequenceBaseBet;
          currentBet = base * (1 + currentLevel * 2);
        } else {
          currentLevel = 0;
          dutchBlockRounds = 0;
          dutchBlockProfit = 0;
          cycleLoss = 0;
          currentBet = initialBet;
        }
      } else {
        const base = currentLevel === 0 ? initialBet : sequenceBaseBet;
        currentBet = base * (1 + currentLevel * 2);
      }
    }
    consecutiveWins = 0;
  }
  else if (config.mode === ManagementMode.PADOVAN) {
    // Classic Padovan: Advance +1 step on loss; HWM guard holds level on Win until runningProfit >= maxRunningProfit.
    if (win === false) {
      cycleLoss += lostAmount;
      currentLevel += 1;
      if (currentLevel > levelsCount) {
        if (config.keepAtMaxGale) {
          currentLevel = levelsCount;
          currentBet = sequenceBaseBet * (padovanSequence[currentLevel] || 1);
        } else {
          currentLevel = 0;
          cycleLoss = 0;
          currentBet = initialBet;
        }
      } else {
        currentBet = sequenceBaseBet * (padovanSequence[currentLevel] || 1);
      }
    } else {
      if (isBelowPeak && prevLevel > 0) {
        currentLevel = Math.min(levelsCount, prevLevel);
        cycleLoss = sessionDeficit;
        currentBet = sequenceBaseBet * (padovanSequence[currentLevel] || 1);
      } else {
        currentLevel = 0;
        cycleLoss = 0;
        currentBet = initialBet;
      }
    }
    consecutiveWins = 0;
  }
  else if (config.mode === ManagementMode.OSCAR_GRID_ULTIMATE) {
    // OSCAR GRID ULTIMATE HÍBRIDO — Positiva [1U→2U→3U] no pico + Recuperação Dinâmica [1,2,3,5,7...] desde o 1º Loss
    const unit = sequenceBaseBet > 0 ? sequenceBaseBet : initialBet;
    const safeUnit = unit > 0 ? unit : 1;
    const rawNetUnits = roundUnits(effectiveProfit / safeUnit);
    const unitsBalance = roundUnits(cycleUnitsBalance);
    const oscarLevel = Math.max(1, Math.min(100, (currentLevel || 0) + 1));
    const currentHandUnits = getOscarGridUnitsForLevel(oscarLevel);
    const classificacao = win === false || rawNetUnits < -1e-6 ? 'LOSS' : 'WIN';
    const prevStatus: OscarGridCycleStatus =
      unitsBalance < -1e-6 ? 'EM RECUPERAÇÃO' : (oscarLevel > 1 || unitsBalance > 1e-6 ? 'ATIVO / POSITIVO' : 'CICLO LIMPO');
    const signedNet = normalizeSignedRoundNetUnits(classificacao, rawNetUnits, currentHandUnits);

    const { nextLevel, nextSaldo } = computeNextDynamicOscarLevel({
      levelBefore: oscarLevel,
      saldoBefore: unitsBalance,
      prevStatus,
      signedNetDelta: signedNet,
      classificacao
    });

    cycleUnitsBalance = nextSaldo;

    if (!isBelowPeak && sessionDeficit <= 0.01) {
      // No lucro / pico: se acabou de recuperar, fecha limpo no G0; senão acelera perna positiva Oscar [1U -> 2U -> 3U -> 1U]
      cycleLoss = 0;
      cycleProfit = safeRoundMoney(cycleUnitsBalance * safeUnit);
      if (win === true) {
        if (wasBelowPeak) {
          consecutiveWins = 0;
          currentLevel = 0;
          currentBet = initialBet;
        } else {
          consecutiveWins = prevConsecutiveWins + 1;
          if (levelsCount === 0 || consecutiveWins >= Math.min(3, levelsCount + 1)) {
            consecutiveWins = 0;
            currentLevel = 0;
            currentBet = initialBet;
          } else {
            const resolvedPosLvl = Math.min(3, consecutiveWins + 1);
            currentLevel = resolvedPosLvl - 1;
            currentBet = unit * getOscarGridUnitsForLevel(resolvedPosLvl);
          }
        }
      } else {
        consecutiveWins = 0;
        currentLevel = 0;
        currentBet = initialBet;
      }
    } else {
      // Em déficit: garante recuperação ativa >= 2U já desde o 1º Loss na grade [1, 2, 3, 5, 7...]
      consecutiveWins = 0;
      let resolvedOscarLevel = Math.max(2, nextLevel);
      if (win === true && prevLevel > 0 && resolvedOscarLevel <= 1) {
        resolvedOscarLevel = Math.max(2, Math.min(100, Math.min(levelsCount, prevLevel) + 1));
        cycleUnitsBalance = Math.min(nextSaldo, roundUnits(-sessionDeficit / safeUnit));
      }
      cycleProfit = safeRoundMoney(cycleUnitsBalance * safeUnit);
      cycleLoss = cycleUnitsBalance < -1e-6
        ? safeRoundMoney(Math.abs(cycleUnitsBalance) * safeUnit)
        : sessionDeficit;
      currentLevel = resolvedOscarLevel - 1;
      const nextUnits = Math.max(2, getOscarGridUnitsForLevel(resolvedOscarLevel));
      currentBet = unit * nextUnits;
    }
  }
  else if (config.mode === ManagementMode.TITAN_HIBRIDO) {
    // TITAN HÍBRIDO — Kelly Turbo Blindado + Soros 3x (Validado em 20.000 sessões)
    const startingBankroll = (config as any).initialBalance && (config as any).initialBalance > 0
      ? (config as any).initialBalance
      : Math.max(1000, initialBet * 100);
    const currentBalance = Math.max(initialBet, safeRoundMoney(startingBankroll + runningProfit));
    const unit2 = getHybridTwoPctUnit({ startingBankroll, initialBet, initialChip, isBaccarat, config });
    const effPayout = Math.max(0.95, Number(targetPayoutRatio) || (isBaccarat ? 0.95 : 1));
    const targetProfit = config.targetProfit && config.targetProfit > 0 ? config.targetProfit : startingBankroll * 0.10;
    const sessionLossFromStart = Math.max(0, safeRoundMoney(startingBankroll - currentBalance));
    const refDeficit = Math.max(sessionDeficit, sessionLossFromStart);

    if (refDeficit <= 0.01 && !isBelowPeak) {
      cycleLoss = 0;
      if (win === true) {
        consecutiveWins = prevConsecutiveWins + 1;
        if (consecutiveWins === 1) {
          currentLevel = Math.min(levelsCount, 1);
          currentBet = clampHybridShieldedBet({
            rawBet: unit2 * 2,
            maxBankrollPct: 0.20,
            startingBankroll,
            runningProfit,
            initialBet,
            initialChip,
            isBaccarat,
            config
          });
        } else if (consecutiveWins === 2) {
          const remainingToTarget = Math.max(unit2, safeRoundMoney(targetProfit - runningProfit));
          const need = Math.ceil(remainingToTarget / effPayout);
          currentLevel = Math.min(levelsCount, 2);
          currentBet = clampHybridShieldedBet({
            rawBet: Math.min(unit2 * 3, need),
            maxBankrollPct: 0.22,
            startingBankroll,
            runningProfit,
            initialBet,
            initialChip,
            isBaccarat,
            config
          });
        } else {
          consecutiveWins = 0;
          currentLevel = 0;
          currentBet = clampHybridShieldedBet({
            rawBet: unit2,
            maxBankrollPct: 0.15,
            startingBankroll,
            runningProfit,
            initialBet,
            initialChip,
            isBaccarat,
            config
          });
        }
      } else {
        consecutiveWins = 0;
        currentLevel = 0;
        currentBet = clampHybridShieldedBet({
          rawBet: unit2,
          maxBankrollPct: 0.15,
          startingBankroll,
          runningProfit,
          initialBet,
          initialChip,
          isBaccarat,
          config
        });
      }
    } else {
      consecutiveWins = 0;
      cycleLoss = refDeficit;
      const nextRecLevel = win === false ? prevLevel + 1 : Math.max(1, prevLevel);
      if (win === false && nextRecLevel > levelsCount && !config.keepAtMaxGale) {
        currentLevel = 0;
        cycleLoss = 0;
        consecutiveLosses = 0;
        currentBet = clampHybridShieldedBet({
          rawBet: unit2,
          maxBankrollPct: 0.15,
          startingBankroll,
          runningProfit,
          initialBet,
          initialChip,
          isBaccarat,
          config
        });
      } else {
        const frac = consecutiveLosses >= 3 ? 0.65 : (consecutiveLosses === 2 ? 0.85 : 1.0);
        const rawRec = Math.ceil((refDeficit * frac + unit2) / effPayout);
        currentLevel = Math.min(levelsCount, Math.max(1, nextRecLevel));
        currentBet = clampHybridShieldedBet({
          rawBet: rawRec,
          maxBankrollPct: 0.26,
          startingBankroll,
          runningProfit,
          initialBet,
          initialChip,
          isBaccarat,
          config
        });
      }
    }
  }
  else if (config.mode === ManagementMode.APEX_KELLY_SOROS) {
    // APEX KELLY-SOROS — Kelly Dinâmico Blindado + Soros 2x (Validado em 20.000 sessões)
    const startingBankroll = (config as any).initialBalance && (config as any).initialBalance > 0
      ? (config as any).initialBalance
      : Math.max(1000, initialBet * 100);
    const currentBalance = Math.max(initialBet, safeRoundMoney(startingBankroll + runningProfit));
    const unit2 = getHybridTwoPctUnit({ startingBankroll, initialBet, initialChip, isBaccarat, config });
    const effPayout = Math.max(0.95, Number(targetPayoutRatio) || (isBaccarat ? 0.95 : 1));
    const targetProfit = config.targetProfit && config.targetProfit > 0 ? config.targetProfit : startingBankroll * 0.10;

    if (win === false) {
      consecutiveWins = 0;
      cycleLoss = Math.max(safeRoundMoney(cycleLoss + lostAmount), sessionDeficit);
      currentLevel = prevLevel + 1;
      if (currentLevel > levelsCount) {
        if (config.keepAtMaxGale) {
          currentLevel = levelsCount;
        } else {
          currentLevel = 0;
          cycleLoss = 0;
        }
      }
    } else {
      if (!isBelowPeak) {
        currentLevel = 0;
        cycleLoss = 0;
        consecutiveWins = prevConsecutiveWins + 1;
      } else {
        consecutiveWins = 0;
        cycleLoss = Math.max(Math.max(0, safeRoundMoney(cycleLoss - wonAmount)), sessionDeficit);
        currentLevel = prevLevel > 1 && cycleLoss <= sessionDeficit * 0.55
          ? Math.max(1, prevLevel - 1)
          : Math.min(levelsCount, Math.max(1, prevLevel));
      }
    }

    if (currentLevel === 0 && !isBelowPeak) {
      if (win === true && consecutiveWins === 1) {
        const remainingToTarget = Math.max(unit2, safeRoundMoney(targetProfit - runningProfit));
        const need = Math.ceil(remainingToTarget / effPayout);
        currentBet = clampHybridShieldedBet({
          rawBet: Math.min(unit2 * 2, need),
          maxBankrollPct: 0.18,
          startingBankroll,
          runningProfit,
          initialBet,
          initialChip,
          isBaccarat,
          config
        });
      } else {
        if (consecutiveWins >= 2) consecutiveWins = 0;
        currentBet = clampHybridShieldedBet({
          rawBet: unit2,
          maxBankrollPct: 0.12,
          startingBankroll,
          runningProfit,
          initialBet,
          initialChip,
          isBaccarat,
          config
        });
      }
    } else {
      const kellyRaw = calculateKellyDynamicBet({
        bankrollVal: currentBalance,
        level: Math.max(1, currentLevel),
        deficit: Math.max(cycleLoss, sessionDeficit),
        baseUnit: initialBet,
        isBaccarat,
        minChip: initialChip,
        minBet: Math.max(initialBet, config.minBet || 0),
        maxBet: config.maxBet,
        payoutRatio: effPayout
      }).bet;
      currentBet = clampHybridShieldedBet({
        rawBet: kellyRaw,
        maxBankrollPct: 0.30,
        startingBankroll,
        runningProfit,
        initialBet,
        initialChip,
        isBaccarat,
        config
      });
    }
  }
  else if (config.mode === ManagementMode.SOBERANO_HIBRIDO) {
    // SOBERANO HÍBRIDO — Oscar Grid Blindado + Soros 3x (Menor Stop-Loss em 20.000 sessões)
    const startingBankroll = (config as any).initialBalance && (config as any).initialBalance > 0
      ? (config as any).initialBalance
      : Math.max(1000, initialBet * 100);
    const currentBalance = Math.max(initialBet, safeRoundMoney(startingBankroll + runningProfit));
    const unit = sequenceBaseBet > 0 ? sequenceBaseBet : initialBet;
    const safeUnit = unit > 0 ? unit : 1;
    const effPayout = Math.max(0.95, Number(targetPayoutRatio) || (isBaccarat ? 0.95 : 1));
    const rawNetUnits = roundUnits(effectiveProfit / safeUnit);
    const unitsBalance = roundUnits(cycleUnitsBalance);
    const newCycleBal = roundUnits(unitsBalance + rawNetUnits);
    const sessionLossFromStart = Math.max(0, safeRoundMoney(startingBankroll - currentBalance));
    const refDeficit = Math.max(sessionDeficit, sessionLossFromStart);

    if (newCycleBal >= -0.01 && refDeficit <= 0.01 && !isBelowPeak) {
      cycleUnitsBalance = 0;
      cycleProfit = 0;
      cycleLoss = 0;
      const sorosSeq = [1, 2, 4];
      if (win === true) {
        consecutiveWins = prevConsecutiveWins + 1;
        if (consecutiveWins >= 3) {
          consecutiveWins = 0;
          currentLevel = 0;
          currentBet = clampHybridShieldedBet({
            rawBet: initialBet,
            maxBankrollPct: 0.18,
            startingBankroll,
            runningProfit,
            initialBet,
            initialChip,
            isBaccarat,
            config
          });
        } else {
          const mult = sorosSeq[consecutiveWins] || 1;
          currentLevel = Math.min(levelsCount, consecutiveWins);
          currentBet = clampHybridShieldedBet({
            rawBet: initialBet * mult,
            maxBankrollPct: 0.22,
            startingBankroll,
            runningProfit,
            initialBet,
            initialChip,
            isBaccarat,
            config
          });
        }
      } else {
        consecutiveWins = 0;
        currentLevel = 0;
        currentBet = clampHybridShieldedBet({
          rawBet: initialBet,
          maxBankrollPct: 0.18,
          startingBankroll,
          runningProfit,
          initialBet,
          initialChip,
          isBaccarat,
          config
        });
      }
    } else {
      consecutiveWins = 0;
      const oscarLevel = Math.max(1, Math.min(100, (prevLevel || 0) + 1));
      const currentHandUnits = getOscarGridUnitsForLevel(oscarLevel);
      const classificacao = win === false || rawNetUnits < -1e-6 ? 'LOSS' : 'WIN';
      const prevStatus: OscarGridCycleStatus =
        unitsBalance < -1e-6 ? 'EM RECUPERAÇÃO' : (oscarLevel > 1 ? 'ATIVO / POSITIVO' : 'CICLO LIMPO');
      const signedNet = normalizeSignedRoundNetUnits(classificacao, rawNetUnits, currentHandUnits);

      const { nextLevel, nextSaldo } = computeNextDynamicOscarLevel({
        levelBefore: oscarLevel,
        saldoBefore: unitsBalance,
        prevStatus,
        signedNetDelta: signedNet,
        classificacao
      });
      const maxOscarLvl = Math.min(100, Math.max(1, levelsCount + 1));

      if (win === false && nextLevel > maxOscarLvl && !config.keepAtMaxGale) {
        cycleUnitsBalance = 0;
        cycleProfit = 0;
        cycleLoss = 0;
        currentLevel = 0;
        currentBet = clampHybridShieldedBet({
          rawBet: initialBet,
          maxBankrollPct: 0.18,
          startingBankroll,
          runningProfit,
          initialBet,
          initialChip,
          isBaccarat,
          config
        });
      } else {
        const resolvedOscarLvl = Math.min(maxOscarLvl, Math.max(1, nextLevel));
        cycleUnitsBalance = nextSaldo >= 0
          ? (refDeficit > 0.01 ? roundUnits(-refDeficit / safeUnit) : 0)
          : nextSaldo;
        cycleProfit = safeRoundMoney(cycleUnitsBalance * safeUnit);
        cycleLoss = Math.max(
          refDeficit,
          cycleUnitsBalance < -1e-6 ? safeRoundMoney(Math.abs(cycleUnitsBalance) * safeUnit) : 0
        );
        if (cycleUnitsBalance >= -0.01 && refDeficit > 0.01) {
          currentLevel = Math.min(levelsCount, Math.max(1, prevLevel));
          currentBet = clampHybridShieldedBet({
            rawBet: Math.ceil((refDeficit + initialBet) / effPayout),
            maxBankrollPct: 0.22,
            startingBankroll,
            runningProfit,
            initialBet,
            initialChip,
            isBaccarat,
            config
          });
        } else {
          const minRecoveryFloor = initialBet + (isBaccarat ? MIN_REGISTERED_BACCARAT_CHIP : initialChip);
          currentLevel = Math.max(1, Math.min(levelsCount, resolvedOscarLvl - 1));
          currentBet = clampHybridShieldedBet({
            rawBet: Math.max(minRecoveryFloor, getOscarGridUnitsForLevel(Math.max(2, resolvedOscarLvl)) * safeUnit),
            maxBankrollPct: 0.25,
            startingBankroll,
            runningProfit,
            initialBet,
            initialChip,
            isBaccarat,
            config
          });
        }
      }
    }
  }
  else if (config.mode === ManagementMode.RELAMPAGO_HIBRIDO) {
    // RELÂMPAGO HÍBRIDO — Paroli 3x (1U→2U→3U) no Lucro + Fibonacci Suave (-2W) na Perda (Validado em 20.000 sessões)
    const startingBankroll = (config as any).initialBalance && (config as any).initialBalance > 0
      ? (config as any).initialBalance
      : Math.max(1000, initialBet * 100);
    const currentBalance = Math.max(initialBet, safeRoundMoney(startingBankroll + runningProfit));
    const unit15 = getHybridPctUnit({ pct: 0.015, startingBankroll, initialBet, initialChip, isBaccarat, config });
    const effPayout = Math.max(0.95, Number(targetPayoutRatio) || (isBaccarat ? 0.95 : 1));
    const targetProfit = config.targetProfit && config.targetProfit > 0 ? config.targetProfit : startingBankroll * 0.10;
    const sessionLossFromStart = Math.max(0, safeRoundMoney(startingBankroll - currentBalance));
    const refDeficit = Math.max(sessionDeficit, sessionLossFromStart);

    if (refDeficit <= 0.01 && !isBelowPeak) {
      cycleLoss = 0;
      fibIndex = 0;
      if (win === true) {
        consecutiveWins = prevConsecutiveWins + 1;
        if (consecutiveWins >= 3) {
          consecutiveWins = 0;
          currentLevel = 0;
          currentBet = clampHybridShieldedBet({
            rawBet: unit15,
            maxBankrollPct: 0.18,
            startingBankroll,
            runningProfit,
            initialBet,
            initialChip,
            isBaccarat,
            config
          });
        } else {
          const paroliMult = consecutiveWins === 1 ? 2 : 3;
          const remainingToTarget = Math.max(unit15, safeRoundMoney(targetProfit - runningProfit));
          const need = Math.ceil(remainingToTarget / effPayout);
          currentLevel = Math.min(levelsCount, consecutiveWins);
          currentBet = clampHybridShieldedBet({
            rawBet: Math.min(unit15 * paroliMult, need),
            maxBankrollPct: 0.22,
            startingBankroll,
            runningProfit,
            initialBet,
            initialChip,
            isBaccarat,
            config
          });
        }
      } else {
        consecutiveWins = 0;
        currentLevel = 0;
        currentBet = clampHybridShieldedBet({
          rawBet: unit15,
          maxBankrollPct: 0.18,
          startingBankroll,
          runningProfit,
          initialBet,
          initialChip,
          isBaccarat,
          config
        });
      }
    } else {
      consecutiveWins = 0;
      cycleLoss = refDeficit;
      if (win === false) {
        fibIndex = (prevFibIndex || 0) + 1;
        if (fibIndex > levelsCount) {
          if (config.keepAtMaxGale) {
            fibIndex = levelsCount;
          } else {
            fibIndex = 0;
            cycleLoss = 0;
          }
        }
      } else {
        fibIndex = Math.max(1, (prevFibIndex || 1) - 2);
      }
      currentLevel = Math.min(levelsCount, Math.max(0, fibIndex));
      const fibMult = fibIndex > 0
        ? (fibSequence[Math.min(fibSequence.length - 1, fibIndex + 1)] || 2)
        : 1;
      currentBet = clampHybridShieldedBet({
        rawBet: unit15 * fibMult,
        maxBankrollPct: 0.22,
        startingBankroll,
        runningProfit,
        initialBet,
        initialChip,
        isBaccarat,
        config
      });
    }
  }
  else if (config.mode === ManagementMode.FENIX_HIBRIDO) {
    // FÊNIX HÍBRIDO — Ciclo 1-3-2-6 Blindado no Lucro + Cirúrgico com Freio Precoce 2L (Validado em 20.000 sessões)
    const startingBankroll = (config as any).initialBalance && (config as any).initialBalance > 0
      ? (config as any).initialBalance
      : Math.max(1000, initialBet * 100);
    const currentBalance = Math.max(initialBet, safeRoundMoney(startingBankroll + runningProfit));
    const unit2 = getHybridTwoPctUnit({ startingBankroll, initialBet, initialChip, isBaccarat, config });
    const effPayout = Math.max(0.95, Number(targetPayoutRatio) || (isBaccarat ? 0.95 : 1));
    const targetProfit = config.targetProfit && config.targetProfit > 0 ? config.targetProfit : startingBankroll * 0.10;
    const sessionLossFromStart = Math.max(0, safeRoundMoney(startingBankroll - currentBalance));
    const refDeficit = Math.max(sessionDeficit, sessionLossFromStart);
    const cycle1326 = [1, 3, 2, 6];

    if (refDeficit <= 0.01 && !isBelowPeak) {
      cycleLoss = 0;
      if (win === true) {
        consecutiveWins = (prevConsecutiveWins + 1) % 4;
        const mult = cycle1326[consecutiveWins] || 1;
        const remainingToTarget = Math.max(unit2, safeRoundMoney(targetProfit - runningProfit));
        const need = Math.ceil(remainingToTarget / effPayout);
        currentLevel = Math.min(levelsCount, consecutiveWins);
        currentBet = clampHybridShieldedBet({
          rawBet: consecutiveWins === 0 ? unit2 : Math.min(unit2 * mult, need),
          maxBankrollPct: 0.24,
          startingBankroll,
          runningProfit,
          initialBet,
          initialChip,
          isBaccarat,
          config
        });
      } else {
        consecutiveWins = 0;
        currentLevel = 0;
        currentBet = clampHybridShieldedBet({
          rawBet: unit2,
          maxBankrollPct: 0.18,
          startingBankroll,
          runningProfit,
          initialBet,
          initialChip,
          isBaccarat,
          config
        });
      }
    } else {
      consecutiveWins = 0;
      cycleLoss = refDeficit;
      const nextRecLevel = win === false ? prevLevel + 1 : Math.max(1, prevLevel);
      if (win === false && nextRecLevel > levelsCount && !config.keepAtMaxGale) {
        currentLevel = 0;
        cycleLoss = 0;
        consecutiveLosses = 0;
        currentBet = clampHybridShieldedBet({
          rawBet: unit2,
          maxBankrollPct: 0.18,
          startingBankroll,
          runningProfit,
          initialBet,
          initialChip,
          isBaccarat,
          config
        });
      } else {
        const frac = consecutiveLosses >= 2 ? 0.72 : 0.95;
        const rawRec = Math.ceil((refDeficit * frac + unit2 * 0.5) / effPayout);
        currentLevel = Math.min(levelsCount, Math.max(1, nextRecLevel));
        currentBet = clampHybridShieldedBet({
          rawBet: rawRec,
          maxBankrollPct: 0.24,
          startingBankroll,
          runningProfit,
          initialBet,
          initialChip,
          isBaccarat,
          config
        });
      }
    }
  }
  else if (config.mode === ManagementMode.AGUIA_DUPLA) {
    // ÁGUIA DUPLA — Soros 2x no Lucro + Recuperação em 2 Ganhos (55% → Fecha Pico) na Perda (Validado em 20.000 sessões)
    const startingBankroll = (config as any).initialBalance && (config as any).initialBalance > 0
      ? (config as any).initialBalance
      : Math.max(1000, initialBet * 100);
    const currentBalance = Math.max(initialBet, safeRoundMoney(startingBankroll + runningProfit));
    const unit2 = getHybridTwoPctUnit({ startingBankroll, initialBet, initialChip, isBaccarat, config });
    const effPayout = Math.max(0.95, Number(targetPayoutRatio) || (isBaccarat ? 0.95 : 1));
    const targetProfit = config.targetProfit && config.targetProfit > 0 ? config.targetProfit : startingBankroll * 0.10;
    const sessionLossFromStart = Math.max(0, safeRoundMoney(startingBankroll - currentBalance));
    const refDeficit = Math.max(sessionDeficit, sessionLossFromStart);

    if (refDeficit <= 0.01 && !isBelowPeak) {
      cycleLoss = 0;
      recoverySplitStage = 0;
      if (win === true) {
        consecutiveWins = prevConsecutiveWins + 1;
        if (consecutiveWins === 1) {
          const remainingToTarget = Math.max(unit2, safeRoundMoney(targetProfit - runningProfit));
          const need = Math.ceil(remainingToTarget / effPayout);
          currentLevel = Math.min(levelsCount, 1);
          currentBet = clampHybridShieldedBet({
            rawBet: Math.min(unit2 * 2, need),
            maxBankrollPct: 0.20,
            startingBankroll,
            runningProfit,
            initialBet,
            initialChip,
            isBaccarat,
            config
          });
        } else {
          consecutiveWins = 0;
          currentLevel = 0;
          currentBet = clampHybridShieldedBet({
            rawBet: unit2,
            maxBankrollPct: 0.18,
            startingBankroll,
            runningProfit,
            initialBet,
            initialChip,
            isBaccarat,
            config
          });
        }
      } else {
        consecutiveWins = 0;
        currentLevel = 0;
        currentBet = clampHybridShieldedBet({
          rawBet: unit2,
          maxBankrollPct: 0.18,
          startingBankroll,
          runningProfit,
          initialBet,
          initialChip,
          isBaccarat,
          config
        });
      }
    } else {
      consecutiveWins = 0;
      cycleLoss = refDeficit;
      if (win === false) {
        recoverySplitStage = 0;
        const nextRecLevel = prevLevel + 1;
        if (nextRecLevel > levelsCount && !config.keepAtMaxGale) {
          currentLevel = 0;
          cycleLoss = 0;
          consecutiveLosses = 0;
          currentBet = clampHybridShieldedBet({
            rawBet: unit2,
            maxBankrollPct: 0.18,
            startingBankroll,
            runningProfit,
            initialBet,
            initialChip,
            isBaccarat,
            config
          });
        } else {
          currentLevel = Math.min(levelsCount, Math.max(1, nextRecLevel));
          const rawHalf = Math.max(unit2, Math.ceil((refDeficit * 0.55 + unit2 * 0.25) / effPayout));
          currentBet = clampHybridShieldedBet({
            rawBet: rawHalf,
            maxBankrollPct: 0.22,
            startingBankroll,
            runningProfit,
            initialBet,
            initialChip,
            isBaccarat,
            config
          });
        }
      } else {
        // 1st recovery win advances to closing 2nd shot to restore HWM peak
        recoverySplitStage = 1;
        currentLevel = Math.min(levelsCount, Math.max(1, prevLevel));
        const rawClose = Math.max(unit2, Math.ceil((refDeficit + unit2 * 0.5) / effPayout));
        currentBet = clampHybridShieldedBet({
          rawBet: rawClose,
          maxBankrollPct: 0.22,
          startingBankroll,
          runningProfit,
          initialBet,
          initialChip,
          isBaccarat,
          config
        });
      }
    }
  }

  const isDynamicChipMode =
    Boolean(config.evolvedManagementDna) ||
    config.mode === ManagementMode.SOROS ||
    config.mode === ManagementMode.OSCARS_GRIND ||
    config.mode === ManagementMode.KELLY_CRITERION ||
    ((config.mode === ManagementMode.STAR_2_2 || config.mode === ManagementMode.STAR_2_0) && consecutiveWins > 0) ||
    config.mode === ManagementMode.TITAN_HIBRIDO ||
    config.mode === ManagementMode.APEX_KELLY_SOROS ||
    config.mode === ManagementMode.SOBERANO_HIBRIDO ||
    config.mode === ManagementMode.RELAMPAGO_HIBRIDO ||
    config.mode === ManagementMode.FENIX_HIBRIDO ||
    config.mode === ManagementMode.AGUIA_DUPLA;

  const roundingUnit = (isBaccarat || N === 1) ? initialChip : initialBet;
  if (isBaccarat) {
    if (!isDynamicChipMode && Number.isFinite(currentBet) && roundingUnit > 0) {
      currentBet = Math.max(roundingUnit, Math.round((currentBet + 1e-9) / roundingUnit) * roundingUnit);
    }
    const minBetFloor = config.minBet !== undefined && Number.isFinite(config.minBet) && config.minBet > 0
      ? Math.max(MIN_REGISTERED_BACCARAT_CHIP, Math.ceil(config.minBet - 1e-9))
      : MIN_REGISTERED_BACCARAT_CHIP;
    if (!Number.isFinite(currentBet) || currentBet <= 0) {
      currentBet = minBetFloor;
    } else {
      currentBet = Math.round(currentBet + 1e-9);
      if (currentBet < minBetFloor) currentBet = minBetFloor;
      if (config.maxBet !== undefined && Number.isFinite(config.maxBet) && config.maxBet > 0) {
        const maxBetCap = Math.max(minBetFloor, Math.floor(config.maxBet + 1e-9));
        if (currentBet > maxBetCap) currentBet = maxBetCap;
      }
    }
  } else {
    if (!isDynamicChipMode && Number.isFinite(currentBet) && roundingUnit > 0) {
      currentBet = Math.max(roundingUnit, Math.round(currentBet / roundingUnit) * roundingUnit);
    }
    if (config.minBet !== undefined && config.minBet > 0) {
      currentBet = Math.max(config.minBet, currentBet);
    }
    if (config.maxBet !== undefined && config.maxBet > 0) {
      currentBet = Math.min(config.maxBet, currentBet);
    }
  }
  currentBet = safeRoundMoney(currentBet);

  return {
    currentBetSize: currentBet,
    consecutiveWins,
    currentLevel,
    fibIndex,
    runningProfit,
    maxRunningProfit,
    labouchereList,
    cycleProfit,
    cycleLoss,
    sequenceBaseBet,
    systemUnits,
    dutchBlockRounds,
    dutchBlockProfit,
    labouchereLossSteps,
    cycleUnitsBalance,
    consecutiveLosses,
    recoverySplitStage
  };
};

/**
 * Recalculates the recommended bet size dynamically based on the chronological sequence of results in a session.
 * Uses updateProgressionState as single source of truth for all 18 management modes.
 */
export const getDynamicBetAndState = (
  history: GameResult[],
  config: ManagementConfig,
  positionCount?: number,
  overrideInitialChip?: number,
  targetPayoutRatio?: number
): ProgressionState => {
  const isBaccarat = config.gameTarget === GameType.BACCARAT;
  const N = positionCount || (isBaccarat ? 1 : 11);
  const initialChip = overrideInitialChip !== undefined
    ? overrideInitialChip
    : getOptimalChipSize(
        config.initialBet || (isBaccarat ? 1.00 : 0.10),
        N,
        isBaccarat,
        config.minBet,
        config.maxBet,
        config.minChip
      );
  const initialBet = safeRoundMoney(initialChip * N);

  const rawCarryOver = config.progressionCarryOver;
  const carryAnchorIdx =
    rawCarryOver?.afterRoundId && history.length > 0
      ? history.findIndex((h) => h.id === rawCarryOver.afterRoundId)
      : -1;
  const hasValidCarryOver = Boolean(
    rawCarryOver &&
    history.length > 0 &&
    (!rawCarryOver.afterRoundId || carryAnchorIdx !== -1)
  );
  const carryOver = hasValidCarryOver ? rawCarryOver : undefined;

  let state = carryOver
    ? buildCarriedProgressionState(config, carryOver, positionCount, overrideInitialChip)
    : getInitialProgressionState(config, positionCount);
  if (!carryOver) {
    if (!isNonFlatG0Config(config)) {
      state.currentBetSize = initialBet;
    }
    state.sequenceBaseBet = initialBet;
  }

  const oscarResets =
    config.mode === ManagementMode.OSCAR_GRID_ULTIMATE && Array.isArray(config.oscarCycleResetTimestamps)
      ? [...config.oscarCycleResetTimestamps].filter(Number.isFinite).sort((a, b) => a - b)
      : [];
  let resetIdx = 0;

  let startIndex = history.length - 1;
  const anchorRoundId = carryOver?.afterRoundId || config.cycleResetAfterRoundId;
  const anchorTimestamp = carryOver?.afterTimestamp ?? config.cycleResetTimestamp;
  if (anchorRoundId) {
    const anchorIdx = carryAnchorIdx !== -1 && anchorRoundId === carryOver?.afterRoundId
      ? carryAnchorIdx
      : history.findIndex(h => h.id === anchorRoundId);
    if (anchorIdx !== -1) {
      startIndex = anchorIdx - 1;
    }
  }
  const hasCycleResetTs =
    startIndex === history.length - 1 &&
    !anchorRoundId &&
    Number.isFinite(Number(anchorTimestamp)) &&
    Number(anchorTimestamp) > 0;
  const cycleResetTs = hasCycleResetTs ? Number(anchorTimestamp) : 0;

  // Chronological order (oldest first) without allocating a reversed copy
  for (let i = startIndex; i >= 0; i--) {
    const h = history[i];
    const roundTs = Number(h.timestamp || 0);
    if (hasCycleResetTs && roundTs <= cycleResetTs) {
      continue;
    }
    while (resetIdx < oscarResets.length && roundTs >= oscarResets[resetIdx]) {
      state = {
        ...getInitialProgressionState(config, positionCount),
        currentBetSize: initialBet,
        sequenceBaseBet: initialBet
      };
      resetIdx += 1;
    }

    let win = h.isWin;
    if (win === undefined && h.profit !== undefined && h.profit < 0) {
      win = false;
    }
    const resStr = String(h.result).toUpperCase().trim();
    const isTie = resStr === 'TIE' || resStr === 'T' || resStr === 'EMPATE' || resStr === 'E';
    const isPush = win === undefined || (h.profit === 0 && isTie);

    if (isPush) {
      continue;
    }

    state = updateProgressionState(
      state,
      win,
      h.profit,
      config,
      positionCount,
      initialChip,
      targetPayoutRatio
    );
  }

  while (resetIdx < oscarResets.length) {
    state = {
      ...getInitialProgressionState(config, positionCount),
      currentBetSize: initialBet,
      sequenceBaseBet: initialBet
    };
    resetIdx += 1;
  }

  return state;
};

/**
 * Calculates the proportional coverage bet size for individual positions in a group (e.g. Pleno + neighbors).
 * It divides the total current bet size (stake) by the number of selected positions (e.g., 11 for Pleno + 5 vizinhos),
 * and ensures that the total cost of all individual bets does not exceed the calculated stake.
 *
 * @param currentBetSize - The total calculated stake for the round.
 * @param positionCount - The number of selected positions.
 * @param step - The minimum chip value/step size (default: 0.10).
 * @returns An object with the individual bet size and the actual total cost.
 */
export const calculateProportionalCoverage = (
  currentBetSize: number,
  positionCount: number,
  step: number = 0.10
): { individualBetSize: number; actualTotalCost: number } => {
  if (positionCount <= 0) {
    return { individualBetSize: currentBetSize, actualTotalCost: currentBetSize };
  }

  // Ensure step is positive and non-zero to avoid division by zero or infinite decrement loop
  const safeStep = step <= 0 || isNaN(step) ? 0.10 : step;

  // Raw division of stake by positions count
  const rawIndividualBet = currentBetSize / positionCount;

  // Round down to the nearest step/chip increment with a tiny epsilon (0.005) 
  // to prevent float precision division errors from flooring a correct bet down (e.g. 4.9999 to 4.00)
  let individualBetSize = Math.floor((rawIndividualBet + 0.005) / safeStep) * safeStep;

  // Format to 2 decimal places to avoid floating point precision issues
  individualBetSize = Number(individualBetSize.toFixed(2));

  // Ensure individual bet is at least the step size (safeStep). If the calculated total bet is too small to cover 
  // all positions with at least 1 minimum chip, we must still bet at least 1 minimum chip per position.
  if (individualBetSize < safeStep) {
    individualBetSize = safeStep;
  }

  // Calculate actual total cost
  let actualTotalCost = individualBetSize * positionCount;

  // Strict fallback loop: if actualTotalCost still exceeds currentBetSize (due to float precision or edge cases),
  // we decrement individualBetSize by step until the total cost is strictly less than or equal to currentBetSize,
  // but we never go below the minimum chip size (safeStep) if positionCount > 0.
  while (Number(actualTotalCost.toFixed(2)) > currentBetSize && individualBetSize > safeStep) {
    individualBetSize = Math.max(safeStep, individualBetSize - safeStep);
    actualTotalCost = individualBetSize * positionCount;
  }

  // Final formatting to 2 decimal places
  individualBetSize = Number(individualBetSize.toFixed(2));
  actualTotalCost = Number(actualTotalCost.toFixed(2));

  return {
    individualBetSize,
    actualTotalCost
  };
};

export interface StopLossStepDetail {
  step: number;
  units: number;
  chipValue: number;
  mainBet: number;
  protectionBet: number;
  totalStepBet: number;
  accumulatedLoss: number;
}

export interface StopLossSequenceCalculation {
  baseChip: number;
  positionCount: number;
  lossCount: number;
  totalStopLossRequired: number;
  steps: StopLossStepDetail[];
}

export const calculateStopLossForLossSequence = (
  config: ManagementConfig,
  baseChip: number,
  positionCount: number,
  lossCount: number
): StopLossSequenceCalculation => {
  const isBaccarat = config.gameTarget === GameType.BACCARAT;
  const N = Math.max(1, positionCount);
  const chip = baseChip > 0 ? safeRoundMoney(baseChip) : 0.10;
  const N_losses = Math.max(1, Math.min(MAX_MANAGEMENT_LEVELS, Math.floor(lossCount)));

  const fibSequence = CACHED_FIB_SEQ;
  const padovanSequence = CACHED_PADOVAN_SEQ;
  const star22Seq = CACHED_STAR22_SEQ;
  const star20Seq = CACHED_STAR20_SEQ;
  let labList = config.mode === ManagementMode.LABOUCHERE
    ? ((config.customLabouchereSequence && config.customLabouchereSequence.length > 0)
        ? [...config.customLabouchereSequence]
        : [1, 2, 3])
    : [];

  let kellyBalance = (config as any).initialBalance && (config as any).initialBalance > 0
    ? (config as any).initialBalance
    : 1000;

  let accumulatedLoss = 0;
  const steps: StopLossStepDetail[] = [];

  for (let i = 1; i <= N_losses; i++) {
    let units = 1.0;

    switch (config.mode) {
      case ManagementMode.MARTINGALE:
        units = Math.pow(2, i - 1);
        break;
      case ManagementMode.FIBONACCI:
        units = fibSequence[i - 1] || fibSequence[fibSequence.length - 1];
        break;
      case ManagementMode.SOROS:
      case ManagementMode.REVERSE_MARTINGALE:
      case ManagementMode.SYSTEM_1326:
      case ManagementMode.OSCARS_GRIND: {
        if (i > 1) {
          const minMain = safeRoundMoney(chip * N);
          const minRecoveryStep = minMain + (isBaccarat ? MIN_REGISTERED_BACCARAT_CHIP : chip);
          const maxCap = Math.max(minMain, kellyBalance * (config.mode === ManagementMode.REVERSE_MARTINGALE ? 0.22 : 0.24));
          const effPayout = isBaccarat ? 0.95 : 1;
          let rawMain = minMain;
          if (config.mode === ManagementMode.REVERSE_MARTINGALE) {
            const brake = (i - 1) >= 3 ? 0.72 : 1.0;
            rawMain = Math.min(maxCap, Math.max(minRecoveryStep, minMain * (fibSequence[Math.min(fibSequence.length - 1, i)] || 2) * brake));
          } else if (config.mode === ManagementMode.SYSTEM_1326) {
            const brake = (i - 1) >= 2 ? 0.68 : 1.0;
            rawMain = Math.min(maxCap, Math.max(minRecoveryStep, Math.ceil(((accumulatedLoss * brake) / effPayout) + minMain * 0.45)));
          } else if (config.mode === ManagementMode.OSCARS_GRIND) {
            const brake = (i - 1) >= 3 ? 0.72 : 1.0;
            rawMain = Math.min(maxCap, Math.max(minRecoveryStep, Math.ceil(((accumulatedLoss * brake) / effPayout) + minMain * 0.50)));
          } else {
            const brake = (i - 1) >= 3 ? 0.70 : 1.0;
            rawMain = Math.min(maxCap, Math.max(minRecoveryStep, Math.ceil(((accumulatedLoss * brake) / effPayout) + minMain * 0.50)));
          }
          units = Math.max(1.0, rawMain / Math.max(0.01, chip * N));
        } else {
          units = 1.0;
        }
        break;
      }
      case ManagementMode.KELLY_CRITERION:
      case ManagementMode.APEX_KELLY_SOROS: {
        const minMain = safeRoundMoney(chip * N);
        const kellyMain = calculateKellyDynamicBet({
          bankrollVal: kellyBalance,
          level: i - 1,
          deficit: accumulatedLoss,
          baseUnit: minMain,
          isBaccarat,
          minChip: chip,
          minBet: Math.max(minMain, config.minBet || 0),
          maxBet: config.maxBet
        }).bet;
        units = kellyMain / Math.max(0.01, chip * N);
        break;
      }
      case ManagementMode.TITAN_HIBRIDO: {
        const minMain = safeRoundMoney(chip * N);
        const titanStartBal = (config as any).initialBalance && (config as any).initialBalance > 0
          ? (config as any).initialBalance
          : Math.max(1000, minMain * 100);
        const unit2 = getHybridTwoPctUnit({
          startingBankroll: titanStartBal,
          initialBet: minMain,
          initialChip: chip,
          isBaccarat,
          config
        });
        let stepMain = unit2;
        if (i > 1) {
          const lossIdx = i - 1;
          const frac = lossIdx >= 3 ? 0.65 : (lossIdx === 2 ? 0.85 : 1.0);
          const rawRec = Math.ceil((accumulatedLoss * frac + unit2) / 0.95);
          const maxShareBet = Math.max(minMain, isBaccarat ? Math.floor(kellyBalance * 0.26) : safeRoundMoney(kellyBalance * 0.26));
          stepMain = snapBetToRegisteredChips(Math.min(rawRec, maxShareBet), {
            isBaccarat,
            minChip: isBaccarat ? MIN_REGISTERED_BACCARAT_CHIP : chip,
            minBet: Math.max(minMain, config.minBet || 0),
            maxBet: config.maxBet ? Math.min(config.maxBet, maxShareBet) : maxShareBet,
            rounding: 'nearest'
          });
        }
        units = stepMain / Math.max(0.01, chip * N);
        break;
      }
      case ManagementMode.RELAMPAGO_HIBRIDO:
      case ManagementMode.FENIX_HIBRIDO:
      case ManagementMode.AGUIA_DUPLA: {
        const minMain = safeRoundMoney(chip * N);
        const startBal = (config as any).initialBalance && (config as any).initialBalance > 0
          ? (config as any).initialBalance
          : Math.max(1000, minMain * 100);
        const basePct = config.mode === ManagementMode.RELAMPAGO_HIBRIDO ? 0.015 : 0.02;
        const maxPct = config.mode === ManagementMode.FENIX_HIBRIDO ? 0.24 : 0.22;
        const unitBase = getHybridPctUnit({
          pct: basePct,
          startingBankroll: startBal,
          initialBet: minMain,
          initialChip: chip,
          isBaccarat,
          config
        });
        let rawMain = unitBase;
        if (i > 1) {
          const lossIdx = i - 1;
          if (config.mode === ManagementMode.RELAMPAGO_HIBRIDO) {
            rawMain = unitBase * (fibSequence[Math.min(lossIdx, fibSequence.length - 1)] || 1);
          } else if (config.mode === ManagementMode.FENIX_HIBRIDO) {
            const frac = lossIdx >= 2 ? 0.72 : 0.95;
            rawMain = Math.ceil((accumulatedLoss * frac + unitBase * 0.5) / 0.95);
          } else {
            rawMain = Math.max(unitBase, Math.ceil((accumulatedLoss * 0.55 + unitBase * 0.25) / 0.95));
          }
        }
        const maxShareBet = Math.max(minMain, isBaccarat ? Math.floor(kellyBalance * maxPct) : safeRoundMoney(kellyBalance * maxPct));
        const stepMain = snapBetToRegisteredChips(Math.min(rawMain, maxShareBet), {
          isBaccarat,
          minChip: isBaccarat ? MIN_REGISTERED_BACCARAT_CHIP : chip,
          minBet: Math.max(minMain, config.minBet || 0),
          maxBet: config.maxBet ? Math.min(config.maxBet, maxShareBet) : maxShareBet,
          rounding: 'nearest'
        });
        units = stepMain / Math.max(0.01, chip * N);
        break;
      }
      case ManagementMode.CYCLIC: {
        const cycle = [1, 2, 4, 8, 16];
        units = cycle[(i - 1) % cycle.length] || 1;
        break;
      }
      case ManagementMode.SISTEMA_2_GANHOS:
      case ManagementMode.D_ALEMBERT:
      case ManagementMode.NIVEL_FIXO_RECUPERACAO:
        units = i;
        break;
      case ManagementMode.SISTEMA_2U_REC1:
        units = 1 + 2 * (i - 1);
        break;
      case ManagementMode.STAR_2_2:
        units = star22Seq[i - 1] || star22Seq[star22Seq.length - 1];
        break;
      case ManagementMode.STAR_2_0:
        units = star20Seq[i - 1] || star20Seq[star20Seq.length - 1];
        break;
      case ManagementMode.DUTCH: {
        const dutchIdx = Math.floor((i - 1) / 3);
        units = 1 + dutchIdx * 2;
        break;
      }
      case ManagementMode.PADOVAN:
        units = padovanSequence[i - 1] || padovanSequence[padovanSequence.length - 1];
        break;
      case ManagementMode.OSCAR_GRID_ULTIMATE:
      case ManagementMode.SOBERANO_HIBRIDO:
        units = getOscarGridUnitsForLevel(i);
        break;
      case ManagementMode.LABOUCHERE: {
        if (labList.length === 0) labList = [1, 2, 3];
        units = labList.length === 1 ? labList[0] : labList[0] + labList[labList.length - 1];
        labList.push(units);
        break;
      }
      default:
        units = i;
        break;
    }

    const levelChipValue = isBaccarat
      ? snapBetToRegisteredChips(chip * units, { isBaccarat: true, rounding: 'nearest' })
      : safeRoundMoney(chip * units);
    const mainBet = safeRoundMoney(levelChipValue * N);
    
    const protUnits = getProtectionUnitsForConfig(config, isBaccarat);
    const protectionBet = protUnits > 0
      ? (isBaccarat
          ? snapBetToRegisteredChips(levelChipValue * protUnits, { isBaccarat: true, rounding: 'nearest' })
          : safeRoundMoney(levelChipValue * protUnits))
      : 0;

    const totalStepBet = safeRoundMoney(mainBet + protectionBet);
    accumulatedLoss = safeRoundMoney(accumulatedLoss + totalStepBet);
    if (
      config.mode === ManagementMode.KELLY_CRITERION ||
      config.mode === ManagementMode.APEX_KELLY_SOROS ||
      config.mode === ManagementMode.TITAN_HIBRIDO ||
      config.mode === ManagementMode.RELAMPAGO_HIBRIDO ||
      config.mode === ManagementMode.FENIX_HIBRIDO ||
      config.mode === ManagementMode.AGUIA_DUPLA
    ) {
      kellyBalance = Math.max(chip * N, kellyBalance - totalStepBet);
    }

    steps.push({
      step: i,
      units: Number(units.toFixed(2)),
      chipValue: levelChipValue,
      mainBet,
      protectionBet,
      totalStepBet,
      accumulatedLoss
    });
  }

  return {
    baseChip: chip,
    positionCount: N,
    lossCount: N_losses,
    totalStopLossRequired: accumulatedLoss,
    steps
  };
};

export const getOverrideChipForSignal = (sig: any, config: ManagementConfig): number | undefined => {
  if (!config) return undefined;
  if (!sig) return undefined;
  if (config.gameTarget === GameType.BACCARAT || sig.gameType === GameType.BACCARAT) return undefined;
  
  const baseChip = config.minChip && config.minChip > 0 ? config.minChip : (config.initialBet && config.initialBet > 0 ? config.initialBet : 0.10);

  if (!config.useCategoryChips) {
    return baseChip;
  }

  // 1. TPA84
  if (sig.isTpa84) {
    return config.chipTpa84 || baseChip;
  }
  
  // 2. S84 / Terminals (usually 11 numbers)
  if (sig.isRacetrack || sig.strategyId?.toLowerCase().includes('s84') || (sig.entryNumbers && sig.entryNumbers.length === 11)) {
    return config.chipS84 || baseChip;
  }
  
  // 3. Regions (Voisins, Orphelins, Tiers, Zero)
  const regions = ['voisins', 'tiers', 'orphelins', 'zero_spiel'];
  if (regions.some(r => sig.patternName?.toLowerCase().includes(r) || sig.entry?.toLowerCase().includes(r))) {
    return config.chipRegions || baseChip;
  }
  
  // 4. Sectors of the table (Dúzias, Colunas, High/Low, Even/Odd, Red/Black)
  const sectors = ['duzia', 'coluna', 'vermelho', 'preto', 'par', 'impar', 'high', 'low', 'maior', 'menor'];
  if (sectors.some(s => sig.patternName?.toLowerCase().includes(s) || sig.entry?.toLowerCase().includes(s))) {
    return config.chipSectors || baseChip;
  }
  
  // 5. Custom Racetrack Neighbors
  if (sig.isRacetrackNeighbor || sig.patternName?.toLowerCase().includes('vizinho') || sig.patternName?.toLowerCase().includes('neighbor')) {
    return config.chipRacetrack || baseChip;
  }
  
  return baseChip;
};

export const getPositionCountForSignal = (sig: any, gameType?: GameType): number => {
  if (gameType === GameType.BACCARAT || sig?.gameType === GameType.BACCARAT) {
    return 1;
  }

  if (!sig) return 11;

  const ent = sig.entry ? String(sig.entry).toLowerCase().trim() : '';
  const pat = sig.patternName ? String(sig.patternName).toLowerCase().trim() : '';
  const cat = sig.category ? String(sig.category).toLowerCase().trim() : '';
  const desc = sig.description ? String(sig.description).toLowerCase().trim() : '';
  const stratId = sig.strategyId ? String(sig.strategyId).toLowerCase().trim() : '';

  // Prioridade Absoluta: Estratégias de Terminais (S84, TPA84, Angel84, Plenos)
  if (sig.isTpa84 || stratId.includes('tpa84') || pat.includes('tpa84')) {
    return sig.unitsRequired || (sig.entryNumbers && sig.entryNumbers.length) || 24;
  }
  if (sig.isAngel84 || stratId.includes('angel84') || pat.includes('angel84')) {
    return sig.unitsRequired || (sig.entryNumbers && sig.entryNumbers.length) || 24;
  }
  if (
    sig.isRacetrack || 
    stratId.includes('s84') || 
    pat.includes('s84') || 
    ent.includes('terminal') || 
    pat.includes('terminal') || 
    cat.includes('terminal')
  ) {
    if (sig.entryNumbers && sig.entryNumbers.length > 0) {
      return sig.entryNumbers.length;
    }
    return sig.unitsRequired || 11;
  }

  // Generic dynamic position count for any Hybrid strategy (Mesa Híbrida)
  const isHybrid = ent.includes('híbrida') || ent.includes('hybrid') || ent.includes('hibrida') ||
                   stratId.includes('hybrid') || stratId.includes('híbrida') || stratId.includes('hibrida');

  if (isHybrid) {
    if (sig.unitsRequired !== undefined && sig.unitsRequired > 0) {
      return sig.unitsRequired;
    }
    if (sig.rules?.bets && Array.isArray(sig.rules.bets)) {
      return sig.rules.bets.reduce((acc: number, b: any) => acc + (b.amount || 1), 0);
    }
    return 8; // fallback
  }

  // 1. Regional Sectors (European racetrack bets: Voisins = 9 chips, Tiers = 6 chips, Orphelins = 5 chips, Zero Spiel = 4 chips)
  const sector = detectRegionalSector(sig);
  if (sector && REGIONAL_SECTOR_UNITS[sector]) {
    return REGIONAL_SECTOR_UNITS[sector];
  }

  // 1. Racetrack Regions / Sectors (French bets: Voisins, Tiers, Orphelins, Zero Spiel)
  // Voisins du Zéro covers 17 numbers with 9 chips
  // Tiers du Cylindre covers 12 numbers with 6 chips
  // Orphelins covers 8 numbers with 5 chips
  // Zero Spiel covers 7 numbers with 4 chips
  const isVoisins = ent.includes('voisins') || ent.includes('vizinhos de zero') || ent.includes('vizinhos do zero') || pat.includes('voisins') || pat.includes('vizinhos de zero') || pat.includes('vizinhos do zero') || desc.includes('voisins') || desc.includes('vizinhos de zero') || desc.includes('vizinhos do zero');
  const isTiers = ent.includes('tiers') || ent.includes('terço') || ent.includes('terco') || pat.includes('tiers') || pat.includes('terço') || pat.includes('terco') || desc.includes('tiers') || desc.includes('terço') || desc.includes('terco');
  const isOrphelins = ent.includes('orphelins') || ent.includes('órfãos') || ent.includes('orfaos') || pat.includes('orphelins') || pat.includes('órfãos') || pat.includes('orfaos') || desc.includes('orphelins') || desc.includes('órfãos') || desc.includes('orfaos');
  const isZeroSpiel = ent.includes('zero spiel') || ent.includes('jogo do zero') || ent.includes('jogo de zero') || ent.includes('du zero') || pat.includes('zero spiel') || pat.includes('jogo do zero') || pat.includes('jogo de zero') || pat.includes('du zero') || desc.includes('zero spiel') || desc.includes('jogo do zero') || desc.includes('jogo de zero') || desc.includes('du zero');

  if (isVoisins) {
    return 9;
  }
  if (isTiers) {
    return 6;
  }
  if (isOrphelins) {
    return 5;
  }
  if (isZeroSpiel) {
    return 4;
  }

  // 2. External Bets / Traditional Table Bets (Red, Black, Even, Odd, High, Low, Dozens, Columns, Baccarat P/B/T, etc.)
  // These are single bet spots on the layout, costing exactly 1 chip.
  const isExternalOrSimple = 
    ent === 'odd' || ent === 'even' || ent === 'red' || ent === 'black' || ent === 'high' || ent === 'low' ||
    ent === 'ímpar' || ent === 'impar' || ent === 'par' || ent === 'vermelho' || ent === 'preto' || 
    ent === 'maior' || ent === 'menor' || ent === 'player' || ent === 'banker' ||
    ent === 'jogador' || ent === 'banca' || ent === 'empate' || ent === 'tie' || ent === 'tier' ||
    ent === 'p' || ent === 'b' || ent === 't' ||
    ent.includes('red') || ent.includes('black') ||
    ent.includes('vermelho') || ent.includes('preto') || 
    ent.includes('par') || ent.includes('impar') || ent.includes('ímpar') || 
    ent.includes('even') || ent.includes('odd') || 
    ent.includes('high') || ent.includes('low') || 
    ent.includes('maior') || ent.includes('menor') ||
    ent.includes('dúzia') || ent.includes('duzia') || 
    ent.includes('coluna') || ent.includes('1-12') || ent.includes('13-24') || ent.includes('25-36') ||
    ent.includes('player') || ent.includes('banker') ||
    ent.includes('jogador') || ent.includes('banca') || ent.includes('empate') ||
    ent.includes('tie') || ent.includes('tier') ||
    cat.includes('externa') || cat.includes('dozen') || cat.includes('coluna') || cat.includes('dúzia');

  if (isExternalOrSimple) {
    return 1;
  }

  // 3. Numbers and Neighbors / Terminals and Neighbors / Racetrack Neighbors
  // Pleno and neighbors (e.g. Pleno 19 + 5 Vizinhos = 11 numbers covered, costing 11 chips)
  if (ent.includes('pleno')) {
    if (sig.entryNumbers && sig.entryNumbers.length > 0) {
      return sig.entryNumbers.length;
    }
    return 11; // Standard "Pleno + 5 neighbors" = 11 numbers/chips
  }

  // Terminals (Terminais) and neighbors
  if (ent.includes('terminal') || pat.includes('terminal') || cat.includes('terminal')) {
    if (sig.entryNumbers && sig.entryNumbers.length > 0) {
      return sig.entryNumbers.length;
    }
    if (stratId.includes('s84') || pat.includes('s84')) {
      return 11; // Terminal S84 covers 11 numbers
    }
    return 4; // Standard terminal covers 4 numbers on average (e.g. 3, 13, 23, 33)
  }

  // Racetrack neighbors
  if (sig.isRacetrackNeighbor || pat.includes('neighbor') || pat.includes('vizinho')) {
    if (sig.entryNumbers && sig.entryNumbers.length > 0) {
      return sig.entryNumbers.length;
    }
    return 5;
  }

  if (sig.entryNumbers && sig.entryNumbers.length > 0) {
    return sig.entryNumbers.length;
  }

  if (sig.unitsRequired !== undefined && sig.unitsRequired > 0) {
    return sig.unitsRequired;
  }

  // Fallbacks for layout positions (Split, Street, Corner, Line) costing 1 chip
  if (ent.includes('dividida') || ent.includes('split')) {
    return 1;
  }
  if (ent.includes('rua') || ent.includes('street')) {
    return 1;
  }
  if (ent.includes('canto') || ent.includes('corner')) {
    return 1;
  }
  if (ent.includes('linha') || ent.includes('line') || ent.includes('seisena')) {
    return 1;
  }

  return 11;
};

export const calculateRacetrackPayoutMultiplier = (numberDrawn: number, sig: any): { isRacetrack: boolean; multiplier: number } => {
  if (!sig || sig.gameType === GameType.BACCARAT) {
    return { isRacetrack: false, multiplier: 0 };
  }

  const ent = sig.entry ? String(sig.entry).toLowerCase().trim() : '';
  const pat = sig.patternName ? String(sig.patternName).toLowerCase().trim() : '';
  const desc = sig.description ? String(sig.description).toLowerCase().trim() : '';

  const isVoisins = ent.includes('voisins') || ent.includes('vizinhos de zero') || ent.includes('vizinhos do zero') || pat.includes('voisins') || pat.includes('vizinhos de zero') || pat.includes('vizinhos do zero') || desc.includes('voisins') || desc.includes('vizinhos de zero') || desc.includes('vizinhos do zero');
  const isTiers = ent.includes('tiers') || ent.includes('terço') || ent.includes('terco') || pat.includes('tiers') || pat.includes('terço') || pat.includes('terco') || desc.includes('tiers') || desc.includes('terço') || desc.includes('terco');
  const isOrphelins = ent.includes('orphelins') || ent.includes('órfãos') || ent.includes('orfaos') || pat.includes('orphelins') || pat.includes('órfãos') || pat.includes('orfaos') || desc.includes('orphelins') || desc.includes('órfãos') || desc.includes('orfaos');
  const isZeroSpiel = ent.includes('zero spiel') || ent.includes('jogo do zero') || ent.includes('jogo de zero') || ent.includes('du zero') || pat.includes('zero spiel') || pat.includes('jogo do zero') || pat.includes('jogo de zero') || pat.includes('du zero') || desc.includes('zero spiel') || desc.includes('jogo do zero') || desc.includes('jogo de zero') || desc.includes('du zero');

  if (isVoisins) {
    const voisinsNumbers = [0, 2, 3, 4, 7, 12, 15, 18, 19, 21, 22, 25, 26, 28, 29, 32, 35];
    if (!voisinsNumbers.includes(numberDrawn)) {
      return { isRacetrack: true, multiplier: 0 };
    }
    // Trio 0, 2, 3 pays 11:1 (returning 12x per chip, we put 2 chips here, so total payout is 24x the individual bet size)
    if ([0, 2, 3].includes(numberDrawn)) {
      return { isRacetrack: true, multiplier: 24 };
    }
    // Corner 25, 26, 28, 29 pays 8:1 (returning 9x per chip, we put 2 chips here, so total payout is 18x)
    if ([25, 26, 28, 29].includes(numberDrawn)) {
      return { isRacetrack: true, multiplier: 18 };
    }
    // Splits 4/7, 12/15, 18/21, 19/22, 32/35 pay 17:1 (returning 18x)
    return { isRacetrack: true, multiplier: 18 };
  }

  if (isTiers) {
    const voisinsTiers = [27, 13, 36, 11, 30, 8, 23, 10, 5, 24, 16, 33];
    if (!voisinsTiers.includes(numberDrawn)) {
      return { isRacetrack: true, multiplier: 0 };
    }
    // All bets are split bets (cavalos), returning 18x
    return { isRacetrack: true, multiplier: 18 };
  }

  if (isOrphelins) {
    const orphelinsNumbers = [1, 6, 9, 14, 17, 20, 31, 34];
    if (!orphelinsNumbers.includes(numberDrawn)) {
      return { isRacetrack: true, multiplier: 0 };
    }
    // Pleno 1 pays 35:1 (returning 36x)
    if (numberDrawn === 1) {
      return { isRacetrack: true, multiplier: 36 };
    }
    // Number 17 is in both splits (14/17 and 17/20), paying 18x twice (returning 36x)
    if (numberDrawn === 17) {
      return { isRacetrack: true, multiplier: 36 };
    }
    // Splits 6/9, 14/17, 17/20, 31/34 pay 17:1 (returning 18x)
    return { isRacetrack: true, multiplier: 18 };
  }

  if (isZeroSpiel) {
    const zeroSpielNumbers = [12, 35, 3, 26, 0, 32, 15];
    if (!zeroSpielNumbers.includes(numberDrawn)) {
      return { isRacetrack: true, multiplier: 0 };
    }
    // Pleno 26 pays 35:1 (returning 36x)
    if (numberDrawn === 26) {
      return { isRacetrack: true, multiplier: 36 };
    }
    // Splits 0/3, 12/15, 32/35 pay 17:1 (returning 18x)
    return { isRacetrack: true, multiplier: 18 };
  }

  return { isRacetrack: false, multiplier: 0 };
};



