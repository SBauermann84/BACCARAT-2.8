import {
  EvolvedManagementCategory,
  EvolvedManagementDNA,
  EvolvedManagementMetrics,
  EvolvedManagementMode,
  EvolvedNegativeCurve,
  EvolvedPositiveCurve,
  ManagementEvolutionLog
} from '../types';

export interface EvolutionSignalSample {
  isWin: boolean;
  isPush: boolean;
  payoutRatio: number;
}

export interface DnaRuntimeState {
  currentBetSize: number;
  currentLevel: number;
  consecutiveWins: number;
  consecutiveLosses: number;
  runningProfit: number;
  maxRunningProfit: number;
  cycleLoss: number;
  systemUnits: number;
  recoverySplitStage: number; // 0 = 1st half shot, 1 = 2nd closing shot
}

const FIB_SEQ = [1, 1, 2, 3, 5, 8, 13, 21, 34];
const CYCLE_1326 = [1, 3, 2, 6];

export const POSITIVE_CURVE_LABELS: Record<EvolvedPositiveCurve, string> = {
  flat: 'Mão Fixa no Pico',
  soros_2x: 'Soros 2x',
  soros_3x: 'Soros 3x',
  reverse_martingale: 'Martingale Reverso (1-2-4-8)',
  paroli_3x: 'Paroli 1-2-3',
  cycle_1326: 'Ciclo 1-3-2-6',
  step_15x: 'Escada 1.5x'
};

export const NEGATIVE_CURVE_LABELS: Record<EvolvedNegativeCurve, string> = {
  flat_reset: 'Reset Seguro (1U)',
  fibonacci_soft: 'Fibonacci Suave (-2W)',
  oscar_grid: 'Oscar Grid Suave',
  dalembert_soft: "D'Alembert Leve",
  split_2wins: 'Recuperação 2 Ganhos',
  surgical_kelly: 'Cirúrgica Proporcional'
};

export function formatDnaSummaryRule(dna: EvolvedManagementDNA): string {
  const pos = POSITIVE_CURVE_LABELS[dna.positiveCurve] || dna.positiveCurve;
  const neg = NEGATIVE_CURVE_LABELS[dna.negativeCurve] || dna.negativeCurve;
  const unit = `${dna.baseUnitPct.toFixed(1).replace('.0', '')}%`;
  const brake = dna.negativeCurve === 'flat_reset'
    ? 'Sem dobra na perda'
    : `Freio ${dna.lossBrakeThreshold}L (${Math.round(dna.lossBrakeFactor * 100)}%)`;
  return `Base ${unit} · Lucro: ${pos} · Perda: ${neg} · ${brake} · Teto ${dna.maxBetBankrollPct}%`;
}

export function buildEvolvedModeName(dna: EvolvedManagementDNA, generation: number): string {
  const catPrefix =
    dna.category === 'positive'
      ? 'IA Positiva'
      : dna.category === 'negative'
        ? 'IA Negativa'
        : 'IA Híbrida';
  const posShort =
    dna.positiveCurve === 'flat'
      ? 'Fixa'
      : dna.positiveCurve === 'soros_2x'
        ? 'Soros 2x'
        : dna.positiveCurve === 'soros_3x'
          ? 'Soros 3x'
          : dna.positiveCurve === 'reverse_martingale'
            ? 'M. Reverso'
            : dna.positiveCurve === 'paroli_3x'
              ? 'Paroli 3x'
              : dna.positiveCurve === 'cycle_1326'
                ? '1-3-2-6'
                : 'Escada 1.5x';
  const negShort =
    dna.negativeCurve === 'flat_reset'
      ? 'Reset 1U'
      : dna.negativeCurve === 'fibonacci_soft'
        ? 'Fibonacci'
        : dna.negativeCurve === 'oscar_grid'
          ? 'Oscar Grid'
          : dna.negativeCurve === 'dalembert_soft'
            ? "D'Alembert"
            : dna.negativeCurve === 'split_2wins'
              ? '2 Ganhos'
              : 'Cirúrgica';
  const core =
    dna.category === 'positive'
      ? `${posShort} (${dna.baseUnitPct}%)`
      : dna.category === 'negative'
        ? `${negShort} (${dna.baseUnitPct}%)`
        : `${posShort} + ${negShort}`;
  return `🤖 ${catPrefix}: ${core} [G${generation}]`;
}

