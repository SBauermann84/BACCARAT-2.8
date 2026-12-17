export enum GameType {
  ROULETTE = 'roulette',
  BACCARAT = 'baccarat'
}

export interface GameResult {
  id: string;
  gameType: GameType;
  result: any; // string for Baccarat/FB/BacBo, number for Roulette
  timestamp: number;
  sessionId: string;
  strategyId?: string;
  metadata: any;
  analysis?: any;
  score?: number;
  profit?: number;
  volatility?: number;
  risk?: number;
  signal?: string;
  signalType?: string;
  isWin?: boolean;
  isSimulation?: boolean;
  betSize?: number;
  positionCount?: number;
}

export interface Bankroll {
  balance: number;
  initialBalance: number;
  currency: string;
  profit: number;
  drawdown: number;
  drawdownLimit: number;
  stopWin: number;
  stopLoss: number;
  isCustomStopLoss?: boolean;
  maxDailyRounds?: number;
}

export enum ManagementMode {
  MARTINGALE = 'martingale',
  SOROS = 'soros',
  FIBONACCI = 'fibonacci',
  CYCLIC = 'cyclic',
  SISTEMA_2_GANHOS = 'sistema_2_ganhos',
  SISTEMA_2U_REC1 = 'sistema_2u_rec1',
  D_ALEMBERT = 'd_alembert',
  OSCARS_GRIND = 'oscars_grind',
  LABOUCHERE = 'labouchere',
  REVERSE_MARTINGALE = 'reverse_martingale',
  SYSTEM_1326 = 'system_1326',
  KELLY_CRITERION = 'kelly_criterion',
  NIVEL_FIXO_RECUPERACAO = 'nivel_fixo_recuperacao',
  STAR_2_2 = 'star_2_2',
  STAR_2_0 = 'star_2_0',
  DUTCH = 'dutch',
  PADOVAN = 'padovan',
  OSCAR_GRID_ULTIMATE = 'oscar_grid_ultimate',
  TITAN_HIBRIDO = 'titan_hibrido',
  APEX_KELLY_SOROS = 'apex_kelly_soros',
  SOBERANO_HIBRIDO = 'soberano_hibrido',
  RELAMPAGO_HIBRIDO = 'relampago_hibrido',
  FENIX_HIBRIDO = 'fenix_hibrido',
  AGUIA_DUPLA = 'aguia_dupla'
}

export type EvolvedManagementCategory = 'positive' | 'negative' | 'hybrid';

export type EvolvedPositiveCurve =
  | 'flat'
  | 'soros_2x'
  | 'soros_3x'
  | 'reverse_martingale'
  | 'paroli_3x'
  | 'cycle_1326'
  | 'step_15x';

export type EvolvedNegativeCurve =
  | 'flat_reset'
  | 'fibonacci_soft'
  | 'oscar_grid'
  | 'dalembert_soft'
  | 'split_2wins'
  | 'surgical_kelly';

export interface EvolvedManagementDNA {
  category: EvolvedManagementCategory;
  baseUnitPct: number; // e.g., 1.0, 1.5, 2.0, 2.5
  positiveCurve: EvolvedPositiveCurve;
  negativeCurve: EvolvedNegativeCurve;
  lossBrakeThreshold: number; // 2, 3, or 4 consecutive losses
  lossBrakeFactor: number; // 0.60 - 0.90
  maxBetBankrollPct: number; // 18 - 28%
  targetCapEnabled: boolean;
}

export interface EvolvedManagementMetrics {
  score: number;
  trainScore: number;
  validationScore: number;
  winRate10: number;
  stopLossRate: number;
  positiveRate: number;
  avgProfit: number;
  avgHands: number;
  maxDrawdownPct: number;
  sessionsSimulated: number;
  validatedOutOfSample: boolean;
}

export interface EvolvedManagementMode {
  id: string;
  name: string;
  category: EvolvedManagementCategory;
  dna: EvolvedManagementDNA;
  summaryRule: string;
  generation: number;
  metrics: EvolvedManagementMetrics;
  createdAt: number;
  updatedAt: number;
}

export interface ManagementEvolutionLog {
  id: string;
  timestamp: number;
  modeId: string;
  modeName: string;
  category: EvolvedManagementCategory;
  type: 'creation' | 'evolution' | 'pruning';
  description: string;
  oldScore: number;
  newScore: number;
}

export enum RiskProfile {
  CONSERVATIVE = 'conservative',
  MODERATE = 'moderate',
  AGGRESSIVE = 'aggressive',
  CUSTOM = 'custom'
}

export interface ProgressionCarryOver {
  afterRoundId?: string;
  afterTimestamp?: number;
  level: number;
  runningProfit: number;
  maxRunningProfit: number;
  cycleLoss?: number;
}

export interface ManagementConfig {
  mode: ManagementMode;
  profile: RiskProfile;
  initialBet: number;
  levels: number;
  targetProfit?: number;
  stopLoss?: number;
  gameTarget?: GameType;
  coverZero?: boolean;
  coverTie?: boolean;
  minBet?: number;
  maxBet?: number;
  minChip?: number;
  chipS84?: number;
  chipTpa84?: number;
  chipRegions?: number;
  chipSectors?: number;
  chipRacetrack?: number;
  useCategoryChips?: boolean;
  customLabouchereSequence?: number[];
  unitsZero?: number;
  unitsTier?: number;
  keepAtMaxGale?: boolean;
  sniperModeEnabled?: boolean;
  entropyFilterEnabled?: boolean;
  adaptiveSensitivity?: AdaptiveSensitivity;
  initialBalance?: number;
  oscarCycleResetTimestamps?: number[];
  cycleResetAfterRoundId?: string;
  cycleResetTimestamp?: number;
  progressionCarryOver?: ProgressionCarryOver;
  evolvedModeId?: string;
  evolvedModeName?: string;
  evolvedManagementDna?: EvolvedManagementDNA;
  hybridPositiveEnabled?: boolean;
}

export type AdaptiveSensitivity = 'auto' | 'low' | 'medium' | 'high';

export interface Session {
  id: string;
  gameType: GameType;
  startTime: number;
  endTime?: number;
  initialBalance: number;
  currentBalance: number;
  profit: number;
  history: GameResult[];
  status: 'active' | 'finished';
}

export interface StrategyIdealModeSummary {
  mode: ManagementMode;
  label: string;
  score: number;
  winRate10: number;
  stopLossRate: number;
  positiveRate: number;
  avgProfit: number;
  maxDrawdownPct: number;
}

export interface Strategy {
  id: string;
  name: string;
  gameType: GameType;
  rules: any;
  isActive: boolean;
  isSystem?: boolean;
  management?: ManagementConfig;
  performance: {
    winRate: number;
    totalEntries: number;
    wins: number;
    losses: number;
    roi: number;
    maxDrawdown: number;
    recentWinRate?: number;
    recentRoi?: number;
    recentEntries?: number;
    recentWins?: number;
    recentLosses?: number;
    bestManagementMode?: ManagementMode;
    bestManagementLabel?: string;
    topManagementModes?: StrategyIdealModeSummary[];
  };
}

export enum VolatilityLevel {
  LOW = 'low',
  MEDIUM = 'medium',
  HIGH = 'high',
  EXTREME = 'extreme'
}

export enum SignalType {
  STRONG = 'strong',
  MODERATE = 'moderate',
  RISKY = 'risky',
  NO_ENTRY = 'no_entry'
}
