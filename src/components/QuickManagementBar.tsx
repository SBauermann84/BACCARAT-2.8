import React from 'react';
import { Shield, TrendingUp, DollarSign, Layers, Sliders, ChevronDown, ChevronUp, Eye, EyeOff, Lock, Sparkles } from 'lucide-react';
import { Bankroll, ManagementConfig, ManagementMode, GameType } from '../types';
import { ChipSelector } from './ChipSelector';
import {
  calculateMaxLevelsForBankrollShare,
  getManagementLevelSummary,
  snapBetToRegisteredChips
} from '../engines/progressionEngine';
import {
  AutoBestModeSyncStatus,
  MODES18_ADAPT_STORAGE_KEY,
  MODES18_ENTRY_PCT_STORAGE_KEY,
  MODES18_PARAMS_CHANGED_EVENT
} from '../engines/autoManagementSync';
import { safeStorage } from '../utils/safeStorage';
import { useShallow } from 'zustand/react/shallow';
import { useAppStore } from '../store/useAppStore';

const LIVE_ENTRY_PCT_OPTIONS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

interface DecimalCommaInputProps {
  className?: string;
  value: number;
  onChange: (val: number) => void;
}

const DecimalCommaInput: React.FC<DecimalCommaInputProps> = ({ className, value, onChange }) => {
  const [localVal, setLocalVal] = React.useState<string>(() => 
    (value || 0).toFixed(2).replace('.', ',')
  );

  React.useEffect(() => {
    const parsed = parseFloat(localVal.replace(',', '.'));
    if (!isNaN(parsed)) {
      if (Math.abs(parsed - value) > 0.001) {
        setLocalVal((value || 0).toFixed(2).replace('.', ','));
      }
    } else {
      setLocalVal((value || 0).toFixed(2).replace('.', ','));
    }
  }, [value]);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value;
    const clean = raw.replace(/[^0-9.,-]/g, '');
    setLocalVal(clean);
    
    const parsed = parseFloat(clean.replace(',', '.'));
    if (!isNaN(parsed)) {
      onChange(parsed);
    }
  };

  const handleBlur = () => {
    const parsed = parseFloat(localVal.replace(',', '.'));
    const finalVal = !isNaN(parsed) ? parsed : 0;
    const formatted = finalVal.toFixed(2).replace('.', ',');
    setLocalVal(formatted);
    onChange(finalVal);
  };

  return (
    <input
      type="text"
      className={className}
      value={localVal}
      onChange={handleChange}
      onBlur={handleBlur}
    />
  );
};

interface QuickManagementBarProps {
  bankroll: Bankroll;
  updateBankroll: (update: Partial<Bankroll>) => void;
  management: ManagementConfig;
  updateManagement: (update: Partial<ManagementConfig>) => void;
  gameType: GameType;
  autoBestModeEnabled?: boolean;
  onToggleAutoBestMode?: (enabled: boolean) => void;
  rankedBestManagement?: {
    mode: ManagementMode;
    label: string;
  } | null;
  autoSyncStatus?: AutoBestModeSyncStatus;
  isCycleZeroed?: boolean;
  lastAdaptiveSwitchReason?: string | null;
}