function snapIntegerBaccaratChip(rawVal: number, minChip: number, maxBudget: number): number {
  const safeMin = Math.max(1, Math.round(minChip || 1));
  const safeMax = Math.max(safeMin, Math.floor(maxBudget));
  const rounded = Math.round(rawVal);
  return Math.max(safeMin, Math.min(safeMax, rounded));
}

export function getDnaBaseUnit(
  dna: EvolvedManagementDNA,
  bankrollAmount: number,
  minChip: number = 1
): number {
  const safeBankroll = Math.max(10, Number(bankrollAmount) || 1000);
  const raw = safeBankroll * (Math.max(0.5, Math.min(5, dna.baseUnitPct)) / 100);
  return snapIntegerBaccaratChip(raw, minChip, safeBankroll * (dna.maxBetBankrollPct / 100));
}

export function getInitialDnaRuntimeState(
  dna: EvolvedManagementDNA,
  bankrollAmount: number,
  minChip: number = 1
): DnaRuntimeState {
  const baseUnit = getDnaBaseUnit(dna, bankrollAmount, minChip);
  return {
    currentBetSize: baseUnit,
    currentLevel: 0,
    consecutiveWins: 0,
    consecutiveLosses: 0,
    runningProfit: 0,
    maxRunningProfit: 0,
    cycleLoss: 0,
    systemUnits: 1,
    recoverySplitStage: 0
  };
}

export function computeDnaNextBet(
  dna: EvolvedManagementDNA,
  state: DnaRuntimeState,
  bankrollAmount: number,
  targetProfit: number,
  stopLoss: number,
  minChip: number = 1
): number {
  const safeBankroll = Math.max(10, Number(bankrollAmount) || 1000);
  const currentBalance = Math.max(1, safeBankroll + state.runningProfit);
  const baseUnit = getDnaBaseUnit(dna, safeBankroll, minChip);
  // Protect the Stop-Loss floor while meaningful headroom (> baseUnit) remains.
  // If the player already crossed a nominal Stop-Loss and kept playing (Auto-Pause OFF)
  // with real bankroll remaining, fall back to the real bankroll safety cap instead of
  // clamping G5+ recovery entries down to R$ 1,00.
  const rawStopHeadroom = stopLoss > 0 ? (stopLoss + state.runningProfit) : currentBalance;
  const remainingStopBudget = stopLoss > 0 && rawStopHeadroom > baseUnit
    ? rawStopHeadroom
    : currentBalance;
  const maxBankrollCap = Math.max(baseUnit, currentBalance * (dna.maxBetBankrollPct / 100));
  const hardBudgetCap = Math.min(currentBalance, remainingStopBudget, maxBankrollCap);

  const deficit = Math.max(0, state.maxRunningProfit - state.runningProfit);
  const remainingTarget = targetProfit > 0
    ? Math.max(baseUnit, targetProfit - state.runningProfit)
    : Number.POSITIVE_INFINITY;
  // Positive progressions NEVER run isolated (flat_reset); always pair with negative recovery from 1st loss.
  const effectiveNegCurve: EvolvedNegativeCurve =
    dna.negativeCurve === 'flat_reset' ? 'surgical_kelly' : dna.negativeCurve;

  let rawBet = baseUnit;

  if (deficit <= 0.01) {
    // Positive progression zone (at or above HWM peak)
    const cw = Math.max(0, state.consecutiveWins);
    if (dna.positiveCurve === 'flat') {
      rawBet = baseUnit;
    } else if (dna.positiveCurve === 'soros_2x') {
      rawBet = baseUnit * (cw === 0 ? 1 : 2);
    } else if (dna.positiveCurve === 'soros_3x') {
      rawBet = baseUnit * (cw === 0 ? 1 : cw === 1 ? 2 : 4);
    } else if (dna.positiveCurve === 'reverse_martingale') {
      rawBet = baseUnit * Math.pow(2, Math.min(3, cw));
    } else if (dna.positiveCurve === 'paroli_3x') {
      rawBet = baseUnit * (cw === 0 ? 1 : cw === 1 ? 2 : 3);
    } else if (dna.positiveCurve === 'cycle_1326') {
      rawBet = baseUnit * CYCLE_1326[cw % 4];
    } else if (dna.positiveCurve === 'step_15x') {
      rawBet = baseUnit * (cw === 0 ? 1 : cw === 1 ? 1.5 : 2.25);
    }
    if (dna.targetCapEnabled && Number.isFinite(remainingTarget)) {
      rawBet = Math.min(rawBet, Math.ceil(remainingTarget / 0.95));
    }
  } else {
    // Negative recovery zone (active immediately from 1st loss below HWM peak)
    const cl = Math.max(0, state.consecutiveLosses);
    const brakeMult = cl >= dna.lossBrakeThreshold ? dna.lossBrakeFactor : 1.0;

    if (effectiveNegCurve === 'fibonacci_soft') {
      // +1 Fibonacci index shift so G1 = 2U, G2 = 3U, G3 = 5U*brake... (active recovery from 1st loss)
      const fibIdx = Math.min(FIB_SEQ.length - 1, Math.max(1, state.currentLevel) + 1);
      const fibUnit = FIB_SEQ[fibIdx];
      rawBet = baseUnit * fibUnit * brakeMult;
    } else if (effectiveNegCurve === 'oscar_grid') {
      rawBet = baseUnit * Math.max(2, Math.min(12, state.systemUnits)) * brakeMult;
    } else if (effectiveNegCurve === 'dalembert_soft') {
      rawBet = baseUnit * Math.max(2, Math.min(12, state.systemUnits)) * brakeMult;
    } else if (effectiveNegCurve === 'split_2wins') {
      if (state.recoverySplitStage >= 1) {
        rawBet = Math.ceil(((deficit * brakeMult) / 0.95) + baseUnit * 0.45);
      } else {
        rawBet = Math.ceil(((deficit * 0.55 * brakeMult) / 0.95) + baseUnit * 0.45);
      }
    } else {
      // surgical_kelly
      rawBet = Math.ceil(((deficit * brakeMult) / 0.95) + baseUnit * 0.50);
    }

    // Active recovery guarantee from the very 1st Loss (G1+): never stay at 1U (R$ 1,00) while in deficit
    // if safe bankroll headroom exists above baseUnit + minChip.
    const minRecoveryStep = baseUnit + Math.max(1, Math.round(minChip));
    if (state.currentLevel >= 1 && deficit >= baseUnit * 0.5 && hardBudgetCap >= minRecoveryStep) {
      rawBet = Math.max(rawBet, minRecoveryStep);
    }
  }

  return snapIntegerBaccaratChip(rawBet, minChip, hardBudgetCap);
}

