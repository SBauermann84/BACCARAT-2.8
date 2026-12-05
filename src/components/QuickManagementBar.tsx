import React from 'react';
import { Shield, TrendingUp, DollarSign, Layers, Sliders, ChevronDown, Lock, Sparkles } from 'lucide-react';
import { Bankroll, ManagementConfig, ManagementMode, GameType } from '../types';
import { ChipSelector } from './ChipSelector';
import { getManagementLevelSummary } from '../engines/progressionEngine';
import { AutoBestModeSyncStatus } from '../engines/autoManagementSync';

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
  isCycleZeroed = true
}) => {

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
                  <span className="text-[9px] text-red-500/80 uppercase font-black block leading-tight tracking-tight mb-1">
                    {bankroll.isCustomStopLoss ? 'Stop Loss (Manual)' : levelSummary.stopLossLabel}
                  </span>
                  <div className="font-mono text-xs sm:text-sm font-black text-red-400 select-none tabular-nums" title={formattedStopLoss}>
                    {formattedStopLoss}
                  </div>
                  <span className="text-[9px] text-white/50 font-mono block leading-tight mt-0.5">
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
              <div className="flex flex-wrap items-center justify-between gap-1.5 mb-1">
                <span className="text-[9px] text-white/40 uppercase font-bold block leading-none whitespace-nowrap">Modo de Gestão</span>
                {onToggleAutoBestMode && (
                  <button
                    type="button"
                    aria-pressed={autoBestModeEnabled}
                    aria-label="Sincronizar automaticamente com 1º lugar dos 18 Modos IA em G0"
                    onClick={() => onToggleAutoBestMode(!autoBestModeEnabled)}
                    title={
                      autoBestModeEnabled
                        ? 'Auto 1º IA ativo: usa o 1º dos 18 Modos IA, trocando apenas quando o ciclo estiver zerado (G0).'
                        : 'Ativar troca automática para o 1º dos 18 Modos IA (apenas em G0).'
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
                  return (
                    <select
                      aria-label="Modo de Gestão"
                      value={isValidMode ? management.mode : ''}
                      onChange={(e) => updateManagement({ mode: e.target.value as ManagementMode })}
                      className={`w-full bg-transparent border-none p-0 font-bold text-xs outline-none cursor-pointer focus:ring-0 pr-5 appearance-none font-sans uppercase tracking-tight ${
                        isValidMode ? 'text-stone-100' : 'text-amber-300'
                      }`}
                    >
                      {!isValidMode && (
                        <option value="" disabled className="bg-neutral-900 text-amber-300">
                          Selecionar modo (18 Modos IA)...
                        </option>
                      )}
                      <option value={ManagementMode.MARTINGALE} className="bg-neutral-900 text-stone-300">Martingale</option>
                      <option value={ManagementMode.SOROS} className="bg-neutral-900 text-stone-300">Soros</option>
                      <option value={ManagementMode.REVERSE_MARTINGALE} className="bg-neutral-900 text-stone-300">Martingale Reverso</option>
                      <option value={ManagementMode.SYSTEM_1326} className="bg-neutral-900 text-stone-300">Sistema 1-3-2-6</option>
                      <option value={ManagementMode.FIBONACCI} className="bg-neutral-900 text-stone-300">Fibonacci</option>
                      <option value={ManagementMode.D_ALEMBERT} className="bg-neutral-900 text-stone-300">D'Alembert</option>
                      <option value={ManagementMode.OSCARS_GRIND} className="bg-neutral-900 text-stone-300">Oscar's Grind</option>
                      <option value={ManagementMode.CYCLIC} className="bg-neutral-900 text-stone-300">Ciclos (Cyclic)</option>
                      <option value={ManagementMode.LABOUCHERE} className="bg-neutral-900 text-stone-300">Labouchere</option>
                      <option value={ManagementMode.KELLY_CRITERION} className="bg-neutral-900 text-stone-300">Critério de Kelly</option>
                      <option value={ManagementMode.SISTEMA_2_GANHOS} className="bg-neutral-900 text-stone-300">2 Ganhos</option>
                      <option value={ManagementMode.SISTEMA_2U_REC1} className="bg-neutral-900 text-stone-300">Sistema +2U / -1U</option>
                      <option value={ManagementMode.NIVEL_FIXO_RECUPERACAO} className="bg-neutral-900 text-stone-300">NFR84</option>
                      <option value={ManagementMode.STAR_2_2} className="bg-neutral-900 text-stone-300">Star 2.2</option>
                      <option value={ManagementMode.STAR_2_0} className="bg-neutral-900 text-stone-300">Star 2.0</option>
                      <option value={ManagementMode.DUTCH} className="bg-neutral-900 text-stone-300">Holandês</option>
                      <option value={ManagementMode.PADOVAN} className="bg-neutral-900 text-stone-300">Padovan</option>
                      <option value={ManagementMode.OSCAR_GRID_ULTIMATE} className="bg-neutral-900 text-stone-300">Oscar Grid Ultimate (1–100)</option>
                    </select>
                  );
                })()}
                <ChevronDown size={12} className="text-white/40 absolute right-0 top-1/2 -translate-y-1/2 pointer-events-none" />
              </div>
              {autoBestModeEnabled && (
                <div className="mt-1 text-[10px] leading-tight font-medium">
                  {autoSyncStatus === 'deferred_mid_cycle' && rankedBestManagement ? (
                    <span className="text-amber-300">
                      Ciclo ativo · Aguardando G0 → {rankedBestManagement.label}
                    </span>
                  ) : autoSyncStatus === 'no_candidate' ? (
                    <span className="text-white/50">
                      Auto 1º IA ativo · Aguardando mín. 6 rodadas
                    </span>
                  ) : (
                    <span className="text-emerald-400">
                      1º dos 18 Modos IA · {isCycleZeroed ? 'G0 pronto' : 'Ciclo ativo'}
                    </span>
                  )}
                </div>
              )}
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

      {/* Selecionador de Fichas em Destaque */}
      <div className="mt-3 pt-3 border-t border-white/10">
        <ChipSelector
          currentValue={management.minChip || management.initialBet || 1.00}
          onSelectChip={(chipVal) => {
            updateManagement({
              minChip: chipVal,
              initialBet: chipVal
            });
          }}
          compact
          title="Selecionador de Ficha de Aposta Base"
        />
      </div>

    </div>
  );
});
