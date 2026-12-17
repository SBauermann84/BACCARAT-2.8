import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { safeStorage, createCoalescedStorage } from '../utils/safeStorage';
import { GameType, GameResult, Bankroll, Session, Strategy, ManagementMode, ManagementConfig, RiskProfile, AdaptiveSensitivity, EvolvedManagementDNA, EvolvedManagementMode, ManagementEvolutionLog } from '../types';
import { dailyStatsService, DailyStatsRecord } from '../services/dailyStatsService';
import {
  calculateCumulativeGaleLoss,
  calculateMaxLevelsForBankrollShare,
  clampManagementLevels,
  getDynamicBetAndState,
  safeRoundMoney,
  snapBetToRegisteredChips
} from '../engines/progressionEngine';
import { 
  getInitialMinedBaccaratStrategies, 
  mineBaccaratPatterns, 
  convertMinedPatternsToStrategies 
} from '../engines/baccaratPatternMiningEngine';
import { dynamicStrategyEngine } from '../engines/dynamicStrategyEngine';
import { learningService } from '../services/learningService';

function syncBaccaratMinedAndAdaptiveStrategies(
  existingStrategies: Strategy[],
  history: GameResult[],
  managementConfig: ManagementConfig,
  minWinRate: number,
  deletedIds: string[] = [],
  adaptiveSensitivity: AdaptiveSensitivity = 'auto',
  isBulkImport: boolean = false,
  minSamples: number = 1,
  smartAdaptive3to6Enabled: boolean = true
): Strategy[] {
  const windowLimit = isBulkImport ? 1000 : 300;
  const evalSteps = isBulkImport ? 250 : 60;
  const minedPatterns = mineBaccaratPatterns(history, minWinRate, {
    maxWindow: windowLimit,
    maxEvalRounds: evalSteps
  });
  const minedStrats = convertMinedPatternsToStrategies(minedPatterns);
  const nonMined = (existingStrategies || []).filter(s => !s.id.startsWith('mined-baccarat-'));
  let updatedList = [...nonMined, ...minedStrats];

  if (history.length >= 6) {
    const adaptiveRes = dynamicStrategyEngine.analyzeAndGenerateStrategies(
      history.slice(0, windowLimit),
      updatedList,
      GameType.BACCARAT,
      managementConfig,
      minWinRate,
      adaptiveSensitivity,
      minSamples,
      undefined,
      smartAdaptive3to6Enabled
    );
    const generatedMap = new Map<string, Strategy>(
      adaptiveRes.newStrategies
        .filter(s => !deletedIds.includes(s.id))
        .map(s => [s.id, s])
    );
    if (generatedMap.size > 0) {
      updatedList = updatedList.map(s => generatedMap.get(s.id) || s);
      generatedMap.forEach((strat, id) => {
        if (!updatedList.some(s => s.id === id)) {
          updatedList.push(strat);
        }
      });
    }
  }

  return updatedList;
}

// Debounce timer reference for background pattern mining
let miningTimeoutBaccarat: NodeJS.Timeout | null = null;
const coalescedStoreStorage = createCoalescedStorage(safeStorage, 300);

const BACKTEST_HISTORY_STORAGE_KEY = 'casino-ai-backtest-history-v1';

// Memoized ref check so 20k backtestHistoryBaccarat never blocks synchronous Zustand partialize()
let cachedBacktestSourceRef: GameResult[] | null = null;
let pendingBacktestPersistList: GameResult[] | null = null;
let backtestPersistTimer: ReturnType<typeof setTimeout> | null = null;
let backtestFlushListenersAttached = false;
let dailySyncRegistered = false;
let dailyStatsLoadPromise: Promise<void> | null = null;

function encodeCompactBacktestHistory(list: GameResult[]): string {
  const capped = (list || []).slice(0, 20000);
  const chars: string[] = new Array(capped.length);
  const timestamps: number[] = new Array(capped.length);
  const fallbackNow = Date.now();
  for (let i = 0; i < capped.length; i++) {
    const item = capped[i];
    const raw = String(item?.result || 'P').toUpperCase();
    chars[i] = raw === 'B' || raw === 'BANKER' ? 'B' : (raw === 'T' || raw === 'TIE' || raw === 'TIER' ? 'T' : 'P');
    timestamps[i] = Number(item?.timestamp) || fallbackNow;
  }
  return JSON.stringify({ v: 1, o: chars.join(''), t: timestamps });
}

function flushBacktestHistoryPersist(): void {
  if (backtestPersistTimer) {
    clearTimeout(backtestPersistTimer);
    backtestPersistTimer = null;
  }
  if (!pendingBacktestPersistList) return;
  const listToPersist = pendingBacktestPersistList;
  pendingBacktestPersistList = null;
  if (listToPersist.length === 0) {
    safeStorage.removeItem(BACKTEST_HISTORY_STORAGE_KEY);
    return;
  }
  safeStorage.setItem(BACKTEST_HISTORY_STORAGE_KEY, encodeCompactBacktestHistory(listToPersist));
}

function ensureBacktestFlushListeners(): void {
  if (backtestFlushListenersAttached || typeof window === 'undefined') return;
  backtestFlushListenersAttached = true;
  window.addEventListener('pagehide', flushBacktestHistoryPersist);
  window.addEventListener('beforeunload', flushBacktestHistoryPersist);
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        flushBacktestHistoryPersist();
      }
    });
  }
}

function schedulePersistBacktestHistoryBaccarat(list: GameResult[]): void {
  pendingBacktestPersistList = list;
  if (typeof window === 'undefined') {
    flushBacktestHistoryPersist();
    return;
  }
  ensureBacktestFlushListeners();
  if (backtestPersistTimer) clearTimeout(backtestPersistTimer);
  backtestPersistTimer = setTimeout(flushBacktestHistoryPersist, 400);
}

function loadPersistedBacktestHistoryBaccarat(): GameResult[] | null {
  try {
    const raw = safeStorage.getItem(BACKTEST_HISTORY_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && typeof parsed.o === 'string') {
      const outcomes = parsed.o as string;
      const timestamps: number[] = Array.isArray(parsed.t) ? parsed.t : [];
      const len = Math.min(20000, outcomes.length);
      const now = Date.now();
      const restored: GameResult[] = new Array(len);
      for (let i = 0; i < len; i++) {
        const ch = outcomes[i];
        const ts = Number.isFinite(Number(timestamps[i])) ? Number(timestamps[i]) : now - i * 1000;
        restored[i] = {
          id: `bt-${i}-${ts}`,
          gameType: GameType.BACCARAT,
          result: ch === 'B' ? 'B' : ch === 'T' ? 'T' : 'P',
          timestamp: ts,
          sessionId: 'persisted-backtest',
          metadata: {}
        } as GameResult;
      }
      return restored;
    }
    if (Array.isArray(parsed)) {
      return parsed.slice(0, 20000);
    }
  } catch {
    // Ignore parse error and fall back to legacy store key
  }
  return null;
}

function normalizeBaccaratChar(raw: any): 'P' | 'B' | 'T' {
  const s = String(raw || '').toUpperCase().trim();
  if (s === 'B' || s === 'BANKER' || s === 'BANCA' || s === 'BANQUEIRO') return 'B';
  if (s === 'T' || s === 'TIE' || s === 'TIER' || s === 'EMPATE' || s === 'E') return 'T';
  return 'P';
}

// Helper function to merge results, prevent duplicates and ensure chronological order (newest first)
function mergeAndValidateResults(
  currentResults: GameResult[] | undefined | null,
  newResults: GameResult[] | undefined | null,
  limit: number
): GameResult[] {
  const safeCurrent = Array.isArray(currentResults) ? currentResults : [];
  const safeNew = Array.isArray(newResults) ? newResults : [];
  const combined = [...safeNew, ...safeCurrent];

  const seenIds = new Set<string>();
  const uniqueResults: GameResult[] = [];

  for (const item of combined) {
    let itemId = item.id;
    if (!itemId) {
      itemId = `gen-${Math.random().toString(36).substr(2, 9)}`;
    }
    if (!seenIds.has(itemId)) {
      seenIds.add(itemId);
      uniqueResults.push({
        ...item,
        id: itemId
      });
    }
  }

  uniqueResults.sort((a, b) => b.timestamp - a.timestamp);
  return uniqueResults.slice(0, limit);
}

interface AppState {
  currentSession: Session | null;
  history: GameResult[];
  historyRoulette: GameResult[];
  historyBaccarat: GameResult[];
  backtestHistoryRoulette: GameResult[];
  backtestHistoryBaccarat: GameResult[];
  bankroll: Bankroll & { 
    management: ManagementConfig;
  };
  bankrollRoulette: Bankroll & { 
    management: ManagementConfig;
  };
  bankrollBaccarat: Bankroll & { 
    management: ManagementConfig;
  };
  strategies: Strategy[];
  strategiesRoulette: Strategy[];
  strategiesBaccarat: Strategy[];
  deletedSystemStrategyIds?: string[];
  gameType: GameType;
  isLoading: boolean;
  editingStrategyId: string | null;
  settings: {
    currency: string;
    language: string;
    notifications: boolean;
    compactMode: boolean;
    autoReset: boolean;
    backtestLimit: number;
    backtestLimitRoulette: number;
    backtestLimitBaccarat: number;
    heatmapSoundAlerts?: boolean;
    autoPauseEnabled?: boolean;
    autoPauseStopWin?: boolean;
    autoPauseStopLoss?: boolean;
    defaultBacktestInstant?: boolean;
    globalBacktestGaleLimit?: number;
    extremeNightMode?: boolean;
    allNotificationsEnabled?: boolean;
    stopVisualAlertsEnabled?: boolean;
    fontSizeScale?: 'small' | 'normal' | 'large' | 'xlarge';
    sniperModeEnabled?: boolean;
    entropyFilterEnabled?: boolean;
    strategyMinWinRate?: number;
    strategyMinSamples?: number;
    adaptiveSensitivity?: AdaptiveSensitivity;
    autoEvolutionEnabled?: boolean;
    autoBestManagementMode?: boolean;
    smartAdaptive3to6Enabled?: boolean;
    autoManagementEvolutionEnabled?: boolean;
    hybridPositiveModesEnabled?: boolean;
  };
  evolvedManagementModes: EvolvedManagementMode[];
  managementEvolutionLogs: ManagementEvolutionLog[];
  setEvolvedManagementModes: (modes: EvolvedManagementMode[], logs?: ManagementEvolutionLog[]) => void;
  deleteEvolvedManagementMode: (id: string) => void;
  rankedBestManagement: {
    mode: ManagementMode;
    label: string;
    score: number;
    positiveRate: number;
    stopLossRate: number;
    winRate10: number;
    sourceLabel: string;
    historyCount: number;
    evolvedModeId?: string;
    evolvedModeName?: string;
    evolvedManagementDna?: EvolvedManagementDNA;
    topModes?: Array<{
      mode: ManagementMode;
      label: string;
      score: number;
      avgProfit?: number;
      recentAvgProfit?: number;
      recentScore?: number;
      positiveRate?: number;
      stopLossRate?: number;
      winRate10?: number;
      evolvedModeId?: string;
      evolvedModeName?: string;
      evolvedManagementDna?: EvolvedManagementDNA;
    }>;
  } | null;
  setRankedBestManagement: (ranked: AppState['rankedBestManagement']) => void;
  
  isSimulationMode: boolean;
  simulationBankrollRoulette: Bankroll & { 
    management: ManagementConfig;
  };
  simulationBankrollBaccarat: Bankroll & { 
    management: ManagementConfig;
  };
  simulationHistoryRoulette: GameResult[];
  simulationHistoryBaccarat: GameResult[];
  toggleSimulationMode: (enabled?: boolean) => void;
  resetSimulationBankroll: (gameType?: GameType) => void;
  resetSimulationHistory: (gameType?: GameType) => void;

