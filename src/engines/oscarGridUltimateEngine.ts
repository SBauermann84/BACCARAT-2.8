import { GameResult } from '../types';

export const OSCAR_GRID_MIN_LEVEL = 1;
export const OSCAR_GRID_MAX_LEVEL = 100;
const EPS = 1e-6;

export type OscarGridCycleStatus = 'CICLO LIMPO' | 'EM RECUPERAÇÃO' | 'ATIVO / POSITIVO';
export type OscarGridRoundClassification = 'WIN' | 'LOSS' | 'NB' | 'PUSH';
export type OscarGridControlCommand = 'RESET_CICLO' | 'NOVA_SESSAO';

export interface OscarGridLadderStep {
  level: number;
  units: number;
  increment: number;
}

const buildOscarGridLadder = (): number[] => {
  // 0-indexed array holding 1-indexed levels 1..100:
  // BETS(1) = 1, BETS(2) = 2 (ativa recuperação desde o 1º Loss), for 3 <= n <= 100: BETS(n) = BETS(n-1) + ceil((n-1)/2)
  // [1, 2, 3, 5, 7, 10, 13, 17, 21, 26, 31, 37, 43, 50...]
  const seq: number[] = new Array(OSCAR_GRID_MAX_LEVEL);
  seq[0] = 1; // Level 1
  seq[1] = 2; // Level 2
  for (let level = 3; level <= OSCAR_GRID_MAX_LEVEL; level++) {
    const prev = seq[level - 2];
    const inc = Math.ceil((level - 1) / 2);
    seq[level - 1] = prev + inc;
  }
  return seq;
};

const CACHED_OSCAR_GRID_LADDER: number[] = buildOscarGridLadder();

export const roundUnits = (val: number): number => {
  if (!Number.isFinite(val)) return 0;
  const rounded = Number(val.toFixed(6));
  return Math.abs(rounded) < EPS ? 0 : rounded;
};

export const roundCurrency = (val: number): number => {
  if (!Number.isFinite(val)) return 0;
  const rounded = Number(val.toFixed(2));
  return Math.abs(rounded) < 1e-9 ? 0 : rounded;
};

export const getOscarGridUnitsForLevel = (level: number): number => {
  const safeLevel = Math.max(
    OSCAR_GRID_MIN_LEVEL,
    Math.min(OSCAR_GRID_MAX_LEVEL, Math.floor(Number(level) || OSCAR_GRID_MIN_LEVEL))
  );
  return CACHED_OSCAR_GRID_LADDER[safeLevel - 1] ?? 1;
};

export const getOscarGridLadder = (maxLevel: number = OSCAR_GRID_MAX_LEVEL): OscarGridLadderStep[] => {
  const limit = Math.max(OSCAR_GRID_MIN_LEVEL, Math.min(OSCAR_GRID_MAX_LEVEL, Math.floor(maxLevel)));
  const out: OscarGridLadderStep[] = [];
  for (let level = 1; level <= limit; level++) {
    const units = CACHED_OSCAR_GRID_LADDER[level - 1];
    const increment = level <= 1 ? 0 : units - CACHED_OSCAR_GRID_LADDER[level - 2];
    out.push({ level, units, increment });
  }
  return out;
};

export interface OscarGridInputRound {
  ID_RODADA: string;
  UNIDADE_BASE: number;
  MODALIDADE?: string;
  RESULTADO_RODADA?: OscarGridRoundClassification;
  RESULTADO_LIQUIDO_UNIDADES: number;
  BETS_EXECUTADA_UNIDADES?: number;
  TIPO_APOSTA?: string;
  EXECUTADA?: boolean;
  RESULTADO_MESA?: string;
  TIMESTAMP?: number;
  COMANDO_CONTROLE?: OscarGridControlCommand;
}

