import React, { useMemo, useState } from 'react';
import {
  Activity,
  Award,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  History,
  Layers,
  RotateCcw,
  TrendingUp
} from 'lucide-react';
import { GameResult } from '../types';
import {
  computeNextDynamicOscarLevel,
  getOscarGridLadder,
  getOscarGridUnitsForLevel,
  OSCAR_GRID_MAX_LEVEL,
  replayOscarGridHistory,
  OscarGridCycleStatus
} from '../engines/oscarGridUltimateEngine';

interface OscarGridUltimatePanelProps {
  history: GameResult[];
  unidadeBase: number;
  compact?: boolean;
  cycleResetTimestamps?: number[];
  onResetCycle?: () => void;
}

const formatUnits = (val: number): string => {
  if (!Number.isFinite(val)) return '0 u';
  const rounded = Number(val.toFixed(2));
  const sign = rounded > 0 ? '+' : '';
  return `${sign}${rounded % 1 === 0 ? rounded.toFixed(0) : rounded.toFixed(2)} u`;
};

const formatCycleUnits = (val: number): string => {
  if (!Number.isFinite(val) || Math.abs(val) < 1e-6) return '0.00 u';
  const sign = val > 0 ? '+' : '';
  return `${sign}${val.toFixed(2)} u`;
};

const getStatusBadgeClasses = (status: OscarGridCycleStatus): string => {
  if (status === 'EM RECUPERAÇÃO') {
    return 'bg-amber-500/15 text-amber-300 border-amber-500/40';
  }
  if (status === 'ATIVO / POSITIVO') {
    return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40';
  }
  return 'bg-sky-500/15 text-sky-300 border-sky-500/40';
};

