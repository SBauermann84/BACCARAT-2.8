import React from 'react';
import { GameType, GameResult, ManagementConfig, ManagementMode, RiskProfile } from '../types';
import { getDynamicBetAndState, updateProgressionState, getProtectionUnitsForConfig, safeRoundMoney, snapBetToRegisteredChips, ProgressionState } from '../engines/progressionEngine';
import { getOscarGridUnitsForLevel } from '../engines/oscarGridUltimateEngine';
import { Sparkles, ArrowRight, Shield, ShieldAlert, Undo2, RefreshCw, Check, ChevronLeft, ChevronRight } from 'lucide-react';
import BaccaratRoadmaps from './BaccaratRoadmaps';
import { useTranslation } from '../locales/translations';
import { useAppStore } from '../store/useAppStore';

export type BaccaratManualTarget = 'AUTO' | 'PLAYER' | 'BANKER' | 'TIE' | 'RECORD_ONLY';

interface OtherGameInputProps {
  gameType: GameType;
  history: GameResult[];
  onResultClick: (result: string) => void;
  onUndo: () => void;
  onReset: () => void;
  config: ManagementConfig;
  activeSignal?: any;
  isAutoPaused?: boolean;
  manualTarget?: BaccaratManualTarget;
  onManualTargetChange?: (target: BaccaratManualTarget) => void;
  effectiveTarget?: 'PLAYER' | 'BANKER' | 'TIE' | null;
  isRecoveryContinuation?: boolean;
  externalProgressionState?: ProgressionState;
}