export interface OscarGridOperationLog {
  id: string;
  sequenceIndex: number;
  timestamp: number;
  tipoAposta: string;
  resultadoMesa?: string;
  classificacao: OscarGridRoundClassification;
  executada: boolean;
  nivelExecutado: number;
  betsExecutadaUnidades: number;
  resultadoLiquidoUnidades: number;
  saldoDoCicloAntes: number;
  saldoDoCicloDepois: number;
  proximoNivel: number;
  proximaBetsUnidades: number;
  statusCiclo: OscarGridCycleStatus;
}

export interface OscarGridCycleRecord {
  cycleNumber: number;
  startedAtRoundId: string;
  closedAtRoundId: string;
  startedTimestamp: number;
  closedTimestamp: number;
  operationsCount: number;
  winsInCycle: number;
  lossesInCycle: number;
  peakLevel: number;
  lowestCycleBalanceUnits: number;
  finalCycleBalanceUnits: number;
  command: OscarGridControlCommand;
  status: 'ENCERRADO (POSITIVO)' | 'ENCERRADO (EM RECUPERAÇÃO)' | 'ENCERRADO (NEUTRO)';
}

export interface OscarGridRecommendation {
  NIVEL_ATUAL: number;
  PROXIMO_NIVEL: number;
  BETS_RECOMENDADA_UNIDADES: number;
  BETS_RECOMENDADA_VALOR: number;
  SALDO_DO_CICLO: number;
  STATUS_CICLO: OscarGridCycleStatus;
}

export interface OscarGridActiveCycleMeta {
  cycleNumber: number;
  startedAtRoundId: string;
  startedTimestamp: number;
  operationsCount: number;
  winsInCycle: number;
  lossesInCycle: number;
  peakLevel: number;
  lowestCycleBalanceUnits: number;
}

export interface OscarGridState extends OscarGridRecommendation {
  MODALIDADE: 'BACCARAT';
  UNIDADE_BASE: number;
  BETS_ATUAL: number;
  BETS_RECOMENDADA: number;
  RESULTADO_LIQUIDO_UNIDADES: number;
  ID_RODADA: string | null;
  ULTIMA_OPERACAO_VALIDA: OscarGridOperationLog | null;
  CONTADOR_WIN: number;
  CONTADOR_LOSS: number;
  CONTADOR_NB: number;
  CONTADOR_PUSH: number;
  MAIOR_NIVEL_ATINGIDO: number;
  SALDO_TOTAL_UNIDADES: number;
  CICLOS_ENCERRADOS: number;
  HISTORICO_RESULTADOS: OscarGridOperationLog[];
  HISTORICO_RECUPERACAO: OscarGridCycleRecord[];
  processedRoundIds: string[];
  activeCycleMeta: OscarGridActiveCycleMeta | null;
}

export const createInitialOscarGridState = (unidadeBase: number = 1): OscarGridState => {
  const safeBase = Number.isFinite(unidadeBase) && unidadeBase > 0 ? roundCurrency(unidadeBase) : 1;
  const betsUnits = getOscarGridUnitsForLevel(1);
  return {
    MODALIDADE: 'BACCARAT',
    UNIDADE_BASE: safeBase,
    NIVEL_ATUAL: 1,
    PROXIMO_NIVEL: 1,
    BETS_ATUAL: betsUnits,
    BETS_RECOMENDADA: betsUnits,
    BETS_RECOMENDADA_UNIDADES: betsUnits,
    BETS_RECOMENDADA_VALOR: roundCurrency(betsUnits * safeBase),
    SALDO_DO_CICLO: 0,
    STATUS_CICLO: 'CICLO LIMPO',
    RESULTADO_LIQUIDO_UNIDADES: 0,
    ID_RODADA: null,
    ULTIMA_OPERACAO_VALIDA: null,
    CONTADOR_WIN: 0,
    CONTADOR_LOSS: 0,
    CONTADOR_NB: 0,
    CONTADOR_PUSH: 0,
    MAIOR_NIVEL_ATINGIDO: 1,
    SALDO_TOTAL_UNIDADES: 0,
    CICLOS_ENCERRADOS: 0,
    HISTORICO_RESULTADOS: [],
    HISTORICO_RECUPERACAO: [],
    processedRoundIds: [],
    activeCycleMeta: null
  };
};

