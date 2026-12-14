import { GameResult, ManagementConfig, ManagementMode, GameType } from '../types';
import { detectRegionalSector, REGIONAL_SECTOR_UNITS } from '../constants';
import {
  computeNextDynamicOscarLevel,
  getOscarGridUnitsForLevel,
  normalizeSignedRoundNetUnits,
  OscarGridCycleStatus,
  roundUnits
} from './oscarGridUltimateEngine';

export const ALLOWED_CHIPS = [0.10, 0.20, 0.50, 1.00, 2.00, 2.50, 5.00, 10.00, 20.00, 25.00, 50.00, 100.00, 125.00, 200.00, 250.00, 500.00];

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
    let bet = minChip !== undefined && minChip > 0
      ? minChip
      : (targetBaseBet && targetBaseBet > 0 ? targetBaseBet : 1.0);
    if (minBet !== undefined && minBet > 0 && bet < minBet) bet = minBet;
    if (maxBet !== undefined && maxBet > 0 && bet > maxBet) bet = maxBet;
    return Number(bet.toFixed(2));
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
  if (Math.abs(val) < 1e12) return Number(val.toFixed(2));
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
  const seq = [1, 1, 2, 2];
  for (let i = 4; i < len; i++) {
    seq.push(seq[i - 2] + seq[i - 3]);
  }
  return seq;
};

