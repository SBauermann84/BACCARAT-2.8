import React from 'react';
import { useAppStore } from '../store/useAppStore';
import { GameType, GameResult } from '../types';
import {
  runManagementModesComparison,
  ManagementComparisonSummary
} from '../engines/backtestEngine';
import {
  Award,
  AlertCircle,
  Trash2,
  Upload,
  X,
  History,
  TrendingUp,
  Layers
} from 'lucide-react';

const MAX_HISTORY_CAPACITY = 20000;

export const BacktestOptimizationPanel: React.FC = () => {
  const {
    backtestHistoryBaccarat,
    historyBaccarat,
    strategiesBaccarat,
    strategies,
    seedGameHistory,
    resetBacktestHistory
  } = useAppStore();

  const [comparisonBankroll, setComparisonBankroll] = React.useState<number>(1000);
  const [comparisonBankrollInput, setComparisonBankrollInput] = React.useState<string>('1000');
  const [sourceMode, setSourceMode] = React.useState<string>('COMBINED');
  const [statusFeedback, setStatusFeedback] = React.useState<string | null>(null);

  // Modal state for optional bulk import
  const [isImportOpen, setIsImportOpen] = React.useState(false);
  const [importText, setImportText] = React.useState('');
  const [importOrderAsc, setImportOrderAsc] = React.useState(true);
  const [clearBeforeImport, setClearBeforeImport] = React.useState(false);
  const [importErrorMsg, setImportErrorMsg] = React.useState<string | null>(null);
  const [importSuccessMsg, setImportSuccessMsg] = React.useState<string | null>(null);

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

  // Automatic real-time backtest calculation whenever Mesa Baccarat history, strategies, bankroll, or source changes
  const comparisonResult: ManagementComparisonSummary | null = React.useMemo(() => {
    if (activeHistory.length < 6) return null;
    return runManagementModesComparison(activeHistory, GameType.BACCARAT, comparisonBankroll, {
      strategies: activeBaccaratStrategies,
      sourceMode
    });
  }, [activeHistory, comparisonBankroll, activeBaccaratStrategies, sourceMode]);

  const comparisonInitialBet = Math.max(0.01, Number((comparisonBankroll * 0.01).toFixed(2)));
  const target10Amount = Number((comparisonBankroll * 1.10).toFixed(2));
  const stopLoss50Amount = Number((comparisonBankroll * 0.50).toFixed(2));
  const capacityPct = Math.min(100, (activeHistory.length / MAX_HISTORY_CAPACITY) * 100);

  const recentChips = React.useMemo(() => {
    const sorted = [...activeHistory].sort((a, b) => b.timestamp - a.timestamp).slice(0, 24);
    return sorted.map(item => {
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
    }, 3000);
  };

  const handleClearHistory = () => {
    resetBacktestHistory(GameType.BACCARAT);
    notifyFeedback('Base acumulada de 20.000 rodadas limpa.');
  };

  const handleConfirmImport = () => {
    if (!importText.trim()) {
      setImportErrorMsg('Insira os resultados para importar.');
      return;
    }

    try {
      const rawTokens = importText.split(/[,\s;\t\r\n]+/).map(t => t.trim()).filter(Boolean);
      const parsedResults: Array<'P' | 'B' | 'T'> = [];

      for (const token of rawTokens) {
        const upper = token.toUpperCase();
        if (upper === 'P' || upper === 'PLAYER' || upper === 'JOGADOR' || upper === 'J' || upper === 'AZUL') {
          parsedResults.push('P');
        } else if (upper === 'B' || upper === 'BANKER' || upper === 'BANCA' || upper === 'BANCO' || upper === 'VERMELHO') {
          parsedResults.push('B');
        } else if (upper === 'T' || upper === 'TIE' || upper === 'TIER' || upper === 'EMPATE' || upper === 'E' || upper === 'VERDE') {
          parsedResults.push('T');
        }
      }

      if (parsedResults.length === 0) {
        setImportErrorMsg('Nenhum resultado válido encontrado. Use P, B ou T.');
        return;
      }

      const itemsToSequence = importOrderAsc ? [...parsedResults] : [...parsedResults].reverse();
      const baseNow = Date.now();
      const generatedResults: GameResult[] = itemsToSequence.map((resVal, idx) => ({
        id: `import-${baseNow}-${idx}-${Math.random().toString(36).substring(2, 7)}`,
        gameType: GameType.BACCARAT,
        result: resVal,
        timestamp: baseNow - (itemsToSequence.length - 1 - idx) * 1000,
        sessionId: 'bulk-import',
        metadata: {}
      }));

      if (clearBeforeImport) {
        resetBacktestHistory(GameType.BACCARAT);
      }

      seedGameHistory(GameType.BACCARAT, generatedResults);
      setImportSuccessMsg(`${generatedResults.length.toLocaleString('pt-BR')} rodadas importadas e calculadas!`);
      setImportText('');
      setImportErrorMsg(null);

      setTimeout(() => {
        setImportSuccessMsg(null);
        setIsImportOpen(false);
      }, 1500);
    } catch (err: any) {
      setImportErrorMsg(`Erro ao importar: ${err?.message || err}`);
    }
  };

  return (
    <div className="space-y-6 text-left">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 border-b border-white/10 pb-5">
        <div className="space-y-1.5">
          <h2 className="text-xl font-bold text-[#c6a34f] tracking-tight flex items-center gap-2.5">
            <Award size={20} className="shrink-0" />
            <span>Comparativo Automático dos 18 Modos com IA</span>
          </h2>
          <p className="text-xs text-white/60 max-w-3xl leading-relaxed">
            Coleta automaticamente os resultados inseridos na Mesa Baccarat (até 20.000 rodadas contínuas) e recalcula na hora o backtest dos 18 modos em base 1X com Alvo Meta (+10%) e Stop-Loss (-50%).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs text-white/70 font-mono tabular-nums shrink-0">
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
                <h3 className="text-sm font-semibold text-white">Parâmetros de Comparação (Base 1X)</h3>
                <p className="text-xs text-white/50">
                  Ficha 1X de 1% da banca · Meta +10% · Stop-Loss -50%
                </p>
              </div>
              <div className="flex items-center gap-1.5 text-xs font-mono tabular-nums text-white/75 whitespace-nowrap shrink-0">
                <span>Ficha 1X:</span>
                <strong className="text-[#c6a34f]">R$ {comparisonInitialBet.toFixed(2)}</strong>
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
                    const safeVal = Number.isFinite(parsed) && parsed >= 10 ? parsed : 1000;
                    setComparisonBankroll(safeVal);
                    setComparisonBankrollInput(String(safeVal));
                  }}
                  className="w-32 bg-black/60 border border-white/15 focus:border-[#c6a34f] rounded-lg px-3 py-2 text-xs font-mono font-bold text-white tabular-nums focus:outline-none"
                />
              </div>
            </div>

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
                  {activeBaccaratStrategies.map(strat => (
                    <option key={strat.id} value={strat.id}>
                      Estratégia: {strat.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          {/* Bankroll Target & Stop-Loss Strip */}
          <div className="grid grid-cols-3 gap-3 pt-3 border-t border-white/5 text-xs">
            <div>
              <span className="text-[11px] text-white/45 block">Ficha Base 1X (1%)</span>
              <span className="font-mono font-bold text-[#c6a34f] tabular-nums">
                R$ {comparisonInitialBet.toFixed(2)}
              </span>
            </div>
            <div>
              <span className="text-[11px] text-white/45 block">Alvo Meta (+10%)</span>
              <span className="font-mono font-bold text-emerald-400 tabular-nums">
                R$ {target10Amount.toFixed(2)}
              </span>
            </div>
            <div>
              <span className="text-[11px] text-white/45 block">Stop-Loss (-50%)</span>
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
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setIsImportOpen(true)}
                className="flex-1 min-w-[120px] py-2 px-3 bg-white/5 hover:bg-white/10 border border-white/15 text-white font-semibold rounded-lg text-xs whitespace-nowrap transition-colors cursor-pointer flex items-center justify-center gap-1.5"
              >
                <Upload size={13} className="shrink-0" />
                <span>Importar Histórico</span>
              </button>
              <button
                type="button"
                onClick={handleClearHistory}
                disabled={activeHistory.length === 0}
                className={`flex-1 min-w-[120px] py-2 px-3 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors flex items-center justify-center gap-1.5 ${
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

      {/* Created / Active Strategies Individual Accuracy Comparison */}
      {comparisonResult && comparisonResult.strategySummaries.length > 0 && (
        <div className="bg-[#111111] border border-white/10 rounded-2xl p-5 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-white/5 pb-3">
            <div className="flex items-center gap-2">
              <Layers size={16} className="text-[#c6a34f] shrink-0" />
              <h3 className="text-sm font-semibold text-white">
                Assertividade Individual das Estratégias na Amostra Atual
              </h3>
            </div>
            <span className="text-xs text-white/50">
              Clique em uma estratégia para comparar os 18 modos exclusivamente com ela
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5">
            {comparisonResult.strategySummaries.slice(0, 9).map(strat => {
              const isSelected = sourceMode === strat.id;
              return (
                <button
                  key={strat.id}
                  type="button"
                  onClick={() => setSourceMode(isSelected ? 'COMBINED' : strat.id)}
                  className={`text-left p-3.5 rounded-xl border transition-colors cursor-pointer flex items-center justify-between gap-3 ${
                    isSelected
                      ? 'bg-[#c6a34f]/15 border-[#c6a34f]/60'
                      : 'bg-black/40 border-white/10 hover:border-white/25'
                  }`}
                >
                  <div className="min-w-0 space-y-1">
                    <div className="text-xs font-semibold text-white truncate">
                      {strat.name}
                    </div>
                    <div className="text-[11px] text-white/50 font-mono tabular-nums truncate">
                      <span>{strat.isCustom ? 'Criada' : 'Sistema'}</span>
                      <span aria-hidden="true" className="mx-1">·</span>
                      <span>{strat.targetLabel}</span>
                      <span aria-hidden="true" className="mx-1">·</span>
                      <span>{strat.wins}W/{strat.losses}L</span>
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div
                      className={`text-sm font-black font-mono tabular-nums ${
                        strat.winRate >= 65
                          ? 'text-emerald-400'
                          : strat.winRate >= 50
                            ? 'text-amber-300'
                            : 'text-red-400'
                      }`}
                    >
                      {strat.winRate.toFixed(1)}%
                    </div>
                    <div className="text-[10px] text-white/40 font-mono tabular-nums">
                      {strat.totalEntries} sinais
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Results Section */}
      {!comparisonResult || comparisonResult.modes.length === 0 ? (
        <div className="bg-[#111111] border border-white/10 rounded-2xl p-10 text-center space-y-3">
          <div className="mx-auto w-11 h-11 rounded-full bg-white/5 flex items-center justify-center text-[#c6a34f]">
            <TrendingUp size={20} />
          </div>
          <h3 className="text-sm font-semibold text-white">
            {activeHistory.length < 9
              ? 'Aguardando rodadas da Mesa Baccarat para cálculo automático'
              : 'Nenhum sinal emitido pela estratégia filtrada nesta amostra'}
          </h3>
          <p className="text-xs text-white/55 max-w-lg mx-auto leading-relaxed">
            {activeHistory.length < 9
              ? `Você possui ${activeHistory.length} rodada(s) acumulada(s). Insira seus resultados normalmente no painel Mesa Baccarat AI (mínimo de 9 rodadas) e o backtest dos 18 modos com Stop-Loss 50% será calculado automaticamente aqui.`
              : 'A estratégia selecionada não encontrou gatilhos suficientes nesta amostra. Selecione "Criadas + IA" ou continue inserindo rodadas na Mesa Baccarat.'}
          </p>
          {activeHistory.length >= 9 && (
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
      ) : (
        <div className="space-y-5">
          {/* KPI Summary Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
            <div className="bg-[#111111] border border-[#c6a34f]/45 rounded-2xl p-4 space-y-1.5">
              <span className="text-[11px] font-semibold text-[#c6a34f] block">
                #1 Modo Mais Assertivo
              </span>
              <div className="text-base font-bold text-white truncate">
                {comparisonResult.bestOverallMode?.label || '-'}
              </div>
              <div className="text-xs font-mono text-white/65 tabular-nums">
                Sucesso: <strong className="text-emerald-400">{comparisonResult.bestOverallMode?.positiveRate ?? 0}%</strong>
                <span aria-hidden="true" className="mx-1.5 text-white/30">·</span>
                Stop 50%: <strong className="text-red-300">{comparisonResult.bestOverallMode?.stopLossRate ?? 0}%</strong>
              </div>
            </div>

            <div className="bg-[#111111] border border-white/10 rounded-2xl p-4 space-y-1.5">
              <span className="text-[11px] font-semibold text-white/55 block">
                Melhor Meta (+10% Banca)
              </span>
              <div className="text-base font-bold text-emerald-400 truncate">
                {comparisonResult.bestFor10Mode?.label || '-'}
              </div>
              <div className="text-xs font-mono text-white/65 tabular-nums">
                Meta +10%: <strong className="text-emerald-300">{comparisonResult.bestFor10Mode?.winRate10 ?? 0}%</strong>
                <span aria-hidden="true" className="mx-1.5 text-white/30">·</span>
                Máx Rec: N{comparisonResult.bestFor10Mode?.maxRecoveryLevel ?? 0}
              </div>
            </div>

            <div className="bg-[#111111] border border-white/10 rounded-2xl p-4 space-y-1.5">
              <span className="text-[11px] font-semibold text-white/55 block">
                Menor Risco (Stop-Loss 50%)
              </span>
              <div className="text-base font-bold text-sky-300 truncate">
                {comparisonResult.bestLowRiskMode?.label || '-'}
              </div>
              <div className="text-xs font-mono text-white/65 tabular-nums">
                Stop 50%: <strong className="text-emerald-300">{comparisonResult.bestLowRiskMode?.stopLossRate ?? 0}%</strong>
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
                Ranking Automático dos 18 Modos de Gestão (1X Base)
              </h3>
              <span className="text-xs text-white/50 font-mono tabular-nums">
                {comparisonResult.sessionsSimulated} sessões · Meta +10% (R$ {comparisonResult.target10Amount.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}) · Stop-Loss -50% (R$ {comparisonResult.stopLoss50Amount.toLocaleString('pt-BR', { minimumFractionDigits: 2 })})
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-black/50 text-[11px] font-semibold text-white/55 border-b border-white/10">
                    <th className="py-3 px-3 text-center">#</th>
                    <th className="py-3 px-4">Modo de Gestão</th>
                    <th className="py-3 px-3 text-center">% Meta (+10%)</th>
                    <th className="py-3 px-3 text-center">% Stop-Loss (50%)</th>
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
      )}

      {/* Bulk Import Modal */}
      {isImportOpen && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <div className="bg-[#111111] border border-white/15 rounded-2xl p-6 w-full max-w-lg space-y-4 shadow-2xl relative">
            <button
              type="button"
              aria-label="Fechar modal de importação"
              onClick={() => {
                setIsImportOpen(false);
                setImportErrorMsg(null);
              }}
              className="absolute top-4 right-4 p-1.5 rounded-lg hover:bg-white/10 text-white/60 hover:text-white transition-colors cursor-pointer"
            >
              <X size={16} />
            </button>

            <div className="flex items-center gap-2 border-b border-white/10 pb-3">
              <History size={18} className="text-[#c6a34f]" />
              <h3 className="text-sm font-bold text-white">Importar Resultados em Massa (até 20.000)</h3>
            </div>

            <p className="text-xs text-white/65 leading-relaxed">
              Cole abaixo os resultados separados por espaço, vírgula ou quebra de linha. Exemplo:{' '}
              <strong className="font-mono text-white">P, B, T, P, P, B</strong> (P = Player, B = Banker, T = Tie).
            </p>

            <textarea
              aria-label="Resultados para importação em massa"
              value={importText}
              onChange={(e) => setImportText(e.target.value)}
              placeholder="Cole os resultados aqui (ex: P, B, T, P, B...)"
              rows={6}
              className="w-full bg-black border border-white/15 focus:border-[#c6a34f] outline-none text-xs rounded-xl p-3 text-white font-mono leading-relaxed"
            />

            <div className="flex flex-col sm:flex-row gap-3 pt-1">
              <label className="flex items-center gap-2 cursor-pointer text-xs text-white/70">
                <input
                  type="checkbox"
                  checked={clearBeforeImport}
                  onChange={(e) => setClearBeforeImport(e.target.checked)}
                  className="rounded border-white/20 text-[#c6a34f] bg-black focus:ring-[#c6a34f] w-3.5 h-3.5"
                />
                <span>Substituir histórico atual</span>
              </label>

              <label className="flex items-center gap-2 cursor-pointer text-xs text-white/70">
                <input
                  type="checkbox"
                  checked={importOrderAsc}
                  onChange={(e) => setImportOrderAsc(e.target.checked)}
                  className="rounded border-white/20 text-[#c6a34f] bg-black focus:ring-[#c6a34f] w-3.5 h-3.5"
                />
                <span>Esquerda para direita = Antigo p/ Novo</span>
              </label>
            </div>

            {importErrorMsg && (
              <div className="p-3 bg-red-500/10 border border-red-500/30 text-red-300 rounded-xl text-xs font-medium flex items-center gap-2">
                <AlertCircle size={14} className="shrink-0" />
                <span>{importErrorMsg}</span>
              </div>
            )}

            {importSuccessMsg && (
              <div className="p-3 bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 rounded-xl text-xs font-medium text-center">
                {importSuccessMsg}
              </div>
            )}

            <div className="flex justify-end gap-2 border-t border-white/10 pt-3">
              <button
                type="button"
                onClick={() => {
                  setIsImportOpen(false);
                  setImportErrorMsg(null);
                }}
                className="px-4 py-2 bg-white/5 hover:bg-white/10 border border-white/15 text-white rounded-lg text-xs font-semibold transition-colors cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleConfirmImport}
                className="px-4 py-2 bg-[#c6a34f] hover:bg-amber-400 text-black rounded-lg text-xs font-bold transition-colors cursor-pointer"
              >
                Importar e Calcular
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