export const classifyBaccaratRoundNet = (
  input: Pick<
    OscarGridInputRound,
    'RESULTADO_RODADA' | 'RESULTADO_LIQUIDO_UNIDADES' | 'BETS_EXECUTADA_UNIDADES' | 'EXECUTADA'
  >
): OscarGridRoundClassification => {
  if (input.EXECUTADA === false || input.RESULTADO_RODADA === 'NB') {
    return 'NB';
  }
  const net = roundUnits(input.RESULTADO_LIQUIDO_UNIDADES || 0);
  const executedBets = input.BETS_EXECUTADA_UNIDADES;
  const hasEffectiveBet = executedBets === undefined ? true : executedBets > EPS;

  if (!hasEffectiveBet && Math.abs(net) <= EPS && input.RESULTADO_RODADA !== 'LOSS' && input.RESULTADO_RODADA !== 'WIN') {
    return 'NB';
  }
  if (input.RESULTADO_RODADA === 'LOSS') {
    return 'LOSS';
  }
  if (input.RESULTADO_RODADA === 'WIN' && net >= -EPS) {
    return net > EPS || (executedBets ?? 1) > EPS ? 'WIN' : 'NB';
  }
  if (net > EPS) {
    return 'WIN';
  }
  if (net < -EPS) {
    return 'LOSS';
  }
  if (input.RESULTADO_RODADA === 'PUSH' || hasEffectiveBet) {
    return 'PUSH';
  }
  return 'NB';
};

export const normalizeSignedRoundNetUnits = (
  classificacao: OscarGridRoundClassification,
  rawNetUnits: number,
  fallbackHandUnits: number
): number => {
  const cleanNet = roundUnits(rawNetUnits || 0);
  const fallback = Math.max(1, roundUnits(fallbackHandUnits || 1));

  if (classificacao === 'NB' || classificacao === 'PUSH') {
    return 0;
  }
  if (classificacao === 'LOSS') {
    // Prevent double-minus signs while preserving exact fractional net losses
    if (cleanNet < -EPS) return cleanNet;
    if (cleanNet > EPS) return roundUnits(-cleanNet);
    return roundUnits(-fallback);
  }
  // WIN
  if (cleanNet > EPS) return cleanNet;
  return fallback;
};

export interface DynamicOscarTransitionParams {
  levelBefore: number;
  saldoBefore: number;
  prevStatus: OscarGridCycleStatus;
  signedNetDelta: number;
  classificacao: OscarGridRoundClassification;
}

export interface DynamicOscarTransitionResult {
  nextLevel: number;
  nextSaldo: number;
  nextStatus: OscarGridCycleStatus;
}

/**
 * Deterministic Dynamic Mode transition engine for OSCAR GRID ULTIMATE (Levels 1..100).
 * - Never auto-resets merely because SALDO_DO_CICLO reaches >= 0.
 * - Adjusts level dynamically based on deficit/gain proportionality and last valid operation.
 * - Preserves Level 1..100 structural boundaries (never Level 101).
 */
