import React from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useAppStore } from '../store/useAppStore';
import { GameType, GameResult } from '../types';
import { ManagementComparisonSummary, resolveBankrollOperationalProfile } from '../engines/backtestEngine';
import { runManagementModesComparisonAsync } from '../engines/managementComparisonAsync';
import {
  Award,
  Trash2,
  Undo2,
  Upload,
  TrendingUp,
  Layers
} from 'lucide-react';
import { BulkHistoryImportModal } from './BulkHistoryImportModal';
import { BeadOutcome, buildSequentialBulkTimestamps } from '../utils/beadPlateImageParser';
import { safeStorage } from '../utils/safeStorage';
import {
  MODES18_ADAPT_STORAGE_KEY,
  MODES18_BANKROLL_STORAGE_KEY,
  MODES18_MIN_CHIP_STORAGE_KEY,
  MODES18_PARAMS_CHANGED_EVENT,
  MODES18_SOURCE_MODE_STORAGE_KEY
} from '../engines/autoManagementSync';

const MAX_HISTORY_CAPACITY = 20000;
const TABLE_MIN_CHIP_OPTIONS = [0.5, 1, 2.5, 5, 10];

export const BacktestOptimizationPanel: React.FC = () => {
  const {
    backtestHistoryBaccarat,
    historyBaccarat,
    strategiesBaccarat,
    strategies,
    seedBacktestHistory,
    removeLastBacktestResult,
    resetBacktestHistory,
    autoBestManagementMode,
    updateSettings,
    setRankedBestManagement
  } = useAppStore(
    useShallow((state) => ({
      backtestHistoryBaccarat: state.backtestHistoryBaccarat,
      historyBaccarat: state.historyBaccarat,
      strategiesBaccarat: state.strategiesBaccarat,
      strategies: state.strategies,
      seedBacktestHistory: state.seedBacktestHistory,
      removeLastBacktestResult: state.removeLastBacktestResult,
      resetBacktestHistory: state.resetBacktestHistory,
      autoBestManagementMode: state.settings?.autoBestManagementMode === true,
      updateSettings: state.updateSettings,
      setRankedBestManagement: state.setRankedBestManagement
    }))
  );

  const [comparisonBankroll, setComparisonBankroll] = React.useState<number>(() => {
    const raw = Number(safeStorage.getItem(MODES18_BANKROLL_STORAGE_KEY));
    return Number.isFinite(raw) && raw >= 10 ? raw : 1000;
  });
  const [comparisonBankrollInput, setComparisonBankrollInput] = React.useState<string>(() => {
    const raw = Number(safeStorage.getItem(MODES18_BANKROLL_STORAGE_KEY));
    return String(Number.isFinite(raw) && raw >= 10 ? raw : 1000);
  });
  const [tableMinChip, setTableMinChip] = React.useState<number>(() => {
    const raw = Number(safeStorage.getItem(MODES18_MIN_CHIP_STORAGE_KEY));
    return Number.isFinite(raw) && raw >= 0.5 ? raw : 1;
  });

  const handleSelectTableMinChip = React.useCallback((chip: number) => {
    const safeChip = Number.isFinite(chip) && chip >= 0.5 ? chip : 1;
    setTableMinChip(safeChip);
    safeStorage.setItem(MODES18_MIN_CHIP_STORAGE_KEY, String(safeChip));
    window.dispatchEvent(new Event(MODES18_PARAMS_CHANGED_EVENT));
  }, []);
  const [adaptToBankroll, setAdaptToBankroll] = React.useState<boolean>(() => {
    const raw = safeStorage.getItem(MODES18_ADAPT_STORAGE_KEY);
    return raw === 'false' ? false : true;
  });
  const [sourceMode, setSourceMode] = React.useState<string>(() => {
    const raw = safeStorage.getItem(MODES18_SOURCE_MODE_STORAGE_KEY);
    return raw && raw.trim().length > 0 ? raw : 'COMBINED';
  });

  React.useEffect(() => {
    if (Number.isFinite(comparisonBankroll) && comparisonBankroll >= 10) {
      safeStorage.setItem(MODES18_BANKROLL_STORAGE_KEY, String(comparisonBankroll));
      window.dispatchEvent(new Event(MODES18_PARAMS_CHANGED_EVENT));
    }
  }, [comparisonBankroll]);

  React.useEffect(() => {
    safeStorage.setItem(MODES18_ADAPT_STORAGE_KEY, String(adaptToBankroll));
    window.dispatchEvent(new Event(MODES18_PARAMS_CHANGED_EVENT));
  }, [adaptToBankroll]);

  React.useEffect(() => {
    safeStorage.setItem(MODES18_SOURCE_MODE_STORAGE_KEY, sourceMode);
    window.dispatchEvent(new Event(MODES18_PARAMS_CHANGED_EVENT));
  }, [sourceMode]);

  const [statusFeedback, setStatusFeedback] = React.useState<string | null>(null);
  const [isImportOpen, setIsImportOpen] = React.useState(false);
  const [showAllStrategies, setShowAllStrategies] = React.useState(false);

  // 20,000-round rolling accumulator synced directly with Mesa Baccarat AI
  const activeHistory = backtestHistoryBaccarat || [];
  const tableSessionCount = (historyBaccarat || []).length;

  const baccaratStrategies = React.useMemo(() => {
    const raw = (strategiesBaccarat && strategiesBaccarat.length > 0 ? strategiesBaccarat : strategies) || [];
    return raw.filter(s => s.gameType === GameType.BACCARAT);
  }, [strategiesBaccarat, strategies]);

  const activeBaccaratStrategies = React.useMemo(
    () => baccaratStrategies.filter(s => s.isActive),
    [baccaratStrategies]
  );

  const customCreatedStrategies = React.useMemo(
    () => activeBaccaratStrategies.filter(s => !s.isSystem && !s.id.startsWith('system-')),
    [activeBaccaratStrategies]
  );

  // Automatic non-blocking Web Worker backtest calculation whenever history, strategies, bankroll, or source changes
  const [comparisonResult, setComparisonResult] = React.useState<ManagementComparisonSummary | null>(null);
  const [isCalculating, setIsCalculating] = React.useState<boolean>(false);

  const activeProfile = React.useMemo(
    () =>
      resolveBankrollOperationalProfile(comparisonBankroll, {
        tableMinChip,
        adaptToBankroll
      }),
    [comparisonBankroll, tableMinChip, adaptToBankroll]
  );

  React.useEffect(() => {
    if (activeHistory.length < 6) {
      setComparisonResult(null);
      setRankedBestManagement(null);
      setIsCalculating(false);
      return;
    }

    const controller = new AbortController();
    setIsCalculating(true);

    const timer = setTimeout(() => {
      runManagementModesComparisonAsync(
        activeHistory,
        GameType.BACCARAT,
        comparisonBankroll,
        {
          strategies: baccaratStrategies,
          sourceMode,
          tableMinChip,
          adaptToBankroll,
          includePausedStrategies: true,
          includeZeroEntrySummaries: true
        },
        controller.signal
      )
        .then((res) => {
          if (!controller.signal.aborted) {
            setComparisonResult(res);
            setRankedBestManagement(
              res.bestOverallMode
                ? {
                    mode: res.bestOverallMode.mode,
                    label: res.bestOverallMode.label,
                    score: res.bestOverallMode.score,
                    positiveRate: res.bestOverallMode.positiveRate,
                    stopLossRate: res.bestOverallMode.stopLossRate,
                    winRate10: res.bestOverallMode.winRate10,
                    sourceLabel: res.sourceLabel,
                    historyCount: res.historyCount
                  }
                : null
            );
            setIsCalculating(false);
          }
        })
        .catch((err) => {
          if (err?.name !== 'AbortError' && !controller.signal.aborted) {
            setIsCalculating(false);
          }
        });
    }, 150);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [activeHistory, comparisonBankroll, baccaratStrategies, sourceMode, tableMinChip, adaptToBankroll, setRankedBestManagement]);

  const comparisonInitialBet = activeProfile.initialBet;
  const target10Amount = activeProfile.targetAmount;
  const stopLoss50Amount = activeProfile.stopLossAmount;
  const capacityPct = Math.min(100, (activeHistory.length / MAX_HISTORY_CAPACITY) * 100);

  const recentChips = React.useMemo(() => {
    const len = activeHistory.length;
    if (len === 0) return [];

    // Fast path: backtestHistoryBaccarat is maintained newest-first; verify sample order before avoiding O(N log N) sort
    let isDescending = true;
    const checkLimit = Math.min(len - 1, 32);
    for (let i = 0; i < checkLimit; i++) {
      if ((activeHistory[i]?.timestamp || 0) < (activeHistory[i + 1]?.timestamp || 0)) {
        isDescending = false;
        break;
      }
    }

    const top24 = isDescending
      ? activeHistory.slice(0, 24)
      : [...activeHistory].sort((a, b) => b.timestamp - a.timestamp).slice(0, 24);

    return top24.map(item => {
      const r = String(item.result || 'P').toUpperCase();
      if (r === 'B' || r === 'BANKER') return 'B';
      if (r === 'T' || r === 'TIE' || r === 'TIER') return 'T';
      return 'P';
    });
  }, [activeHistory]);

  const notifyFeedback = (msg: string) => {
    setStatusFeedback(msg);
    setTimeout(() => {
      setStatusFeedback(prev => (prev === msg ? null : prev));
    }, 5000);
  };

  const handleClearHistory = () => {
    resetBacktestHistory(GameType.BACCARAT);
    notifyFeedback('Base acumulada de 20.000 rodadas limpa.');
  };

  const handleRemoveLastCollectedResult = () => {
    const removed = removeLastBacktestResult();
    if (!removed) return;
    notifyFeedback(
      `Último resultado "${removed.resultChar}" removido da coleta automática (${removed.remainingCount.toLocaleString('pt-BR')} / 20.000).`
    );
  };

  const handleBulkImportOutcomes = (outcomes: BeadOutcome[], clearBeforeImport: boolean) => {
    if (!outcomes || outcomes.length === 0) return;

    const now = Date.now();
    const latestExistingTs = clearBeforeImport
      ? 0
      : (activeHistory[0]?.timestamp || 0);
    const timestamps = buildSequentialBulkTimestamps(outcomes.length, latestExistingTs, now);

    const generatedResults: GameResult[] = outcomes.map((resVal, idx) => ({
      id: `import-${timestamps[idx]}-${idx}-${Math.random().toString(36).substring(2, 7)}`,
      gameType: GameType.BACCARAT,
      result: resVal,
      timestamp: timestamps[idx],
      sessionId: 'bulk-import',
      metadata: {}
    }));

    if (clearBeforeImport) {
      resetBacktestHistory(GameType.BACCARAT);
    }

    seedBacktestHistory(generatedResults);
    notifyFeedback(
      `${generatedResults.length.toLocaleString('pt-BR')} rodadas importadas no 18 Modos IA, padrões minerados e placa da mesa preservada!`
    );
  };

  return (
    <div className="space-y-6 text-left">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 border-b border-white/10 pb-5">
        <div className="space-y-1.5">
          <h2 className="text-xl font-bold text-[#c6a34f] tracking-tight flex items-center gap-2.5">
            <Award size={20} className="shrink-0" />
            <span>Comparativo Automático dos Modos com IA ({comparisonResult?.modes.length || 18} Modos)</span>
          </h2>
          <p className="text-xs text-white/60 max-w-3xl leading-relaxed">
            Coleta automaticamente os resultados inseridos na Mesa Baccarat (até 20.000 rodadas contínuas) e compara todos os modos de gestão (incluindo Oscar Grid Ultimate) adaptando ficha mínima, alvo, stop-loss e nível máximo de recuperação ao porte da sua banca.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs text-white/70 font-mono tabular-nums shrink-0">
          {isCalculating && (
            <span className="text-amber-300 font-semibold animate-pulse">
              Calculando...
            </span>
          )}
          <span>Coleta automática ativa</span>
          <span aria-hidden="true" className="text-white/30">·</span>
          <strong className="text-[#c6a34f]">
            {activeHistory.length.toLocaleString('pt-BR')} / 20.000
          </strong>
          <span>rodadas</span>
        </div>
      </div>

      {/* Top Controls Grid: Bankroll + Automatic Collector */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-stretch">
        {/* Left: Bankroll & Strategy Source Controls */}
        <div className="xl:col-span-6 bg-[#111111] border border-white/10 rounded-2xl p-5 flex flex-col justify-between gap-5">
          <div className="space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-white/5 pb-3">
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-white">Parâmetros Operacionais da Banca</h3>
                <p className="text-xs text-white/50">
                  {activeProfile.tierLabel} · Máx. Rec: {activeProfile.maxRecoveryLevels >= 100 ? 'Livre' : `N${activeProfile.maxRecoveryLevels}`}
                </p>
              </div>
              <div className="flex items-center gap-1.5 text-xs font-mono tabular-nums text-white/75 whitespace-nowrap shrink-0">
                <span>Entrada:</span>
                <strong className="text-[#c6a34f]">
                  R$ {comparisonInitialBet.toFixed(2)} ({activeProfile.effectiveEntryPct}%)
                </strong>
              </div>
            </div>

            {/* Bankroll Quick Presets & Custom Value */}
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div className="space-y-1.5">
                <span className="text-[11px] font-semibold text-white/60 block">Banca de Simulação</span>
                <div className="flex flex-wrap items-center gap-1.5">
                  {[100, 500, 1000, 5000].map(preset => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => {
                        setComparisonBankroll(preset);
                        setComparisonBankrollInput(String(preset));
                      }}
                      className={`px-3 py-2 rounded-lg text-xs font-semibold font-mono tabular-nums whitespace-nowrap shrink-0 transition-colors cursor-pointer border ${
                        comparisonBankroll === preset
                          ? 'bg-[#c6a34f] text-black border-[#c6a34f]'
                          : 'bg-black/50 text-white/75 border-white/10 hover:text-white hover:border-white/25'
                      }`}
                    >
                      R$ {preset.toLocaleString('pt-BR')}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="auto-comparison-bankroll-input"
                  className="text-[11px] font-semibold text-white/60 block whitespace-nowrap"
                >
                  Valor Personalizado (R$)
                </label>
                <input
                  id="auto-comparison-bankroll-input"
                  type="number"
                  min={10}
                  step={50}
                  value={comparisonBankrollInput}
                  onChange={(e) => {
                    const raw = e.target.value;
                    setComparisonBankrollInput(raw);
                    const parsed = Number(raw);
                    if (Number.isFinite(parsed) && parsed >= 10) {
                      setComparisonBankroll(parsed);
                    }
                  }}
                  onBlur={() => {
                    const parsed = Number(comparisonBankrollInput);
                    const safeVal = Number.isFinite(parsed) && parsed >= 10 ? parsed : comparisonBankroll;
                    setComparisonBankroll(safeVal);
                    setComparisonBankrollInput(String(safeVal));
                  }}
                  className="w-32 bg-black/60 border border-white/15 focus:border-[#c6a34f] rounded-lg px-3 py-2 text-xs font-mono font-bold text-white tabular-nums focus:outline-none"
                />
              </div>
            </div>

            {/* Real Table Minimum Chip & Bankroll Scaling Mode */}
            <div className="grid grid-cols-1 2xl:grid-cols-2 gap-3 pt-1">
              <div className="space-y-1.5">
                <span className="text-[11px] font-semibold text-white/60 block">Ficha Mínima da Mesa</span>
                <div className="flex flex-wrap items-center gap-1">
                  {TABLE_MIN_CHIP_OPTIONS.map(chip => (
                    <button
                      key={chip}
                      type="button"
                      onClick={() => handleSelectTableMinChip(chip)}
                      className={`px-2 py-1.5 rounded-lg text-[11px] font-semibold font-mono tabular-nums transition-colors cursor-pointer border ${
                        tableMinChip === chip
                          ? 'bg-[#c6a34f] text-black border-[#c6a34f]'
                          : 'bg-black/40 text-white/70 border-white/10 hover:text-white'
                      }`}
                    >
                      R$ {chip.toFixed(2).replace('.', ',')}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <span className="text-[11px] font-semibold text-white/60 block">Escala de Operação</span>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setAdaptToBankroll(true)}
                    className={`flex-1 min-w-[115px] px-2.5 py-1.5 rounded-lg text-[11px] font-semibold transition-colors cursor-pointer border whitespace-nowrap ${
                      adaptToBankroll
                        ? 'bg-[#c6a34f] text-black border-[#c6a34f]'
                        : 'bg-black/40 text-white/70 border-white/10 hover:text-white'
                    }`}
                  >
                    Adaptar à Banca
                  </button>
                  <button
                    type="button"
                    onClick={() => setAdaptToBankroll(false)}
                    className={`flex-1 min-w-[85px] px-2.5 py-1.5 rounded-lg text-[11px] font-semibold transition-colors cursor-pointer border whitespace-nowrap ${
                      !adaptToBankroll
                        ? 'bg-[#c6a34f] text-black border-[#c6a34f]'
                        : 'bg-black/40 text-white/70 border-white/10 hover:text-white'
                    }`}
                  >
                    Fixo 1%
                  </button>
                </div>
              </div>
            </div>

            {activeProfile.isChipConstrained && (
              <div className="px-3 py-2 rounded-lg bg-amber-950/50 border border-amber-500/30 text-amber-200 text-[11px] leading-snug">
                A ficha mínima da mesa (<strong>R$ {tableMinChip.toFixed(2)}</strong>) representa{' '}
                <strong>{activeProfile.effectiveEntryPct}%</strong> desta banca por entrada, limitando dobras e priorizando modos mais conservadores.
              </div>
            )}

            {/* Strategy Source Selector */}
            <div className="space-y-2.5 pt-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-white/60">
                  Motor de Sinais Comparado
                </span>
                <span className="text-[11px] text-white/45 font-mono tabular-nums whitespace-nowrap">
                  {customCreatedStrategies.length} estratégia(s) criada(s) ativa(s)
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setSourceMode('COMBINED')}
                  className={`flex-1 px-2.5 py-2 rounded-lg text-xs font-semibold transition-colors cursor-pointer border whitespace-nowrap ${
                    sourceMode === 'COMBINED'
                      ? 'bg-[#c6a34f] text-black border-[#c6a34f]'
                      : 'bg-black/40 text-white/75 border-white/10 hover:text-white'
                  }`}
                >
                  Criadas + IA
                </button>
                <button
                  type="button"
                  onClick={() => setSourceMode('CREATED_STRATEGIES')}
                  className={`flex-1 px-2.5 py-2 rounded-lg text-xs font-semibold transition-colors cursor-pointer border whitespace-nowrap ${
                    sourceMode === 'CREATED_STRATEGIES'
                      ? 'bg-[#c6a34f] text-black border-[#c6a34f]'
                      : 'bg-black/40 text-white/75 border-white/10 hover:text-white'
                  }`}
                >
                  Só Criadas
                </button>
                <button
                  type="button"
                  onClick={() => setSourceMode('AI_ONLY')}
                  className={`flex-1 px-2.5 py-2 rounded-lg text-xs font-semibold transition-colors cursor-pointer border whitespace-nowrap ${
                    sourceMode === 'AI_ONLY'
                      ? 'bg-[#c6a34f] text-black border-[#c6a34f]'
                      : 'bg-black/40 text-white/75 border-white/10 hover:text-white'
                  }`}
                >
                  IA (2–6R)
                </button>
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="strategy-source-select"
                  className="text-[11px] font-medium text-white/55 block"
                >
                  Ou filtre por uma estratégia específica nos 18 modos
                </label>
                <select
                  id="strategy-source-select"
                  value={sourceMode}
                  onChange={(e) => setSourceMode(e.target.value)}
                  className="w-full bg-black/60 border border-white/15 focus:border-[#c6a34f] rounded-lg px-3 py-2.5 text-xs text-white focus:outline-none cursor-pointer"
                >
                  <option value="COMBINED">Modo Combinado: Estratégias Criadas + IA Adaptativa (2–6 Rodadas)</option>
                  <option value="CREATED_STRATEGIES">Apenas Estratégias Criadas / Ativas</option>
                  <option value="AI_ONLY">Apenas IA Adaptativa (Detecção Contínua 2–6 Rodadas)</option>
                  {baccaratStrategies.map(strat => (
                    <option key={strat.id} value={strat.id}>
                      Estratégia: {strat.name}{!strat.isActive ? ' · Pausada' : ''}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          {/* Bankroll Target & Stop-Loss Strip */}
          <div className="grid grid-cols-3 gap-3 pt-3 border-t border-white/5 text-xs">
            <div>
              <span className="text-[11px] text-white/45 block">
                Entrada Base ({activeProfile.effectiveEntryPct}%)
              </span>
              <span className="font-mono font-bold text-[#c6a34f] tabular-nums">
                R$ {comparisonInitialBet.toFixed(2)}
              </span>
            </div>
            <div>
              <span className="text-[11px] text-white/45 block">
                Alvo Meta (+{activeProfile.targetPct}%)
              </span>
              <span className="font-mono font-bold text-emerald-400 tabular-nums">
                R$ {target10Amount.toFixed(2)}
              </span>
            </div>
            <div>
              <span className="text-[11px] text-white/45 block">
                Stop-Loss (-{activeProfile.stopLossPct}%)
              </span>
              <span className="font-mono font-bold text-red-400 tabular-nums">
                R$ {stopLoss50Amount.toFixed(2)}
              </span>
            </div>
          </div>
        </div>

        {/* Right: Automatic Collector Synced With Mesa Baccarat AI */}
        <div className="xl:col-span-6 bg-[#111111] border border-white/10 rounded-2xl p-5 flex flex-col justify-between gap-4">
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-2 border-b border-white/5 pb-3">
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-white">Coleta Automática da Mesa (20.000)</h3>
                <p className="text-xs text-white/50">
                  Sincronizado ao vivo com a Mesa Baccarat AI
                </p>
              </div>
              <span className="font-mono text-xs font-bold text-[#c6a34f] tabular-nums whitespace-nowrap shrink-0">
                {capacityPct.toFixed(1)}%
              </span>
            </div>

            {/* 20k Rolling FIFO Progress Bar */}
            <div className="space-y-1.5">
              <div className="w-full bg-black/70 h-2 rounded-full overflow-hidden border border-white/5">
                <div
                  className="bg-[#c6a34f] h-full rounded-full transition-all duration-300"
                  style={{ width: `${capacityPct}%` }}
                />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-white/55 font-mono tabular-nums">
                <span>Acumulado: <strong className="text-white">{activeHistory.length.toLocaleString('pt-BR')}</strong> / 20.000</span>
                <span>Mesa atual: <strong className="text-[#c6a34f]">{tableSessionCount.toLocaleString('pt-BR')}</strong></span>
              </div>
            </div>

            {/* Automatic Sync Explanation */}
            <div className="bg-black/40 border border-white/10 rounded-xl p-3.5 text-xs text-white/70 leading-relaxed space-y-1">
              <p>
                Todo resultado inserido na <strong className="text-white">Mesa Baccarat AI</strong> entra automaticamente aqui e atualiza o backtest dos 18 modos na hora.
              </p>
              <p className="text-[11px] text-white/50">
                Apagar com <strong className="text-white/75">Corrigir Último</strong> também remove aqui; usar <strong className="text-white/75">Resetar Rodadas</strong> na mesa preserva todo o histórico acumulado. Ao chegar em 20.000, os novos lances renovam os mais antigos.
              </p>
            </div>

            {/* Recent Beads Strip */}
            {recentChips.length > 0 && (
              <div className="space-y-1.5">
                <span className="text-[11px] text-white/45 block">
                  Últimos resultados coletados (Mais recente à esquerda)
                </span>
                <div className="flex flex-wrap items-center gap-1">
                  {recentChips.map((ch, idx) => (
                    <span
                      key={`${ch}-${idx}`}
                      className={`w-6 h-6 rounded flex items-center justify-center text-[11px] font-mono font-bold ${
                        ch === 'P'
                          ? 'bg-blue-600/30 text-blue-200 border border-blue-500/40'
                          : ch === 'B'
                            ? 'bg-red-600/30 text-red-200 border border-red-500/40'
                            : 'bg-emerald-600/30 text-emerald-200 border border-emerald-500/40'
                      }`}
                    >
                      {ch}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Optional Archive Import & Clear Accumulated Base */}
          <div className="space-y-2 pt-3 border-t border-white/5">
            {statusFeedback && (
              <div className="px-3 py-2 rounded-lg bg-emerald-950/60 border border-emerald-500/30 text-emerald-300 text-xs font-medium">
                {statusFeedback}
              </div>
            )}
            <div className="space-y-2">
              <button
                type="button"
                onClick={handleRemoveLastCollectedResult}
                disabled={activeHistory.length === 0}
                className={`w-full py-2 px-3 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors flex items-center justify-center gap-1.5 ${
                  activeHistory.length === 0
                    ? 'bg-zinc-900 text-zinc-600 border border-white/5 cursor-not-allowed'
                    : 'bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/35 text-amber-200 cursor-pointer'
                }`}
              >
                <Undo2 size={13} className="shrink-0" />
                <span>
                  {recentChips.length > 0 ? `Apagar Último (${recentChips[0]})` : 'Apagar Último'}
                </span>
              </button>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setIsImportOpen(true)}
                  className="py-2 px-3 bg-white/5 hover:bg-white/10 border border-white/15 text-white font-semibold rounded-lg text-xs whitespace-nowrap transition-colors cursor-pointer flex items-center justify-center gap-1.5"
                >
                  <Upload size={13} className="shrink-0" />
                  <span>Importar Histórico</span>
                </button>
                <button
                  type="button"
                  onClick={handleClearHistory}
                  disabled={activeHistory.length === 0}
                  className={`py-2 px-3 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors flex items-center justify-center gap-1.5 ${
                    activeHistory.length === 0
                      ? 'bg-zinc-900 text-zinc-600 border border-white/5 cursor-not-allowed'
                      : 'bg-red-500/10 hover:bg-red-500/20 border border-red-500/30 text-red-300 cursor-pointer'
                  }`}
                >
                  <Trash2 size={13} className="shrink-0" />
                  <span>Limpar Base 20k</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* All Patterns & Strategies Tested Across All 18 Management Modes */}
      {comparisonResult && comparisonResult.strategySummaries.length > 0 && (() => {
        const allSummaries = [...comparisonResult.strategySummaries].sort((a, b) => {
          const aTested = a.totalEntries >= 3 ? 1 : 0;
          const bTested = b.totalEntries >= 3 ? 1 : 0;
          if (aTested !== bTested) return bTested - aTested;
          if (b.winRate !== a.winRate) return b.winRate - a.winRate;
          if (b.roi !== a.roi) return b.roi - a.roi;
          return b.totalEntries - a.totalEntries;
        });
        const visibleSummaries = showAllStrategies ? allSummaries : allSummaries.slice(0, 9);

        return (
          <div className="bg-[#111111] border border-white/10 rounded-2xl p-5 space-y-3.5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 border-b border-white/5 pb-3">
              <div className="space-y-0.5">
                <div className="flex items-center gap-2">
                  <Layers size={16} className="text-[#c6a34f] shrink-0" />
                  <h3 className="text-sm font-semibold text-white">
                    Melhor Modo de Gestão por Padrão e Estratégia (Teste Completo nos 18 Modos)
                  </h3>
                </div>
                <p className="text-xs text-white/50">
                  Cada padrão e estratégia existente (ativa ou pausada) é testado nos 18 modos para definir o melhor modo ideal. Clique em qualquer card para ver a tabela completa dos 18 modos abaixo.
                </p>
              </div>
              {allSummaries.length > 9 && (
                <button
                  type="button"
                  onClick={() => setShowAllStrategies(prev => !prev)}
                  className="px-3 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/15 text-xs font-semibold text-[#c6a34f] whitespace-nowrap shrink-0 self-start sm:self-center cursor-pointer"
                >
                  {showAllStrategies ? 'Mostrar Top 9' : `Mostrar todas (${allSummaries.length})`}
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              {visibleSummaries.map(strat => {
                const isSelected = sourceMode === strat.id;
                const cleanRoi = Math.abs(strat.roi) < 0.05 ? 0 : strat.roi;
                const originLabel = strat.isAdaptive
                  ? 'IA Adaptativa'
                  : strat.isSystem
                    ? 'Sistema'
                    : strat.isCustom
                      ? 'Criada'
                      : 'Padrão';
                const bestMode = strat.topManagementModes?.[0];

                return (
                  <button
                    key={strat.id}
                    type="button"
                    onClick={() => setSourceMode(isSelected ? 'COMBINED' : strat.id)}
                    className={`text-left p-3.5 rounded-xl border transition-colors cursor-pointer flex flex-col justify-between gap-2.5 ${
                      isSelected
                        ? 'bg-[#c6a34f]/15 border-[#c6a34f]/60'
                        : 'bg-black/40 border-white/10 hover:border-white/25'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-xs font-semibold text-white leading-snug line-clamp-2">
                            {strat.name}
                          </span>
                          {strat.isActive === false && (
                            <span className="px-1.5 py-0.5 rounded bg-zinc-800 border border-white/10 text-[10px] font-semibold text-white/60">
                              Pausada
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-white/55 font-mono tabular-nums">
                          {originLabel}
                          <span aria-hidden="true" className="mx-1.5 text-white/30">·</span>
                          {strat.targetLabel}
                          <span aria-hidden="true" className="mx-1.5 text-white/30">·</span>
                          {strat.wins}W/{strat.losses}L ({strat.totalEntries} sinais)
                        </div>
                      </div>
                      <div className="text-right shrink-0 space-y-0.5">
                        <div
                          className={`text-sm font-black font-mono tabular-nums ${
                            strat.totalEntries === 0
                              ? 'text-white/40'
                              : strat.winRate >= 65
                                ? 'text-emerald-400'
                                : strat.winRate >= 50
                                  ? 'text-amber-300'
                                  : 'text-red-400'
                          }`}
                        >
                          {strat.winRate.toFixed(1)}%
                        </div>
                        <div
                          className={`text-[11px] font-bold font-mono tabular-nums ${
                            cleanRoi >= 0 ? 'text-emerald-400' : 'text-red-400'
                          }`}
                        >
                          ROI {cleanRoi >= 0 ? '+' : ''}{cleanRoi.toFixed(1)}%
                        </div>
                      </div>
                    </div>

                    <div className="pt-2 border-t border-white/5">
                      {bestMode ? (
                        <div className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[#c6a34f]/10 border border-[#c6a34f]/35 text-[11px] font-mono tabular-nums">
                          <span className="text-white/80">
                            Melhor Gestão:{' '}
                            <strong className="text-[#c6a34f]">{bestMode.label}</strong>
                          </span>
                          <span className="text-white/65 text-[10px]">
                            Meta <strong className="text-emerald-400">{bestMode.winRate10.toFixed(0)}%</strong>
                            <span aria-hidden="true" className="mx-1 text-white/30">·</span>
                            SL <strong className="text-red-300">{bestMode.stopLossRate.toFixed(0)}%</strong>
                            <span aria-hidden="true" className="mx-1 text-white/30">·</span>
                            Méd <strong className={bestMode.avgProfit >= 0 ? 'text-emerald-400' : 'text-red-400'}>{bestMode.avgProfit >= 0 ? '+' : ''}R$ {bestMode.avgProfit.toFixed(2)}</strong>
                          </span>
                        </div>
                      ) : (
                        <div className="text-[11px] text-white/50 font-mono">
                          {strat.bestManagementLabel ? (
                            <>
                              Melhor Gestão: <strong className="text-[#c6a34f]">{strat.bestManagementLabel}</strong>
                            </>
                          ) : (
                            'Aguardando mín. 3 sinais para testar os 18 modos'
                          )}
                        </div>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        );
      })()}

      {/* Results Section */}
      {(!comparisonResult || comparisonResult.modes.length === 0) && (
        <div className="bg-[#111111] border border-white/10 rounded-2xl p-10 text-center space-y-3">
          <div className="mx-auto w-11 h-11 rounded-full bg-white/5 flex items-center justify-center text-[#c6a34f]">
            <TrendingUp size={20} className={isCalculating ? 'animate-pulse' : ''} />
          </div>
          <h3 className="text-sm font-semibold text-white">
            {isCalculating
              ? 'Calculando comparativo dos 18 modos em segundo plano...'
              : activeHistory.length < 9
                ? 'Aguardando rodadas da Mesa Baccarat para cálculo automático'
                : 'Nenhum sinal emitido pela estratégia filtrada nesta amostra'}
          </h3>
          <p className="text-xs text-white/55 max-w-lg mx-auto leading-relaxed">
            {isCalculating
              ? `Simulando 18 modos de gerenciamento sobre ${activeHistory.length.toLocaleString('pt-BR')} rodadas sem travar a interface.`
              : activeHistory.length < 9
                ? `Você possui ${activeHistory.length} rodada(s) acumulada(s). Insira seus resultados normalmente no painel Mesa Baccarat AI (mínimo de 9 rodadas) e o backtest dos 18 modos com Stop-Loss 50% será calculado automaticamente aqui.`
                : 'A estratégia selecionada não encontrou gatilhos suficientes nesta amostra. Selecione "Criadas + IA" ou continue inserindo rodadas na Mesa Baccarat.'}
          </p>
          {!isCalculating && activeHistory.length >= 9 && (
            <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
              <button
                type="button"
                onClick={() => setSourceMode('COMBINED')}
                className="px-4 py-2 rounded-lg bg-[#c6a34f] hover:bg-amber-400 text-black text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer"
              >
                Voltar para Criadas + IA
              </button>
            </div>
          )}
        </div>
      )}
      {comparisonResult && comparisonResult.modes.length > 0 && (() => {
        const resProfile = comparisonResult.operationalProfile || activeProfile;
        return (
        <div className="space-y-5">
          {/* KPI Summary Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
            <div className="bg-[#111111] border border-[#c6a34f]/45 rounded-2xl p-4 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-[#c6a34f] block">
                  #1 Modo Mais Assertivo
                </span>
                <button
                  type="button"
                  aria-pressed={autoBestManagementMode}
                  onClick={() => updateSettings({ autoBestManagementMode: !autoBestManagementMode })}
                  className={`px-2 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-tight border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    autoBestManagementMode
                      ? 'bg-[#c6a34f] text-black border-[#c6a34f]'
                      : 'bg-white/5 text-white/75 border-white/15 hover:text-white'
                  }`}
                >
                  {autoBestManagementMode ? 'Auto na Mesa (G0): ON' : 'Auto na Mesa (só G0)'}
                </button>
              </div>
              <div className="text-base font-bold text-white truncate">
                {comparisonResult.bestOverallMode?.label || '-'}
              </div>
              <div className="text-xs font-mono text-white/65 tabular-nums">
                Sucesso: <strong className="text-emerald-400">{comparisonResult.bestOverallMode?.positiveRate ?? 0}%</strong>
                <span aria-hidden="true" className="mx-1.5 text-white/30">·</span>
                Stop {resProfile.stopLossPct}%: <strong className="text-red-300">{comparisonResult.bestOverallMode?.stopLossRate ?? 0}%</strong>
              </div>
            </div>

            <div className="bg-[#111111] border border-white/10 rounded-2xl p-4 space-y-1.5">
              <span className="text-[11px] font-semibold text-white/55 block">
                Melhor Meta (+{resProfile.targetPct}% Banca)
              </span>
              <div className="text-base font-bold text-emerald-400 truncate">
                {comparisonResult.bestFor10Mode?.label || '-'}
              </div>
              <div className="text-xs font-mono text-white/65 tabular-nums">
                Meta +{resProfile.targetPct}%: <strong className="text-emerald-300">{comparisonResult.bestFor10Mode?.winRate10 ?? 0}%</strong>
                <span aria-hidden="true" className="mx-1.5 text-white/30">·</span>
                Máx Rec: N{comparisonResult.bestFor10Mode?.maxRecoveryLevel ?? 0}
              </div>
            </div>

            <div className="bg-[#111111] border border-white/10 rounded-2xl p-4 space-y-1.5">
              <span className="text-[11px] font-semibold text-white/55 block">
                Menor Risco (Stop-Loss -{resProfile.stopLossPct}%)
              </span>
              <div className="text-base font-bold text-sky-300 truncate">
                {comparisonResult.bestLowRiskMode?.label || '-'}
              </div>
              <div className="text-xs font-mono text-white/65 tabular-nums">
                Stop {resProfile.stopLossPct}%: <strong className="text-emerald-300">{comparisonResult.bestLowRiskMode?.stopLossRate ?? 0}%</strong>
                <span aria-hidden="true" className="mx-1.5 text-white/30">·</span>
                DD Máx: {comparisonResult.bestLowRiskMode?.maxDrawdownPct ?? 0}%
              </div>
            </div>

            <div className="bg-[#111111] border border-white/10 rounded-2xl p-4 space-y-1.5">
              <span className="text-[11px] font-semibold text-white/55 block">
                Assertividade Base da Estratégia
              </span>
              <div className="text-base font-bold text-white font-mono tabular-nums">
                {comparisonResult.aiBaseWinRate}%
                <span className="text-xs font-normal text-white/50 ml-2">
                  ({comparisonResult.signalsAnalyzed.toLocaleString('pt-BR')} sinais)
                </span>
              </div>
              <div className="text-xs font-mono text-white/55 truncate">
                {comparisonResult.sourceLabel}
              </div>
            </div>
          </div>

          {/* 18-Mode Ranked Comparison Table */}
          <div className="bg-[#111111] border border-white/10 rounded-2xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-white/10 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-white">
                Ranking Automático dos {comparisonResult.modes.length} Modos de Gestão ({resProfile.tierLabel})
              </h3>
              <span className="text-xs text-white/50 font-mono tabular-nums">
                {comparisonResult.sessionsSimulated} sessões · Entrada R$ {resProfile.initialBet.toFixed(2)} · Meta +{resProfile.targetPct}% (R$ {comparisonResult.target10Amount.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}) · Stop-Loss -{resProfile.stopLossPct}% (R$ {comparisonResult.stopLoss50Amount.toLocaleString('pt-BR', { minimumFractionDigits: 2 })})
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-black/50 text-[11px] font-semibold text-white/55 border-b border-white/10">
                    <th className="py-3 px-3 text-center">#</th>
                    <th className="py-3 px-4">Modo de Gestão</th>
                    <th className="py-3 px-3 text-center">% Meta (+{resProfile.targetPct}%)</th>
                    <th className="py-3 px-3 text-center">% Stop-Loss (-{resProfile.stopLossPct}%)</th>
                    <th className="py-3 px-3 text-center">% Sucesso</th>
                    <th className="py-3 px-3 text-center">Nível Máx. Rec.</th>
                    <th className="py-3 px-3 text-center">DD Máx.</th>
                    <th className="py-3 px-4 text-right">Lucro Médio</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5">
                  {comparisonResult.modes.map((m, idx) => {
                    const isTop = idx === 0;
                    return (
                      <tr
                        key={m.mode}
                        className={`transition-colors ${
                          isTop ? 'bg-[#c6a34f]/10 hover:bg-[#c6a34f]/15' : 'hover:bg-white/[0.03]'
                        }`}
                      >
                        <td className="py-3 px-3 text-center font-mono font-bold tabular-nums">
                          <span className={isTop ? 'text-[#c6a34f]' : 'text-white/50'}>{idx + 1}º</span>
                        </td>
                        <td className="py-3 px-4">
                          <span className={`font-semibold ${isTop ? 'text-[#c6a34f]' : 'text-white'}`}>
                            {m.label}
                          </span>
                          {isTop && (
                            <span className="ml-2 text-[11px] font-semibold text-[#c6a34f]">
                              · Melhor equilíbrio
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-3 text-center font-mono tabular-nums">
                          <span
                            className={`font-bold ${
                              m.winRate10 >= 60
                                ? 'text-emerald-400'
                                : m.winRate10 >= 35
                                  ? 'text-amber-300'
                                  : 'text-white/75'
                            }`}
                          >
                            {m.winRate10.toFixed(1)}%
                          </span>
                        </td>
                        <td className="py-3 px-3 text-center font-mono tabular-nums">
                          <span
                            className={`font-bold ${
                              m.stopLossRate <= 10
                                ? 'text-emerald-400'
                                : m.stopLossRate <= 30
                                  ? 'text-amber-300'
                                  : 'text-red-400'
                            }`}
                          >
                            {m.stopLossRate.toFixed(1)}%
                          </span>
                        </td>
                        <td className="py-3 px-3 text-center font-mono tabular-nums">
                          <span
                            className={`font-bold ${
                              m.positiveRate >= 60
                                ? 'text-emerald-400'
                                : m.positiveRate >= 40
                                  ? 'text-amber-300'
                                  : 'text-white/70'
                            }`}
                          >
                            {m.positiveRate.toFixed(1)}%
                          </span>
                        </td>
                        <td className="py-3 px-3 text-center font-mono tabular-nums">
                          <span className="font-bold text-white">N{m.maxRecoveryLevel}</span>
                          <span className="text-white/45 text-[11px] ml-1">(Méd {m.avgPeakLevel.toFixed(1)})</span>
                        </td>
                        <td className="py-3 px-3 text-center font-mono tabular-nums">
                          <span className={m.maxDrawdownPct >= 45 ? 'text-red-300 font-semibold' : 'text-white/70'}>
                            {m.maxDrawdownPct.toFixed(1)}%
                          </span>
                        </td>
                        <td
                          className={`py-3 px-4 text-right font-mono font-bold tabular-nums ${
                            m.avgProfit >= 0 ? 'text-emerald-400' : 'text-red-400'
                          }`}
                        >
                          {m.avgProfit >= 0 ? '+' : ''}R$ {m.avgProfit.toFixed(2)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
        );
      })()}

      <BulkHistoryImportModal
        isOpen={isImportOpen}
        onClose={() => setIsImportOpen(false)}
        onImport={handleBulkImportOutcomes}
      />
    </div>
  );
};