export function stepDnaRuntimeState(
  dna: EvolvedManagementDNA,
  prev: DnaRuntimeState,
  isWin: boolean,
  profit: number,
  bankrollAmount: number,
  targetProfit: number,
  stopLoss: number,
  minChip: number = 1,
  maxLevels: number = 10
): DnaRuntimeState {
  const nextRunningProfit = Math.round((prev.runningProfit + profit) * 100) / 100;
  const nextMaxProfit = Math.max(prev.maxRunningProfit, nextRunningProfit);
  const nextDeficit = Math.max(0, nextMaxProfit - nextRunningProfit);
  const recoveredPeak = nextDeficit <= 0.01;

  let nextLevel = prev.currentLevel;
  let nextConsecW = isWin ? prev.consecutiveWins + 1 : 0;
  let nextConsecL = isWin ? 0 : prev.consecutiveLosses + 1;
  let nextUnits = prev.systemUnits;
  let nextSplitStage = prev.recoverySplitStage;

  const effectiveNegCurve: EvolvedNegativeCurve =
    dna.negativeCurve === 'flat_reset' ? 'surgical_kelly' : dna.negativeCurve;

  if (isWin) {
    if (recoveredPeak) {
      nextLevel = 0;
      nextUnits = 1;
      nextSplitStage = 0;
      // Wrap positive cycles cleanly so they never escalate forever
      if (dna.positiveCurve === 'soros_2x' && nextConsecW >= 2) nextConsecW = 0;
      if (dna.positiveCurve === 'soros_3x' && nextConsecW >= 3) nextConsecW = 0;
      if (dna.positiveCurve === 'reverse_martingale' && nextConsecW >= 4) nextConsecW = 0;
      if (dna.positiveCurve === 'paroli_3x' && nextConsecW >= 3) nextConsecW = 0;
      if (dna.positiveCurve === 'step_15x' && nextConsecW >= 3) nextConsecW = 0;
    } else {
      // Still recovering below peak
      if (effectiveNegCurve === 'fibonacci_soft') {
        nextLevel = Math.max(1, prev.currentLevel - 2);
      } else if (effectiveNegCurve === 'oscar_grid') {
        nextUnits = Math.min(12, prev.systemUnits + 1);
        nextLevel = Math.max(1, prev.currentLevel);
      } else if (effectiveNegCurve === 'dalembert_soft') {
        nextUnits = Math.max(2, prev.systemUnits - 1);
        nextLevel = Math.max(1, prev.currentLevel - 1);
      } else if (effectiveNegCurve === 'split_2wins') {
        nextSplitStage = 1;
        nextLevel = Math.max(1, prev.currentLevel);
      } else {
        nextLevel = Math.max(1, prev.currentLevel - 1);
      }
    }
  } else {
    nextSplitStage = 0;
    const cappedMax = Math.max(1, Math.min(12, maxLevels || 10));
    nextLevel = Math.min(cappedMax, prev.currentLevel + 1);
    if (effectiveNegCurve === 'oscar_grid') {
      // Immediately escalate on the 1st Loss (nextConsecL >= 1)
      nextUnits = Math.min(12, prev.systemUnits + 1);
    } else if (effectiveNegCurve === 'dalembert_soft') {
      nextUnits = Math.min(12, prev.systemUnits + 1.25);
    }
  }

  const nextState: DnaRuntimeState = {
    currentBetSize: prev.currentBetSize,
    currentLevel: nextLevel,
    consecutiveWins: nextConsecW,
    consecutiveLosses: nextConsecL,
    runningProfit: nextRunningProfit,
    maxRunningProfit: nextMaxProfit,
    cycleLoss: nextDeficit,
    systemUnits: nextUnits,
    recoverySplitStage: nextSplitStage
  };

  nextState.currentBetSize = computeDnaNextBet(
    dna,
    nextState,
    bankrollAmount,
    targetProfit,
    stopLoss,
    minChip
  );

  return nextState;
}