export const computeNextDynamicOscarLevel = (
  params: DynamicOscarTransitionParams
): DynamicOscarTransitionResult => {
  const safeLevel = Math.max(
    OSCAR_GRID_MIN_LEVEL,
    Math.min(OSCAR_GRID_MAX_LEVEL, Math.floor(params.levelBefore || OSCAR_GRID_MIN_LEVEL))
  );
  const safeSaldo = roundUnits(params.saldoBefore || 0);
  const delta = roundUnits(params.signedNetDelta || 0);

  if (params.classificacao === 'NB' || params.classificacao === 'PUSH') {
    return {
      nextLevel: safeLevel,
      nextSaldo: safeSaldo,
      nextStatus: params.prevStatus
    };
  }

  if (params.classificacao === 'LOSS') {
    const lossDelta = delta < -EPS ? delta : -getOscarGridUnitsForLevel(safeLevel);
    const nextSaldo = roundUnits(safeSaldo + lossDelta);
    const nextStatus: OscarGridCycleStatus = nextSaldo < -EPS ? 'EM RECUPERAÇÃO' : 'ATIVO / POSITIVO';

    const currentHandUnits = getOscarGridUnitsForLevel(safeLevel);
    const deficitAfter = Math.max(0, -nextSaldo);
    // Advance at least +1 level; when accumulated deficit > 2x current hand, advance 1 controlled extra step (+2 total)
    const stepUp = nextSaldo < -EPS && deficitAfter > currentHandUnits * 2 + EPS ? 2 : 1;
    const nextLevel = Math.min(OSCAR_GRID_MAX_LEVEL, safeLevel + stepUp);

    return {
      nextLevel,
      nextSaldo,
      nextStatus
    };
  }

  // WIN
  const winDelta = delta > EPS ? delta : getOscarGridUnitsForLevel(safeLevel);
  const nextSaldo = roundUnits(safeSaldo + winDelta);

  if (nextSaldo < -EPS) {
    // Still in recovery: dynamically reduce level proportionally to deficit reduction (min Level 1)
    const deficitBefore = Math.max(EPS, -safeSaldo);
    const recoveredFraction = Math.min(1, winDelta / deficitBefore);
    const stepDown = recoveredFraction >= 0.8 ? 3 : recoveredFraction >= 0.5 ? 2 : 1;
    const nextLevel = Math.max(OSCAR_GRID_MIN_LEVEL, safeLevel - stepDown);

    return {
      nextLevel,
      nextSaldo,
      nextStatus: 'EM RECUPERAÇÃO'
    };
  }

  // Cycle reached 0 or positive balance: DO NOT force auto-reset of SALDO_DO_CICLO!
  if (safeSaldo < -EPS) {
    // Recovery completed -> step down smoothly toward base while keeping SALDO_DO_CICLO intact
    const stepDown = safeLevel >= 6 ? 2 : safeLevel > 1 ? 1 : 0;
    const nextLevel = Math.max(OSCAR_GRID_MIN_LEVEL, safeLevel - stepDown);
    return {
      nextLevel,
      nextSaldo: Math.abs(nextSaldo) < EPS ? 0 : nextSaldo,
      nextStatus: 'ATIVO / POSITIVO'
    };
  }

  // Hybrid positive Oscar leg when already at clean or positive balance: 1U (L1) -> 2U (L2) -> 3U (L3) -> 1U (L1)
  const nextPositiveLevel = safeLevel === 1 ? 2 : safeLevel === 2 ? 3 : OSCAR_GRID_MIN_LEVEL;
  return {
    nextLevel: nextPositiveLevel,
    nextSaldo: Math.abs(nextSaldo) < EPS ? 0 : nextSaldo,
    nextStatus: 'ATIVO / POSITIVO'
  };
};

export const getOscarGridRecommendation = (state: OscarGridState, unidadeBaseOverride?: number): OscarGridRecommendation => {
  const base =
    unidadeBaseOverride !== undefined && Number.isFinite(unidadeBaseOverride) && unidadeBaseOverride > 0
      ? unidadeBaseOverride
      : state.UNIDADE_BASE;
  const level = Math.max(OSCAR_GRID_MIN_LEVEL, Math.min(OSCAR_GRID_MAX_LEVEL, state.NIVEL_ATUAL));
  const betsUnits = getOscarGridUnitsForLevel(level);
  return {
    NIVEL_ATUAL: level,
    PROXIMO_NIVEL: level,
    BETS_RECOMENDADA_UNIDADES: betsUnits,
    BETS_RECOMENDADA_VALOR: roundCurrency(betsUnits * base),
    SALDO_DO_CICLO: roundUnits(state.SALDO_DO_CICLO),
    STATUS_CICLO: state.STATUS_CICLO
  };
};