export const QuickManagementBar: React.FC<QuickManagementBarProps> = React.memo(({
  bankroll,
  updateBankroll,
  management,
  updateManagement,
  autoBestModeEnabled = false,
  onToggleAutoBestMode,
  rankedBestManagement,
  autoSyncStatus = 'disabled',
  isCycleZeroed = true,
  lastAdaptiveSwitchReason = null
}) => {
  const { evolvedManagementModes, hybridPositiveModesEnabled } = useAppStore(
    useShallow((state) => ({
      evolvedManagementModes: state.evolvedManagementModes || [],
      hybridPositiveModesEnabled: state.settings?.hybridPositiveModesEnabled !== false
    }))
  );

  const [isEntryPctCollapsed, setIsEntryPctCollapsed] = React.useState<boolean>(() => {
    return safeStorage.getItem('live_entry_pct_collapsed_v1') === 'true';
  });

  const toggleEntryPctCollapsed = React.useCallback(() => {
    setIsEntryPctCollapsed((prev) => {
      const next = !prev;
      safeStorage.setItem('live_entry_pct_collapsed_v1', String(next));
      return next;
    });
  }, []);

  return (
    <div className="backdrop-blur-md border rounded-2xl p-3 shadow-lg transition-all bg-[#111111]/90 border-[#c6a34f]/15">
      
      <div className="flex flex-col gap-2.5">
        
        {/* Bankroll Values Grid */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
          
          {/* Banca Inicial */}
          <div className="bg-black/40 border border-white/5 hover:border-[#c6a34f]/15 px-3 py-2 rounded-xl transition-all flex items-center gap-2.5">
            <div className="p-1.5 bg-white/5 text-white/50 rounded-lg shrink-0">
              <DollarSign size={14} />
            </div>
            <div className="flex-1 min-w-0">
              <span className="text-[9px] text-white/40 uppercase font-bold block leading-none mb-1">
                Banca Inicial
              </span>
              <DecimalCommaInput
                className="w-full bg-transparent border-none p-0 font-mono text-xs sm:text-sm font-black text-white/75 outline-none focus:text-white tabular-nums"
                value={bankroll.initialBalance}
                onChange={(val) => updateBankroll({ initialBalance: val })}
              />
            </div>
          </div>

          {/* Banca Atual */}
          <div className="bg-black/40 border border-white/5 hover:border-[#c6a34f]/15 px-3 py-2 rounded-xl transition-all flex items-center gap-2.5">
            <div className="p-1.5 rounded-lg bg-[#c6a34f]/10 text-[#c6a34f] shrink-0">
              <TrendingUp size={14} />
            </div>
            <div className="flex-1 min-w-0">
              <span className="text-[9px] uppercase font-black block leading-none mb-1 text-[#c6a34f]/80">
                Banca Atual
              </span>
              <DecimalCommaInput
                className="w-full bg-transparent border-none p-0 font-mono text-xs sm:text-sm font-black outline-none text-[#c6a34f] tabular-nums"
                value={bankroll.balance}
                onChange={(val) => updateBankroll({ balance: val })}
              />
            </div>
          </div>

          {/* Stop Win */}
          <div className="bg-black/40 border border-emerald-500/10 hover:border-emerald-500/25 px-3 py-2 rounded-xl transition-all flex items-center gap-2.5">
            <div className="p-1.5 bg-emerald-500/10 text-emerald-400 rounded-lg shrink-0">
              <Shield size={14} />
            </div>
            <div className="flex-1 min-w-0">
              <span className="text-[9px] text-emerald-500/80 uppercase font-black block leading-none mb-1">Stop Win</span>
              <DecimalCommaInput
                className="w-full bg-transparent border-none p-0 font-mono text-xs sm:text-sm font-black text-emerald-400 outline-none tabular-nums"
                value={bankroll.stopWin}
                onChange={(val) => updateBankroll({ stopWin: val })}
              />
            </div>
          </div>

          {/* Stop Loss (Calculado) */}
          {(() => {
            const levelSummary = getManagementLevelSummary(management, bankroll.initialBalance || 1000, 1);
            const displayStopLoss = bankroll.stopLoss || 0;
            const formattedLevelBet = !Number.isFinite(levelSummary.levelBet)
              ? 'Ilimitado'
              : levelSummary.levelBet >= 1_000_000
                ? `R$ ${new Intl.NumberFormat('pt-BR', { notation: 'compact', maximumFractionDigits: 1 }).format(levelSummary.levelBet)}`
                : `R$ ${levelSummary.levelBet.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
            const formattedStopLoss = !Number.isFinite(displayStopLoss)
              ? 'Ilimitado'
              : displayStopLoss >= 1_000_000
                ? `R$ ${new Intl.NumberFormat('pt-BR', { notation: 'compact', maximumFractionDigits: 1 }).format(displayStopLoss)}`
                : `R$ ${displayStopLoss.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
            return (
              <div
                className="bg-black/40 border border-red-500/10 hover:border-red-500/25 px-3 py-2 rounded-xl transition-all flex items-center gap-2.5"
                title={`Stop Loss = soma acumulada das apostas perdidas até ${levelSummary.levelLabel} (${formattedStopLoss}). Valor individual da aposta em ${levelSummary.levelLabel}: ${formattedLevelBet}.`}
              >
                <div className="p-1.5 bg-red-500/10 text-red-400 rounded-lg shrink-0">
                  <Shield size={14} />
                </div>
                <div className="flex-1 min-w-0">
                  <span className="text-[9px] text-red-500/80 uppercase font-black block leading-tight tracking-tight mb-1 truncate">
                    {bankroll.isCustomStopLoss ? 'Stop Loss (Manual)' : levelSummary.stopLossLabel}
                  </span>
                  <div className="font-mono text-xs sm:text-sm font-black text-red-400 select-none tabular-nums truncate" title={formattedStopLoss}>
                    {formattedStopLoss}
                  </div>
                  <span className="text-[9px] text-white/50 font-mono block leading-tight mt-0.5 truncate">
                    Aposta {levelSummary.levelLabel}: {formattedLevelBet}
                  </span>
                </div>
              </div>
            );
          })()}

        </div>

        {/* Management Config Grid */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          
          {/* Modo de Gerenciamento */}
          <div className="bg-black/40 border border-white/5 hover:border-[#c6a34f]/15 px-3 py-2 rounded-xl transition-all flex items-center gap-2.5">
            <div className="p-1.5 bg-white/5 text-white/50 rounded-lg shrink-0">
              <Sliders size={14} />
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center justify-between gap-1.5 mb-1 h-5">
                <span className="text-[9px] text-white/40 uppercase font-bold block leading-none truncate">Modo de Gestão</span>
                {onToggleAutoBestMode && (
                  <button
                    type="button"
                    aria-pressed={autoBestModeEnabled}
                    aria-label="Sincronizar automaticamente com 1º lugar entre os 24 Modos e Modos IA Evoluídos mantendo o nível de recuperação"
                    onClick={() => onToggleAutoBestMode(!autoBestModeEnabled)}
                    title={
                      autoBestModeEnabled
                        ? 'Auto 1º IA ativo: aplica e evolui automaticamente o melhor modo entre os 24 oficiais e os Modos IA Evoluídos, mantendo o nível de recuperação e o pico da sessão.'
                        : 'Ativar troca e evolução automática para o 1º lugar entre os 24 Modos e Modos IA Evoluídos.'
                    }
                    className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[9px] font-black uppercase tracking-tight border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                      autoBestModeEnabled
                        ? 'bg-[#c6a34f]/20 border-[#c6a34f]/60 text-[#c6a34f]'
                        : 'bg-white/5 border-white/10 text-white/55 hover:text-white hover:border-white/25'
                    }`}
                  >
                    <Sparkles size={10} className="shrink-0" />
                    <span>{autoBestModeEnabled ? 'Auto 1º IA: ON' : 'Auto 1º IA'}</span>
                  </button>
                )}
              </div>
              <div className="relative">
                {(() => {
                  const isValidMode = Object.values(ManagementMode).includes(management.mode);
                  const activeEvolved = management.evolvedManagementDna && management.evolvedModeId
                    ? evolvedManagementModes.find((m) => m.id === management.evolvedModeId)
                    : null;
                  const selectValue = management.evolvedManagementDna && management.evolvedModeId
                    ? `evolved:${management.evolvedModeId}`
                    : (isValidMode ? management.mode : '');
                  return (
                    <select
                      aria-label="Modo de Gestão"
                      value={selectValue}
                      onChange={(e) => {
                        const rawVal = e.target.value;
                        if (rawVal.startsWith('evolved:')) {
                          const targetId = rawVal.slice('evolved:'.length);
                          const found = evolvedManagementModes.find((m) => m.id === targetId);
                          if (found) {
                            updateManagement({
                              mode: ManagementMode.TITAN_HIBRIDO,
                              evolvedModeId: found.id,
                              evolvedModeName: found.name,
                              evolvedManagementDna: found.dna
                            });
                          }
                          return;
                        }
                        updateManagement({ mode: rawVal as ManagementMode });
                      }}
                      className={`w-full bg-transparent border-none p-0 font-bold text-xs outline-none cursor-pointer focus:ring-0 pr-5 appearance-none font-sans uppercase tracking-tight ${
                        management.evolvedManagementDna
                          ? 'text-emerald-300'
                          : isValidMode
                            ? 'text-stone-100'
                            : 'text-amber-300'
                      }`}
                    >
                      {!isValidMode && !management.evolvedManagementDna && (
                        <option value="" disabled className="bg-neutral-900 text-amber-300">
                          Selecionar modo (24 Modos IA)...
                        </option>
                      )}
                      {management.evolvedManagementDna && management.evolvedModeId && !activeEvolved && (
                        <option value={`evolved:${management.evolvedModeId}`} className="bg-neutral-900 text-emerald-300">
                          {management.evolvedModeName || '🤖 Modo Evoluído IA'}
                        </option>
                      )}
                      {evolvedManagementModes.length > 0 && (
                        <optgroup label="🤖 Modos IA Criados & Evoluídos" className="bg-neutral-900 text-emerald-300">
                          {evolvedManagementModes.map((em) => (
                            <option key={em.id} value={`evolved:${em.id}`} className="bg-neutral-900 text-emerald-300">
                              {em.name}
                            </option>
                          ))}
                        </optgroup>
                      )}
                      <option value={ManagementMode.TITAN_HIBRIDO} className="bg-neutral-900 text-[#c6a34f]">★ Titan Híbrido (Kelly + Soros 3x)</option>
                      <option value={ManagementMode.APEX_KELLY_SOROS} className="bg-neutral-900 text-[#c6a34f]">★ Apex Kelly-Soros (Kelly + Soros 2x)</option>
                      <option value={ManagementMode.SOBERANO_HIBRIDO} className="bg-neutral-900 text-[#c6a34f]">★ Soberano Híbrido (Oscar Grid + Soros 3x)</option>
                      <option value={ManagementMode.RELAMPAGO_HIBRIDO} className="bg-neutral-900 text-[#c6a34f]">★ Relâmpago Híbrido (Paroli 3x + Fibonacci)</option>
                      <option value={ManagementMode.FENIX_HIBRIDO} className="bg-neutral-900 text-[#c6a34f]">★ Fênix Híbrido (1-3-2-6 + Cirúrgico 2L)</option>
                      <option value={ManagementMode.AGUIA_DUPLA} className="bg-neutral-900 text-[#c6a34f]">★ Águia Dupla (Soros 2x + 2 Ganhos)</option>
                      <option value={ManagementMode.MARTINGALE} className="bg-neutral-900 text-stone-300">Martingale</option>
                      <option value={ManagementMode.SOROS} className="bg-neutral-900 text-[#c6a34f]">
                        ★ Soros Híbrido (Soros + Cirúrgico)
                      </option>
                      <option value={ManagementMode.REVERSE_MARTINGALE} className="bg-neutral-900 text-[#c6a34f]">
                        ★ Martingale Reverso Híbrido (+ Fibonacci)
                      </option>
                      <option value={ManagementMode.SYSTEM_1326} className="bg-neutral-900 text-[#c6a34f]">
                        ★ Sistema 1-3-2-6 Híbrido (+ Cirúrgico 2L)
                      </option>
                      <option value={ManagementMode.FIBONACCI} className="bg-neutral-900 text-stone-300">Fibonacci</option>
                      <option value={ManagementMode.D_ALEMBERT} className="bg-neutral-900 text-stone-300">D'Alembert</option>
                      <option value={ManagementMode.OSCARS_GRIND} className="bg-neutral-900 text-[#c6a34f]">★ Oscar's Grind Híbrido (Oscar + Cirúrgico)</option>
                      <option value={ManagementMode.CYCLIC} className="bg-neutral-900 text-stone-300">Ciclos (Cyclic)</option>
                      <option value={ManagementMode.LABOUCHERE} className="bg-neutral-900 text-stone-300">Labouchere</option>
                      <option value={ManagementMode.KELLY_CRITERION} className="bg-neutral-900 text-stone-300">Critério de Kelly</option>
                      <option value={ManagementMode.SISTEMA_2_GANHOS} className="bg-neutral-900 text-stone-300">2 Ganhos</option>
                      <option value={ManagementMode.SISTEMA_2U_REC1} className="bg-neutral-900 text-stone-300">Sistema +2U / -1U</option>
                      <option value={ManagementMode.NIVEL_FIXO_RECUPERACAO} className="bg-neutral-900 text-stone-300">NFR84</option>
                      <option value={ManagementMode.STAR_2_2} className="bg-neutral-900 text-stone-300">Star 2.2 (Sobe no 1º Loss)</option>
                      <option value={ManagementMode.STAR_2_0} className="bg-neutral-900 text-stone-300">Star 2.0 (5x 1U + Escala N6)</option>
                      <option value={ManagementMode.DUTCH} className="bg-neutral-900 text-stone-300">Holandês</option>
                      <option value={ManagementMode.PADOVAN} className="bg-neutral-900 text-stone-300">Padovan</option>
                      <option value={ManagementMode.OSCAR_GRID_ULTIMATE} className="bg-neutral-900 text-[#c6a34f]">★ Oscar Grid Ultimate Híbrido (1–100)</option>
                    </select>
                  );
                })()}
                <ChevronDown size={12} className="text-white/40 absolute right-0 top-1/2 -translate-y-1/2 pointer-events-none" />
              </div>
              <div className="mt-1 h-4 text-[10px] leading-4 font-medium truncate">
                {autoBestModeEnabled ? (
                  autoSyncStatus === 'deferred_mid_cycle' && rankedBestManagement ? (
                    <span className="text-amber-300" title={`Ciclo ativo · Próximo: ${rankedBestManagement.label}`}>
                      Ciclo ativo · Próximo: {rankedBestManagement.label}
                    </span>
                  ) : autoSyncStatus === 'no_candidate' ? (
                    <span className="text-white/50">
                      Auto 1º IA ativo · Aguardando mín. 6 rodadas
                    </span>
                  ) : autoSyncStatus === 'adaptive_failover' || lastAdaptiveSwitchReason ? (
                    <span className="text-amber-300" title={lastAdaptiveSwitchReason || 'Troca adaptativa por proteção de banca'}>
                      Adaptação IA ativa · {lastAdaptiveSwitchReason || 'Proteção de drawdown'}
                    </span>
                  ) : (
                    <span className="text-emerald-400">
                      {management.evolvedManagementDna
                        ? `DNA IA · ${management.evolvedModeName || 'Evoluído'} · ${isCycleZeroed ? 'G0 pronto' : 'Recuperação contínua'}`
                        : `1º dos 24+ Modos IA · ${isCycleZeroed ? 'G0 pronto' : 'Recuperação contínua'}`}
                    </span>
                  )
                ) : management.evolvedManagementDna ? (
                  <span className="text-emerald-300" title={management.evolvedModeName || 'Modo Evoluído IA'}>
                    DNA IA ativo · {management.evolvedModeName || 'Modo Evoluído IA'}
                  </span>
                ) : (
                  <span className="text-white/30">
                    Modo manual selecionado
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Níveis Máximos */}
          <div className="bg-black/40 border border-white/5 hover:border-[#c6a34f]/15 px-3 py-2 rounded-xl transition-all flex items-center gap-2.5">
            <div className="p-1.5 bg-white/5 text-white/50 rounded-lg shrink-0">
              <Layers size={14} />
            </div>
            <div className="flex-1 min-w-0">
              <span className="text-[9px] text-white/40 uppercase font-bold block leading-none mb-1">Níveis Máx (0-100)</span>
              <input
                type="number"
                min="0"
                max="100"
                className="w-full bg-transparent border-none p-0 font-mono text-xs sm:text-sm font-black text-white/85 outline-none focus:ring-0 tabular-nums"
                value={management.levels}
                onChange={(e) => {
                  const val = Math.floor(Number(e.target.value) || 0);
                  updateManagement({ levels: Math.max(0, Math.min(100, val)) });
                }}
              />
            </div>
          </div>

          {/* Travar no Nível Máximo (keepAtMaxGale) */}
          <div className="bg-black/40 border border-white/5 hover:border-[#c6a34f]/15 px-3 py-2 rounded-xl transition-all flex items-center gap-2.5 select-none cursor-pointer" onClick={() => updateManagement({ keepAtMaxGale: !management.keepAtMaxGale })}>
            <div className={`p-1.5 rounded-lg shrink-0 transition-colors ${management.keepAtMaxGale ? 'bg-[#c6a34f]/10 text-[#c6a34f]' : 'bg-white/5 text-white/30'}`}>
              <Lock size={14} />
            </div>
            <div className="flex-1 min-w-0">
              <span className="text-[9px] text-white/40 uppercase font-bold block leading-none mb-1">Gale Máximo</span>
              <div className="flex items-center justify-between gap-2">
                <span className={`text-xs font-black transition-colors ${management.keepAtMaxGale ? 'text-[#c6a34f]' : 'text-white/70'}`}>
                  {management.keepAtMaxGale ? 'TRAVAR VALOR' : 'RESETAR VALOR'}
                </span>
                <input
                  type="checkbox"
                  className="rounded border-gray-300 text-amber-600 focus:ring-amber-500 h-3.5 w-3.5 bg-transparent shrink-0 accent-[#c6a34f] cursor-pointer"
                  checked={!!management.keepAtMaxGale}
                  onChange={() => {}} // handled by parent div click
                />
              </div>
            </div>
          </div>

        </div>

      </div>

      {/* Entrada Inicial por Percentual da Banca (1% a 10%) + Selecionador de Fichas */}
      <div className="mt-3 pt-3 border-t border-white/10 space-y-2.5">
        {(() => {
          const refBalance = Math.max(10, Number(bankroll.initialBalance || bankroll.balance || 100));
          const activeBaseBet = Math.max(1, Number(management.minChip || management.initialBet || 1));
          const effectivePct = Number(((activeBaseBet / refBalance) * 100).toFixed(1));
          return (
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[10px] font-bold uppercase tracking-wider text-white/55">
                  Entrada Inicial (% da Banca · 1% a 10%)
                </span>
                <div className="flex items-center gap-2">
                  <span className="text-[10px] font-mono tabular-nums text-[#c6a34f]">
                    Atual: R$ {activeBaseBet.toFixed(2).replace('.', ',')} ({effectivePct}% de R$ {refBalance.toFixed(2).replace('.', ',')})
                  </span>
                  <button
                    type="button"
                    onClick={toggleEntryPctCollapsed}
                    className="flex items-center gap-1 px-2.5 py-1 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-[10px] font-bold text-zinc-300 hover:text-white transition-all cursor-pointer"
                    title={isEntryPctCollapsed ? 'Exibir seleção de percentual (1% a 10%)' : 'Ocultar seleção de percentual (1% a 10%)'}
                  >
                    {isEntryPctCollapsed ? (
                      <>
                        <Eye size={12} className="text-[#c6a34f]" />
                        <span>Exibir %</span>
                        <ChevronDown size={12} className="text-[#c6a34f]" />
                      </>
                    ) : (
                      <>
                        <EyeOff size={12} className="text-white/50" />
                        <span>Ocultar %</span>
                        <ChevronUp size={12} className="text-white/50" />
                      </>
                    )}
                  </button>
                </div>
              </div>
              {!isEntryPctCollapsed && (
                <div className="grid grid-cols-5 sm:grid-cols-10 gap-1">
                  {LIVE_ENTRY_PCT_OPTIONS.map((pct) => {
                    const targetBet = snapBetToRegisteredChips(refBalance * (pct / 100), {
                      isBaccarat: true,
                      minChip: 1,
                      minBet: 1,
                      maxBet: Math.max(1, Math.floor(refBalance * 0.5)),
                      rounding: 'nearest'
                    });
                    const isActive = Math.abs(activeBaseBet - targetBet) < 0.01 && Math.abs(effectivePct - pct) < 0.6;
                    return (
                      <button
                        key={pct}
                        type="button"
                        title={`Iniciar com ${pct}% da banca = R$ ${targetBet.toFixed(2).replace('.', ',')} (em fichas registradas)`}
                        onClick={() => {
                          const nextConfig: ManagementConfig = {
                            ...management,
                            minChip: targetBet,
                            initialBet: targetBet
                          };
                          const autoLevels = calculateMaxLevelsForBankrollShare(nextConfig, refBalance, 0.5, 1);
                          updateManagement({
                            minChip: targetBet,
                            initialBet: targetBet,
                            levels: autoLevels
                          });
                          safeStorage.setItem(MODES18_ENTRY_PCT_STORAGE_KEY, String(pct));
                          safeStorage.setItem(MODES18_ADAPT_STORAGE_KEY, 'false');
                          window.dispatchEvent(new Event(MODES18_PARAMS_CHANGED_EVENT));
                        }}
                        className={`px-1.5 py-1 rounded-lg text-[10px] font-bold font-mono tabular-nums transition-colors cursor-pointer border ${
                          isActive
                            ? 'bg-[#c6a34f] text-black border-[#c6a34f]'
                            : 'bg-black/40 text-white/70 border-white/10 hover:text-white hover:border-[#c6a34f]/40'
                        }`}
                      >
                        {pct}%
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })()}

        <ChipSelector
          currentValue={management.minChip || management.initialBet || 1.00}
          onSelectChip={(chipVal) => {
            const refBalance = Math.max(10, Number(bankroll.initialBalance || bankroll.balance || 100));
            const nextConfig: ManagementConfig = {
              ...management,
              minChip: chipVal,
              initialBet: chipVal
            };
            const autoLevels = calculateMaxLevelsForBankrollShare(nextConfig, refBalance, 0.5, 1);
            updateManagement({
              minChip: chipVal,
              initialBet: chipVal,
              levels: autoLevels
            });
          }}
          compact
          title="Selecionador de Ficha de Aposta Base"
        />
      </div>

    </div>
  );
});