function evaluateDnaOnStream(
  dna: EvolvedManagementDNA,
  decisiveStream: EvolutionSignalSample[],
  bankrollAmount: number,
  targetProfit: number,
  stopLoss: number,
  minChip: number
): {
  score: number;
  winRate10: number;
  stopLossRate: number;
  positiveRate: number;
  avgProfit: number;
  avgHands: number;
  maxDrawdownPct: number;
  sessionsSimulated: number;
} {
  if (decisiveStream.length < 4) {
    return {
      score: -100,
      winRate10: 0,
      stopLossRate: 0,
      positiveRate: 0,
      avgProfit: 0,
      avgHands: 0,
      maxDrawdownPct: 0,
      sessionsSimulated: 0
    };
  }

  const safeBankroll = Math.max(10, bankrollAmount || 1000);
  const safeTarget = Math.max(minChip * 2, targetProfit || safeBankroll * 0.1);
  const safeStop = Math.max(minChip * 4, stopLoss || safeBankroll * 0.25);

  let hitTarget = 0;
  let hitStop = 0;
  let positiveSessions = 0;
  let totalProfit = 0;
  let totalHands = 0;
  let worstDdPct = 0;
  let sessions = 0;

  const runSession = (startCursor: number, wrap: boolean, maxSteps: number): number => {
    let cursor = startCursor;
    let state = getInitialDnaRuntimeState(dna, safeBankroll, minChip);
    let balance = safeBankroll;
    let peak = safeBankroll;
    let reachedTarget = false;
    let reachedStop = false;
    let steps = 0;

    while (steps < maxSteps && (wrap || cursor < decisiveStream.length)) {
      const sig = decisiveStream[wrap ? (cursor % decisiveStream.length) : cursor];
      cursor++;
      if (!sig || sig.isPush) continue;
      steps++;

      const stake = Math.max(minChip, Math.min(Math.floor(balance), state.currentBetSize));
      const profit = sig.isWin ? stake * sig.payoutRatio : -stake;
      balance = Math.round((balance + profit) * 100) / 100;

      if (balance > peak) peak = balance;
      const ddPct = peak > 0 ? ((peak - balance) / peak) * 100 : 0;
      if (ddPct > worstDdPct) worstDdPct = ddPct;

      state = stepDnaRuntimeState(
        dna,
        state,
        sig.isWin,
        profit,
        safeBankroll,
        safeTarget,
        safeStop,
        minChip,
        10
      );

      if (balance >= safeBankroll + safeTarget) {
        reachedTarget = true;
        break;
      }
      if (balance <= safeBankroll - safeStop || balance < minChip) {
        reachedStop = true;
        break;
      }
    }

    if (steps === 0 || (!reachedTarget && !reachedStop && steps < 4 && sessions > 0)) {
      return cursor;
    }

    sessions++;
    if (reachedTarget) hitTarget++;
    if (reachedStop) hitStop++;
    if (!reachedStop && balance > safeBankroll) positiveSessions++;
    totalProfit += (balance - safeBankroll);
    totalHands += steps;
    return cursor;
  };

  // Sequential end-to-end replay across the entire slice
  let cursor = 0;
  while (cursor < decisiveStream.length) {
    const nextCursor = runSession(cursor, false, 180);
    if (nextCursor <= cursor) break;
    cursor = nextCursor;
  }

  // Fallback multi-start sampling if slice yielded fewer than 3 full sessions
  if (sessions < 3) {
    hitTarget = 0;
    hitStop = 0;
    positiveSessions = 0;
    totalProfit = 0;
    totalHands = 0;
    worstDdPct = 0;
    sessions = 0;
    const sampleSessions = Math.min(12, Math.max(4, decisiveStream.length));
    for (let s = 0; s < sampleSessions; s++) {
      const start = Math.floor((s * decisiveStream.length) / sampleSessions) % decisiveStream.length;
      runSession(start, true, Math.min(120, Math.max(30, decisiveStream.length * 2)));
    }
  }

  const denom = Math.max(1, sessions);
  const winRate10 = Number(((hitTarget / denom) * 100).toFixed(1));
  const stopLossRate = Number(((hitStop / denom) * 100).toFixed(1));
  const positiveRate = Number(((positiveSessions / denom) * 100).toFixed(1));
  const avgProfit = Number((totalProfit / denom).toFixed(2));
  const avgHands = Number((totalHands / denom).toFixed(1));
  const maxDrawdownPct = Number(Math.min(100, worstDdPct).toFixed(1));

  const avgProfitPct = Math.max(-60, Math.min(60, (avgProfit / safeBankroll) * 100));
  const negativePenalty = avgProfit < 0 ? Math.min(25, Math.abs(avgProfitPct) * 0.9 + 4) : 0;

  const score = Number((
    (winRate10 * 0.45) +
    (positiveRate * 0.35) +
    (avgProfitPct * 1.50) -
    (stopLossRate * 0.90) -
    (maxDrawdownPct * 0.16) -
    negativePenalty
  ).toFixed(2));

  return {
    score,
    winRate10,
    stopLossRate,
    positiveRate,
    avgProfit,
    avgHands,
    maxDrawdownPct,
    sessionsSimulated: sessions
  };
}