export const resetOscarGridCycle = (
  prevState: OscarGridState,
  timestamp: number = Date.now(),
  command: OscarGridControlCommand = 'RESET_CICLO'
): OscarGridState => {
  const safeBase = prevState.UNIDADE_BASE > 0 ? prevState.UNIDADE_BASE : 1;
  const shouldArchive =
    Boolean(prevState.activeCycleMeta) ||
    prevState.STATUS_CICLO !== 'CICLO LIMPO' ||
    Math.abs(prevState.SALDO_DO_CICLO) > EPS;

  let nextCycles = prevState.HISTORICO_RECUPERACAO;
  let nextClosedCount = prevState.CICLOS_ENCERRADOS;

  if (shouldArchive) {
    nextClosedCount += 1;
    const meta = prevState.activeCycleMeta;
    const finalBalance = roundUnits(prevState.SALDO_DO_CICLO);
    const closedStatus: OscarGridCycleRecord['status'] =
      finalBalance > EPS
        ? 'ENCERRADO (POSITIVO)'
        : finalBalance < -EPS
          ? 'ENCERRADO (EM RECUPERAÇÃO)'
          : 'ENCERRADO (NEUTRO)';

    const archived: OscarGridCycleRecord = {
      cycleNumber: meta?.cycleNumber || nextClosedCount,
      startedAtRoundId: meta?.startedAtRoundId || prevState.ID_RODADA || `cycle-${nextClosedCount}`,
      closedAtRoundId: prevState.ID_RODADA || `reset-${nextClosedCount}`,
      startedTimestamp: meta?.startedTimestamp || timestamp,
      closedTimestamp: timestamp,
      operationsCount: meta?.operationsCount || 0,
      winsInCycle: meta?.winsInCycle || 0,
      lossesInCycle: meta?.lossesInCycle || 0,
      peakLevel: Math.max(meta?.peakLevel || 1, prevState.NIVEL_ATUAL),
      lowestCycleBalanceUnits: meta?.lowestCycleBalanceUnits ?? Math.min(0, finalBalance),
      finalCycleBalanceUnits: finalBalance,
      command,
      status: closedStatus
    };
    nextCycles = [...prevState.HISTORICO_RECUPERACAO, archived];
  }

  const baseBets = getOscarGridUnitsForLevel(1);
  return {
    ...prevState,
    NIVEL_ATUAL: 1,
    PROXIMO_NIVEL: 1,
    BETS_ATUAL: baseBets,
    BETS_RECOMENDADA: baseBets,
    BETS_RECOMENDADA_UNIDADES: baseBets,
    BETS_RECOMENDADA_VALOR: roundCurrency(baseBets * safeBase),
    SALDO_DO_CICLO: 0,
    STATUS_CICLO: 'CICLO LIMPO',
    CICLOS_ENCERRADOS: nextClosedCount,
    HISTORICO_RECUPERACAO: nextCycles,
    activeCycleMeta: null
  };
};