  // Actions
  setGameType: (type: GameType) => void;
  setEditingStrategyId: (id: string | null) => void;
  addResult: (result: GameResult, options?: { bankrollBalance?: number }) => void;
  removeLastResult: (explicitGameType?: GameType) => void;
  removeLastBacktestResult: () => { resultChar: 'P' | 'B' | 'T'; remainingCount: number } | null;
  resetHistory: (type: GameType) => void;
  resetBacktestHistory: (type: GameType | 'all') => void;
  resetSession: () => void;
  updateBankroll: (update: Partial<AppState['bankroll']>, explicitGameType?: GameType) => void;
  updateSettings: (update: Partial<AppState['settings']>) => void;
  setBacktestLimit: (gameType: GameType, limit: number) => void;
  startSession: (balance: number) => void;
  endSession: () => void;
  addStrategy: (strategy: Strategy) => void;
  updateStrategy: (id: string, update: Partial<Strategy>) => void;
  bulkUpdateStrategies: (updates: Array<{ id: string; update: Partial<Strategy> }>) => void;
  applyCalibratedStrategies: (nextStrategies: Strategy[]) => void;
  deleteStrategy: (id: string) => void;
  purgeUnderperformingStrategies: (minWinRate?: number, minEntries?: number) => void;
  deleteAllCustomStrategies: (gameType?: GameType) => void;
  restoreDefaultStrategies: () => void;
  toggleStrategy: (id: string) => void;
  seedHistory: (type: GameType, count: number) => void;
  seedBulkHistory: (rouletteResults: GameResult[], baccaratResults: GameResult[]) => void;
  seedGameHistory: (gameType: GameType, results: GameResult[]) => void;
  seedBacktestHistory: (results: GameResult[]) => void;
  compactHistory: () => void;
  
  // Daily stats history integration
  activeOperationalDateRoulette: string;
  activeOperationalDateBaccarat: string;
  dailyHistory: DailyStatsRecord[];
  loadDailyStats: () => Promise<void>;
  closeOperationalDay: (gameType: GameType, notes?: string, options?: { onlyBeforeDate?: string }) => Promise<void>;
  checkAndTriggerAutoDayTransition: (gameType: GameType) => Promise<void>;
  saveDailyStatsRecord: (record: DailyStatsRecord) => Promise<void>;
  deleteDailyStatsRecord: (recordId: string) => Promise<void>;
  clearDailyHistory: () => Promise<void>;
  masterReset: () => Promise<void>;
}

const defaultBaccaratManagement: ManagementConfig = {
  mode: ManagementMode.MARTINGALE,
  profile: RiskProfile.MODERATE,
  initialBet: 1,
  levels: 10,
  targetProfit: 50,
  stopLoss: 2047,
  gameTarget: GameType.BACCARAT,
  coverZero: false,
  coverTie: false,
  minBet: 1.00,
  maxBet: 999999999,
  minChip: 1.00,
  unitsTier: 1.0,
  initialBalance: 1000,
  hybridPositiveEnabled: true
};

const defaultComputedStopLoss = calculateCumulativeGaleLoss(defaultBaccaratManagement, 1000, 1);

const defaultBankrollBaccarat = {
  balance: 1000,
  initialBalance: 1000,
  currency: 'BRL',
  profit: 0,
  drawdown: 0,
  drawdownLimit: 20,
  stopWin: 50,
  stopLoss: defaultComputedStopLoss,
  isCustomStopLoss: false,
  maxDailyRounds: 0,
  management: {
    ...defaultBaccaratManagement,
    stopLoss: defaultComputedStopLoss
  }
};

const defaultStrategiesBaccarat: Strategy[] = [
  {
    id: 'system-baccarat-trends',
    name: 'Análise de Tendência Quente/Fria (Baccarat)',
    gameType: GameType.BACCARAT,
    isActive: true,
    rules: { bets: [] },
    isSystem: true,
    performance: { winRate: 0, totalEntries: 0, wins: 0, losses: 0, roi: 0, maxDrawdown: 0 }
  },
  {
    id: 'system-baccarat-probability',
    name: 'Análise de Probabilidades (Baccarat)',
    gameType: GameType.BACCARAT,
    isActive: true,
    rules: { bets: [] },
    isSystem: true,
    performance: { winRate: 0, totalEntries: 0, wins: 0, losses: 0, roi: 0, maxDrawdown: 0 }
  },
  {
    id: 'system-baccarat-historical-base',
    name: 'Base Histórica de Reconhecimento (Baccarat)',
    gameType: GameType.BACCARAT,
    isActive: true,
    rules: { bets: [] },
    isSystem: true,
    performance: { winRate: 0, totalEntries: 0, wins: 0, losses: 0, roi: 0, maxDrawdown: 0 }
  },
  {
    id: 'system-baccarat-delay',
    name: 'Análise de Frequência e Assertividade (Baccarat)',
    gameType: GameType.BACCARAT,
    isActive: true,
    rules: { bets: [] },
    isSystem: true,
    performance: { winRate: 0, totalEntries: 0, wins: 0, losses: 0, roi: 0, maxDrawdown: 0 }
  }
];