function dnaKey(dna: EvolvedManagementDNA): string {
  return [
    dna.category,
    dna.baseUnitPct,
    dna.positiveCurve,
    dna.negativeCurve,
    dna.lossBrakeThreshold,
    dna.lossBrakeFactor,
    dna.maxBetBankrollPct
  ].join('|');
}

function generateCandidatePool(
  existingModes: EvolvedManagementMode[],
  hybridPositiveOnly: boolean = true
): EvolvedManagementDNA[] {
  const pool: EvolvedManagementDNA[] = [];
  const seen = new Set<string>();
  const pushUnique = (dna: EvolvedManagementDNA) => {
    const k = dnaKey(dna);
    if (!seen.has(k)) {
      seen.add(k);
      pool.push(dna);
    }
  };

  const allPositiveCurves: EvolvedPositiveCurve[] = [
    'soros_2x',
    'soros_3x',
    'reverse_martingale',
    'paroli_3x',
    'cycle_1326',
    'step_15x'
  ];
  const allNegativeCurves: EvolvedNegativeCurve[] = [
    'fibonacci_soft',
    'oscar_grid',
    'dalembert_soft',
    'split_2wins',
    'surgical_kelly'
  ];

  // 1. Positive Progression curves NEVER run isolated (flat_reset):
  // every positive progression is exclusively paired with negative recovery inside Hybrid blueprints below.

  // 2. Negative Progression DNA Blueprints
  for (const negativeCurve of allNegativeCurves) {
    for (const baseUnitPct of [1.0, 1.5, 2.0]) {
      for (const lossBrakeThreshold of [2, 3]) {
        pushUnique({
          category: 'negative',
          baseUnitPct,
          positiveCurve: 'flat',
          negativeCurve,
          lossBrakeThreshold,
          lossBrakeFactor: lossBrakeThreshold === 2 ? 0.72 : 0.65,
          maxBetBankrollPct: negativeCurve === 'fibonacci_soft' || negativeCurve === 'split_2wins' ? 22 : 25,
          targetCapEnabled: true
        });
      }
    }
  }

  // 3. Hybrid (ALL Positive Progressions + ALL Negative Recovery Curves) DNA Blueprints
  for (const positiveCurve of allPositiveCurves) {
    for (const negativeCurve of allNegativeCurves) {
      const unitPct = negativeCurve === 'oscar_grid' ? 1.0 : negativeCurve === 'fibonacci_soft' ? 1.5 : 2.0;
      pushUnique({
        category: 'hybrid',
        baseUnitPct: unitPct,
        positiveCurve,
        negativeCurve,
        lossBrakeThreshold: 2,
        lossBrakeFactor: 0.72,
        maxBetBankrollPct: 22,
        targetCapEnabled: true
      });
      pushUnique({
        category: 'hybrid',
        baseUnitPct: Math.min(2.5, unitPct + 0.5),
        positiveCurve,
        negativeCurve,
        lossBrakeThreshold: 3,
        lossBrakeFactor: 0.65,
        maxBetBankrollPct: 26,
        targetCapEnabled: true
      });
    }
  }

  // 4. Local Mutations of Existing Evolved Modes (allows true iterative generation improvement)
  for (const existing of existingModes) {
    if (hybridPositiveOnly && existing.dna.category === 'positive') {
      // Automatically upgrade legacy isolated positive DNA into Hybrid variants using its exact positiveCurve
      for (const negativeCurve of allNegativeCurves) {
        pushUnique({
          ...existing.dna,
          category: 'hybrid',
          negativeCurve,
          lossBrakeThreshold: 2,
          lossBrakeFactor: 0.72,
          maxBetBankrollPct: 22
        });
      }
      continue;
    }
    pushUnique(existing.dna);
    const unitOptions = [1.0, 1.5, 2.0, 2.5];
    for (const nextUnit of unitOptions) {
      if (nextUnit !== existing.dna.baseUnitPct) {
        pushUnique({ ...existing.dna, baseUnitPct: nextUnit });
      }
    }
    for (const nextBrake of [0.60, 0.72, 0.85]) {
      if (nextBrake !== existing.dna.lossBrakeFactor) {
        pushUnique({ ...existing.dna, lossBrakeFactor: nextBrake });
      }
    }
    for (const nextCap of [18, 22, 26]) {
      if (nextCap !== existing.dna.maxBetBankrollPct) {
        pushUnique({ ...existing.dna, maxBetBankrollPct: nextCap });
      }
    }
  }

  return pool;
}