export const processOscarGridRound = (
  prevState: OscarGridState,
  input: OscarGridInputRound
): OscarGridState => {
  const safeBase =
    Number.isFinite(input.UNIDADE_BASE) && input.UNIDADE_BASE > 0
      ? input.UNIDADE_BASE
      : prevState.UNIDADE_BASE > 0
        ? prevState.UNIDADE_BASE
        : 1;

  if (input.COMANDO_CONTROLE === 'RESET_CICLO' || input.COMANDO_CONTROLE === 'NOVA_SESSAO') {
    const withBase =
      safeBase === prevState.UNIDADE_BASE
        ? prevState
        : {
            ...prevState,
            UNIDADE_BASE: safeBase,
            BETS_RECOMENDADA_VALOR: roundCurrency(prevState.BETS_RECOMENDADA_UNIDADES * safeBase)
          };
    return resetOscarGridCycle(withBase, input.TIMESTAMP, input.COMANDO_CONTROLE);
  }

  const roundId = String(input.ID_RODADA || '').trim();
  if (roundId && prevState.processedRoundIds.includes(roundId)) {
    // Idempotent duplicate protection: ignore already processed ID_RODADA
    if (safeBase === prevState.UNIDADE_BASE) return prevState;
    return {
      ...prevState,
      UNIDADE_BASE: safeBase,
      BETS_RECOMENDADA_VALOR: roundCurrency(prevState.BETS_RECOMENDADA_UNIDADES * safeBase)
    };
  }

  // Unexecuted or blocked entries never alter level, cycle balance, or next BETS
  if (input.EXECUTADA === false) {
    return {
      ...prevState,
      UNIDADE_BASE: safeBase,
      BETS_RECOMENDADA_VALOR: roundCurrency(prevState.BETS_RECOMENDADA_UNIDADES * safeBase)
    };
  }

  const timestamp = Number.isFinite(input.TIMESTAMP) ? Number(input.TIMESTAMP) : Date.now();
  const classificacao = classifyBaccaratRoundNet(input);
  const levelBefore = Math.max(OSCAR_GRID_MIN_LEVEL, Math.min(OSCAR_GRID_MAX_LEVEL, prevState.NIVEL_ATUAL));
  const betsExecuted =
    input.BETS_EXECUTADA_UNIDADES !== undefined
      ? Math.max(0, roundUnits(input.BETS_EXECUTADA_UNIDADES))
      : classificacao === 'NB'
        ? 0
        : prevState.BETS_RECOMENDADA_UNIDADES;
  const saldoBefore = roundUnits(prevState.SALDO_DO_CICLO);

  const signedNet = normalizeSignedRoundNetUnits(
    classificacao,
    input.RESULTADO_LIQUIDO_UNIDADES,
    betsExecuted || prevState.BETS_RECOMENDADA_UNIDADES
  );

  const { nextLevel, nextSaldo, nextStatus } = computeNextDynamicOscarLevel({
    levelBefore,
    saldoBefore,
    prevStatus: prevState.STATUS_CICLO,
    signedNetDelta: signedNet,
    classificacao
  });

  let winCount = prevState.CONTADOR_WIN;
  let lossCount = prevState.CONTADOR_LOSS;
  let nbCount = prevState.CONTADOR_NB;
  let pushCount = prevState.CONTADOR_PUSH;
  let totalNetUnits = prevState.SALDO_TOTAL_UNIDADES;
  let maxLevelReached = prevState.MAIOR_NIVEL_ATINGIDO;
  let activeMeta = prevState.activeCycleMeta ? { ...prevState.activeCycleMeta } : null;

  if (classificacao === 'NB') {
    nbCount += 1;
  } else {
    if (!activeMeta) {
      activeMeta = {
        cycleNumber: prevState.CICLOS_ENCERRADOS + 1,
        startedAtRoundId: roundId || `op-${prevState.HISTORICO_RESULTADOS.length + 1}`,
        startedTimestamp: timestamp,
        operationsCount: 0,
        winsInCycle: 0,
        lossesInCycle: 0,
        peakLevel: levelBefore,
        lowestCycleBalanceUnits: Math.min(0, nextSaldo)
      };
    }

    activeMeta.operationsCount += 1;
    if (levelBefore > activeMeta.peakLevel) activeMeta.peakLevel = levelBefore;
    if (nextLevel > activeMeta.peakLevel) activeMeta.peakLevel = nextLevel;
    if (nextSaldo < activeMeta.lowestCycleBalanceUnits) activeMeta.lowestCycleBalanceUnits = nextSaldo;

    if (classificacao === 'PUSH') {
      pushCount += 1;
    } else if (classificacao === 'LOSS') {
      lossCount += 1;
      activeMeta.lossesInCycle += 1;
      totalNetUnits = roundUnits(totalNetUnits + signedNet);
    } else if (classificacao === 'WIN') {
      winCount += 1;
      activeMeta.winsInCycle += 1;
      totalNetUnits = roundUnits(totalNetUnits + signedNet);
    }

    if (levelBefore > maxLevelReached) maxLevelReached = levelBefore;
    if (nextLevel > maxLevelReached) maxLevelReached = nextLevel;
  }

  const nextBetsUnits = getOscarGridUnitsForLevel(nextLevel);
  const logEntry: OscarGridOperationLog = {
    id: roundId || `round-${prevState.HISTORICO_RESULTADOS.length + 1}`,
    sequenceIndex: prevState.HISTORICO_RESULTADOS.length + 1,
    timestamp,
    tipoAposta: input.TIPO_APOSTA || (classificacao === 'NB' ? 'Sem Aposta' : 'Bacará'),
    resultadoMesa: input.RESULTADO_MESA,
    classificacao,
    executada: true,
    nivelExecutado: levelBefore,
    betsExecutadaUnidades: betsExecuted,
    resultadoLiquidoUnidades: signedNet,
    saldoDoCicloAntes: saldoBefore,
    saldoDoCicloDepois: nextSaldo,
    proximoNivel: nextLevel,
    proximaBetsUnidades: nextBetsUnits,
    statusCiclo: nextStatus
  };

  const nextProcessedIds = roundId
    ? [...prevState.processedRoundIds, roundId]
    : prevState.processedRoundIds;

  const isValidOp = classificacao !== 'NB';

  return {
    MODALIDADE: 'BACCARAT',
    UNIDADE_BASE: safeBase,
    NIVEL_ATUAL: nextLevel,
    PROXIMO_NIVEL: nextLevel,
    BETS_ATUAL: isValidOp && betsExecuted > 0 ? betsExecuted : prevState.BETS_ATUAL,
    BETS_RECOMENDADA: nextBetsUnits,
    BETS_RECOMENDADA_UNIDADES: nextBetsUnits,
    BETS_RECOMENDADA_VALOR: roundCurrency(nextBetsUnits * safeBase),
    SALDO_DO_CICLO: nextSaldo,
    STATUS_CICLO: nextStatus,
    RESULTADO_LIQUIDO_UNIDADES: isValidOp ? signedNet : prevState.RESULTADO_LIQUIDO_UNIDADES,
    ID_RODADA: roundId || prevState.ID_RODADA,
    ULTIMA_OPERACAO_VALIDA: isValidOp ? logEntry : prevState.ULTIMA_OPERACAO_VALIDA,
    CONTADOR_WIN: winCount,
    CONTADOR_LOSS: lossCount,
    CONTADOR_NB: nbCount,
    CONTADOR_PUSH: pushCount,
    MAIOR_NIVEL_ATINGIDO: maxLevelReached,
    SALDO_TOTAL_UNIDADES: totalNetUnits,
    CICLOS_ENCERRADOS: prevState.CICLOS_ENCERRADOS,
    HISTORICO_RESULTADOS: [...prevState.HISTORICO_RESULTADOS, logEntry],
    HISTORICO_RECUPERACAO: prevState.HISTORICO_RECUPERACAO,
    processedRoundIds: nextProcessedIds,
    activeCycleMeta: activeMeta
  };
};