export const useAppStore = create<AppState>()(
  persist(
    (set, get) => ({
      activeOperationalDateRoulette: new Date().toLocaleDateString('sv-SE'),
      activeOperationalDateBaccarat: new Date().toLocaleDateString('sv-SE'),
      dailyHistory: [],
      currentSession: null,
      history: [],
      historyRoulette: [],
      historyBaccarat: [],
      backtestHistoryRoulette: [],
      backtestHistoryBaccarat: [],
      bankrollRoulette: { ...defaultBankrollBaccarat, management: { ...defaultBankrollBaccarat.management, gameTarget: GameType.ROULETTE } },
      bankrollBaccarat: defaultBankrollBaccarat,
      bankroll: defaultBankrollBaccarat,
      
      // Simulation / Training Mode State
      isSimulationMode: false,
      simulationBankrollRoulette: { ...defaultBankrollBaccarat, management: { ...defaultBankrollBaccarat.management, gameTarget: GameType.ROULETTE } },
      simulationBankrollBaccarat: { ...defaultBankrollBaccarat },
      simulationHistoryRoulette: [],
      simulationHistoryBaccarat: [],

      strategiesRoulette: [],
      strategiesBaccarat: defaultStrategiesBaccarat,
      strategies: defaultStrategiesBaccarat,
      deletedSystemStrategyIds: [],
      gameType: GameType.BACCARAT,
      isLoading: false,
      editingStrategyId: null,
      settings: {
        currency: 'BRL',
        language: 'pt-BR',
        notifications: true,
        compactMode: false,
        autoReset: false,
        backtestLimit: 20000,
        backtestLimitRoulette: 20000,
        backtestLimitBaccarat: 20000,
        heatmapSoundAlerts: true,
        autoPauseEnabled: false,
        autoPauseStopWin: false,
        autoPauseStopLoss: false,
        defaultBacktestInstant: false,
        globalBacktestGaleLimit: 2,
        extremeNightMode: false,
        allNotificationsEnabled: true,
        stopVisualAlertsEnabled: true,
        fontSizeScale: 'large',
        sniperModeEnabled: true,
        entropyFilterEnabled: true,
        strategyMinWinRate: 70,
        strategyMinSamples: 1,
        adaptiveSensitivity: 'auto',
        autoEvolutionEnabled: true,
        autoBestManagementMode: false,
        smartAdaptive3to6Enabled: true,
        autoManagementEvolutionEnabled: true,
        hybridPositiveModesEnabled: true,
      },
      evolvedManagementModes: [],
      managementEvolutionLogs: [],
      setEvolvedManagementModes: (modes, logs) => set((state) => ({
        evolvedManagementModes: Array.isArray(modes) ? modes : state.evolvedManagementModes,
        managementEvolutionLogs: Array.isArray(logs) && logs.length > 0
          ? [...logs, ...(state.managementEvolutionLogs || [])].slice(0, 25)
          : state.managementEvolutionLogs
      })),
      deleteEvolvedManagementMode: (id) => set((state) => {
        const nextModes = (state.evolvedManagementModes || []).filter((m) => m.id !== id);
        const clearDnaIfActive = (br: typeof defaultBankrollBaccarat) =>
          br?.management?.evolvedModeId === id
            ? {
                ...br,
                management: {
                  ...br.management,
                  evolvedModeId: undefined,
                  evolvedModeName: undefined,
                  evolvedManagementDna: undefined
                }
              }
            : br;
        const nextBankrollBaccarat = clearDnaIfActive(state.bankrollBaccarat);
        const nextSimBankrollBaccarat = clearDnaIfActive(state.simulationBankrollBaccarat);
        return {
          evolvedManagementModes: nextModes,
          bankrollBaccarat: nextBankrollBaccarat,
          simulationBankrollBaccarat: nextSimBankrollBaccarat,
          bankroll: state.isSimulationMode ? nextSimBankrollBaccarat : nextBankrollBaccarat
        };
      }),
      rankedBestManagement: null,
      setRankedBestManagement: (ranked) => set({ rankedBestManagement: ranked }),

      toggleSimulationMode: (enabled) => set((state) => {
        const simBankrollKey = 'simulationBankrollBaccarat';
        const simHistKey = 'simulationHistoryBaccarat';

        const nextIsSimulationMode = enabled !== undefined ? enabled : !state.isSimulationMode;

        return {
          isSimulationMode: nextIsSimulationMode,
          bankroll: nextIsSimulationMode ? (state[simBankrollKey] || defaultBankrollBaccarat) : state.bankrollBaccarat,
          history: nextIsSimulationMode ? (state[simHistKey] || []) : state.historyBaccarat,
          strategies: state.strategiesBaccarat
        };
      }),

      resetSimulationBankroll: () => set((state) => {
        const simBankrollKey = 'simulationBankrollBaccarat';
        const currentSim = state[simBankrollKey] || defaultBankrollBaccarat;

        const autoStopLoss = currentSim.management
          ? calculateCumulativeGaleLoss(currentSim.management, currentSim.initialBalance, 1)
          : (currentSim.stopLoss || 2047);

        const stopLossToUse = currentSim.isCustomStopLoss && currentSim.stopLoss
          ? currentSim.stopLoss
          : autoStopLoss;

        const resetBankroll = {
          ...currentSim,
          balance: currentSim.initialBalance,
          profit: 0,
          drawdown: 0,
          stopLoss: stopLossToUse,
          management: {
            ...currentSim.management,
            initialBalance: currentSim.initialBalance,
            stopLoss: stopLossToUse
          }
        };

        return {
          [simBankrollKey]: resetBankroll,
          ...(state.isSimulationMode ? { bankroll: resetBankroll } : {})
        };
      }),

      resetSimulationHistory: () => set((state) => {
        const simHistKey = 'simulationHistoryBaccarat';
        const simBankrollKey = 'simulationBankrollBaccarat';
        const currentSim = state[simBankrollKey] || defaultBankrollBaccarat;

        const autoStopLoss = currentSim.management
          ? calculateCumulativeGaleLoss(currentSim.management, currentSim.initialBalance, 1)
          : (currentSim.stopLoss || 2047);

        const stopLossToUse = currentSim.isCustomStopLoss && currentSim.stopLoss
          ? currentSim.stopLoss
          : autoStopLoss;

        const resetBankroll = {
          ...currentSim,
          balance: currentSim.initialBalance,
          profit: 0,
          drawdown: 0,
          stopLoss: stopLossToUse,
          management: {
            ...currentSim.management,
            initialBalance: currentSim.initialBalance,
            stopLoss: stopLossToUse,
            cycleResetAfterRoundId: undefined,
            cycleResetTimestamp: undefined,
            progressionCarryOver: undefined
          }
        };

        return {
          [simHistKey]: [],
          [simBankrollKey]: resetBankroll,
          ...(state.isSimulationMode ? { history: [], bankroll: resetBankroll } : {})
        };
      }),

      setGameType: () => {}, // Always Baccarat, so noop
      
      setEditingStrategyId: (id) => set({ editingStrategyId: id }),

      addResult: (result, options) => {
        set((state) => {
          const isSim = state.isSimulationMode || result.isSimulation;

          if (isSim) {
            const simHistKey = 'simulationHistoryBaccarat';
            const simBankrollKey = 'simulationBankrollBaccarat';
            const currentSimBankroll = state[simBankrollKey] || defaultBankrollBaccarat;

            const taggedResult = { ...result, isSimulation: true };
            const newSimHistory = mergeAndValidateResults(state[simHistKey] || [], [taggedResult], 20000);
            const newBalance = currentSimBankroll.balance + (result.profit || 0);
            const newProfit = (currentSimBankroll.profit || 0) + (result.profit || 0);

            const newSimBankroll = {
              ...currentSimBankroll,
              balance: newBalance,
              profit: newProfit
            };

            return {
              [simHistKey]: newSimHistory,
              [simBankrollKey]: newSimBankroll,
              ...(state.isSimulationMode ? { 
                history: newSimHistory, 
                bankroll: newSimBankroll
              } : {})
            };
          }

          const historyKey = 'historyBaccarat';
          const backtestKey = 'backtestHistoryBaccarat';
          const limit = 20000;

          const existingHist = state[historyKey] || [];
          const existingBt = state[backtestKey] || [];
          const latestTs = Math.max(
            existingHist[0]?.timestamp || 0,
            existingBt[0]?.timestamp || 0
          );
          const safeTs = Math.max(result.timestamp || Date.now(), latestTs + 1);
          const orderedResult: GameResult = {
            ...result,
            id: result.id || `live-${safeTs}-${Math.random().toString(36).substring(2, 7)}`,
            timestamp: safeTs
          };

          const newGameHistory = existingHist.length === 0 || (orderedResult.timestamp > existingHist[0].timestamp && orderedResult.id !== existingHist[0].id)
            ? [orderedResult, ...existingHist].slice(0, limit)
            : mergeAndValidateResults(existingHist, [orderedResult], limit);
          const newBacktestHistory = existingBt.length === 0 || (orderedResult.timestamp > existingBt[0].timestamp && orderedResult.id !== existingBt[0].id)
            ? [orderedResult, ...existingBt].slice(0, limit)
            : mergeAndValidateResults(existingBt, [orderedResult], limit);

          let bankrollUpdate: Record<string, any> = {};
          if (options?.bankrollBalance !== undefined) {
            const currentBankroll = state.bankrollBaccarat || defaultBankrollBaccarat;
            const nextBankroll = {
              ...currentBankroll,
              balance: options.bankrollBalance
            };
            bankrollUpdate = {
              bankrollBaccarat: nextBankroll,
              bankroll: nextBankroll
            };
          }
          
          return { 
            [historyKey]: newGameHistory,
            [backtestKey]: newBacktestHistory,
            history: !state.isSimulationMode ? newGameHistory : state.history,
            ...bankrollUpdate
          };
        });
      },
      
      removeLastResult: () => {
        const state = get();
        const sanitizeBankrollAfterRemoval = (
          currBankroll: typeof defaultBankrollBaccarat,
          removedRound: GameResult | undefined,
          remainingHistory: GameResult[]
        ) => {
          const subProfit = removedRound ? (removedRound.profit || 0) : 0;
          const nextBalance = Number((currBankroll.balance - subProfit).toFixed(2));
          const nextProfit = remainingHistory.length === 0
            ? 0
            : Number(((currBankroll.profit || 0) - subProfit).toFixed(2));
          const mgmt = currBankroll.management;
          if (!mgmt) {
            return {
              ...currBankroll,
              balance: nextBalance,
              profit: nextProfit,
              ...(remainingHistory.length === 0 ? { drawdown: 0 } : {})
            };
          }

          let nextMgmt = mgmt;
          const remainingIds = new Set(remainingHistory.map((h) => h.id));
          const removedTs = Number(removedRound?.timestamp || 0);

          if (remainingHistory.length === 0) {
            nextMgmt = {
              ...mgmt,
              progressionCarryOver: undefined,
              cycleResetAfterRoundId: undefined,
              cycleResetTimestamp: undefined,
              oscarCycleResetTimestamps: undefined
            };
          } else {
            const carry = mgmt.progressionCarryOver;
            const carryOrphaned = Boolean(
              carry &&
              (
                (carry.afterRoundId && !remainingIds.has(carry.afterRoundId)) ||
                (!carry.afterRoundId && removedTs > 0 && Number(carry.afterTimestamp || 0) >= removedTs)
              )
            );
            const resetOrphaned = Boolean(
              (mgmt.cycleResetAfterRoundId && !remainingIds.has(mgmt.cycleResetAfterRoundId)) ||
              (!mgmt.cycleResetAfterRoundId && removedTs > 0 && Number(mgmt.cycleResetTimestamp || 0) >= removedTs)
            );
            const nextOscarResets = Array.isArray(mgmt.oscarCycleResetTimestamps) && removedTs > 0
              ? mgmt.oscarCycleResetTimestamps.filter((ts) => Number(ts) < removedTs)
              : mgmt.oscarCycleResetTimestamps;
            const oscarChanged =
              Array.isArray(mgmt.oscarCycleResetTimestamps) &&
              Array.isArray(nextOscarResets) &&
              nextOscarResets.length !== mgmt.oscarCycleResetTimestamps.length;

            if (carryOrphaned || resetOrphaned || oscarChanged) {
              nextMgmt = {
                ...mgmt,
                ...(carryOrphaned ? { progressionCarryOver: undefined } : {}),
                ...(resetOrphaned ? { cycleResetAfterRoundId: undefined, cycleResetTimestamp: undefined } : {}),
                ...(oscarChanged ? { oscarCycleResetTimestamps: nextOscarResets && nextOscarResets.length > 0 ? nextOscarResets : undefined } : {})
              };
            }
          }

          return {
            ...currBankroll,
            balance: nextBalance,
            profit: nextProfit,
            ...(remainingHistory.length === 0 ? { drawdown: 0 } : {}),
            management: nextMgmt
          };
        };

        if (state.isSimulationMode) {
          const simHistKey = 'simulationHistoryBaccarat';
          const simBankrollKey = 'simulationBankrollBaccarat';
          const simList = state[simHistKey] || [];
          const currentSimBankroll = state[simBankrollKey] || defaultBankrollBaccarat;
          if (simList.length === 0) {
            if (currentSimBankroll.management?.progressionCarryOver || currentSimBankroll.management?.cycleResetAfterRoundId) {
              const cleaned = sanitizeBankrollAfterRemoval(currentSimBankroll, undefined, []);
              set({ [simBankrollKey]: cleaned, bankroll: cleaned });
            }
            return;
          }
          const lastRes = simList[0];
          const newSimList = simList.slice(1);
          const newSimBankroll = sanitizeBankrollAfterRemoval(currentSimBankroll, lastRes, newSimList);

          set({
            [simHistKey]: newSimList,
            [simBankrollKey]: newSimBankroll,
            history: newSimList,
            bankroll: newSimBankroll
          });

          return;
        }

        const historyKey = 'historyBaccarat';
        const backtestKey = 'backtestHistoryBaccarat';
        const currentHistory = state[historyKey] || [];
        const currentBankrollKey = 'bankrollBaccarat';
        const currentBankroll = state[currentBankrollKey] || defaultBankrollBaccarat;

        // If Mesa Baccarat has no rounds in the current session, clear any orphaned progression state without touching 18 Modos IA history
        if (currentHistory.length === 0) {
          if (currentBankroll.management?.progressionCarryOver || currentBankroll.management?.cycleResetAfterRoundId) {
            const cleaned = sanitizeBankrollAfterRemoval(currentBankroll, undefined, []);
            set({ [currentBankrollKey]: cleaned, bankroll: cleaned });
          }
          return;
        }
        
        const lastResult = currentHistory[0];
        const newHistoryList = currentHistory.slice(1);
        const newBankroll = sanitizeBankrollAfterRemoval(currentBankroll, lastResult, newHistoryList);

        const currentBacktestList = state[backtestKey] || [];
        const lastOutcomeChar = normalizeBaccaratChar(lastResult.result);

        let removeIdx = currentBacktestList.findIndex(item => item.id === lastResult.id);
        if (removeIdx === -1) {
          removeIdx = currentBacktestList.findIndex(
            item => item.timestamp === lastResult.timestamp && normalizeBaccaratChar(item.result) === lastOutcomeChar
          );
        }
        if (removeIdx === -1 && currentBacktestList.length > 0 && normalizeBaccaratChar(currentBacktestList[0].result) === lastOutcomeChar) {
          removeIdx = 0;
        }

        const newBacktestList = removeIdx >= 0
          ? [...currentBacktestList.slice(0, removeIdx), ...currentBacktestList.slice(removeIdx + 1)]
          : currentBacktestList;

        set({
          [historyKey]: newHistoryList,
          [backtestKey]: newBacktestList,
          [currentBankrollKey]: newBankroll,
          history: newHistoryList,
          bankroll: newBankroll
        });
      },

      removeLastBacktestResult: () => {
        const state = get();
        const backtestKey = 'backtestHistoryBaccarat';
        const historyKey = 'historyBaccarat';
        const currentBacktestList = state[backtestKey] || [];
        if (currentBacktestList.length === 0) {
          return null;
        }

        // Locate the newest round (highest timestamp; normally index 0)
        let newestIdx = 0;
        let maxTs = Number(currentBacktestList[0]?.timestamp) || 0;
        for (let i = 1; i < currentBacktestList.length; i++) {
          const ts = Number(currentBacktestList[i]?.timestamp) || 0;
          if (ts > maxTs) {
            maxTs = ts;
            newestIdx = i;
          }
        }

        const targetItem = currentBacktestList[newestIdx];
        const targetChar = normalizeBaccaratChar(targetItem?.result);
        const newBacktestList = [
          ...currentBacktestList.slice(0, newestIdx),
          ...currentBacktestList.slice(newestIdx + 1)
        ];

        // If the exact round is also present on the active table, keep both in sync
        const currentHistory = state[historyKey] || [];
        let historyUpdate: Record<string, any> = {};
        if (currentHistory.length > 0 && targetItem) {
          const matchIdx = currentHistory.findIndex(
            (item) =>
              item.id === targetItem.id ||
              (item.timestamp === targetItem.timestamp && normalizeBaccaratChar(item.result) === targetChar)
          );
          if (matchIdx >= 0) {
            const matched = currentHistory[matchIdx];
            const profitToSubtract = matched?.profit || 0;
            const newHistoryList = [
              ...currentHistory.slice(0, matchIdx),
              ...currentHistory.slice(matchIdx + 1)
            ];
            const currentBankroll = state.bankrollBaccarat || defaultBankrollBaccarat;
            const remainingIds = new Set(newHistoryList.map((h) => h.id));
            const currMgmt = currentBankroll.management;
            const shouldClearCarry = Boolean(
              currMgmt?.progressionCarryOver &&
              (newHistoryList.length === 0 || (currMgmt.progressionCarryOver.afterRoundId && !remainingIds.has(currMgmt.progressionCarryOver.afterRoundId)))
            );
            const shouldClearReset = Boolean(
              currMgmt?.cycleResetAfterRoundId &&
              (newHistoryList.length === 0 || !remainingIds.has(currMgmt.cycleResetAfterRoundId))
            );
            const newBankroll = (profitToSubtract !== 0 || newHistoryList.length === 0 || shouldClearCarry || shouldClearReset)
              ? {
                  ...currentBankroll,
                  balance: Number((currentBankroll.balance - profitToSubtract).toFixed(2)),
                  profit: newHistoryList.length === 0 ? 0 : Number(((currentBankroll.profit || 0) - profitToSubtract).toFixed(2)),
                  ...(newHistoryList.length === 0 ? { drawdown: 0 } : {}),
                  management: currMgmt
                    ? {
                        ...currMgmt,
                        ...(shouldClearCarry || newHistoryList.length === 0 ? { progressionCarryOver: undefined } : {}),
                        ...(shouldClearReset || newHistoryList.length === 0 ? { cycleResetAfterRoundId: undefined, cycleResetTimestamp: undefined } : {}),
                        ...(newHistoryList.length === 0 ? { oscarCycleResetTimestamps: undefined } : {})
                      }
                    : currMgmt
                }
              : currentBankroll;
            historyUpdate = {
              [historyKey]: newHistoryList,
              bankrollBaccarat: newBankroll,
              ...(!state.isSimulationMode ? { history: newHistoryList, bankroll: newBankroll } : {})
            };
          }
        }

        set({
          [backtestKey]: newBacktestList,
          ...historyUpdate
        });

        // Persist updated backtest history immediately so reloads keep the deletion
        cachedBacktestSourceRef = newBacktestList;
        pendingBacktestPersistList = newBacktestList;
        flushBacktestHistoryPersist();

        return {
          resultChar: targetChar,
          remainingCount: newBacktestList.length
        };
      },
      
      resetHistory: () => set((state) => {
        if (miningTimeoutBaccarat) {
          clearTimeout(miningTimeoutBaccarat);
          miningTimeoutBaccarat = null;
        }
        if (state.isSimulationMode) {
          const simHistKey = 'simulationHistoryBaccarat';
          const simBankrollKey = 'simulationBankrollBaccarat';
          const currentSim = state[simBankrollKey] || defaultBankrollBaccarat;

          const preservedSimBalance = safeRoundMoney(
            Math.max(0, Number.isFinite(Number(currentSim.balance)) ? Number(currentSim.balance) : Number(currentSim.initialBalance || 100))
          );
          const simRefBalance = preservedSimBalance > 0 ? preservedSimBalance : (currentSim.initialBalance || 100);
          const simAutoLevels = currentSim.management
            ? calculateMaxLevelsForBankrollShare(currentSim.management, simRefBalance, 0.5, 1)
            : (currentSim.management?.levels ?? 3);
          const simNextMgmt = currentSim.management
            ? {
                ...currentSim.management,
                levels: simAutoLevels,
                initialBalance: preservedSimBalance,
                oscarCycleResetTimestamps: undefined,
                cycleResetAfterRoundId: undefined,
                cycleResetTimestamp: undefined,
                progressionCarryOver: undefined
              }
            : currentSim.management;

          const autoStopLoss = simNextMgmt
            ? calculateCumulativeGaleLoss(simNextMgmt, simRefBalance, 1)
            : (currentSim.stopLoss || 2047);

          const stopLossToUse = currentSim.isCustomStopLoss && currentSim.stopLoss
            ? currentSim.stopLoss
            : autoStopLoss;

          const updatedSim = {
            ...currentSim,
            initialBalance: preservedSimBalance,
            balance: preservedSimBalance,
            profit: 0,
            drawdown: 0,
            stopLoss: stopLossToUse,
            management: {
              ...simNextMgmt,
              stopLoss: stopLossToUse
            }
          };

          const preservedBaccaratStrategies = state.strategiesBaccarat || [];

          return {
            [simHistKey]: [],
            [simBankrollKey]: updatedSim,
            strategiesBaccarat: preservedBaccaratStrategies,
            history: [],
            bankroll: updatedSim,
            strategies: preservedBaccaratStrategies
          };
        }

        const historyKey = 'historyBaccarat';
        const currentBankrollKey = 'bankrollBaccarat';
        const currentBankroll = state[currentBankrollKey] || state.bankroll;
        const currentOps = state[historyKey] || [];
        const hasExecutedOps = currentOps.some(
          (op) => op.isWin !== undefined || Math.abs(op.profit || 0) > 0.001
        );

        let nextDailyHistory = state.dailyHistory || [];
        if (hasExecutedOps) {
          const localRecords = dailyStatsService.getLocalDailyStatsSync();
          const mergedMap = new Map<string, DailyStatsRecord>();
          for (const rec of localRecords) {
            if (rec?.id) mergedMap.set(rec.id, rec);
          }
          for (const rec of nextDailyHistory) {
            if (rec?.id && !mergedMap.has(rec.id)) {
              mergedMap.set(rec.id, rec);
            }
          }
          const existingAll = Array.from(mergedMap.values());
          const existingBaccarat = existingAll.filter((r) => r.gameType === GameType.BACCARAT);
          const maxOpNumber = existingBaccarat.reduce((max, r) => Math.max(max, r.operationNumber || 0), 0);
          const operationNumber = Math.max(existingBaccarat.length, maxOpNumber) + 1;
          const recordDate = state.activeOperationalDateBaccarat || new Date().toLocaleDateString('sv-SE');

          const calculated = dailyStatsService.calculateDailyStats(
            recordDate,
            GameType.BACCARAT,
            currentOps,
            currentBankroll.initialBalance,
            currentBankroll.balance,
            'Sessão encerrada ao resetar rodadas.',
            currentBankroll.management?.levels ?? 3,
            operationNumber
          );

          void dailyStatsService.saveDailyStats(calculated);
          mergedMap.set(calculated.id, calculated);
          nextDailyHistory = Array.from(mergedMap.values()).sort((a, b) => {
            const dateCompare = b.date.localeCompare(a.date);
            if (dateCompare !== 0) return dateCompare;
            return (b.operationNumber || 0) - (a.operationNumber || 0);
          });
        }

        const preservedBalance = safeRoundMoney(
          Math.max(0, Number.isFinite(Number(currentBankroll.balance)) ? Number(currentBankroll.balance) : Number(currentBankroll.initialBalance || 100))
        );
        const refBalance = preservedBalance > 0 ? preservedBalance : (currentBankroll.initialBalance || 100);
        const nextAutoLevels = currentBankroll.management
          ? calculateMaxLevelsForBankrollShare(currentBankroll.management, refBalance, 0.5, 1)
          : (currentBankroll.management?.levels ?? 3);
        const nextMgmt = currentBankroll.management
          ? {
              ...currentBankroll.management,
              levels: nextAutoLevels,
              initialBalance: preservedBalance,
              oscarCycleResetTimestamps: undefined,
              cycleResetAfterRoundId: undefined,
              cycleResetTimestamp: undefined,
              progressionCarryOver: undefined
            }
          : currentBankroll.management;

        const autoStopLoss = nextMgmt
          ? calculateCumulativeGaleLoss(nextMgmt, refBalance, 1)
          : (currentBankroll.stopLoss || 2047);

        const stopLossToUse = currentBankroll.isCustomStopLoss && currentBankroll.stopLoss
          ? currentBankroll.stopLoss
          : autoStopLoss;

        const updatedBankroll = {
          ...currentBankroll,
          initialBalance: preservedBalance,
          balance: preservedBalance,
          profit: 0,
          drawdown: 0,
          stopLoss: stopLossToUse,
          management: {
            ...nextMgmt,
            stopLoss: stopLossToUse
          }
        };

        const strategiesKey = 'strategiesBaccarat';
        const updatedStrategies = state[strategiesKey];

        return { 
          [historyKey]: [],
          [strategiesKey]: updatedStrategies,
          [currentBankrollKey]: updatedBankroll,
          history: [], 
          bankroll: updatedBankroll,
          strategies: updatedStrategies,
          dailyHistory: nextDailyHistory
        };
      }),

      resetBacktestHistory: (type) => {
        if (backtestPersistTimer) {
          clearTimeout(backtestPersistTimer);
          backtestPersistTimer = null;
        }
        pendingBacktestPersistList = null;
        cachedBacktestSourceRef = [];
        safeStorage.removeItem(BACKTEST_HISTORY_STORAGE_KEY);

        set((state) => {
          if (type === 'all') {
            const updatedBankrollBaccarat = {
              ...state.bankrollBaccarat,
              balance: state.bankrollBaccarat.initialBalance,
              profit: 0,
              drawdown: 0
            };
            const resetStrategiesBaccarat = state.strategiesBaccarat || [];

            return {
              backtestHistoryRoulette: [],
              backtestHistoryBaccarat: [],
              bankrollRoulette: { ...updatedBankrollBaccarat, management: { ...updatedBankrollBaccarat.management, gameTarget: GameType.ROULETTE } },
              bankrollBaccarat: updatedBankrollBaccarat,
              bankroll: updatedBankrollBaccarat,
              strategiesRoulette: [],
              strategiesBaccarat: resetStrategiesBaccarat,
              strategies: resetStrategiesBaccarat,
              currentSession: null
            };
          }

          // Clear exclusively the 18 Modos IA 20k collector without altering live Mesa Baccarat bankroll or roadmaps
          return {
            backtestHistoryBaccarat: []
          };
        });
      },

      resetSession: () => set((state) => {
        const updatedBankrollBaccarat = {
          ...state.bankrollBaccarat,
          balance: state.bankrollBaccarat.initialBalance,
          profit: 0,
          drawdown: 0,
          management: {
            ...state.bankrollBaccarat.management,
            oscarCycleResetTimestamps: undefined,
            cycleResetAfterRoundId: undefined,
            cycleResetTimestamp: undefined,
            progressionCarryOver: undefined
          }
        };
        const resetStrategiesBaccarat = state.strategiesBaccarat || [];

        return {
          history: [],
          historyRoulette: [],
          historyBaccarat: [],
          backtestHistoryRoulette: [],
          backtestHistoryBaccarat: [],
          bankrollRoulette: { ...updatedBankrollBaccarat, management: { ...updatedBankrollBaccarat.management, gameTarget: GameType.ROULETTE } },
          bankrollBaccarat: updatedBankrollBaccarat,
          bankroll: updatedBankrollBaccarat,
          strategiesRoulette: [],
          strategiesBaccarat: resetStrategiesBaccarat,
          strategies: resetStrategiesBaccarat
        };
      }),
      
      updateBankroll: (update) => set((state) => {
        const syncManagementChips = (
          baseMgmt: any,
          patchMgmt?: any,
          currentBalanceForAutoLevels?: number,
          liveHistory: GameResult[] = []
        ) => {
          const merged = patchMgmt ? { ...(baseMgmt || {}), ...patchMgmt } : { ...(baseMgmt || {}) };
          if (merged.gameTarget === undefined) {
            merged.gameTarget = GameType.BACCARAT;
          }
          const isBaccaratTarget = merged.gameTarget === GameType.BACCARAT;
          if (merged.minBet === undefined || merged.minBet < 1) {
            merged.minBet = 1.00;
          } else if (isBaccaratTarget) {
            merged.minBet = snapBetToRegisteredChips(merged.minBet, {
              isBaccarat: true,
              minChip: 1.00,
              minBet: 1.00,
              rounding: 'nearest'
            });
          }
          if (patchMgmt) {
            if (patchMgmt.minChip !== undefined && patchMgmt.initialBet === undefined) {
              merged.initialBet = patchMgmt.minChip;
            } else if (patchMgmt.initialBet !== undefined && patchMgmt.minChip === undefined) {
              merged.minChip = patchMgmt.initialBet;
            }
          }
          if (isBaccaratTarget) {
            if (merged.minChip !== undefined) {
              merged.minChip = snapBetToRegisteredChips(merged.minChip, {
                isBaccarat: true,
                minChip: 1.00,
                minBet: 1.00,
                rounding: 'nearest'
              });
            }
            if (merged.initialBet !== undefined) {
              merged.initialBet = snapBetToRegisteredChips(merged.initialBet, {
                isBaccarat: true,
                minChip: 1.00,
                minBet: 1.00,
                rounding: 'nearest'
              });
            }
          }
          if (patchMgmt) {
            const hasExplicitDnaPatch =
              Object.prototype.hasOwnProperty.call(patchMgmt, 'evolvedManagementDna') ||
              Object.prototype.hasOwnProperty.call(patchMgmt, 'evolvedModeId');
            if (patchMgmt.mode !== undefined && !hasExplicitDnaPatch && baseMgmt?.evolvedManagementDna) {
              merged.evolvedModeId = undefined;
              merged.evolvedModeName = undefined;
              merged.evolvedManagementDna = undefined;
            }
            const dnaChanged =
              merged.evolvedModeId !== baseMgmt?.evolvedModeId ||
              Boolean(merged.evolvedManagementDna) !== Boolean(baseMgmt?.evolvedManagementDna) ||
              (merged.evolvedManagementDna &&
                baseMgmt?.evolvedManagementDna &&
                JSON.stringify(merged.evolvedManagementDna) !== JSON.stringify(baseMgmt.evolvedManagementDna));
            merged.hybridPositiveEnabled = true;
            if (merged.evolvedManagementDna?.negativeCurve === 'flat_reset') {
              merged.evolvedManagementDna = {
                ...merged.evolvedManagementDna,
                category: 'hybrid',
                negativeCurve: 'surgical_kelly'
              };
            }
            const modeChanged = (patchMgmt.mode !== undefined && patchMgmt.mode !== baseMgmt?.mode) || dnaChanged;
            const levelsExplicitlyChanged = patchMgmt.levels !== undefined && patchMgmt.levels !== baseMgmt?.levels;
            if (modeChanged && !levelsExplicitlyChanged) {
              const targetBalance =
                Number.isFinite(currentBalanceForAutoLevels) && (currentBalanceForAutoLevels as number) > 0
                  ? (currentBalanceForAutoLevels as number)
                  : (merged.initialBalance || 1000);
              merged.levels = calculateMaxLevelsForBankrollShare(merged, targetBalance, 0.5, 1);
            }
            if (modeChanged) {
              const carryOverExplicitlyChanged =
                Object.prototype.hasOwnProperty.call(patchMgmt, 'progressionCarryOver') &&
                patchMgmt.progressionCarryOver !== baseMgmt?.progressionCarryOver;
              if (!carryOverExplicitlyChanged) {
                if (liveHistory.length > 0 && baseMgmt) {
                  const prevState = getDynamicBetAndState(liveHistory, baseMgmt, 1);
                  const topRound = liveHistory[0];
                  const hasZeroDeficit =
                    (prevState.runningProfit || 0) >= (prevState.maxRunningProfit || 0) - 0.001 &&
                    (prevState.runningProfit || 0) >= -0.001 &&
                    (prevState.cycleLoss || 0) <= 0.001 &&
                    (prevState.cycleUnitsBalance || 0) >= -1e-6 &&
                    (prevState.cycleProfit || 0) >= -0.001;
                  merged.progressionCarryOver = {
                    afterRoundId: topRound?.id,
                    afterTimestamp: topRound?.timestamp,
                    level: hasZeroDeficit ? 0 : Math.max(0, Math.floor(prevState.currentLevel || 0)),
                    runningProfit: safeRoundMoney(prevState.runningProfit || 0),
                    maxRunningProfit: safeRoundMoney(Math.max(prevState.maxRunningProfit || 0, prevState.runningProfit || 0)),
                    cycleLoss: hasZeroDeficit ? 0 : safeRoundMoney(prevState.cycleLoss || 0)
                  };
                } else {
                  merged.progressionCarryOver = undefined;
                }
              }
              const cycleResetExplicitlyChanged =
                Object.prototype.hasOwnProperty.call(patchMgmt, 'cycleResetAfterRoundId') &&
                patchMgmt.cycleResetAfterRoundId !== baseMgmt?.cycleResetAfterRoundId;
              if (!cycleResetExplicitlyChanged) {
                merged.cycleResetAfterRoundId = undefined;
                merged.cycleResetTimestamp = undefined;
              }
            }
          }
          if (merged.levels !== undefined) {
            merged.levels = clampManagementLevels(merged.levels);
          }
          delete merged.stakeMultiplier;
          delete merged.manualGaleChips;
          delete merged.multiplier;
          return merged;
        };

        if (state.isSimulationMode) {
          const simBankrollKey = 'simulationBankrollBaccarat';
          const currentSimBankroll = state[simBankrollKey] || defaultBankrollBaccarat;
          const simHistory = state.simulationHistoryBaccarat || [];
          const effectiveSimBalance =
            update.balance !== undefined
              ? update.balance
              : (update.initialBalance !== undefined && simHistory.length === 0
                  ? update.initialBalance
                  : currentSimBankroll.balance);
          const mergedManagement = syncManagementChips(
            currentSimBankroll.management,
            update.management,
            effectiveSimBalance,
            simHistory
          );

          const newSimBankroll = {
            ...currentSimBankroll,
            ...update,
            management: mergedManagement
          };

          const simHistKey = 'simulationHistoryBaccarat';
          if (update.initialBalance !== undefined && update.balance === undefined && (state[simHistKey] || []).length === 0) {
            newSimBankroll.balance = update.initialBalance;
          }

          if (update.management || update.initialBalance !== undefined) {
            const configToUse = newSimBankroll.management;
            if (configToUse.gameTarget === undefined) {
              configToUse.gameTarget = GameType.BACCARAT;
            }
            const initialBalanceToUse = update.initialBalance !== undefined ? update.initialBalance : currentSimBankroll.initialBalance;
            const autoStopLoss = calculateCumulativeGaleLoss(configToUse, initialBalanceToUse, 1);
            newSimBankroll.stopLoss = autoStopLoss;
            newSimBankroll.isCustomStopLoss = false;
          } else if (update.stopLoss !== undefined) {
            newSimBankroll.isCustomStopLoss = true;
          }

          const simShieldStopLoss = newSimBankroll.isCustomStopLoss && newSimBankroll.stopLoss > 0
            ? newSimBankroll.stopLoss
            : Math.max(newSimBankroll.stopLoss || 0, safeRoundMoney((newSimBankroll.initialBalance || 1000) * 0.50));
          newSimBankroll.management = {
            ...newSimBankroll.management,
            initialBalance: newSimBankroll.initialBalance,
            targetProfit: newSimBankroll.stopWin,
            stopLoss: simShieldStopLoss
          };

          return {
            [simBankrollKey]: newSimBankroll,
            bankroll: newSimBankroll
          };
        }

        const currentBankrollKey = 'bankrollBaccarat';
        const currentBankroll = state[currentBankrollKey] || defaultBankrollBaccarat;
        const liveHistory = state.historyBaccarat || [];
        const effectiveBalance =
          update.balance !== undefined
            ? update.balance
            : (update.initialBalance !== undefined && liveHistory.length === 0
                ? update.initialBalance
                : currentBankroll.balance);
        const mergedManagement = syncManagementChips(
          currentBankroll.management,
          update.management,
          effectiveBalance,
          liveHistory
        );

        const newBankroll = { 
          ...currentBankroll, 
          ...update,
          management: mergedManagement
        };
        const historyKey = 'historyBaccarat';
        if (update.initialBalance !== undefined && update.balance === undefined && (state[historyKey] || []).length === 0) {
          newBankroll.balance = update.initialBalance;
        }

        if (update.management || update.initialBalance !== undefined) {
          const configToUse = newBankroll.management;
          
          if (configToUse.gameTarget === undefined) {
            configToUse.gameTarget = GameType.BACCARAT;
          }

          const initialBalanceToUse = update.initialBalance !== undefined ? update.initialBalance : currentBankroll.initialBalance;
          
          const autoStopLoss = calculateCumulativeGaleLoss(configToUse, initialBalanceToUse, 1);
          newBankroll.stopLoss = autoStopLoss;
          newBankroll.isCustomStopLoss = false;
        } else if (update.stopLoss !== undefined) {
          newBankroll.isCustomStopLoss = true;
        }

        const liveShieldStopLoss = newBankroll.isCustomStopLoss && newBankroll.stopLoss > 0
          ? newBankroll.stopLoss
          : Math.max(newBankroll.stopLoss || 0, safeRoundMoney((newBankroll.initialBalance || 1000) * 0.50));
        newBankroll.management = {
          ...newBankroll.management,
          initialBalance: newBankroll.initialBalance,
          targetProfit: newBankroll.stopWin,
          stopLoss: liveShieldStopLoss
        };
        return { 
          [currentBankrollKey]: newBankroll,
          bankroll: newBankroll
        };
      }),

      updateSettings: (update) => set((state) => {
        const sanitizedUpdate = { ...update };
        if (sanitizedUpdate.strategyMinWinRate !== undefined) {
          const parsed = Number(sanitizedUpdate.strategyMinWinRate);
          sanitizedUpdate.strategyMinWinRate = Number.isFinite(parsed)
            ? Math.max(0, Math.min(100, Math.round(parsed)))
            : 70;
        }
        if (sanitizedUpdate.strategyMinSamples !== undefined) {
          const parsedSamples = Number(sanitizedUpdate.strategyMinSamples);
          sanitizedUpdate.strategyMinSamples = Number.isFinite(parsedSamples)
            ? Math.max(0, Math.min(5000, Math.round(parsedSamples)))
            : 1;
        }
        if (sanitizedUpdate.adaptiveSensitivity !== undefined) {
          const val = sanitizedUpdate.adaptiveSensitivity;
          sanitizedUpdate.adaptiveSensitivity =
            val === 'low' || val === 'medium' || val === 'high' || val === 'auto' ? val : 'auto';
        }
        if (sanitizedUpdate.autoEvolutionEnabled !== undefined) {
          sanitizedUpdate.autoEvolutionEnabled = Boolean(sanitizedUpdate.autoEvolutionEnabled);
        }
        if (sanitizedUpdate.autoBestManagementMode !== undefined) {
          sanitizedUpdate.autoBestManagementMode = Boolean(sanitizedUpdate.autoBestManagementMode);
        }
        if (sanitizedUpdate.smartAdaptive3to6Enabled !== undefined) {
          sanitizedUpdate.smartAdaptive3to6Enabled = Boolean(sanitizedUpdate.smartAdaptive3to6Enabled);
        }
        if (sanitizedUpdate.autoManagementEvolutionEnabled !== undefined) {
          sanitizedUpdate.autoManagementEvolutionEnabled = Boolean(sanitizedUpdate.autoManagementEvolutionEnabled);
        }
        if (sanitizedUpdate.hybridPositiveModesEnabled !== undefined) {
          sanitizedUpdate.hybridPositiveModesEnabled = true;
        }
        const nextSettings = { ...state.settings, ...sanitizedUpdate, hybridPositiveModesEnabled: true };

        if (sanitizedUpdate.hybridPositiveModesEnabled !== undefined) {
          const syncHybridOnBankroll = (br: typeof defaultBankrollBaccarat) => {
            if (!br || !br.management) return br;
            const nextMgmt: ManagementConfig = {
              ...br.management,
              hybridPositiveEnabled: true
            };
            const computedStop = calculateCumulativeGaleLoss(nextMgmt, br.initialBalance || 1000, 1);
            const nextStopLoss = (br.isCustomStopLoss && br.stopLoss > 0) ? br.stopLoss : computedStop;
            nextMgmt.stopLoss = (br.isCustomStopLoss && br.stopLoss > 0)
              ? br.stopLoss
              : Math.max(nextStopLoss || 0, safeRoundMoney((br.initialBalance || 1000) * 0.50));
            return {
              ...br,
              stopLoss: nextStopLoss,
              management: nextMgmt
            };
          };
          const nextBrBaccarat = syncHybridOnBankroll(state.bankrollBaccarat);
          const nextSimBaccarat = syncHybridOnBankroll(state.simulationBankrollBaccarat);
          const nextBrRoulette = syncHybridOnBankroll(state.bankrollRoulette);
          return {
            settings: nextSettings,
            bankrollBaccarat: nextBrBaccarat,
            simulationBankrollBaccarat: nextSimBaccarat,
            bankrollRoulette: nextBrRoulette,
            bankroll: state.isSimulationMode ? nextSimBaccarat : nextBrBaccarat
          };
        }

        return { settings: nextSettings };
      }),

      setBacktestLimit: (gameType, limit) => set((state) => {
        const limitKey = 'backtestLimitBaccarat';
        const backtestKey = 'backtestHistoryBaccarat';
        
        return {
          settings: {
            ...state.settings,
            [limitKey]: limit
          },
          [backtestKey]: state[backtestKey] ? state[backtestKey].slice(0, limit) : []
        };
      }),
      
      startSession: (balance) => set((state) => ({
        currentSession: {
          id: Math.random().toString(36).substr(2, 9),
          gameType: state.gameType,
          startTime: Date.now(),
          initialBalance: balance,
          currentBalance: balance,
          profit: 0,
          history: [],
          status: 'active'
        }
      })),
      
      endSession: () => set((state) => ({
        currentSession: state.currentSession ? { ...state.currentSession, status: 'finished', endTime: Date.now() } : null
      })),
      
      addStrategy: (strategy) => set((state) => {
        const strategiesKey = 'strategiesBaccarat';
        const currentList = state[strategiesKey] || [];
        const updatedList = [...currentList.filter(s => s.id !== strategy.id), strategy];
        const cleanedDeletedIds = (state.deletedSystemStrategyIds || []).filter(id => id !== strategy.id);

        return {
          deletedSystemStrategyIds: cleanedDeletedIds,
          [strategiesKey]: updatedList,
          strategies: updatedList
        };
      }),

      updateStrategy: (id, update) => set((state) => {
        const updateInList = (list: Strategy[]) => list.map(s => s.id === id ? { ...s, ...update } : s);
        const nextBaccarat = updateInList(state.strategiesBaccarat || []);
        return {
          strategiesBaccarat: nextBaccarat,
          strategies: nextBaccarat
        };
      }),

      bulkUpdateStrategies: (updates: Array<{ id: string; update: Partial<Strategy> }>) => set((state) => {
        if (!updates || updates.length === 0) return {};
        const map = new Map<string, Partial<Strategy>>(updates.map(u => [u.id, u.update]));
        const updateInList = (list: Strategy[]) => list.map(s => {
          const patch = map.get(s.id);
          return patch ? ({ ...s, ...patch } as Strategy) : s;
        });
        const nextBaccarat = updateInList(state.strategiesBaccarat || []);
        return {
          strategiesBaccarat: nextBaccarat,
          strategies: nextBaccarat
        };
      }),

      applyCalibratedStrategies: (nextStrategies: Strategy[]) => set((state) => {
        const deletedSet = new Set(state.deletedSystemStrategyIds || []);
        const filtered = (nextStrategies || []).filter((s) => !deletedSet.has(s.id));
        return {
          strategiesBaccarat: filtered,
          strategies: filtered
        };
      }),

      deleteStrategy: (id) => set((state) => {
        const nextBaccarat = (state.strategiesBaccarat || []).filter(s => s.id !== id);
        const updatedDeletedIds = Array.from(new Set([...(state.deletedSystemStrategyIds || []), id]));

        return {
          deletedSystemStrategyIds: updatedDeletedIds,
          strategiesBaccarat: nextBaccarat,
          strategies: nextBaccarat,
          editingStrategyId: state.editingStrategyId === id ? null : state.editingStrategyId
        };
      }),

      purgeUnderperformingStrategies: (minWinRate = 40, minEntries = 5) => set((state) => {
        const removedSystemIds: string[] = [];
        const filterList = (list: Strategy[]) => {
          return (list || []).filter(strat => {
            const perf = strat.performance;
            if (!perf || (perf.totalEntries || 0) < minEntries) {
              return true;
            }
            const keep = (perf.winRate || 0) >= minWinRate;
            if (!keep && (strat.isSystem || strat.id.startsWith('system-'))) {
              removedSystemIds.push(strat.id);
            }
            return keep;
          });
        };

        const nextBaccarat = filterList(state.strategiesBaccarat);
        const updatedDeletedIds = removedSystemIds.length > 0
          ? Array.from(new Set([...(state.deletedSystemStrategyIds || []), ...removedSystemIds]))
          : state.deletedSystemStrategyIds;

        return {
          deletedSystemStrategyIds: updatedDeletedIds,
          strategiesBaccarat: nextBaccarat,
          strategies: nextBaccarat
        };
      }),

      deleteAllCustomStrategies: () => set((state) => {
        const filterOutCustom = (list: Strategy[]) => (list || []).filter(s => s.isSystem || s.id.startsWith('system-'));
        const nextB = filterOutCustom(state.strategiesBaccarat);
        return {
          strategiesBaccarat: nextB,
          strategies: nextB
        };
      }),

      restoreDefaultStrategies: () => set(() => {
        const cleanSystemBaccarat = defaultStrategiesBaccarat.map(s => ({
          ...s,
          performance: { winRate: 0, totalEntries: 0, wins: 0, losses: 0, roi: 0, maxDrawdown: 0 }
        }));

        return {
          deletedSystemStrategyIds: [],
          strategiesRoulette: [],
          strategiesBaccarat: cleanSystemBaccarat,
          strategies: cleanSystemBaccarat
        };
      }),

      toggleStrategy: (id) => set((state) => {
        const toggleInList = (list: Strategy[]) => (list || []).map(s => s.id === id ? {
          ...s,
          isActive: !s.isActive,
          rules: {
            ...(s.rules || {}),
            autoPausedByEvolution: false
          }
        } : s);
        const nextBaccarat = toggleInList(state.strategiesBaccarat || []);
        return {
          strategiesBaccarat: nextBaccarat,
          strategies: nextBaccarat
        };
      }),

      seedHistory: (type, count) => set((state) => {
        const isSim = state.isSimulationMode;
        const historyKey = 'historyBaccarat';
        const backtestKey = 'backtestHistoryBaccarat';
        
        const seeded: GameResult[] = [];
        const baseTime = Date.now() - (count * 60 * 1000);
        
        for (let i = 0; i < count; i++) {
          let resultValue: any;
          const rand = Math.random();
          if (rand < 0.44) resultValue = 'P';
          else if (rand < 0.88) resultValue = 'B';
          else resultValue = 'T';
          
          seeded.push({
            id: `seed-${i}-${Math.random().toString(36).substr(2, 5)}`,
            gameType: GameType.BACCARAT,
            result: resultValue,
            timestamp: baseTime + (i * 60 * 1000),
            sessionId: 'seed-session',
            metadata: {},
            score: Math.floor(65 + Math.random() * 30),
            isWin: Math.random() > 0.35,
            profit: 0,
            isSimulation: isSim
          });
        }
        
        const newGameHistory = mergeAndValidateResults(state[historyKey] || [], seeded, 20000);
        const newBacktestHistory = mergeAndValidateResults(state[backtestKey] || [], seeded, 20000);
        
        const minWinRate = state.settings?.strategyMinWinRate ?? 70;
        const minSamples = state.settings?.strategyMinSamples ?? 1;
        const adaptiveSens = state.settings?.adaptiveSensitivity ?? 'auto';
        const smart3to6 = state.settings?.smartAdaptive3to6Enabled !== false;
        const activeMgmt = (isSim ? state.simulationBankrollBaccarat?.management : state.bankrollBaccarat?.management) || state.bankroll.management;
        const updatedBaccaratStrategies = syncBaccaratMinedAndAdaptiveStrategies(
          state.strategiesBaccarat || [],
          newGameHistory,
          activeMgmt,
          minWinRate,
          state.deletedSystemStrategyIds || [],
          adaptiveSens,
          false,
          minSamples,
          smart3to6
        );

        return {
          [historyKey]: newGameHistory,
          [backtestKey]: newBacktestHistory,
          strategiesBaccarat: updatedBaccaratStrategies,
          history: newGameHistory,
          strategies: updatedBaccaratStrategies 
        };
      }),

      seedBulkHistory: (rouletteResults, baccaratResults) => set((state) => {
        const validatedBaccarat = mergeAndValidateResults([], baccaratResults, 20000);

        const minWinRate = state.settings?.strategyMinWinRate ?? 70;
        const minSamples = state.settings?.strategyMinSamples ?? 1;
        const adaptiveSens = state.settings?.adaptiveSensitivity ?? 'auto';
        const smart3to6 = state.settings?.smartAdaptive3to6Enabled !== false;
        const activeMgmt = (state.isSimulationMode ? state.simulationBankrollBaccarat?.management : state.bankrollBaccarat?.management) || state.bankroll.management;
        const updatedBaccaratStrategies = syncBaccaratMinedAndAdaptiveStrategies(
          state.strategiesBaccarat || [],
          validatedBaccarat,
          activeMgmt,
          minWinRate,
          state.deletedSystemStrategyIds || [],
          adaptiveSens,
          true,
          minSamples,
          smart3to6
        );

        return {
          historyBaccarat: validatedBaccarat,
          backtestHistoryBaccarat: validatedBaccarat.slice(0, 20000),
          strategiesBaccarat: updatedBaccaratStrategies,
          strategies: updatedBaccaratStrategies,
          history: validatedBaccarat
        };
      }),

      seedGameHistory: (gameType, results) => set((state) => {
        const isSim = state.isSimulationMode;
        const historyKey = 'historyBaccarat';
        const backtestKey = 'backtestHistoryBaccarat';
        
        const newGameHistory = mergeAndValidateResults(state[historyKey] || [], results, 20000);
        const newBacktestHistory = mergeAndValidateResults(state[backtestKey] || [], results, 20000);
        
        const minWinRate = state.settings?.strategyMinWinRate ?? 70;
        const minSamples = state.settings?.strategyMinSamples ?? 1;
        const adaptiveSens = state.settings?.adaptiveSensitivity ?? 'auto';
        const smart3to6 = state.settings?.smartAdaptive3to6Enabled !== false;
        const activeMgmt = (isSim ? state.simulationBankrollBaccarat?.management : state.bankrollBaccarat?.management) || state.bankroll.management;
        const miningSource =
          newBacktestHistory.length > newGameHistory.length ? newBacktestHistory : newGameHistory;
        const updatedBaccaratStrategies = syncBaccaratMinedAndAdaptiveStrategies(
          state.strategiesBaccarat || [],
          miningSource,
          activeMgmt,
          minWinRate,
          state.deletedSystemStrategyIds || [],
          adaptiveSens,
          true,
          minSamples,
          smart3to6
        );

        return {
          [historyKey]: newGameHistory,
          [backtestKey]: newBacktestHistory,
          strategiesBaccarat: updatedBaccaratStrategies,
          history: newGameHistory,
          strategies: updatedBaccaratStrategies 
        };
      }),

      seedBacktestHistory: (results) => {
        const state = get();
        const isSim = state.isSimulationMode;
        const backtestKey = 'backtestHistoryBaccarat';

        const newBacktestHistory = mergeAndValidateResults(state[backtestKey] || [], results, 20000);

        cachedBacktestSourceRef = newBacktestHistory;
        pendingBacktestPersistList = newBacktestHistory;
        flushBacktestHistoryPersist();

        if (typeof window === 'undefined') {
          const minWinRate = state.settings?.strategyMinWinRate ?? 70;
          const minSamples = state.settings?.strategyMinSamples ?? 1;
          const adaptiveSens = state.settings?.adaptiveSensitivity ?? 'auto';
          const smart3to6 = state.settings?.smartAdaptive3to6Enabled !== false;
          const activeMgmt = (isSim ? state.simulationBankrollBaccarat?.management : state.bankrollBaccarat?.management) || state.bankroll.management;
          const updatedBaccaratStrategies = syncBaccaratMinedAndAdaptiveStrategies(
            state.strategiesBaccarat || [],
            newBacktestHistory,
            activeMgmt,
            minWinRate,
            state.deletedSystemStrategyIds || [],
            adaptiveSens,
            true,
            minSamples,
            smart3to6
          );

          set({
            [backtestKey]: newBacktestHistory,
            strategiesBaccarat: updatedBaccaratStrategies,
            strategies: updatedBaccaratStrategies
          });
          return;
        }

        // Commit 20k collector immediately so UI/Worker updates without blocking the modal click frame
        set({ [backtestKey]: newBacktestHistory });

        setTimeout(() => {
          const latest = get();
          if (latest.backtestHistoryBaccarat !== newBacktestHistory) return;
          const minWinRate = latest.settings?.strategyMinWinRate ?? 70;
          const minSamples = latest.settings?.strategyMinSamples ?? 1;
          const adaptiveSens = latest.settings?.adaptiveSensitivity ?? 'auto';
          const smart3to6 = latest.settings?.smartAdaptive3to6Enabled !== false;
          const activeMgmt = (latest.isSimulationMode ? latest.simulationBankrollBaccarat?.management : latest.bankrollBaccarat?.management) || latest.bankroll.management;
          const updatedBaccaratStrategies = syncBaccaratMinedAndAdaptiveStrategies(
            latest.strategiesBaccarat || [],
            newBacktestHistory,
            activeMgmt,
            minWinRate,
            latest.deletedSystemStrategyIds || [],
            adaptiveSens,
            true,
            minSamples,
            smart3to6
          );
          set({
            strategiesBaccarat: updatedBaccaratStrategies,
            strategies: updatedBaccaratStrategies
          });
        }, 0);
      },

      compactHistory: () => set((state) => {
        const historyBaccarat = (state.historyBaccarat || []).slice(0, 500);
        const backtestHistoryBaccarat = (state.backtestHistoryBaccarat || []).slice(0, 20000);
        return {
          historyBaccarat,
          backtestHistoryBaccarat,
          history: historyBaccarat
        };
      }),

      loadDailyStats: async () => {
        if (!dailySyncRegistered) {
          dailySyncRegistered = true;
          dailyStatsService.registerSyncCallback((records) => {
            set({ dailyHistory: records });
            setTimeout(() => {
              const s = get();
              learningService.syncAllHistoricalData(
                [],
                s.historyBaccarat,
                records,
                [],
                s.backtestHistoryBaccarat
              );
            }, 50);
          });
        }
        if (dailyStatsLoadPromise) {
          return dailyStatsLoadPromise;
        }
        dailyStatsLoadPromise = (async () => {
          try {
            const records = await dailyStatsService.getAllDailyStats();
            set({ dailyHistory: records });
            setTimeout(() => {
              const s = get();
              learningService.syncAllHistoricalData(
                [],
                s.historyBaccarat,
                records,
                [],
                s.backtestHistoryBaccarat
              );
            }, 50);
          } finally {
            dailyStatsLoadPromise = null;
          }
        })();
        return dailyStatsLoadPromise;
      },

      saveDailyStatsRecord: async (record) => {
        await dailyStatsService.saveDailyStats(record);
        const records = await dailyStatsService.getAllDailyStats();
        set({ dailyHistory: records });
      },

      closeOperationalDay: async (gameType, notes = "", options?: { onlyBeforeDate?: string }) => {
        if (get().isSimulationMode) return;

        const historyKey = 'historyBaccarat';
        const dateKey = 'activeOperationalDateBaccarat';
        const bankrollKey = 'bankrollBaccarat';
        
        const state = get();
        const currentDate = state[dateKey] || new Date().toLocaleDateString('sv-SE');
        const allCurrentOps = state[historyKey] || [];
        const onlyBeforeDate = options?.onlyBeforeDate;
        const dayOps = onlyBeforeDate
          ? allCurrentOps.filter((op) => new Date(op.timestamp || Date.now()).toLocaleDateString('sv-SE') !== onlyBeforeDate)
          : allCurrentOps;
        const closingIds = new Set(dayOps.map((op) => op.id));
        const currentBankroll = state[bankrollKey];
        const nextDate = new Date().toLocaleDateString('sv-SE');

        if (onlyBeforeDate && dayOps.length === 0) {
          set({ [dateKey]: nextDate });
          return;
        }

        const dayOpsProfit = dayOps.reduce((sum, op) => sum + (op.profit || 0), 0);
        const closedFinalBalance = onlyBeforeDate
          ? Number((currentBankroll.initialBalance + dayOpsProfit).toFixed(2))
          : currentBankroll.balance;

        const existingRecords = await dailyStatsService.getAllDailyStats();
        const existingRecordsOfGameType = existingRecords.filter(r => r.gameType === GameType.BACCARAT);
        const maxOpNumber = existingRecordsOfGameType.reduce((max, r) => Math.max(max, r.operationNumber || 0), 0);
        const operationNumber = Math.max(existingRecordsOfGameType.length, maxOpNumber) + 1;
        
        const calculated = dailyStatsService.calculateDailyStats(
          currentDate,
          GameType.BACCARAT,
          dayOps,
          currentBankroll.initialBalance,
          closedFinalBalance,
          notes,
          currentBankroll.management.levels || 3,
          operationNumber
        );

        await dailyStatsService.saveDailyStats(calculated);

        const latestState = get();
        const latestOps = latestState[historyKey] || [];
        const remainingOps = closingIds.size > 0
          ? latestOps.filter((op) => !closingIds.has(op.id))
          : [];
        const remainingProfit = remainingOps.reduce((sum, op) => sum + (op.profit || 0), 0);

        const latestBankroll = latestState[bankrollKey] || currentBankroll;
        const autoStopLoss = calculateCumulativeGaleLoss(latestBankroll.management, closedFinalBalance, 1);
        const stopLossToUse = latestBankroll.isCustomStopLoss && latestBankroll.stopLoss
          ? latestBankroll.stopLoss
          : autoStopLoss;
        const updatedBankroll = {
          ...latestBankroll,
          initialBalance: closedFinalBalance,
          balance: Number((closedFinalBalance + remainingProfit).toFixed(2)),
          stopLoss: stopLossToUse,
          management: {
            ...latestBankroll.management,
            initialBalance: closedFinalBalance,
            stopLoss: stopLossToUse
          },
          profit: Number(remainingProfit.toFixed(2)),
          drawdown: 0
        };

        const newSessionId = `sess-${Math.random().toString(36).substr(2, 9)}`;

        const nextStateUpdate: any = {
          [historyKey]: remainingOps,
          [bankrollKey]: updatedBankroll,
          [dateKey]: nextDate,
          currentSession: {
            id: newSessionId,
            gameType: GameType.BACCARAT,
            startTime: Date.now(),
            initialBalance: updatedBankroll.initialBalance,
            currentBalance: updatedBankroll.balance,
            profit: updatedBankroll.profit,
            history: remainingOps,
            status: 'active'
          },
          history: remainingOps,
          bankroll: updatedBankroll
        };

        set(nextStateUpdate);

        const updatedHistory = await dailyStatsService.getAllDailyStats();
        set({ dailyHistory: updatedHistory });
      },

      checkAndTriggerAutoDayTransition: async (gameType) => {
        if (get().isSimulationMode) return;

        const dateKey = 'activeOperationalDateBaccarat';
        const historyKey = 'historyBaccarat';
        const bankrollKey = 'bankrollBaccarat';
        
        const state = get();
        const activeDate = state[dateKey];
        const todayDate = new Date().toLocaleDateString('sv-SE');
        const bankroll = state[bankrollKey];
        const history = state[historyKey] || [];

        if (activeDate && activeDate !== todayDate) {
          const previousDayOps = history.filter(
            (op) => new Date(op.timestamp || Date.now()).toLocaleDateString('sv-SE') !== todayDate
          );
          if (previousDayOps.length === 0) {
            set({ [dateKey]: todayDate });
          } else {
            console.log(`[Auto Transition] Transição automática de data de ${activeDate} para ${todayDate}.`);
            await state.closeOperationalDay(
              GameType.BACCARAT,
              "Fechamento automático por transição de data.",
              { onlyBeforeDate: todayDate }
            );
            return;
          }
        }

        const freshState = get();
        const freshHistory = freshState[historyKey] || [];
        const freshBankroll = freshState[bankrollKey];
        if (freshBankroll && freshBankroll.maxDailyRounds && freshBankroll.maxDailyRounds > 0 && freshHistory.length >= freshBankroll.maxDailyRounds) {
          console.log(`[Auto Transition] Limite diário de rodadas atingido (${freshHistory.length}/${freshBankroll.maxDailyRounds}).`);
          await freshState.closeOperationalDay(GameType.BACCARAT, `Fechamento automático por limite diário de ${freshBankroll.maxDailyRounds} rodadas atingido.`);
        }
      },

      deleteDailyStatsRecord: async (recordId: string) => {
        await dailyStatsService.deleteDailyStatsRecord(recordId);
        set((state) => ({
          dailyHistory: state.dailyHistory.filter((r) => r.id !== recordId)
        }));
      },

      clearDailyHistory: async () => {
        await dailyStatsService.clearAllDailyStats();
        set({ dailyHistory: [] });
      },

      masterReset: async () => {
        await dailyStatsService.clearAllDailyStats();

        if (backtestPersistTimer) {
          clearTimeout(backtestPersistTimer);
          backtestPersistTimer = null;
        }
        pendingBacktestPersistList = null;
        cachedBacktestSourceRef = null;
        safeStorage.removeItem(BACKTEST_HISTORY_STORAGE_KEY);

        localStorage.removeItem('casino_patterns');
        localStorage.removeItem('adaptiveLogs');
        localStorage.removeItem('casino_opt_records_v1');
        localStorage.removeItem('heatmap_custom_alerts_v1');

        set(() => {
          const cleanSystemBaccarat = defaultStrategiesBaccarat.map(s => ({
            ...s,
            performance: { winRate: 0, totalEntries: 0, wins: 0, losses: 0, roi: 0, maxDrawdown: 0 }
          }));

          return {
            historyRoulette: [],
            historyBaccarat: [],
            history: [],

            backtestHistoryRoulette: [],
            backtestHistoryBaccarat: [],

            simulationHistoryRoulette: [],
            simulationHistoryBaccarat: [],

            bankrollRoulette: { ...defaultBankrollBaccarat, management: { ...defaultBankrollBaccarat.management, gameTarget: GameType.ROULETTE } },
            bankrollBaccarat: { ...defaultBankrollBaccarat },
            bankroll: { ...defaultBankrollBaccarat },

            strategiesRoulette: [],
            strategiesBaccarat: cleanSystemBaccarat,
            strategies: cleanSystemBaccarat,
            deletedSystemStrategyIds: [],
            evolvedManagementModes: [],
            managementEvolutionLogs: [],

            dailyHistory: [],
            currentSession: null,
            isSimulationMode: false
          };
        });
      }

    }),
    {
      name: 'casino-ai-baccarat-storage',
      storage: createJSONStorage(() => coalescedStoreStorage),
      partialize: (state: any) => {
        if (cachedBacktestSourceRef !== state.backtestHistoryBaccarat) {
          cachedBacktestSourceRef = state.backtestHistoryBaccarat;
          schedulePersistBacktestHistoryBaccarat(state.backtestHistoryBaccarat || []);
        }

        return {
          gameType: state.gameType,
          bankrollBaccarat: state.bankrollBaccarat,
          bankroll: state.bankroll,
          strategiesBaccarat: state.strategiesBaccarat,
          deletedSystemStrategyIds: state.deletedSystemStrategyIds,
          settings: state.settings,
          evolvedManagementModes: (state.evolvedManagementModes || []).slice(0, 12),
          managementEvolutionLogs: (state.managementEvolutionLogs || []).slice(0, 20),
          activeOperationalDateBaccarat: state.activeOperationalDateBaccarat,
          historyBaccarat: (state.historyBaccarat || []).slice(0, 300),
          dailyHistory: (state.dailyHistory || []).slice(0, 30).map((rec: any) => ({
            ...rec,
            archivedOperations: (rec.archivedOperations || []).slice(0, 50)
          })),
          isSimulationMode: state.isSimulationMode,
          simulationBankrollBaccarat: state.simulationBankrollBaccarat,
          simulationHistoryBaccarat: (state.simulationHistoryBaccarat || []).slice(0, 100),
        };
      },
      merge: (persistedState: any, currentState: any) => {
        if (!persistedState) return currentState;

        const deletedSystemStrategyIds: string[] = persistedState?.deletedSystemStrategyIds || [];
        const persistedStrategiesList: any[] =
          (Array.isArray(persistedState?.strategiesBaccarat) && persistedState.strategiesBaccarat.length > 0
            ? persistedState.strategiesBaccarat
            : persistedState?.strategies) || [];

        let mergedStrategiesBaccarat: Strategy[] = defaultStrategiesBaccarat
          .filter(s => !deletedSystemStrategyIds.includes(s.id))
          .map(s => {
            const pStrat = persistedStrategiesList.find((x: any) => x && x.id === s.id);
            return {
              ...s,
              isActive: pStrat?.isActive !== undefined ? pStrat.isActive : s.isActive,
              rules: pStrat?.rules ? { ...s.rules, ...pStrat.rules } : s.rules,
              performance: pStrat?.performance || { winRate: 0, totalEntries: 0, wins: 0, losses: 0, roi: 0, maxDrawdown: 0 }
            };
          });

        const otherB = persistedStrategiesList
          .filter((s: any) => s && s.id && !defaultStrategiesBaccarat.some(ds => ds.id === s.id))
          .map((s: any) => {
            if (
              s.id.startsWith('adaptive-baccarat-') &&
              s.rules?.bets?.length === 1 &&
              s.rules.bets[0]?.amount > 1
            ) {
              return {
                ...s,
                rules: {
                  ...s.rules,
                  bets: [{ ...s.rules.bets[0], amount: 1 }]
                }
              };
            }
            return s;
          });

        mergedStrategiesBaccarat = [...mergedStrategiesBaccarat, ...otherB];

        const historyBaccarat = persistedState.historyBaccarat || currentState.historyBaccarat || [];
        let backtestHistoryBaccarat: GameResult[] = [];
        const dedicatedBacktest = loadPersistedBacktestHistoryBaccarat();
        if (dedicatedBacktest !== null) {
          backtestHistoryBaccarat = dedicatedBacktest;
        } else if (Array.isArray(persistedState.backtestHistoryBaccaratCompact)) {
          backtestHistoryBaccarat = persistedState.backtestHistoryBaccaratCompact
            .slice(0, 20000)
            .map((entry: any, idx: number) => {
              const resChar = Array.isArray(entry) ? String(entry[0] || 'P') : 'P';
              const ts = Array.isArray(entry) && Number.isFinite(Number(entry[1])) ? Number(entry[1]) : Date.now() - idx * 1000;
              return {
                id: `bt-${idx}-${ts}`,
                gameType: GameType.BACCARAT,
                result: resChar === 'B' ? 'B' : resChar === 'T' ? 'T' : 'P',
                timestamp: ts,
                sessionId: 'persisted-backtest',
                metadata: {}
              } as GameResult;
            });
        } else if (Array.isArray(persistedState.backtestHistoryBaccarat)) {
          backtestHistoryBaccarat = persistedState.backtestHistoryBaccarat.slice(0, 20000);
        } else if (historyBaccarat.length > 0) {
          backtestHistoryBaccarat = historyBaccarat.slice(0, 20000);
        }
        cachedBacktestSourceRef = backtestHistoryBaccarat;

        const dailyHistory = persistedState.dailyHistory || currentState.dailyHistory || [];

        const pastOpsBaccarat = (dailyHistory || [])
          .filter((record: any) => record && record.gameType === 'baccarat')
          .flatMap((record: any) => record.archivedOperations || []);

        const currentIdsB = new Set(historyBaccarat.map((h: any) => h && h.id));
        const uniquePastOpsB = pastOpsBaccarat.filter((h: any) => h && h.id && !currentIdsB.has(h.id));
        const combinedHistoryBaccarat = [...historyBaccarat, ...uniquePastOpsB].sort((a: any, b: any) => b.timestamp - a.timestamp);

        const mergedSettings = {
          ...currentState.settings,
          ...(persistedState.settings || {}),
          autoPauseStopWin: persistedState.settings?.autoPauseStopWin === true,
          autoPauseStopLoss: persistedState.settings?.autoPauseStopLoss === true,
          autoPauseEnabled: persistedState.settings?.autoPauseStopWin === true || persistedState.settings?.autoPauseStopLoss === true,
          backtestLimit: Math.max(20000, persistedState.settings?.backtestLimit || 20000),
          backtestLimitRoulette: Math.max(20000, persistedState.settings?.backtestLimitRoulette || 20000),
          backtestLimitBaccarat: Math.max(20000, persistedState.settings?.backtestLimitBaccarat || 20000),
          strategyMinWinRate: persistedState.settings?.strategyMinWinRate ?? 70,
          strategyMinSamples: Math.max(0, Math.min(5000, Math.round(persistedState.settings?.strategyMinSamples ?? 1))),
          autoEvolutionEnabled: persistedState.settings?.autoEvolutionEnabled !== false,
          autoBestManagementMode: persistedState.settings?.autoBestManagementMode === true,
          smartAdaptive3to6Enabled: persistedState.settings?.smartAdaptive3to6Enabled !== false,
          autoManagementEvolutionEnabled: persistedState.settings?.autoManagementEvolutionEnabled !== false,
          hybridPositiveModesEnabled: persistedState.settings?.hybridPositiveModesEnabled !== false
        };

        if (combinedHistoryBaccarat && combinedHistoryBaccarat.length > 0) {
          const minedB = convertMinedPatternsToStrategies(mineBaccaratPatterns(combinedHistoryBaccarat, mergedSettings.strategyMinWinRate));
          minedB.forEach(mb => {
            const exists = mergedStrategiesBaccarat.some(s => s.id === mb.id);
            if (!exists) {
              mergedStrategiesBaccarat.push(mb);
            } else {
              mergedStrategiesBaccarat = mergedStrategiesBaccarat.map(s => {
                if (s.id === mb.id) {
                  return {
                    ...mb,
                    ...s
                  };
                }
                return s;
              });
            }
          });
        }

        const normalizeBaccaratBankroll = (br: any) => {
          if (!br || !br.management) return br;
          const mgmt = { ...br.management };
          // Preserve legacy 'fixed' without auto-migrating to Martingale; only fallback if completely missing
          if (mgmt.mode === undefined || mgmt.mode === null || mgmt.mode === '') {
            mgmt.mode = ManagementMode.MARTINGALE;
          }
          if (mgmt.maxBet === 5000 || !mgmt.maxBet) {
            mgmt.maxBet = 999999999;
          }
          if (mgmt.gameTarget === undefined) {
            mgmt.gameTarget = GameType.BACCARAT;
          }
          if (mgmt.minChip !== undefined) {
            mgmt.minChip = snapBetToRegisteredChips(mgmt.minChip, {
              isBaccarat: true,
              minChip: 1.00,
              minBet: 1.00,
              rounding: 'nearest'
            });
          } else {
            mgmt.minChip = 1.00;
          }
          mgmt.initialBet = mgmt.minChip;
          if (mgmt.minBet === undefined || mgmt.minBet < 1) {
            mgmt.minBet = 1.00;
          } else {
            mgmt.minBet = snapBetToRegisteredChips(mgmt.minBet, {
              isBaccarat: true,
              minChip: 1.00,
              minBet: 1.00,
              rounding: 'nearest'
            });
          }
          delete mgmt.stakeMultiplier;
          delete mgmt.manualGaleChips;
          delete mgmt.multiplier;
          mgmt.hybridPositiveEnabled = true;
          if (mgmt.evolvedManagementDna?.negativeCurve === 'flat_reset') {
            mgmt.evolvedManagementDna = {
              ...mgmt.evolvedManagementDna,
              category: 'hybrid',
              negativeCurve: 'surgical_kelly'
            };
          }
          mgmt.initialBalance = br.initialBalance || 1000;
          const computedStop = calculateCumulativeGaleLoss(mgmt, mgmt.initialBalance, 1);
          const nextStopLoss = (br.isCustomStopLoss && br.stopLoss > 0)
            ? br.stopLoss
            : computedStop;
          mgmt.stopLoss = (br.isCustomStopLoss && br.stopLoss > 0)
            ? br.stopLoss
            : Math.max(nextStopLoss || 0, safeRoundMoney(mgmt.initialBalance * 0.50));
          return {
            ...br,
            isCustomStopLoss: Boolean(br.isCustomStopLoss),
            stopLoss: nextStopLoss,
            management: mgmt
          };
        };

        const bankrollBaccarat = normalizeBaccaratBankroll(persistedState.bankrollBaccarat || currentState.bankrollBaccarat);
        const simulationBankrollBaccarat = normalizeBaccaratBankroll(persistedState.simulationBankrollBaccarat || currentState.simulationBankrollBaccarat);
        const activeBankroll = persistedState.isSimulationMode ? simulationBankrollBaccarat : bankrollBaccarat;

        return {
          ...currentState,
          ...persistedState,
          settings: mergedSettings,
          deletedSystemStrategyIds,
          bankrollRoulette: { ...bankrollBaccarat, management: { ...bankrollBaccarat.management, gameTarget: GameType.ROULETTE } },
          bankrollBaccarat,
          simulationBankrollBaccarat,
          bankroll: activeBankroll,
          strategiesRoulette: [],
          strategiesBaccarat: mergedStrategiesBaccarat,
          strategies: mergedStrategiesBaccarat,
          historyRoulette: [],
          historyBaccarat,
          backtestHistoryBaccarat,
          history: persistedState.isSimulationMode ? (persistedState.simulationHistoryBaccarat || []) : historyBaccarat
        };
      },
      onRehydrateStorage: () => (state) => {
        if (state) {
          const runSync = () => {
            useAppStore.getState().checkAndTriggerAutoDayTransition(GameType.BACCARAT);
            learningService.syncAllHistoricalData(
              [],
              state.historyBaccarat,
              state.dailyHistory,
              [],
              state.backtestHistoryBaccarat
            );
          };
          if (typeof window !== 'undefined') {
            setTimeout(runSync, 150);
          } else {
            runSync();
          }
        }
      }
    }
  )
);