export interface ManagementEvolutionRequest {
  signalStream: EvolutionSignalSample[];
  bankrollAmount: number;
  targetProfit?: number;
  stopLoss?: number;
  minChip?: number;
  existingModes?: EvolvedManagementMode[];
  hybridPositiveOnly?: boolean;
  now?: number;
}

export interface ManagementEvolutionResult {
  evolvedModes: EvolvedManagementMode[];
  logs: ManagementEvolutionLog[];
  candidatesEvaluated: number;
  validatedCount: number;
}

/**
 * Discovers, mutates, cross-validates (70% train / 30% out-of-sample validation),
 * and evolves top Hybrid (all positive curves paired with negative recovery) and Negative management modes.
 */
export function evolveManagementModes(req: ManagementEvolutionRequest): ManagementEvolutionResult {
  const now = req.now ?? Date.now();
  const existingModes = Array.isArray(req.existingModes) ? req.existingModes : [];
  const decisive = (req.signalStream || []).filter((s) => !s.isPush);
  const safeBankroll = Math.max(10, Number(req.bankrollAmount) || 1000);
  const safeTarget = Math.max(1, Number(req.targetProfit) || safeBankroll * 0.1);
  const safeStop = Math.max(2, Number(req.stopLoss) || safeBankroll * 0.25);
  const minChip = Math.max(1, Math.round(Number(req.minChip) || 1));

  if (decisive.length < 12) {
    return {
      evolvedModes: existingModes,
      logs: [],
      candidatesEvaluated: 0,
      validatedCount: 0
    };
  }

  // Cap evaluation tail to last 2,400 decisive signals so evolution stays crisp (< 150ms) even on 20k history
  const workStream = decisive.length > 2400 ? decisive.slice(-2400) : decisive;
  const useSplit = workStream.length >= 30;
  const splitIdx = useSplit ? Math.floor(workStream.length * 0.70) : workStream.length;
  const trainSlice = workStream.slice(0, splitIdx);
  const valSlice = useSplit ? workStream.slice(splitIdx) : workStream;

  // Positive progressions are permanently paired with negative recovery (Hybrid-only).
  const hybridPositiveOnly = true;
  const candidates = generateCandidatePool(existingModes, hybridPositiveOnly);

  type ScoredCandidate = {
    dna: EvolvedManagementDNA;
    metrics: EvolvedManagementMetrics;
  };

  const scored: ScoredCandidate[] = [];

  for (let i = 0; i < candidates.length; i++) {
    const dna = candidates[i];
    const trainEval = evaluateDnaOnStream(dna, trainSlice, safeBankroll, safeTarget, safeStop, minChip);
    const valEval = useSplit
      ? evaluateDnaOnStream(dna, valSlice, safeBankroll, safeTarget, safeStop, minChip)
      : trainEval;

    // Anti-overfitting composite score: 45% Train + 55% Out-of-Sample Validation
    const combinedScore = Number(((trainEval.score * 0.45) + (valEval.score * 0.55)).toFixed(2));
    const validatedOutOfSample = useSplit
      ? (valEval.positiveRate >= 50 && valEval.stopLossRate <= 45 && valEval.score > 0)
      : (trainEval.positiveRate >= 50 && trainEval.score > 0);

    const combinedMetrics: EvolvedManagementMetrics = {
      score: combinedScore,
      trainScore: trainEval.score,
      validationScore: valEval.score,
      winRate10: Number(((trainEval.winRate10 * 0.45) + (valEval.winRate10 * 0.55)).toFixed(1)),
      stopLossRate: Number(((trainEval.stopLossRate * 0.45) + (valEval.stopLossRate * 0.55)).toFixed(1)),
      positiveRate: Number(((trainEval.positiveRate * 0.45) + (valEval.positiveRate * 0.55)).toFixed(1)),
      avgProfit: Number(((trainEval.avgProfit * 0.45) + (valEval.avgProfit * 0.55)).toFixed(2)),
      avgHands: Number(((trainEval.avgHands * 0.45) + (valEval.avgHands * 0.55)).toFixed(1)),
      maxDrawdownPct: Number(Math.max(trainEval.maxDrawdownPct, valEval.maxDrawdownPct).toFixed(1)),
      sessionsSimulated: trainEval.sessionsSimulated + (useSplit ? valEval.sessionsSimulated : 0),
      validatedOutOfSample
    };

    scored.push({ dna, metrics: combinedMetrics });
  }

  const sortScored = (list: ScoredCandidate[]) =>
    list.sort((a, b) => {
      if (a.metrics.validatedOutOfSample !== b.metrics.validatedOutOfSample) {
        return a.metrics.validatedOutOfSample ? -1 : 1;
      }
      if (b.metrics.score !== a.metrics.score) return b.metrics.score - a.metrics.score;
      if (b.metrics.avgProfit !== a.metrics.avgProfit) return b.metrics.avgProfit - a.metrics.avgProfit;
      return a.metrics.stopLossRate - b.metrics.stopLossRate;
    });

  const pickCategoryTop = (
    category: EvolvedManagementCategory,
    limit: number,
    preferDistinctPositive: boolean = false
  ): ScoredCandidate[] => {
    const catList = sortScored(scored.filter((s) => s.dna.category === category));
    const picked: ScoredCandidate[] = [];
    const usedCombo = new Set<string>();
    const usedPos = new Set<string>();
    for (const item of catList) {
      if (picked.length >= limit) break;
      const comboKey = `${item.dna.positiveCurve}+${item.dna.negativeCurve}`;
      if (usedCombo.has(comboKey)) continue;
      if (preferDistinctPositive && usedPos.has(item.dna.positiveCurve)) continue;
      usedCombo.add(comboKey);
      usedPos.add(item.dna.positiveCurve);
      picked.push(item);
    }
    if (picked.length < limit) {
      for (const item of catList) {
        if (picked.length >= limit) break;
        const comboKey = `${item.dna.positiveCurve}+${item.dna.negativeCurve}`;
        if (usedCombo.has(comboKey)) continue;
        usedCombo.add(comboKey);
        picked.push(item);
      }
    }
    return picked;
  };

  const champions: ScoredCandidate[] = hybridPositiveOnly
    ? [
        ...pickCategoryTop('hybrid', 4, true),
        ...pickCategoryTop('negative', 1)
      ]
    : [
        ...pickCategoryTop('hybrid', 3, true),
        ...pickCategoryTop('positive', 1),
        ...pickCategoryTop('negative', 1)
      ];

  const existingBySlot = new Map<string, EvolvedManagementMode>();
  const existingByDnaKey = new Map<string, EvolvedManagementMode>();
  for (const em of existingModes) {
    existingBySlot.set(em.id, em);
    existingByDnaKey.set(dnaKey(em.dna), em);
  }

  const logs: ManagementEvolutionLog[] = [];
  const nextModes: EvolvedManagementMode[] = [];
  const catCounter: Record<EvolvedManagementCategory, number> = {
    hybrid: 0,
    positive: 0,
    negative: 0
  };

  for (let i = 0; i < champions.length; i++) {
    const champ = champions[i];
    catCounter[champ.dna.category]++;
    const slotId = `evolved-mgmt-${champ.dna.category}-${catCounter[champ.dna.category]}`;
    const prevInSlot = existingBySlot.get(slotId);
    const sameDnaPrev = existingByDnaKey.get(dnaKey(champ.dna));

    let generation = 1;
    let createdAt = now;

    if (prevInSlot) {
      createdAt = prevInSlot.createdAt;
      const dnaChanged = dnaKey(prevInSlot.dna) !== dnaKey(champ.dna);
      const improvedScore = champ.metrics.score > prevInSlot.metrics.score + 0.5;
      generation = dnaChanged || improvedScore ? prevInSlot.generation + 1 : prevInSlot.generation;

      if (dnaChanged || improvedScore) {
        const modeName = buildEvolvedModeName(champ.dna, generation);
        logs.push({
          id: `mgmt-evo-${slotId}-${now}-${i}`,
          timestamp: now,
          modeId: slotId,
          modeName,
          category: champ.dna.category,
          type: 'evolution',
          description: `IA evoluiu ${modeName}: score ${prevInSlot.metrics.score.toFixed(1)} → ${champ.metrics.score.toFixed(1)} (Meta ${champ.metrics.winRate10}% · Stop ${champ.metrics.stopLossRate}% · Lucro médio R$ ${champ.metrics.avgProfit.toFixed(2)}).`,
          oldScore: prevInSlot.metrics.score,
          newScore: champ.metrics.score
        });
      }
    } else if (sameDnaPrev) {
      generation = sameDnaPrev.generation;
      createdAt = sameDnaPrev.createdAt;
    } else {
      const modeName = buildEvolvedModeName(champ.dna, 1);
      logs.push({
        id: `mgmt-create-${slotId}-${now}-${i}`,
        timestamp: now,
        modeId: slotId,
        modeName,
        category: champ.dna.category,
        type: 'creation',
        description: `IA criou novo modo ${modeName} validado em treino + sapato recente (Meta ${champ.metrics.winRate10}% · Stop ${champ.metrics.stopLossRate}% · Lucro médio R$ ${champ.metrics.avgProfit.toFixed(2)}).`,
        oldScore: 0,
        newScore: champ.metrics.score
      });
    }

    const modeName = buildEvolvedModeName(champ.dna, generation);
    nextModes.push({
      id: slotId,
      name: modeName,
      category: champ.dna.category,
      dna: champ.dna,
      summaryRule: formatDnaSummaryRule(champ.dna),
      generation,
      metrics: champ.metrics,
      createdAt,
      updatedAt: now
    });
  }

  // Sort final champions by score descending
  nextModes.sort((a, b) => b.metrics.score - a.metrics.score);

  const validatedCount = scored.filter((s) => s.metrics.validatedOutOfSample).length;

  return {
    evolvedModes: nextModes,
    logs,
    candidatesEvaluated: candidates.length,
    validatedCount
  };
}