const OtherGameInput: React.FC<OtherGameInputProps> = ({ 
  gameType, 
  history, 
  onResultClick, 
  onUndo, 
  onReset,
  config,
  activeSignal,
  isAutoPaused = false,
  manualTarget = 'AUTO',
  onManualTargetChange,
  effectiveTarget = null,
  isRecoveryContinuation = false,
  externalProgressionState
}) => {
  const { tEntry } = useTranslation();
  const beadScrollRef = React.useRef<HTMLDivElement>(null);
  const updateBankroll = useAppStore(state => state.updateBankroll);

  const scrollBead = (direction: 'left' | 'right') => {
    if (beadScrollRef.current) {
      const scrollAmount = direction === 'left' ? -150 : 150;
      beadScrollRef.current.scrollBy({ left: scrollAmount, behavior: 'smooth' });
    }
  };

  const getOptions = () => {
    switch (gameType) {
      case GameType.BACCARAT:
        return [
          { label: 'PLAYER', value: 'P', color: 'bg-gradient-to-br from-blue-600 to-blue-800 border-blue-500/20 text-white hover:from-blue-500 hover:to-blue-700' },
          { label: 'TIE', value: 'T', color: 'bg-gradient-to-br from-green-600 to-green-800 border-green-500/20 text-white hover:from-green-500 hover:to-green-700' },
          { label: 'BANKER', value: 'B', color: 'bg-gradient-to-br from-red-600 to-red-800 border-red-500/20 text-white hover:from-red-500 hover:to-red-700' },
        ];
      default:
        return [];
    }
  };

  const options = getOptions();

  const resolvedEntry = effectiveTarget || (activeSignal?.entry ? String(activeSignal.entry) : '');
  const hasActiveBetTarget = Boolean(resolvedEntry);

  // Resolve payout ratio for active Baccarat target (Banker = 0.95, Tie = 8, Player = 1)
  const signalEntryLower = resolvedEntry.toLowerCase();
  const activePayoutRatio = signalEntryLower.includes('banker') || signalEntryLower === 'b' || signalEntryLower.includes('banca')
    ? 0.95
    : (signalEntryLower.includes('tie') || signalEntryLower === 't' || signalEntryLower === 'tier' || signalEntryLower.includes('empate') ? 8 : 1);

  // Dynamic progression calculations for Baccarat (reuse precomputed state from App when supplied)
  const currentState = React.useMemo(
    () => externalProgressionState || getDynamicBetAndState(history, config, 1, undefined, activePayoutRatio),
    [externalProgressionState, history, config, activePayoutRatio]
  );
  const currentBet = currentState.currentBetSize;
  const initialBet = safeRoundMoney(config.minChip || config.initialBet || 1.0);

  // O(1) next-step previews for WIN and LOSS without re-scanning full history
  const nextBetOnWin = React.useMemo(
    () => updateProgressionState(currentState, true, undefined, config, 1, undefined, activePayoutRatio).currentBetSize,
    [currentState, config, activePayoutRatio]
  );
  const nextBetOnLoss = React.useMemo(
    () => updateProgressionState(currentState, false, undefined, config, 1, undefined, activePayoutRatio).currentBetSize,
    [currentState, config, activePayoutRatio]
  );

  const getRiskLabel = (profile: RiskProfile) => {
    switch (profile) {
      case RiskProfile.CONSERVATIVE: return 'Conservador';
      case RiskProfile.MODERATE: return 'Moderado';
      case RiskProfile.AGGRESSIVE: return 'Agressivo';
      default: return 'Personalizado';
    }
  };

  const getModeLabel = (mode: ManagementMode) => {
    if (config.evolvedManagementDna) {
      return config.evolvedModeName || 'Modo Evoluído IA';
    }
    switch (mode) {
      case ManagementMode.MARTINGALE: return 'Martingale';
      case ManagementMode.STAR_2_2: return 'Star 2.2';
      case ManagementMode.STAR_2_0: return 'Star 2.0';
      case ManagementMode.DUTCH: return 'Holandês';
      case ManagementMode.PADOVAN: return 'Padovan';
      case ManagementMode.SOROS: return 'Soros Híbrido';
      case ManagementMode.REVERSE_MARTINGALE: return 'Martingale Reverso Híbrido';
      case ManagementMode.SYSTEM_1326: return 'Sistema 1-3-2-6 Híbrido';
      case ManagementMode.OSCARS_GRIND: return "Oscar's Grind";
      case ManagementMode.LABOUCHERE: return 'Labouchere';
      case ManagementMode.KELLY_CRITERION: return 'Critério de Kelly';
      case ManagementMode.FIBONACCI: return 'Fibonacci';
      case ManagementMode.CYCLIC: return 'Cíclico';
      case ManagementMode.SISTEMA_2_GANHOS: return 'Sistema 2 Ganhos';
      case ManagementMode.SISTEMA_2U_REC1: return 'Sistema +2U / -1U';
      case ManagementMode.D_ALEMBERT: return "D'Alembert";
      case ManagementMode.NIVEL_FIXO_RECUPERACAO: return 'NFR84';
      case ManagementMode.OSCAR_GRID_ULTIMATE: return 'Oscar Grid Ultimate';
      case ManagementMode.TITAN_HIBRIDO: return 'Titan Híbrido';
      case ManagementMode.APEX_KELLY_SOROS: return 'Apex Kelly-Soros';
      case ManagementMode.SOBERANO_HIBRIDO: return 'Soberano Híbrido';
      case ManagementMode.RELAMPAGO_HIBRIDO: return 'Relâmpago Híbrido';
      case ManagementMode.FENIX_HIBRIDO: return 'Fênix Híbrido';
      case ManagementMode.AGUIA_DUPLA: return 'Águia Dupla';
      default: return 'Gestão de Mão';
    }
  };

  // Cover tie protection (Baccarat specific) aligned with registered chips
  const tieCoverUnits = getProtectionUnitsForConfig(config, gameType === GameType.BACCARAT);
  const tieCoverAmount = tieCoverUnits > 0
    ? snapBetToRegisteredChips(tieCoverUnits * currentBet, { isBaccarat: gameType === GameType.BACCARAT, rounding: 'nearest' })
    : 0;

  const chronoHistory = React.useMemo(() => history.slice(0, 600).reverse(), [history]);

  const renderBaccaratGrid = () => (
    <div className="w-full mb-4">
      <BaccaratRoadmaps history={chronoHistory} />
    </div>
  );

  return (
    <div className="bg-[#111111] relative overflow-hidden p-6 rounded-3xl border border-[#c6a34f]/10 shadow-[0_4px_24px_rgba(0,0,0,0.5)] space-y-6">
      
      {isAutoPaused && (
        <div className="absolute inset-0 bg-black/90 backdrop-blur-md rounded-3xl z-40 flex flex-col items-center justify-center text-center p-6 space-y-4 animate-fade-in">
          <div className="p-4 bg-red-500/15 rounded-full text-red-500 border border-red-500/20 shadow-[0_0_20px_rgba(239,68,68,0.2)]">
            <ShieldAlert size={40} className="animate-pulse" />
          </div>
          <div className="space-y-1">
            <h3 className="text-lg md:text-xl font-bold uppercase tracking-wider text-red-400">Auto-Pause Ativo</h3>
            <p className="text-xs md:text-sm text-zinc-300 max-w-md px-4 leading-relaxed">
              As operações foram bloqueadas preventivamente para proteção de patrimônio pois seu limite de <strong>Stop Win</strong> ou <strong>Stop Loss</strong> da banca foi atingido.
            </p>
          </div>
          <div className="flex flex-col sm:flex-row gap-3 pt-2">
            <button
              onClick={onReset}
              className="px-5 py-2.5 rounded-xl bg-red-600 border border-red-500/20 text-white text-xs font-black uppercase tracking-wider hover:bg-red-500 transition-all cursor-pointer shadow-lg shadow-red-500/10 active:scale-95"
            >
              Resetar Histórico (Começar de Novo)
            </button>
          </div>
          <div className="text-[10px] text-white/45">
            Nota: É possível habilitar/desabilitar o Auto-Pause nas Configurações.
          </div>
        </div>
      )}

      {/* Dynamic Grid for Baccarat */}
      {gameType === GameType.BACCARAT && renderBaccaratGrid()}

      {/* ACTIVE RECOMMENDATION / OPERATION TARGET ALERT (fixed height to prevent layout shifts during clicks) */}
      {hasActiveBetTarget ? (
        <div className={`h-[192px] sm:h-[104px] border rounded-2xl p-4 flex flex-col sm:flex-row items-center justify-between gap-2.5 sm:gap-4 overflow-hidden ${
          currentState.currentLevel > 0
            ? 'bg-red-500/5 border-red-500/35'
            : 'bg-[#c6a34f]/5 border-[#c6a34f]/30'
        }`}>
          <div className="flex items-center gap-3 self-start sm:self-center min-w-0 flex-1 w-full">
            <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
              currentState.currentLevel > 0
                ? 'bg-red-500/15 text-red-400'
                : 'bg-[#c6a34f]/10 text-[#c6a34f]'
            }`}>
              <Sparkles size={18} />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 leading-none mb-1 overflow-hidden whitespace-nowrap">
                <p className="text-[10px] text-white/45 uppercase font-black tracking-widest truncate">
                  {currentState.currentLevel > 0
                    ? `MODO RECUPERAÇÃO (${getModeLabel(config.mode)})`
                    : (activeSignal && manualTarget === 'AUTO' ? 'SINAL CONFIRMADO - ENTRADA ATIVA' : `ALVO MANUAL ATIVO (${getModeLabel(config.mode)})`)}
                </p>
                {currentState.currentLevel > 0 && (
                  <span className="bg-red-500/20 text-red-400 text-[9px] px-1.5 py-0.5 rounded font-black tracking-widest uppercase border border-red-500/30 animate-pulse shrink-0">
                    {config.mode === ManagementMode.OSCAR_GRID_ULTIMATE
                      ? `NÍVEL ${currentState.currentLevel + 1}/100 (${getOscarGridUnitsForLevel(currentState.currentLevel + 1)}u)`
                      : `GALE G${currentState.currentLevel}`}
                  </span>
                )}
                {isRecoveryContinuation && (
                  <span className="bg-amber-500/15 text-amber-300 text-[9px] px-1.5 py-0.5 rounded font-black tracking-wider uppercase border border-amber-500/30 shrink-0">
                    Continuidade de Ciclo
                  </span>
                )}
              </div>
              <h5 className="text-sm font-black text-white uppercase tracking-wide mt-0.5 truncate">
                {activeSignal && manualTarget === 'AUTO'
                  ? activeSignal.patternName
                  : isRecoveryContinuation
                    ? `Recuperação Automática em ${resolvedEntry}`
                    : `Operação Direta no Alvo ${resolvedEntry}`}
              </h5>
              <p className="text-xs md:text-[13px] text-zinc-300 mt-1 font-medium leading-snug line-clamp-2 sm:truncate">
                {config.mode === ManagementMode.OSCAR_GRID_ULTIMATE ? (
                  <>
                    Nível {currentState.currentLevel + 1}/100 ({getOscarGridUnitsForLevel(currentState.currentLevel + 1)}u): Apostar{' '}
                    <strong className="text-[#c6a34f] font-mono font-black text-sm sm:text-base">R$ {currentBet.toFixed(2)}</strong> na casa:{' '}
                  </>
                ) : currentState.currentLevel === 0 ? (
                  <>
                    Entrada G0: Apostar{' '}
                    <strong className="text-[#c6a34f] font-mono font-black text-sm sm:text-base">R$ {currentBet.toFixed(2)}</strong> na casa:{' '}
                  </>
                ) : (
                  <>
                    GALE G{currentState.currentLevel}: Apostar{' '}
                    <strong className="text-[#c6a34f] font-mono font-black text-sm sm:text-base">R$ {currentBet.toFixed(2)}</strong> na casa:{' '}
                  </>
                )}
                <strong className="text-white uppercase underline decoration-amber-500/40 font-black">{tEntry(resolvedEntry)}</strong>
              </p>
            </div>
          </div>

          <div className="px-3 py-1.5 sm:px-4 sm:py-2 rounded-xl bg-black/60 border border-white/5 text-center font-bold self-stretch sm:self-auto flex sm:flex-col justify-between items-center sm:justify-center shrink-0">
            <span className="text-[10px] text-zinc-400 font-black uppercase tracking-wider block leading-none sm:mb-1">
              {activeSignal && manualTarget === 'AUTO' ? 'Confiabilidade' : 'Nível / Gestão'}
            </span>
            <span className="text-base sm:text-lg font-mono font-black text-emerald-400 leading-none">
              {activeSignal && manualTarget === 'AUTO'
                ? `${activeSignal.confidence}%`
                : (config.mode === ManagementMode.OSCAR_GRID_ULTIMATE
                    ? `N${currentState.currentLevel + 1}`
                    : `G${currentState.currentLevel}`)}
            </span>
          </div>
        </div>
      ) : (
        <div className="h-[192px] sm:h-[104px] bg-zinc-900/50 border border-zinc-800/40 rounded-2xl p-4 flex items-center gap-3 overflow-hidden">
          <div className="w-9 h-9 rounded-lg bg-zinc-800/40 flex items-center justify-center text-zinc-400 shrink-0">
            <ShieldAlert size={16} />
          </div>
          <p className="text-xs text-zinc-400 font-medium line-clamp-2">
            {manualTarget === 'RECORD_ONLY'
              ? 'Modo "Só Registrar" ativo: as rodadas clicadas alimentam apenas o histórico e os padrões, sem alterar a banca ou progressão.'
              : 'Aguardando padrão confluente da IA. Para apostar e dobrar a gestão imediatamente desde a 1ª rodada, escolha Player, Banker ou Tie abaixo.'}
          </p>
        </div>
      )}

      {/* OPERATION TARGET SELECTOR */}
      {onManualTargetChange && (
        <div className="bg-black/35 border border-white/5 rounded-2xl p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <span className="text-[10px] font-black uppercase tracking-widest text-white/55 truncate min-w-0 sm:flex-1" title={`Alvo da Aposta (${getModeLabel(config.mode)})`}>
            Alvo da Aposta ({getModeLabel(config.mode)}):
          </span>
          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            {([
              { id: 'AUTO', label: 'Auto IA', activeClass: 'bg-[#c6a34f] text-black border-[#c6a34f]' },
              { id: 'PLAYER', label: 'Player (1:1)', activeClass: 'bg-blue-600 text-white border-blue-400' },
              { id: 'BANKER', label: 'Banker (0.95:1)', activeClass: 'bg-red-600 text-white border-red-400' },
              { id: 'TIE', label: 'Tie (8:1)', activeClass: 'bg-emerald-600 text-white border-emerald-400' },
              { id: 'RECORD_ONLY', label: 'Só Registrar', activeClass: 'bg-zinc-700 text-white border-zinc-500' }
            ] as const).map((item) => {
              const isSelected = manualTarget === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onManualTargetChange(item.id)}
                  className={`px-2.5 py-1.5 rounded-xl text-[10px] font-black uppercase tracking-wider border transition-all cursor-pointer ${
                    isSelected
                      ? `${item.activeClass} shadow-sm`
                      : 'bg-white/5 text-white/60 border-white/10 hover:text-white hover:bg-white/10'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* INPUT PANEL KEYBOARD */}
      <div>
        <div className="flex justify-between items-center mb-3 h-5 gap-2">
          <h3 className="text-xs font-black uppercase tracking-widest text-[#c6a34f] shrink-0">Entrada Rápida de Rodadas</h3>
          <span className="text-[11px] text-zinc-400 font-bold uppercase truncate">
            {hasActiveBetTarget
              ? `Apostando em ${resolvedEntry} • ${config.mode === ManagementMode.OSCAR_GRID_ULTIMATE ? `N${currentState.currentLevel + 1}` : `G${currentState.currentLevel}`}`
              : 'Selecione o resultado'}
          </span>
        </div>
        
        <div className="grid grid-cols-3 gap-3">
          {options.map((opt) => {
            // Is this option currently targeted (AI signal or manual/recovery target)?
            const normalizedResolved = resolvedEntry.toLowerCase();
            const isTarget = Boolean(normalizedResolved) && (
              normalizedResolved === opt.label.toLowerCase() ||
              (opt.value === 'P' && (normalizedResolved === 'player' || normalizedResolved === 'p')) ||
              (opt.value === 'B' && (normalizedResolved === 'banker' || normalizedResolved === 'b')) ||
              (opt.value === 'T' && (normalizedResolved === 'tie' || normalizedResolved === 'tier' || normalizedResolved === 'empate' || normalizedResolved === 't'))
            );
            const showTieCoverLine = isTarget && tieCoverAmount > 0 && opt.value !== 'T';

            return (
              <button
                key={opt.value}
                onClick={() => onResultClick(opt.value)}
                className={`${opt.color} ${isTarget ? 'ring-2 ring-[#c6a34f] ring-offset-2 ring-offset-[#111111] shadow-[0_0_15px_rgba(198,163,79,0.3)]' : ''} h-[88px] py-1.5 px-2 rounded-xl flex flex-col items-center justify-center gap-0.5 transition-colors duration-150 active:scale-95 shadow-md border border-white/10 relative overflow-hidden group cursor-pointer`}
              >
                <div className="h-[14px] flex items-center justify-center w-full">
                  {isTarget ? (
                    <span className="inline-flex items-center gap-0.5 bg-black/75 px-1.5 py-0.5 rounded text-[8px] font-black leading-none text-[#c6a34f] border border-[#c6a34f]/35">
                      <Sparkles size={8} /> {activeSignal && manualTarget === 'AUTO' ? 'SINAL' : 'ALVO'}
                    </span>
                  ) : (
                    <span className="text-[8px] leading-none opacity-0 select-none">{'\u00A0'}</span>
                  )}
                </div>

                <span className="text-white font-black text-xs sm:text-base tracking-tight leading-tight">{opt.label}</span>
                <span className="text-white/90 font-mono text-[11px] font-bold leading-tight">
                  {isTarget ? `R$ ${currentBet.toFixed(2)}` : 'Registrar'}
                </span>
                <span className={`h-[14px] text-[9px] font-black leading-[14px] block ${showTieCoverLine ? 'text-green-300 opacity-90' : 'opacity-0 select-none'}`}>
                  {showTieCoverLine ? `+R$ ${tieCoverAmount.toFixed(2)} TIE` : '\u00A0'}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* QUICK PREVIEW AT HOME ROAD OF PROGRESSION TRANSITIONS */}
      <div className="pt-2 border-t border-white/5 space-y-4">
        {/* OPERATIONS ACTIONS */}
        <div className="flex gap-2.5">
          <button 
            type="button"
            onClick={onUndo}
            className="flex-1 py-3.5 rounded-xl bg-white/5 border border-white/10 text-xs font-black uppercase tracking-wider text-zinc-300 hover:bg-white/10 hover:text-white transition-all flex items-center justify-center gap-2 cursor-pointer"
          >
            <Undo2 size={14} />
            Corrigir Último
          </button>
          
          <button 
            type="button"
            onClick={onReset}
            className="flex-1 py-3.5 rounded-xl bg-red-600/5 border border-red-500/15 text-xs font-black uppercase tracking-wider text-red-400 hover:bg-red-600/10 hover:text-red-300 transition-all flex items-center justify-center gap-2 cursor-pointer"
          >
            <RefreshCw size={14} />
            Resetar Rodadas
          </button>
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div className="bg-emerald-500/[0.02] border border-emerald-500/10 rounded-xl p-3.5">
            <div className="flex justify-between items-center mb-1.5">
              <span className="text-[9px] md:text-xs text-emerald-500 font-extrabold uppercase tracking-widest">SE GANHAR (WIN)</span>
              <span className="text-xs md:text-sm font-mono font-black text-emerald-400">➔ R$ {nextBetOnWin.toFixed(2)}</span>
            </div>
            <p className="text-xs text-zinc-400 leading-normal">
              {config.mode === ManagementMode.MARTINGALE && 'Recupera as perdas e retorna à mão inicial (1U / G0).'}
              {config.mode === ManagementMode.SOROS && 'No pico/lucro incorpora o lucro (Soros) até completar os níveis; em déficit reduz a recuperação até retomar o pico da sessão.'}
              {config.mode === ManagementMode.REVERSE_MARTINGALE && 'No pico/lucro dobra (Parlay) na sequência positiva; em déficit recua 2 degraus na escada Fibonacci até recuperar o pico.'}
              {config.mode === ManagementMode.SYSTEM_1326 && 'No pico/lucro avança no ciclo [1, 3, 2, 6]U travando lucro; em déficit reduz a recuperação cirúrgica até retomar o pico.'}
              {config.mode === ManagementMode.OSCARS_GRIND && 'No pico/lucro acelera Oscar positivo [1U→2U→3U→4U]; em déficit reduz a recuperação cirúrgica até retomar o pico da sessão.'}
              {config.mode === ManagementMode.LABOUCHERE && 'Elimina as pontas da lista e recalcula a soma.'}
              {config.mode === ManagementMode.KELLY_CRITERION && 'Retorna a 2% ao recuperar o pico da sessão; se ainda negativo, reduz a fração gradualmente.'}
              {config.mode === ManagementMode.FIBONACCI && 'Recua 2 graus na sequência matemática.'}
              {config.mode === ManagementMode.CYCLIC && 'Reseta para o 1º passo do ciclo.'}
              {config.mode === ManagementMode.SISTEMA_2_GANHOS && (currentState.consecutiveWins === 1 ? '2ª vitória seguida reduz -1U na aposta.' : '1ª vitória mantém o valor (aguarda 2ª para reduzir).')}
              {config.mode === ManagementMode.STAR_2_2 && ((currentState.runningProfit || 0) < (currentState.maxRunningProfit || 0) - 0.001
                ? 'Vitória na recuperação: usa o lucro obtido (+50% suave) para alavancar até zerar o déficit.'
                : 'No G0/pico permanece na mão base (1U); só alavanca com o lucro dentro dos níveis de perda.')}
              {config.mode === ManagementMode.STAR_2_0 && ((currentState.runningProfit || 0) < (currentState.maxRunningProfit || 0) - 0.001
                ? 'Vitória na recuperação: reinveste o lucro obtido (2x) para alavancar a recuperação até retomar o pico.'
                : 'No G0/pico permanece na mão base (1U); só alavanca com o lucro dentro dos níveis de perda.')}
              {config.mode === ManagementMode.DUTCH && 'Registra no bloco de 3 rodadas; reseta se positivo ao fechar o bloco.'}
              {config.mode === ManagementMode.PADOVAN && 'Reseta ao início da sequência (1U).'}
              {config.mode === ManagementMode.SISTEMA_2U_REC1 && 'Reduz -1U da entrada (mínimo 1U).'}
              {config.mode === ManagementMode.D_ALEMBERT && 'Desce -1U (mínimo 1U).'}
              {config.mode === ManagementMode.NIVEL_FIXO_RECUPERACAO && 'Se zerou o prejuízo do ciclo, reseta para G0; senão mantém o mesmo nível (NFR84).'}
              {config.mode === ManagementMode.OSCAR_GRID_ULTIMATE && ((currentState.cycleUnitsBalance || 0) < -1e-6 || (currentState.runningProfit || 0) < (currentState.maxRunningProfit || 0) - 0.001
                ? 'Em déficit: reduz nível proporcionalmente na grade [1,2,3,5,7...] até zerar no G0 e manter saldo positivo.'
                : 'No pico/lucro acelera a perna positiva Oscar [1U→2U→3U] mantendo ciclo ATIVO / POSITIVO.')}
              {config.evolvedManagementDna && 'DNA IA Evoluído: avança na curva positiva calibrada quando no pico/lucro ou reduz déficit seguindo os genes vencedores validados fora da amostra.'}
              {!config.evolvedManagementDna && config.mode === ManagementMode.TITAN_HIBRIDO && 'No lucro/pico acelera com Soros 3x ajustado à meta; em déficit reduz a mão ao recuperar o pico da sessão.'}
              {!config.evolvedManagementDna && config.mode === ManagementMode.APEX_KELLY_SOROS && 'No lucro/pico aplica Soros 2x exato para a meta; em déficit reduz o nível Kelly Dinâmico até recuperar o pico.'}
              {!config.evolvedManagementDna && config.mode === ManagementMode.SOBERANO_HIBRIDO && 'No lucro/pico acelera Soros 3x [1x, 2x, 4x]; em déficit recua suavemente na grade Oscar Grid [1,2,3,5...] até zerar o ciclo.'}
              {!config.evolvedManagementDna && config.mode === ManagementMode.RELAMPAGO_HIBRIDO && 'No pico acelera Paroli 3x [1U→2U→3U] até a meta; em déficit recua 2 degraus na escada Fibonacci até recuperar.'}
              {!config.evolvedManagementDna && config.mode === ManagementMode.FENIX_HIBRIDO && 'No pico percorre 1-3-2-6 travando lucro após o 2º passo; em déficit reduz a recuperação ao retomar o pico.'}
              {!config.evolvedManagementDna && config.mode === ManagementMode.AGUIA_DUPLA && 'No pico aplica Soros 2x exato; em déficit o 1º ganho abate ~55% e o 2º ganho encerra o déficit restante + 0,5U.'}
            </p>
          </div>

          <div className="bg-red-500/[0.02] border border-red-500/10 rounded-xl p-3.5">
            <div className="flex justify-between items-center mb-1.5">
              <span className="text-[9px] md:text-xs text-red-500 font-extrabold uppercase tracking-widest">SE PERDER (LOSS)</span>
              <span className="text-xs md:text-sm font-mono font-black text-red-400">➔ R$ {nextBetOnLoss.toFixed(2)}</span>
            </div>
            <p className="text-xs text-zinc-400 leading-normal">
              {config.evolvedManagementDna && 'DNA IA Evoluído: aplica a curva de recuperação ou proteção configurada pelo genoma vencedor, com freio de perdas consecutivas e escudo de Stop-Loss.'}
              {!config.evolvedManagementDna && config.mode === ManagementMode.MARTINGALE && 'Dobra o valor da aposta (2x) para o próximo nível.'}
              {!config.evolvedManagementDna && config.mode === ManagementMode.SOROS && 'Modo Híbrido ativo desde o 1º Loss: aciona recuperação cirúrgica blindada sobre o déficit (freio na 3ª perda, teto 24% da banca).'}
              {!config.evolvedManagementDna && config.mode === ManagementMode.REVERSE_MARTINGALE && 'Modo Híbrido ativo desde o 1º Loss: avança na escada Fibonacci blindada [2,3,5,8,13,21]U com teto de 22% da banca.'}
              {!config.evolvedManagementDna && config.mode === ManagementMode.SYSTEM_1326 && 'Modo Híbrido ativo desde o 1º Loss: aciona recuperação cirúrgica com freio antecipado na 2ª perda (teto 24% da banca).'}
              {!config.evolvedManagementDna && config.mode === ManagementMode.OSCARS_GRIND && 'Modo Híbrido ativo desde o 1º Loss: aciona recuperação cirúrgica blindada sobre o déficit (teto 24% da banca).'}
              {!config.evolvedManagementDna && config.mode === ManagementMode.LABOUCHERE && 'Adiciona o valor perdido ao final da lista.'}
              {!config.evolvedManagementDna && config.mode === ManagementMode.KELLY_CRITERION && 'Escala a fração percentual sobre a banca e o déficit até recuperar o pico da sessão.'}
              {!config.evolvedManagementDna && config.mode === ManagementMode.FIBONACCI && 'Avança +1 degrau na sequência Fibonacci.'}
              {!config.evolvedManagementDna && config.mode === ManagementMode.CYCLIC && 'Avança 1 passo no ciclo [1, 2, 4, 8, 16].'}
              {!config.evolvedManagementDna && config.mode === ManagementMode.SISTEMA_2_GANHOS && 'Sobe +1U e zera vitórias seguidas.'}
              {!config.evolvedManagementDna && config.mode === ManagementMode.STAR_2_2 && 'Sobe já no 1º Loss na escala Star 2.2 [1, 2, 2, 3, 4, 5...] para recuperação.'}
              {!config.evolvedManagementDna && config.mode === ManagementMode.STAR_2_0 && 'Mantém 1U por 5 perdas seguidas e começa a escalar a partir do Nível 6 [2, 3, 4, 5...].'}
              {!config.evolvedManagementDna && config.mode === ManagementMode.DUTCH && 'Mantém no bloco de 3 rodadas; avança degrau ímpar se fechar o bloco negativo.'}
              {!config.evolvedManagementDna && config.mode === ManagementMode.PADOVAN && 'Avança 1 degrau na sequência de Padovan.'}
              {!config.evolvedManagementDna && config.mode === ManagementMode.SISTEMA_2U_REC1 && 'Sobe +2U na escala.'}
              {!config.evolvedManagementDna && config.mode === ManagementMode.D_ALEMBERT && 'Sobe +1U.'}
              {!config.evolvedManagementDna && config.mode === ManagementMode.NIVEL_FIXO_RECUPERACAO && 'Avança para o próximo nível (G0 ➔ G1 ➔ G2... NFR84).'}
              {!config.evolvedManagementDna && config.mode === ManagementMode.OSCAR_GRID_ULTIMATE && 'Modo Híbrido ativo desde o 1º Loss: sobe para >= 2U imediatamente e escala na grade [1,2,3,5,7,10...] até Nível 100.'}
              {!config.evolvedManagementDna && config.mode === ManagementMode.TITAN_HIBRIDO && 'Aciona recuperação cirúrgica blindada (100% → 85% → freio 65% na 3ª perda), respeitando teto de 26% e escudo de Stop-Loss.'}
              {!config.evolvedManagementDna && config.mode === ManagementMode.APEX_KELLY_SOROS && 'Escala pelo Kelly Dinâmico sobre saldo atual e déficit com escudo automático de Stop-Loss (teto 30% da banca).'}
              {!config.evolvedManagementDna && config.mode === ManagementMode.SOBERANO_HIBRIDO && 'Ativa a grade Oscar Grid [1,2,3,5,7,10...] já acima da mão base desde o 1º Loss (teto 25% da banca).'}
              {!config.evolvedManagementDna && config.mode === ManagementMode.RELAMPAGO_HIBRIDO && 'Avança +1 degrau na escada Fibonacci blindada [1,1,2,3,5,8,13,21] com teto de 22% da banca e escudo de Stop-Loss.'}
              {!config.evolvedManagementDna && config.mode === ManagementMode.FENIX_HIBRIDO && 'Aciona recuperação cirúrgica blindada com freio antecipado (95% na 1ª perda → 72% já na 2ª perda) e teto de 24% da banca.'}
              {!config.evolvedManagementDna && config.mode === ManagementMode.AGUIA_DUPLA && 'Ativa recuperação em 2 tiros (1º tiro ~55% do déficit acumulado) com teto de 22% da banca e escudo de Stop-Loss.'}
            </p>
          </div>
        </div>
      </div>

    </div>
  );
};

export default React.memo(OtherGameInput);