export const OscarGridUltimatePanel: React.FC<OscarGridUltimatePanelProps> = React.memo(({
  history,
  unidadeBase,
  compact = false,
  cycleResetTimestamps = [],
  onResetCycle
}) => {
  const [activeView, setActiveView] = useState<'ladder' | 'operations' | 'cycles'>('ladder');
  const [showAll100Levels, setShowAll100Levels] = useState(false);

  const safeBase = Number.isFinite(unidadeBase) && unidadeBase > 0 ? unidadeBase : 1;

  const gridState = useMemo(
    () => replayOscarGridHistory(history || [], safeBase, cycleResetTimestamps),
    [history, safeBase, cycleResetTimestamps]
  );

  const ladderSteps = useMemo(
    () => getOscarGridLadder(showAll100Levels ? OSCAR_GRID_MAX_LEVEL : Math.max(15, gridState.NIVEL_ATUAL + 2)),
    [showAll100Levels, gridState.NIVEL_ATUAL]
  );

  const recentOperations = useMemo(
    () => [...gridState.HISTORICO_RESULTADOS].reverse(),
    [gridState.HISTORICO_RESULTADOS]
  );

  const archivedCycles = useMemo(
    () => [...gridState.HISTORICO_RECUPERACAO].reverse(),
    [gridState.HISTORICO_RECUPERACAO]
  );

  const nextLossPreview = computeNextDynamicOscarLevel({
    levelBefore: gridState.NIVEL_ATUAL,
    saldoBefore: gridState.SALDO_DO_CICLO,
    prevStatus: gridState.STATUS_CICLO,
    signedNetDelta: -gridState.BETS_RECOMENDADA_UNIDADES,
    classificacao: 'LOSS'
  });

  const nextWinPreview = computeNextDynamicOscarLevel({
    levelBefore: gridState.NIVEL_ATUAL,
    saldoBefore: gridState.SALDO_DO_CICLO,
    prevStatus: gridState.STATUS_CICLO,
    signedNetDelta: gridState.BETS_RECOMENDADA_UNIDADES,
    classificacao: 'WIN'
  });

  const lastValidOp = gridState.ULTIMA_OPERACAO_VALIDA;

  return (
    <div
      id="oscar-grid-ultimate-panel"
      className="bg-[#111111] border border-[#c6a34f]/25 rounded-2xl p-5 space-y-5 shadow-[0_6px_28px_rgba(0,0,0,0.45)]"
    >
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-white/10 pb-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="px-2 py-0.5 rounded-md bg-[#c6a34f]/15 border border-[#c6a34f]/40 text-[#c6a34f] text-[10px] font-black uppercase tracking-wider">
              Bacará · Modo Dinâmico 1–100
            </span>
            <span className={`px-2.5 py-0.5 rounded-md border text-[10px] font-black uppercase tracking-wider ${getStatusBadgeClasses(gridState.STATUS_CICLO)}`}>
              {gridState.STATUS_CICLO}
            </span>
          </div>
          <h3 className="text-base md:text-lg font-black text-white tracking-tight uppercase">
            OSCAR GRID ULTIMATE — MODO HÍBRIDO DINÂMICO
          </h3>
          <p className="text-xs text-white/55">
            Híbrido em unidades (Nível 1 a 100 · Escada [1, 2, 3, 5, 7...]) · Sobe no 1º Loss e acelera [1U→2U→3U] no positivo · Liquidação real Player, Banker (0,95:1) e Tie (8:1)
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {onResetCycle && (
            <button
              type="button"
              onClick={onResetCycle}
              disabled={gridState.STATUS_CICLO === 'CICLO LIMPO' && !gridState.activeCycleMeta}
              className="px-3.5 py-2.5 rounded-xl bg-white/5 hover:bg-white/10 disabled:opacity-40 disabled:cursor-not-allowed border border-white/15 text-xs font-bold text-white/85 flex items-center gap-1.5 transition-colors cursor-pointer"
              title="Enviar comando RESET_CICLO mantendo todo o histórico de operações e ciclos"
            >
              <RotateCcw size={13} className="text-[#c6a34f]" />
              Novo Ciclo
            </button>
          )}

          {/* Highlighted Recommended BETS */}
          <div className="flex items-center gap-3 bg-black/55 border border-[#c6a34f]/45 rounded-2xl px-4 py-3">
            <div className="p-2 rounded-xl bg-[#c6a34f]/15 text-[#c6a34f]">
              <TrendingUp size={20} />
            </div>
            <div>
              <span className="text-[10px] text-white/50 font-bold uppercase tracking-wider block">
                Próxima BETS Recomendada (Nível {gridState.NIVEL_ATUAL})
              </span>
              <div className="flex items-baseline gap-2">
                <span className="text-2xl font-mono font-black text-[#c6a34f] tabular-nums">
                  {gridState.BETS_RECOMENDADA_UNIDADES} u
                </span>
                <span className="text-xs font-mono font-bold text-white/75 tabular-nums">
                  (R$ {gridState.BETS_RECOMENDADA_VALOR.toFixed(2)})
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Primary KPI Grid */}
      <div className={`grid gap-3 ${compact ? 'grid-cols-2 sm:grid-cols-3' : 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-6'}`}>
        <div className="bg-black/45 border border-white/10 rounded-xl p-3 space-y-1">
          <span className="text-[10px] text-white/45 uppercase font-bold block">Nível Atual</span>
          <div className="text-base font-mono font-black text-white tabular-nums">
            {gridState.NIVEL_ATUAL} <span className="text-xs text-white/45 font-normal">/ 100</span>
          </div>
          <span className="text-[10px] text-white/50 font-mono block">
            L→N{nextLossPreview.nextLevel} ({getOscarGridUnitsForLevel(nextLossPreview.nextLevel)}u) · W→N{nextWinPreview.nextLevel}
          </span>
        </div>

        <div className="bg-black/45 border border-white/10 rounded-xl p-3 space-y-1">
          <span className="text-[10px] text-white/45 uppercase font-bold block">Unidade-Base</span>
          <div className="text-base font-mono font-black text-[#c6a34f] tabular-nums">
            R$ {safeBase.toFixed(2)}
          </div>
          <span className="text-[10px] text-white/50 block">
            Última BETS: {gridState.BETS_ATUAL} u
          </span>
        </div>

        <div className="bg-black/45 border border-white/10 rounded-xl p-3 space-y-1">
          <span className="text-[10px] text-white/45 uppercase font-bold block">Saldo do Ciclo</span>
          <div
            className={`text-base font-mono font-black tabular-nums ${
              gridState.SALDO_DO_CICLO < -1e-6
                ? 'text-red-400'
                : 'text-emerald-400'
            }`}
          >
            {formatCycleUnits(gridState.SALDO_DO_CICLO)}
          </div>
          <span className="text-[10px] text-white/50 block">
            {gridState.STATUS_CICLO === 'EM RECUPERAÇÃO'
              ? 'Déficit ativo no ciclo'
              : gridState.STATUS_CICLO === 'ATIVO / POSITIVO'
                ? 'Ciclo ativo (sem reset forçado)'
                : 'Aguardando operação'}
          </span>
        </div>

        <div className="bg-black/45 border border-white/10 rounded-xl p-3 space-y-1">
          <span className="text-[10px] text-white/45 uppercase font-bold block">Última Op. Válida</span>
          {lastValidOp ? (
            <>
              <div
                className={`text-base font-mono font-black tabular-nums ${
                  lastValidOp.resultadoLiquidoUnidades > 0
                    ? 'text-emerald-400'
                    : lastValidOp.resultadoLiquidoUnidades < 0
                      ? 'text-red-400'
                      : 'text-sky-300'
                }`}
              >
                {formatCycleUnits(lastValidOp.resultadoLiquidoUnidades)}
              </div>
              <span className="text-[10px] text-white/50 block truncate">
                {lastValidOp.tipoAposta} · {lastValidOp.classificacao} (N{lastValidOp.nivelExecutado})
              </span>
            </>
          ) : (
            <>
              <div className="text-base font-mono font-black text-white/50 tabular-nums">—</div>
              <span className="text-[10px] text-white/40 block">Sem W/L/PUSH ainda</span>
            </>
          )}
        </div>

        <div className="bg-black/45 border border-white/10 rounded-xl p-3 space-y-1">
          <span className="text-[10px] text-white/45 uppercase font-bold block">Maior Nível</span>
          <div className="text-base font-mono font-black text-amber-300 tabular-nums">
            Nível {gridState.MAIOR_NIVEL_ATINGIDO}
          </div>
          <span className="text-[10px] text-white/50 block">
            Pico ({getOscarGridUnitsForLevel(gridState.MAIOR_NIVEL_ATINGIDO)} u) · Geral {formatUnits(gridState.SALDO_TOTAL_UNIDADES)}
          </span>
        </div>

        <div className="bg-black/45 border border-white/10 rounded-xl p-3 space-y-1">
          <span className="text-[10px] text-white/45 uppercase font-bold block">Contadores</span>
          <div className="text-xs font-mono font-bold tabular-nums flex flex-wrap gap-x-2 gap-y-0.5 pt-0.5">
            <span className="text-emerald-400">W:{gridState.CONTADOR_WIN}</span>
            <span className="text-red-400">L:{gridState.CONTADOR_LOSS}</span>
            <span className="text-sky-300">P:{gridState.CONTADOR_PUSH}</span>
            <span className="text-white/55">NB:{gridState.CONTADOR_NB}</span>
          </div>
          <span className="text-[10px] text-white/50 block">
            {gridState.HISTORICO_RESULTADOS.length} rodadas registradas
          </span>
        </div>
      </div>

      {/* Sub-navigation Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-3">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setActiveView('ladder')}
            className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer border ${
              activeView === 'ladder'
                ? 'bg-[#c6a34f] text-black border-[#c6a34f]'
                : 'bg-black/40 text-white/70 border-white/10 hover:text-white'
            }`}
          >
            <Layers size={13} /> Escada (1–100)
          </button>

          <button
            type="button"
            onClick={() => setActiveView('operations')}
            className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer border ${
              activeView === 'operations'
                ? 'bg-[#c6a34f] text-black border-[#c6a34f]'
                : 'bg-black/40 text-white/70 border-white/10 hover:text-white'
            }`}
          >
            <History size={13} /> Operações ({gridState.HISTORICO_RESULTADOS.length})
          </button>

          <button
            type="button"
            onClick={() => setActiveView('cycles')}
            className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer border ${
              activeView === 'cycles'
                ? 'bg-[#c6a34f] text-black border-[#c6a34f]'
                : 'bg-black/40 text-white/70 border-white/10 hover:text-white'
            }`}
          >
            <RotateCcw size={13} /> Ciclos ({gridState.CICLOS_ENCERRADOS})
          </button>
        </div>

        {activeView === 'ladder' && (
          <button
            type="button"
            onClick={() => setShowAll100Levels(prev => !prev)}
            className="px-3 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-semibold text-[#c6a34f] flex items-center gap-1 cursor-pointer"
          >
            {showAll100Levels ? (
              <>
                <ChevronUp size={13} /> Recolher (Níveis 1–15)
              </>
            ) : (
              <>
                <ChevronDown size={13} /> Expandir todos 100 Níveis
              </>
            )}
          </button>
        )}
      </div>

      {/* View 1: Ladder 1..100 */}
      {activeView === 'ladder' && (
        <div className="space-y-3">
          <div className="grid grid-cols-3 sm:grid-cols-5 lg:grid-cols-8 gap-2 max-h-[340px] overflow-y-auto custom-scrollbar pr-1">
            {ladderSteps.map(step => {
              const isCurrent = step.level === gridState.NIVEL_ATUAL;
              const isReachedPeak = step.level <= gridState.MAIOR_NIVEL_ATINGIDO && gridState.HISTORICO_RESULTADOS.length > 0;
              return (
                <div
                  key={step.level}
                  className={`rounded-xl p-2.5 border text-left transition-all ${
                    isCurrent
                      ? 'bg-[#c6a34f]/20 border-[#c6a34f] shadow-[0_0_14px_rgba(198,163,79,0.2)]'
                      : isReachedPeak
                        ? 'bg-white/[0.04] border-white/15'
                        : 'bg-black/40 border-white/5'
                  }`}
                >
                  <div className="flex items-center justify-between text-[10px] font-mono">
                    <span className={isCurrent ? 'text-[#c6a34f] font-black' : 'text-white/50 font-bold'}>
                      N{step.level}
                    </span>
                    {step.increment > 0 && (
                      <span className="text-[9px] text-white/35">+{step.increment}</span>
                    )}
                  </div>
                  <div className={`text-sm font-mono font-black tabular-nums mt-0.5 ${isCurrent ? 'text-white' : 'text-white/85'}`}>
                    {step.units} u
                  </div>
                  <div className="text-[10px] font-mono text-white/45 tabular-nums">
                    R$ {(step.units * safeBase).toFixed(2)}
                  </div>
                </div>
              );
            })}
          </div>
          <p className="text-[11px] text-white/45">
            Modo Dinâmico (1–100): escada [1, 1, 2, 3, 5, 7, 10...] até Nível 100. LOSS avança +1 ou +2 níveis conforme o déficit; WIN reduz proporcionalmente ao déficit recuperado e mantém o ciclo ativo mesmo em saldo ≥ 0 até comando explícito de reset.
          </p>
        </div>
      )}

      {/* View 2: Operations Log */}
      {activeView === 'operations' && (
        <div className="overflow-x-auto max-h-[340px] custom-scrollbar">
          {recentOperations.length === 0 ? (
            <div className="py-8 text-center text-xs text-white/40">
              Nenhuma operação registrada nesta sessão ainda. Lance Player, Banker ou Tie na Mesa Baccarat AI.
            </div>
          ) : (
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="bg-black/50 text-[10px] font-bold uppercase text-white/50 border-b border-white/10">
                  <th className="py-2.5 px-3">#</th>
                  <th className="py-2.5 px-3">Aposta</th>
                  <th className="py-2.5 px-3 text-center">Nível</th>
                  <th className="py-2.5 px-3 text-center">BETS</th>
                  <th className="py-2.5 px-3 text-center">Resultado</th>
                  <th className="py-2.5 px-3 text-right">Líquido (u)</th>
                  <th className="py-2.5 px-3 text-right">Saldo Ciclo</th>
                  <th className="py-2.5 px-3 text-center">Próx.</th>
                  <th className="py-2.5 px-3 text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5 font-mono tabular-nums">
                {recentOperations.slice(0, 100).map(op => {
                  const classColor =
                    op.classificacao === 'WIN'
                      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                      : op.classificacao === 'LOSS'
                        ? 'bg-red-500/15 text-red-300 border-red-500/30'
                        : op.classificacao === 'PUSH'
                          ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                          : 'bg-white/10 text-white/60 border-white/15';

                  return (
                    <tr key={op.id} className="hover:bg-white/[0.03]">
                      <td className="py-2 px-3 text-white/45">#{op.sequenceIndex}</td>
                      <td className="py-2 px-3 font-sans text-white/85 font-semibold">
                        {op.tipoAposta}
                        {op.resultadoMesa && (
                          <span className="ml-1.5 text-[10px] font-mono text-white/40">
                            ({op.resultadoMesa})
                          </span>
                        )}
                      </td>
                      <td className="py-2 px-3 text-center text-white/80">N{op.nivelExecutado}</td>
                      <td className="py-2 px-3 text-center text-white">{op.betsExecutadaUnidades}u</td>
                      <td className="py-2 px-3 text-center">
                        <span className={`px-2 py-0.5 rounded text-[10px] font-bold border ${classColor}`}>
                          {op.classificacao}
                        </span>
                      </td>
                      <td
                        className={`py-2 px-3 text-right font-bold ${
                          op.resultadoLiquidoUnidades > 0
                            ? 'text-emerald-400'
                            : op.resultadoLiquidoUnidades < 0
                              ? 'text-red-400'
                              : 'text-white/50'
                        }`}
                      >
                        {formatCycleUnits(op.resultadoLiquidoUnidades)}
                      </td>
                      <td
                        className={`py-2 px-3 text-right ${
                          op.saldoDoCicloDepois < -1e-6 ? 'text-red-300' : 'text-emerald-300'
                        }`}
                      >
                        {formatCycleUnits(op.saldoDoCicloDepois)}
                      </td>
                      <td className="py-2 px-3 text-center text-[#c6a34f] font-bold">
                        N{op.proximoNivel} ({op.proximaBetsUnidades}u)
                      </td>
                      <td className="py-2 px-3 text-right font-sans">
                        <span className={`px-2 py-0.5 rounded text-[10px] font-bold border ${getStatusBadgeClasses(op.statusCiclo)}`}>
                          {op.statusCiclo}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      )}

      {/* View 3: Cycles Archive */}
      {activeView === 'cycles' && (
        <div className="space-y-2.5 max-h-[340px] overflow-y-auto custom-scrollbar pr-1">
          {gridState.activeCycleMeta && (
            <div className={`p-3.5 rounded-xl border flex flex-wrap items-center justify-between gap-3 ${
              gridState.STATUS_CICLO === 'EM RECUPERAÇÃO'
                ? 'bg-amber-500/10 border-amber-500/35'
                : 'bg-emerald-500/10 border-emerald-500/35'
            }`}>
              <div className="flex items-center gap-2.5">
                <Activity size={16} className={gridState.STATUS_CICLO === 'EM RECUPERAÇÃO' ? 'text-amber-300 shrink-0' : 'text-emerald-300 shrink-0'} />
                <div>
                  <div className="text-xs font-bold text-white flex items-center gap-2">
                    <span>Ciclo #{gridState.activeCycleMeta.cycleNumber}</span>
                    <span className={`px-2 py-0.5 rounded border text-[10px] font-bold ${getStatusBadgeClasses(gridState.STATUS_CICLO)}`}>
                      {gridState.STATUS_CICLO}
                    </span>
                  </div>
                  <div className="text-[11px] text-white/60 font-mono mt-0.5">
                    {gridState.activeCycleMeta.operationsCount} operações ({gridState.activeCycleMeta.winsInCycle}W/{gridState.activeCycleMeta.lossesInCycle}L) · Pico Nível {gridState.activeCycleMeta.peakLevel} · Mínimo {formatCycleUnits(gridState.activeCycleMeta.lowestCycleBalanceUnits)}
                  </div>
                </div>
              </div>
              <div className="text-right font-mono">
                <div className={`text-sm font-black ${gridState.SALDO_DO_CICLO < -1e-6 ? 'text-red-300' : 'text-emerald-300'}`}>
                  {formatCycleUnits(gridState.SALDO_DO_CICLO)}
                </div>
                <div className="text-[10px] text-white/50">Próx: Nível {gridState.NIVEL_ATUAL} ({gridState.BETS_RECOMENDADA_UNIDADES}u)</div>
              </div>
            </div>
          )}

          {archivedCycles.length === 0 && !gridState.activeCycleMeta ? (
            <div className="py-8 text-center text-xs text-white/40">
              Nenhum ciclo iniciado ou encerrado ainda.
            </div>
          ) : (
            archivedCycles.map(cycle => (
              <div
                key={`${cycle.cycleNumber}-${cycle.closedAtRoundId}-${cycle.closedTimestamp}`}
                className="p-3.5 rounded-xl bg-black/45 border border-white/15 flex flex-wrap items-center justify-between gap-3"
              >
                <div className="flex items-center gap-2.5">
                  <CheckCircle2 size={16} className="text-emerald-400 shrink-0" />
                  <div>
                    <div className="text-xs font-bold text-white flex items-center gap-2">
                      <span>Ciclo #{cycle.cycleNumber}</span>
                      <span className="px-2 py-0.5 rounded bg-white/10 border border-white/20 text-white/80 text-[10px] font-bold">
                        {cycle.status}
                      </span>
                    </div>
                    <div className="text-[11px] text-white/55 font-mono mt-0.5">
                      {cycle.operationsCount} operações ({cycle.winsInCycle}W/{cycle.lossesInCycle}L) · Pico Nível {cycle.peakLevel} · Menor Saldo {formatCycleUnits(cycle.lowestCycleBalanceUnits)}
                    </div>
                  </div>
                </div>
                <div className="text-right font-mono">
                  <div className={`text-sm font-black flex items-center gap-1 justify-end ${cycle.finalCycleBalanceUnits >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                    <Award size={13} /> {formatUnits(cycle.finalCycleBalanceUnits)}
                  </div>
                  <div className="text-[10px] text-white/45">Reset explícito ({cycle.command})</div>
                </div>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
});