const normalizeBetTypeLabel = (raw: any): string => {
  const s = String(raw || '').toUpperCase().trim();
  if (!s) return 'Sem Aposta';
  if (s === 'B' || s.includes('BANKER') || s.includes('BANCA') || s.includes('BANQUEIRO')) return 'Banker';
  if (s === 'P' || s.includes('PLAYER') || s.includes('JOGADOR')) return 'Player';
  if (s === 'T' || s.includes('TIE') || s.includes('TIER') || s.includes('EMPATE')) return 'Tie';
  return String(raw);
};

export const buildOscarGridInputsFromHistory = (
  historyNewestFirst: GameResult[],
  unidadeBase: number
): OscarGridInputRound[] => {
  const safeBase = Number.isFinite(unidadeBase) && unidadeBase > 0 ? unidadeBase : 1;
  const inputs: OscarGridInputRound[] = [];

  for (let i = historyNewestFirst.length - 1; i >= 0; i--) {
    const h = historyNewestFirst[i];
    const betTarget = h?.metadata?.betTarget;
    const betSize = typeof h.betSize === 'number' ? h.betSize : (typeof h?.metadata?.betSize === 'number' ? h.metadata.betSize : undefined);
    const hasProfit = typeof h.profit === 'number' && Math.abs(h.profit) > 1e-6;
    const hasEffectiveBet = Boolean(betTarget) || (betSize !== undefined && betSize > 0) || h.isWin !== undefined || hasProfit;

    const betType = hasEffectiveBet ? normalizeBetTypeLabel(betTarget || h.signal || 'Bacará') : 'Sem Aposta';
    const executedUnits = hasEffectiveBet
      ? (betSize !== undefined && betSize > 0 ? roundUnits(betSize / safeBase) : undefined)
      : 0;

    let netUnits = 0;
    let explicitClassification: OscarGridRoundClassification = 'NB';

    if (!hasEffectiveBet) {
      explicitClassification = 'NB';
      netUnits = 0;
    } else if (typeof h.profit === 'number') {
      netUnits = roundUnits(h.profit / safeBase);
      if (netUnits > EPS) explicitClassification = 'WIN';
      else if (netUnits < -EPS) explicitClassification = 'LOSS';
      else explicitClassification = 'PUSH';
    } else if (h.isWin === true) {
      const payoutMult = betType === 'Banker' ? 0.95 : betType === 'Tie' ? 8 : 1;
      const unitsRef = executedUnits !== undefined && executedUnits > 0 ? executedUnits : 1;
      netUnits = roundUnits(unitsRef * payoutMult);
      explicitClassification = 'WIN';
    } else if (h.isWin === false) {
      const unitsRef = executedUnits !== undefined && executedUnits > 0 ? executedUnits : 1;
      netUnits = roundUnits(-unitsRef);
      explicitClassification = 'LOSS';
    } else {
      explicitClassification = 'PUSH';
      netUnits = 0;
    }

    inputs.push({
      ID_RODADA: h.id || `hist-${i}-${h.timestamp || 0}`,
      UNIDADE_BASE: safeBase,
      MODALIDADE: 'BACCARAT',
      RESULTADO_RODADA: explicitClassification,
      RESULTADO_LIQUIDO_UNIDADES: netUnits,
      BETS_EXECUTADA_UNIDADES: executedUnits,
      TIPO_APOSTA: betType,
      EXECUTADA: true,
      RESULTADO_MESA: String(h.result || ''),
      TIMESTAMP: h.timestamp
    });
  }

  return inputs;
};

export const replayOscarGridHistory = (
  historyNewestFirst: GameResult[],
  unidadeBase: number,
  cycleResetTimestamps: number[] = []
): OscarGridState => {
  const safeBase = Number.isFinite(unidadeBase) && unidadeBase > 0 ? unidadeBase : 1;
  let state = createInitialOscarGridState(safeBase);
  const inputs = buildOscarGridInputsFromHistory(historyNewestFirst, safeBase);
  const sortedResets = [...cycleResetTimestamps].filter(Number.isFinite).sort((a, b) => a - b);
  let resetIdx = 0;

  for (const round of inputs) {
    const roundTs = Number(round.TIMESTAMP || 0);
    while (resetIdx < sortedResets.length && roundTs >= sortedResets[resetIdx]) {
      state = resetOscarGridCycle(state, sortedResets[resetIdx], 'RESET_CICLO');
      resetIdx += 1;
    }
    state = processOscarGridRound(state, round);
  }

  while (resetIdx < sortedResets.length) {
    state = resetOscarGridCycle(state, sortedResets[resetIdx], 'RESET_CICLO');
    resetIdx += 1;
  }

  return state;
};