const buildStar20Sequence = (targetLen: number): number[] => {
  const len = Math.max(12, targetLen);
  const seq = [1, 1, 1, 1, 1, 1, 1, 1, 2, 3, 4, 5];
  for (let i = 12; i < len; i++) {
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
  if (config.mode === ManagementMode.LABOUCHERE) {
    initialModeBet = defaultLabSequence.length === 1
      ? defaultLabSequence[0]
      : safeRoundMoney(defaultLabSequence[0] + defaultLabSequence[defaultLabSequence.length - 1]);
  } else if (config.mode === ManagementMode.KELLY_CRITERION) {
    const startingBankroll = (config as any).initialBalance && (config as any).initialBalance > 0
      ? (config as any).initialBalance
      : Math.max(1000, initialBet * 100);
    initialModeBet = safeRoundMoney(Math.max(initialBet, startingBankroll * 0.02));
    if (config.minBet !== undefined && config.minBet > 0) initialModeBet = Math.max(config.minBet, initialModeBet);
    if (config.maxBet !== undefined && config.maxBet > 0) initialModeBet = Math.min(config.maxBet, initialModeBet);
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
    cycleUnitsBalance: 0
  };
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

  // Positive progressions risk 1 unit per losing round
  if (
    config.mode === ManagementMode.SOROS ||
    config.mode === ManagementMode.REVERSE_MARTINGALE ||
    config.mode === ManagementMode.SYSTEM_1326
  ) {
    const unitChip = isBaccarat ? optimalBaccaratChip : baseChip;
    const stepBase = safeRoundMoney(unitChip * N);
    const roundsRisked = Math.max(1, levelsCount || 1);
    const protUnits = getProtectionUnitsForConfig(config, isBaccarat);
    let totalFlat = 0;
    for (let i = 0; i < roundsRisked; i++) {
      let mainStep = stepBase;
      if (config.minBet !== undefined && config.minBet > 0) mainStep = Math.max(config.minBet, mainStep);
      if (config.maxBet !== undefined && config.maxBet > 0) mainStep = Math.min(config.maxBet, mainStep);
      const protectionBet = protUnits > 0
        ? safeRoundMoney((isBaccarat ? mainStep : unitChip) * protUnits)
        : 0;
      totalFlat += mainStep + protectionBet;
    }
    return safeRoundMoney(totalFlat);
  }

  if (config.mode === ManagementMode.KELLY_CRITERION) {
    const unitChip = isBaccarat ? optimalBaccaratChip : baseChip;
    const minUnitBet = safeRoundMoney(unitChip * N);
    let simBal = initialBalance > 0 ? initialBalance : 1000;
    const protUnits = getProtectionUnitsForConfig(config, isBaccarat);
    let totalKellyLoss = 0;
    for (let i = 0; i <= levelsCount; i++) {
      let kellyMain = safeRoundMoney(Math.max(minUnitBet, simBal * 0.02));
      if (config.minBet !== undefined && config.minBet > 0) kellyMain = Math.max(config.minBet, kellyMain);
      if (config.maxBet !== undefined && config.maxBet > 0) kellyMain = Math.min(config.maxBet, kellyMain);
      const protBet = protUnits > 0 ? safeRoundMoney((kellyMain / N) * protUnits) : 0;
      const totalStep = kellyMain + protBet;
      totalKellyLoss += totalStep;
      simBal = Math.max(minUnitBet, simBal - totalStep);
    }
    return safeRoundMoney(totalKellyLoss);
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
      case ManagementMode.OSCARS_GRIND:
        units = 1.0; // Maintains 1u on consecutive losses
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
      ? safeRoundMoney(levelChipValue * protUnits)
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
    const protectionBet = protUnits > 0 ? safeRoundMoney(levelChipValue * protUnits) : 0;
    return safeRoundMoney(mainBet + protectionBet);
  };

  if (
    config.mode === ManagementMode.SOROS ||
    config.mode === ManagementMode.REVERSE_MARTINGALE ||
    config.mode === ManagementMode.SYSTEM_1326
  ) {
    const roundsRisked = Math.max(1, levelsCount || 1);
    let posUnits = 1;
    if (config.mode === ManagementMode.SYSTEM_1326) {
      const cycle1326 = [1, 3, 2, 6];
      posUnits = cycle1326[Math.min(3, levelsCount)] || 1;
    } else if (levelsCount > 0) {
      posUnits = Math.pow(2, levelsCount - 1);
    }
    return {
      levelsCount,
      levelLabel: levelsCount === 0 ? 'G0' : `N${levelsCount}`,
      stopLossLabel: `Stop Loss (${roundsRisked} ${roundsRisked === 1 ? 'Perda' : 'Perdas'})`,
      levelBet: clampStepBet(posUnits),
      cumulativeStopLoss
    };
  }

  if (config.mode === ManagementMode.KELLY_CRITERION) {
    const minUnitBet = safeRoundMoney(effectiveBaseUnit * N);
    const simBal = initialBalance > 0 ? initialBalance : 1000;
    let kellyMain = safeRoundMoney(Math.max(minUnitBet, simBal * 0.02));
    if (config.minBet !== undefined && config.minBet > 0) kellyMain = Math.max(config.minBet, kellyMain);
    if (config.maxBet !== undefined && config.maxBet > 0) kellyMain = Math.min(config.maxBet, kellyMain);
    const protBet = protUnits > 0 ? safeRoundMoney((kellyMain / N) * protUnits) : 0;
    return {
      levelsCount,
      levelLabel: '2%',
      stopLossLabel: levelsCount > 0 ? `Stop Loss (Soma G0–G${levelsCount})` : 'Stop Loss (G0)',
      levelBet: safeRoundMoney(kellyMain + protBet),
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
    case ManagementMode.OSCARS_GRIND:
      units = 1;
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

  const effectiveProfit = profit !== undefined
    ? profit
    : (win === true ? currentBet * (targetPayoutRatio ?? 1) : (win === false ? -currentBet : 0));

  let runningProfit = (state.runningProfit || 0) + effectiveProfit;
  let maxRunningProfit = state.maxRunningProfit || 0;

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
  let systemUnits = state.systemUnits !== undefined && state.systemUnits >= 1 ? state.systemUnits : 1;
  let dutchBlockRounds = state.dutchBlockRounds !== undefined ? state.dutchBlockRounds : 0;
  let dutchBlockProfit = state.dutchBlockProfit !== undefined ? state.dutchBlockProfit : 0;
  let labouchereLossSteps = state.labouchereLossSteps !== undefined ? state.labouchereLossSteps : 0;
  let cycleUnitsBalance = state.cycleUnitsBalance !== undefined ? state.cycleUnitsBalance : 0;

  if (runningProfit > maxRunningProfit) {
    maxRunningProfit = runningProfit;
  }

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
      cycleUnitsBalance
    };
  }

  const lostAmount = win === false ? (effectiveProfit < 0 ? Math.abs(effectiveProfit) : currentBet) : 0;
  const wonAmount = win === true ? (effectiveProfit > 0 ? effectiveProfit : currentBet * (targetPayoutRatio ?? 1)) : 0;

  if (config.mode === ManagementMode.MARTINGALE) {
    // Original Martingale: Start at 1U base bet, double (2x) after every loss up to configured max levels,
    // and reset immediately to 1U base bet upon any win (recovering all accumulated losses + 1U net profit).
    if (win === true) {
      currentBet = initialBet;
      currentLevel = 0;
      cycleLoss = 0;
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
    // Classic Soros (Positive Progression): Compound bet + profit on win up to levelsCount; reset to 1U on loss.
    if (win === true) {
      currentLevel += 1;
      if (levelsCount === 0 || currentLevel >= levelsCount) {
        if (config.keepAtMaxGale && levelsCount > 0) {
          currentLevel = levelsCount - 1;
        } else {
          currentBet = initialBet;
          currentLevel = 0;
        }
      } else {
        currentBet = currentBet + wonAmount;
      }
    } else {
      currentBet = initialBet;
      currentLevel = 0;
    }
    consecutiveWins = 0;
    cycleLoss = 0;
  }
  else if (config.mode === ManagementMode.REVERSE_MARTINGALE) {
    // Classic Reverse Martingale (Parlay): Multiply on consecutive wins up to levelsCount; reset on loss.
    if (win === true) {
      consecutiveWins += 1;
      if (levelsCount === 0 || consecutiveWins >= levelsCount) {
        if (config.keepAtMaxGale && levelsCount > 0) {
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
    } else {
      currentBet = initialBet;
      consecutiveWins = 0;
      currentLevel = 0;
    }
    cycleLoss = 0;
  }
  else if (config.mode === ManagementMode.SYSTEM_1326) {
    // Classic 1-3-2-6 System respecting configured levelsCount (0..3+) and keepAtMaxGale
    const cycle = [1, 3, 2, 6];
    const maxStep = Math.min(3, levelsCount);
    if (win === true) {
      consecutiveWins += 1;
      if (maxStep === 0 || consecutiveWins > maxStep) {
        if (config.keepAtMaxGale && maxStep > 0) {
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
    } else {
      consecutiveWins = 0;
      currentLevel = 0;
      currentBet = initialBet;
    }
    cycleLoss = 0;
  }
  else if (config.mode === ManagementMode.FIBONACCI) {
    // Classic Fibonacci: +1 index on loss, -2 indices on win (min 0).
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
        cycleLoss = 0;
      }
    }
    currentLevel = fibIndex;
    currentBet = (currentLevel === 0 ? initialBet : sequenceBaseBet) * (fibSequence[fibIndex] || 1);
    consecutiveWins = 0;
  }
  else if (config.mode === ManagementMode.D_ALEMBERT) {
    // Classic D'Alembert: +1U on loss, -1U on win (min 1U).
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
        cycleLoss = 0;
      }
    }
    currentBet = (currentLevel === 0 ? initialBet : sequenceBaseBet) * (1 + currentLevel);
    consecutiveWins = 0;
  }
  else if (config.mode === ManagementMode.CYCLIC) {
    // Classic Cyclic: Advance through [1, 2, 4, 8, 16] on loss up to levelsCount; reset on any win.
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
      currentLevel = 0;
      cycleLoss = 0;
      currentBet = initialBet;
    }
    consecutiveWins = 0;
  }
  else if (config.mode === ManagementMode.SISTEMA_2_GANHOS) {
    // Sistema 2 Ganhos: +1U on loss; hold bet on 1st win; -1U on 2 consecutive wins.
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
          if (currentLevel === 0) cycleLoss = 0;
        }
        currentBet = (currentLevel === 0 ? initialBet : sequenceBaseBet) * (1 + currentLevel);
      }
    }
  }
  else if (config.mode === ManagementMode.SISTEMA_2U_REC1) {
    // Sistema +2U / -1U: Loss adds +2U, Win subtracts -1U (minimum 1U).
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
      if (systemUnits === 1) cycleLoss = 0;
    }
    currentLevel = systemUnits <= 1 ? 0 : Math.min(levelsCount, Math.ceil((systemUnits - 1) / 2));
    currentBet = (systemUnits === 1 ? initialBet : sequenceBaseBet) * systemUnits;
    consecutiveWins = 0;
  }
  else if (config.mode === ManagementMode.OSCARS_GRIND) {
    // Classic Oscar's Grind: +1U cycle target; keep bet on loss, +1U on win (capped accounting for payout ratio so cycle closes >= +1U).
    const unit = sequenceBaseBet > 0 ? sequenceBaseBet : initialBet;
    const payout = targetPayoutRatio && targetPayoutRatio > 0 ? targetPayoutRatio : 1;
    const chipUnit = initialChip > 0 ? initialChip : unit;
    if (win === false) {
      cycleProfit -= lostAmount;
      const curUnits = Math.max(1, Math.round(currentBet / unit));
      currentLevel = Math.min(levelsCount, curUnits - 1);
    } else {
      cycleProfit += wonAmount;
      if (cycleProfit >= unit - 0.001) {
        currentBet = initialBet;
        cycleProfit = 0;
        cycleLoss = 0;
        currentLevel = 0;
      } else {
        const capRaw = (unit - cycleProfit) / payout;
        const capSteps = Math.max(1, Math.ceil((capRaw - 1e-9) / chipUnit));
        const capBet = Math.max(unit, capSteps * chipUnit);
        let nextBet = Math.min(currentBet + unit, capBet);
        nextBet = Math.max(unit, Math.ceil((nextBet - 1e-9) / chipUnit) * chipUnit);
        const nextLevel = Math.max(0, Math.round((nextBet - unit) / unit));
        if (nextLevel > levelsCount) {
          if (config.keepAtMaxGale) {
            currentLevel = levelsCount;
            currentBet = unit * (1 + levelsCount);
          } else {
            currentLevel = 0;
            cycleProfit = 0;
            cycleLoss = 0;
            currentBet = initialBet;
          }
        } else {
          currentLevel = nextLevel;
          currentBet = nextBet;
        }
      }
    }
    consecutiveWins = 0;
  }
  else if (config.mode === ManagementMode.LABOUCHERE) {
    // Classic Labouchere: Bet = first + last; Win removes first & last; Loss appends lost bet.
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
        labouchereList = getDefaultLabSequence(initialBet);
        labouchereLossSteps = 0;
        currentLevel = 0;
        cycleLoss = 0;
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
    const startingBankroll = (config as any).initialBalance && (config as any).initialBalance > 0
      ? (config as any).initialBalance
      : Math.max(1000, initialBet * 100);
    const bankrollVal = Math.max(initialBet, startingBankroll + runningProfit);
    const f = 0.02;
    currentBet = safeRoundMoney(Math.max(initialBet, bankrollVal * f));
    currentLevel = 0;
    consecutiveWins = 0;
    cycleLoss = 0;
  }
  else if (config.mode === ManagementMode.NIVEL_FIXO_RECUPERACAO) {
    // NFR84: Advance level on Loss; stay at same level on Win while cycleLoss > 0; reset when cycleLoss <= 0.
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
      if (cycleLoss <= 0) {
        currentLevel = 0;
        cycleLoss = 0;
      }
    }
    currentBet = (currentLevel === 0 ? initialBet : sequenceBaseBet) * (1 + currentLevel);
    consecutiveWins = 0;
  }
  else if (config.mode === ManagementMode.STAR_2_2) {
    // Star 2.2: Smooth progression, 1st win plays 1.5x at same step, 2nd consecutive win resets cycle.
    if (win === false) {
      cycleLoss += lostAmount;
      consecutiveWins = 0;
      currentLevel += 1;
      if (currentLevel > levelsCount) {
        if (config.keepAtMaxGale) {
          currentLevel = levelsCount;
          currentBet = sequenceBaseBet * (star22Seq[currentLevel] || 1);
        } else {
          currentLevel = 0;
          cycleLoss = 0;
          currentBet = initialBet;
        }
      } else {
        currentBet = sequenceBaseBet * (star22Seq[currentLevel] || 1);
      }
    } else {
      cycleLoss = Math.max(0, cycleLoss - wonAmount);
      if (consecutiveWins === 0) {
        consecutiveWins = 1;
        const seqVal = star22Seq[Math.min(currentLevel, star22Seq.length - 1)] || 1;
        currentBet = (currentLevel === 0 ? initialBet : sequenceBaseBet) * Math.max(1, Number((seqVal * 1.5).toFixed(2)));
      } else {
        consecutiveWins = 0;
        currentLevel = 0;
        cycleLoss = 0;
        currentBet = initialBet;
      }
    }
  }
  else if (config.mode === ManagementMode.STAR_2_0) {
    // Star 2.0 unified directly against star20Seq [1x7 (Estágio 1), 1, 2, 3, 4, 5, 7, 9, 12...] (Estágio 2);
    // 1st win parlays 2x at current step; 2 consecutive wins reset cycle to level 0.
    const prevConsecutiveWins = state.consecutiveWins;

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
      const stepMult = star20Seq[Math.min(currentLevel, star20Seq.length - 1)] || 1;
      currentBet = (currentLevel === 0 ? initialBet : sequenceBaseBet) * stepMult;
    } else {
      cycleLoss = Math.max(0, cycleLoss - wonAmount);
      if (prevConsecutiveWins === 0) {
        consecutiveWins = 1;
        const stepMult = star20Seq[Math.min(currentLevel, star20Seq.length - 1)] || 1;
        currentBet = (currentLevel === 0 ? initialBet : sequenceBaseBet) * stepMult * 2;
      } else {
        consecutiveWins = 0;
        currentLevel = 0;
        cycleLoss = 0;
        currentBet = initialBet;
      }
    }
  }
  else if (config.mode === ManagementMode.DUTCH) {
    // Classic Dutch System: 3-round blocks on odd unit progression [1, 3, 5, 7, 9...], bounded by levelsCount total rounds.
    dutchBlockRounds += 1;
    dutchBlockProfit += effectiveProfit;
    if (win === false) {
      cycleLoss += lostAmount;
    } else {
      cycleLoss = Math.max(0, cycleLoss - wonAmount);
    }

    if (dutchBlockRounds >= 3) {
      const blockPositive = dutchBlockProfit > 0 || cycleLoss <= 0;
      dutchBlockRounds = 0;
      dutchBlockProfit = 0;
      if (blockPositive) {
        currentLevel = 0;
        cycleLoss = 0;
        currentBet = initialBet;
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
    // Classic Padovan: Advance +1 step on loss; reset to 1U on win.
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
      currentLevel = 0;
      cycleLoss = 0;
      currentBet = initialBet;
    }
    consecutiveWins = 0;
  }
  else if (config.mode === ManagementMode.OSCAR_GRID_ULTIMATE) {
    // OSCAR GRID ULTIMATE — MODO DINÂMICO (Níveis 1..100, sem reset automático ao atingir >= 0)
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
    cycleProfit = safeRoundMoney(nextSaldo * safeUnit);
    cycleLoss = nextSaldo < -1e-6 ? safeRoundMoney(Math.abs(nextSaldo) * safeUnit) : 0;
    currentLevel = nextLevel - 1;
    const nextUnits = getOscarGridUnitsForLevel(nextLevel);
    currentBet = (currentLevel === 0 && nextSaldo === 0 ? initialBet : unit) * nextUnits;
    consecutiveWins = 0;
  }

  const preserveFractionalPrecision =
    config.mode === ManagementMode.SOROS ||
    config.mode === ManagementMode.KELLY_CRITERION ||
    (config.mode === ManagementMode.STAR_2_2 && consecutiveWins === 1);

  const roundingUnit = (isBaccarat || N === 1) ? initialChip : initialBet;
  if (!preserveFractionalPrecision && Number.isFinite(currentBet) && roundingUnit > 0) {
    currentBet = Math.max(roundingUnit, Math.round(currentBet / roundingUnit) * roundingUnit);
  }
  if (config.minBet !== undefined && config.minBet > 0) {
    currentBet = Math.max(config.minBet, currentBet);
  }
  if (config.maxBet !== undefined && config.maxBet > 0) {
    currentBet = Math.min(config.maxBet, currentBet);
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
    cycleUnitsBalance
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

  let state = getInitialProgressionState(config, positionCount);
  if (config.mode !== ManagementMode.LABOUCHERE && config.mode !== ManagementMode.KELLY_CRITERION) {
    state.currentBetSize = initialBet;
  }
  state.sequenceBaseBet = initialBet;

  const oscarResets =
    config.mode === ManagementMode.OSCAR_GRID_ULTIMATE && Array.isArray(config.oscarCycleResetTimestamps)
      ? [...config.oscarCycleResetTimestamps].filter(Number.isFinite).sort((a, b) => a - b)
      : [];
  let resetIdx = 0;

  let startIndex = history.length - 1;
  if (config.cycleResetAfterRoundId) {
    const anchorIdx = history.findIndex(h => h.id === config.cycleResetAfterRoundId);
    if (anchorIdx !== -1) {
      startIndex = anchorIdx - 1;
    }
  }
  const hasCycleResetTs =
    startIndex === history.length - 1 &&
    Number.isFinite(Number(config.cycleResetTimestamp)) &&
    Number(config.cycleResetTimestamp) > 0;
  const cycleResetTs = hasCycleResetTs ? Number(config.cycleResetTimestamp) : 0;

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
      case ManagementMode.OSCARS_GRIND:
      case ManagementMode.SOROS:
      case ManagementMode.REVERSE_MARTINGALE:
      case ManagementMode.SYSTEM_1326:
        units = 1.0; // On consecutive losses, these modes stay at or reset to 1 unit
        break;
      case ManagementMode.KELLY_CRITERION: {
        const minMain = safeRoundMoney(chip * N);
        const kellyMain = safeRoundMoney(Math.max(minMain, kellyBalance * 0.02));
        units = kellyMain / Math.max(0.01, chip * N);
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

    const levelChipValue = safeRoundMoney(chip * units);
    const mainBet = safeRoundMoney(levelChipValue * N);
    
    const protUnits = getProtectionUnitsForConfig(config, isBaccarat);
    const protectionBet = protUnits > 0
      ? safeRoundMoney(levelChipValue * protUnits)
      : 0;

    const totalStepBet = safeRoundMoney(mainBet + protectionBet);
    accumulatedLoss = safeRoundMoney(accumulatedLoss + totalStepBet);
    if (config.mode === ManagementMode.KELLY_CRITERION) {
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



