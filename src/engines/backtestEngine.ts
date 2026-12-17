import { GameResult, Strategy, GameType, ManagementConfig, ManagementMode, RiskProfile, StrategyIdealModeSummary, EvolvedManagementMode, ManagementEvolutionLog } from '../types';
import { evolveManagementModes } from './managementEvolutionEngine';
import { checkWin, findMostProbableEntry } from './statsEngine';
import { checkBaccaratPattern, evaluateBaccaratSequencePattern, normalizeBaccaratOutcome, strategyEngine, getCoveredNumbersForStrategy, evaluateCustomTriggers, calculateCoverage, calculateStrategyRepetition, calculatePerformance, calculateStrategyDelay } from './strategyEngine';
import {
  evaluateMinedPatternTrigger,
  evaluateMinedPatternWithRoads,
  minedPatternNeedsRoads,
  buildBaccaratRoadSnapshot,
  createIncrementalBaccaratRoadTracker,
  BaccaratRoadSnapshot
} from './baccaratPatternMiningEngine';
import { trendAnalysisEngine } from './trendAnalysisEngine';
import { calculateProportionalCoverage, getInitialProgressionState, updateProgressionState, calculateCumulativeGaleLoss, calculatePayoutRatioForEntry, getPositionCountForSignal, calculateRacetrackPayoutMultiplier, clampManagementLevels } from './progressionEngine';
import { getEnrichedRules } from '../lib/rulesEnricher';
import {
  evaluateSystemBaccaratSignalAt,
  isBaccaratSystemStrategyId,
  normalizeDelayThreshold
} from './baccaratSystemRules';

const defaultBankrollMetrics = {
  maxGaleNeeded: 0,
  safeBankrollConservative: 0,
  safeBankrollModerate: 0,
  safeBankrollAggressive: 0
};

/**
 * Runs a single backtest simulation for a specific strategy under a given gale limit.
 */
export const runSingleBacktestSimulation = (
  history: GameResult[],
  strategy: Strategy,
  originalManagementConfig?: ManagementConfig,
  stopWin?: number,
  stopLoss?: number,
  gales?: number
) => {
  let managementConfig = originalManagementConfig
    ? { ...originalManagementConfig, levels: clampManagementLevels(originalManagementConfig.levels) }
    : undefined;
  if (gales !== undefined && originalManagementConfig) {
    const clampedGales = clampManagementLevels(gales);
    managementConfig = {
      ...originalManagementConfig,
      levels: clampedGales
    };
  }

  gales = gales !== undefined ? clampManagementLevels(gales) : (managementConfig ? clampManagementLevels(managementConfig.levels) : 2);

  const isMartingale = managementConfig && managementConfig.mode === ManagementMode.MARTINGALE;

  let wins = 0;
  let losses = 0;
  let totalProfit = 0;
  let maxDrawdown = 0;

  // Dynamic realistic starting balance for the simulation
  const baseBet = managementConfig?.initialBet || 10;
  const positionCount = getStrategyPositionCount(strategy);
  const minChip = managementConfig?.minChip || (strategy.gameType === GameType.BACCARAT ? 1.00 : 0.10);
  
  // Calculate total cost of single initial entry
  let initialEntryCost = baseBet;
  if (strategy.gameType === GameType.ROULETTE && positionCount > 1) {
    // For systemic or multi-position roulette strategy
    const { actualTotalCost } = calculateProportionalCoverage(baseBet, positionCount, minChip);
    initialEntryCost = actualTotalCost;
  }
  
  // The simulated bankroll scales dynamically with the entry cost and selected management config
  let simulatedBankroll = 1000;
  if (managementConfig) {
    const galeCost = calculateCumulativeGaleLoss(managementConfig, 10000, positionCount);
    // Standard starting bankroll: Gale Cost + 30 units of initial entry cost to provide a safe buffer
    simulatedBankroll = Math.max(galeCost + (initialEntryCost * 30), initialEntryCost * 50);
  } else {
    simulatedBankroll = initialEntryCost * 100;
  }
  
  simulatedBankroll = Math.round(simulatedBankroll);
  
  let currentBalance = simulatedBankroll;
  let peak = simulatedBankroll;
  let maxConsecutiveLosses = 0;
  let currentConsecutiveLosses = 0;

  let stopWinVal = stopWin ?? 200;
  let stopLossVal = stopLoss ?? 100;
  if (stopWinVal <= 0) stopWinVal = 200;
  if (stopLossVal <= 0) stopLossVal = 100;

  let winsWithPause = 0;
  let lossesWithPause = 0;
  let profitWithPause = 0;
  let withPauseHasStopped = false;
  let withPauseTriggerType: 'stop_win' | 'stop_loss' | null = null;
  let withPauseRoundsCount = 0;
  let totalRoundsCount = 0;

  const enrichedRules = getEnrichedRules(strategy.name, strategy.rules, strategy.gameType);
  const enrichedStrategy = { ...strategy, rules: enrichedRules };

  // Normalize history so relevantHistory is ALWAYS strictly chronological (oldest at index 0, newest at index N-1)
  const filteredHistory = history.filter(h => h.gameType === strategy.gameType);
  let relevantHistory: GameResult[] = [];

  if (filteredHistory.length > 0) {
    const hasTimestamps = filteredHistory.some(h => (h.timestamp || 0) > 0);
    if (hasTimestamps) {
      relevantHistory = [...filteredHistory].sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
    } else {
      // If no timestamps, assume default list is newest-first, so reverse to make oldest-first
      relevantHistory = [...filteredHistory].reverse();
    }
  }
  
  // Determine minimum history required dynamically based on the strategy type
  let minHistoryRequired = 2;
  if (strategy.id === 'system-roulette-tpa84') {
    minHistoryRequired = 3;
  } else if (strategy.id === 'system-roulette-racetrack') {
    minHistoryRequired = 4;
  } else if (strategy.id === 'system-roulette-angel84') {
    minHistoryRequired = 12;
  } else if (strategy.id.includes('historical-base') || strategy.id.includes('delay') || strategy.id.includes('probability')) {
    minHistoryRequired = 10;
  }

  if (relevantHistory.length < minHistoryRequired) {
    return {
      winRate: 0, wins: 0, losses: 0, totalProfit: 0, maxDrawdown: 0, maxConsecutiveLosses: 0,
      absoluteMaxGaleNeeded: 0,
      autoPauseSim: { totalProfit: 0, wins: 0, losses: 0, isTriggered: false, triggerType: null, preservedCapital: 0, roundsPlayed: 0 }
    };
  }

  let progState = managementConfig ? getInitialProgressionState(managementConfig) : null;
  
  let maxGaleReached = 0;

  // Uncapped / absolute gale tracking to recover the session:
  let absoluteMaxGaleNeeded = 0;
  let currentGaleStreak = 0;

  // Local helper stats for historical-base strategies
  const sequenceStats: Record<string, Record<string, number>> = {};

  const startIndex = minHistoryRequired;

  for (let i = startIndex; i < relevantHistory.length; i++) {
    const startIdx = Math.max(0, i - 30);
    const subHistory = relevantHistory.slice(startIdx, i).reverse(); // newest to oldest for most engines
    const actualResult = relevantHistory[i].result;

    let shouldBet = false;
    let win = false;
    let spinProfit = 0;
    let roundPositionCount = positionCount;
    let multiplier = 1;
    let roundPayoutRatio: number | undefined = undefined;

    let betAmount = 10;
    if (managementConfig && progState) {
      betAmount = progState.currentBetSize;
    }

    // 1. SIGNAL GENERATION BASED ON STRATEGY ID
    if (strategy.id === 'trend-assertive') {
      const trends = trendAnalysisEngine.getRouletteTrends(subHistory);
      const mostAssertive = trends?.mostAssertive;
      if (mostAssertive && mostAssertive.confidence >= 70) {
        shouldBet = true;
        win = mostAssertive.entry ? checkWin(actualResult, mostAssertive.entry) : false;
        const entLower = (mostAssertive.entry || '').toLowerCase();
        roundPayoutRatio = calculatePayoutRatioForEntry(mostAssertive.entry);
        
        if (entLower.includes('dúzia') || entLower.includes('coluna')) {
          multiplier = 2;
        } else if (entLower.includes('terminal')) {
          multiplier = 8;
        } else if (entLower.includes('pleno')) {
          multiplier = 35;
        } else if (entLower.includes('dividida')) {
          multiplier = 17;
        } else if (entLower.includes('rua')) {
          multiplier = 11;
        } else if (entLower.includes('canto')) {
          multiplier = 8;
        } else if (entLower.includes('linha')) {
          multiplier = 5;
        }

        roundPositionCount = entLower.includes('pleno') ? 11 : 1;
        if (entLower.includes('pleno')) {
          const { individualBetSize, actualTotalCost } = calculateProportionalCoverage(betAmount, 11, minChip);
          spinProfit = win ? (individualBetSize * 36) - actualTotalCost : -actualTotalCost;
        } else {
          spinProfit = win ? betAmount * multiplier : -betAmount;
        }
      }
    }
    else if (strategy.id === 'system-roulette-trends') {
      const trends = trendAnalysisEngine.getRouletteTrends(subHistory);
      const mostAssertive = trends?.mostAssertive;
      if (mostAssertive && mostAssertive.confidence >= 70) {
        shouldBet = true;
        win = mostAssertive.entry ? checkWin(actualResult, mostAssertive.entry) : false;
        const entLower = (mostAssertive.entry || '').toLowerCase();
        multiplier = entLower.includes('dúzia') || entLower.includes('coluna') ? 2 : 1;
        roundPositionCount = entLower.includes('dúzia') || entLower.includes('coluna') ? 12 : 18;
        spinProfit = win ? betAmount * multiplier : -betAmount;
        roundPayoutRatio = calculatePayoutRatioForEntry(mostAssertive.entry);
      }
    }
    else if (strategy.id === 'system-baccarat-trends') {
      const trends = trendAnalysisEngine.getBaccaratTrends(subHistory);
      const mostAssertive = trends?.mostAssertive;
      if (mostAssertive && mostAssertive.confidence >= 70) {
        shouldBet = true;
        roundPositionCount = 1;
        const actualStr = String(actualResult).toUpperCase();
        const entryUpper = mostAssertive.entry.toUpperCase();
        const isActualTie = actualStr === 'TIE' || actualStr === 'T' || actualStr === 'EMPATE' || actualStr === 'E';
        const isEntryTie = entryUpper === 'TIE' || entryUpper === 'T' || entryUpper === 'EMPATE';
        roundPayoutRatio = isEntryTie ? 8 : (entryUpper === 'BANKER' || entryUpper === 'B') ? 0.95 : 1;
        
        win = (entryUpper === 'PLAYER' || entryUpper === 'P') && (actualStr === 'PLAYER' || actualStr === 'P') ||
              (entryUpper === 'BANKER' || entryUpper === 'B') && (actualStr === 'BANKER' || actualStr === 'B') ||
              isEntryTie && isActualTie;
        
        if (win) {
          if (isEntryTie) spinProfit = betAmount * 8;
          else if (entryUpper === 'BANKER' || entryUpper === 'B') spinProfit = betAmount * 0.95;
          else spinProfit = betAmount;
        } else if (isActualTie && !isEntryTie) {
          win = undefined as any;
          spinProfit = 0;
        } else {
          spinProfit = -betAmount;
        }
      }
    }
    else if (strategy.id === 'system-roulette-probability') {
      const bestProbability = findMostProbableEntry(subHistory, 'roulette');
      
      if (bestProbability && bestProbability.confidence >= 70) {
        shouldBet = true;
        roundPayoutRatio = calculatePayoutRatioForEntry(bestProbability.entry);
        const entryUpper = bestProbability.entry.toUpperCase();
        const actualItem = relevantHistory[i];
        
        if (actualItem.metadata) {
          const meta = actualItem.metadata;
          if (entryUpper === 'RED' || entryUpper === 'VERMELHO') win = meta.color === 'red';
          else if (entryUpper === 'BLACK' || entryUpper === 'PRETO') win = meta.color === 'black';
          else if (entryUpper === 'EVEN' || entryUpper === 'PAR') win = meta.parity === 'even';
          else if (entryUpper === 'ODD' || entryUpper === 'ÍMPAR') win = meta.parity === 'odd';
          else if (entryUpper.includes('DÚZIA 1')) win = meta.dozen === 1;
          else if (entryUpper.includes('DÚZIA 2')) win = meta.dozen === 2;
          else if (entryUpper.includes('DÚZIA 3')) win = meta.dozen === 3;
          else if (entryUpper.includes('COLUNA 1')) win = meta.column === 1;
          else if (entryUpper.includes('COLUNA 2')) win = meta.column === 2;
          else if (entryUpper.includes('COLUNA 3')) win = meta.column === 3;
          else if (entryUpper.includes('VIZINHOS DE ZERO')) win = meta.zones ? meta.zones.includes('VOISINS') : false;
          else if (entryUpper.includes('TIERS')) win = meta.zones ? meta.zones.includes('TIERS') : false;
          else if (entryUpper.includes('ORPHELINS')) win = meta.zones ? meta.zones.includes('ORPHELINS') : false;
          else if (entryUpper.includes('TERMINAL')) {
             const terminalNum = parseInt(entryUpper.replace(/[^0-9]/g, ''), 10);
             win = meta.terminal === terminalNum;
          }
        }
        
        const mockSig = { entry: bestProbability.entry };
        const racetrackInfo = calculateRacetrackPayoutMultiplier(Number(actualResult), mockSig);
        
        if (racetrackInfo.isRacetrack) {
          roundPositionCount = getPositionCountForSignal(mockSig);
          const { individualBetSize, actualTotalCost } = calculateProportionalCoverage(betAmount, roundPositionCount, minChip);
          spinProfit = (racetrackInfo.multiplier * individualBetSize) - actualTotalCost;
        } else {
          if (entryUpper.includes('DÚZIA') || entryUpper.includes('COLUNA')) {
            multiplier = 2;
            roundPositionCount = 12;
          } else if (entryUpper.includes('TERMINAL')) {
            multiplier = 35;
            roundPositionCount = 4;
          } else {
            multiplier = 1;
            roundPositionCount = 18;
          }
          spinProfit = win ? betAmount * multiplier : -betAmount;
        }
      }
    }
    else if (strategy.id === 'system-baccarat-probability') {
      const bestProbability = findMostProbableEntry(subHistory, 'baccarat');
      
      if (bestProbability && bestProbability.confidence >= 70) {
        shouldBet = true;
        roundPositionCount = 1;
        const entryUpper = bestProbability.entry.toUpperCase();
        const actualStr = String(actualResult).toUpperCase();
        const isActualTie = actualStr === 'TIE' || actualStr === 'T' || actualStr === 'EMPATE' || actualStr === 'E';
        const isEntryTie = entryUpper === 'TIE' || entryUpper === 'T' || entryUpper === 'EMPATE';
        roundPayoutRatio = isEntryTie ? 8 : (entryUpper === 'BANKER' || entryUpper === 'B') ? 0.95 : 1;
        
        win = (entryUpper === 'PLAYER' || entryUpper === 'P') && (actualStr === 'PLAYER' || actualStr === 'P') ||
              (entryUpper === 'BANKER' || entryUpper === 'B') && (actualStr === 'BANKER' || actualStr === 'B') ||
              isEntryTie && isActualTie;
              
        if (win) {
          spinProfit = isEntryTie ? betAmount * 8 : (entryUpper === 'BANKER' || entryUpper === 'B') ? betAmount * 0.95 : betAmount;
        } else if (isActualTie && !isEntryTie) {
          win = undefined as any;
          spinProfit = 0;
        } else {
          spinProfit = -betAmount;
        }
      }
    }
    else if (strategy.id === 'system-roulette-historical-base') {
      const getRFeatures = (n: number) => {
        if (isNaN(n) || n < 0 || n > 36) return null;
        const isRed = [1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36].includes(n);
        const isBlack = [2, 4, 6, 8, 10, 11, 13, 15, 17, 20, 22, 24, 26, 28, 29, 31, 33, 35].includes(n);
        const col = n === 0 ? 'zero' : isRed ? 'red' : isBlack ? 'black' : 'zero';
        const doz = n === 0 ? 'd0' : n <= 12 ? 'd1' : n <= 24 ? 'd2' : 'd3';
        const colm = n === 0 ? 'c0' : n % 3 === 1 ? 'c1' : n % 3 === 2 ? 'c2' : 'c3';
        const par = n === 0 ? 'zero' : n % 2 === 0 ? 'even' : 'odd';
        const hl = n === 0 ? 'zero' : n <= 18 ? 'low' : 'high';
        const term = `t${n % 10}`;
        return { dozen: doz, column: colm, color: col, parity: par, highlow: hl, terminal: term };
      };

      const pastFeatures = relevantHistory.slice(Math.max(0, i - 15), i).map(h => getRFeatures(Number(h.result))).filter(Boolean);
      const actualFeatures = getRFeatures(Number(actualResult));

      let bestCand: { dim: string; target: string; winRate: number; count: number } | null = null;
      const dims = ['dozen', 'column', 'color', 'parity', 'highlow', 'terminal'] as const;

      for (const d of dims) {
        for (let k = 3; k >= 2; k--) {
          if (pastFeatures.length < k) continue;
          const seq = pastFeatures.slice(pastFeatures.length - k).map(f => (f as any)[d]);
          if (seq.includes('zero') || seq.includes('d0') || seq.includes('c0')) continue;
          const seqKey = `${d}_${seq.join('-')}`;
          const outcomes = sequenceStats[seqKey];
          if (outcomes) {
            let total = 0;
            let bestOut = '';
            let maxC = 0;
            for (const out of Object.keys(outcomes)) {
              total += outcomes[out];
              if (outcomes[out] > maxC) {
                maxC = outcomes[out];
                bestOut = out;
              }
            }
            const wr = total > 0 ? (maxC / total) * 100 : 0;
            if (total >= 2 && wr >= 70) {
              if (!bestCand || wr > bestCand.winRate || (wr === bestCand.winRate && maxC > bestCand.count)) {
                bestCand = { dim: d, target: bestOut, winRate: wr, count: maxC };
              }
            }
          }
        }
      }

      if (bestCand && actualFeatures) {
        shouldBet = true;
        const actualVal = (actualFeatures as any)[bestCand.dim];
        win = actualVal === bestCand.target && actualVal !== 'zero' && actualVal !== 'd0' && actualVal !== 'c0';

        if (bestCand.dim === 'dozen' || bestCand.dim === 'column') {
          multiplier = 2;
          roundPositionCount = 12;
          roundPayoutRatio = 2;
        } else if (bestCand.dim === 'terminal') {
          multiplier = 35;
          roundPositionCount = 4;
          roundPayoutRatio = 8;
        } else {
          multiplier = 1;
          roundPositionCount = 18;
          roundPayoutRatio = 1;
        }

        if (bestCand.dim === 'terminal') {
          const { individualBetSize, actualTotalCost } = calculateProportionalCoverage(betAmount, 4, minChip);
          spinProfit = win ? (individualBetSize * 36) - actualTotalCost : -actualTotalCost;
        } else {
          spinProfit = win ? betAmount * multiplier : -betAmount;
        }
      }

      // Record transitions
      if (actualFeatures) {
        for (const d of dims) {
          for (let k = 3; k >= 2; k--) {
            if (pastFeatures.length < k) continue;
            const seq = pastFeatures.slice(pastFeatures.length - k).map(f => (f as any)[d]);
            const nextVal = (actualFeatures as any)[d];
            if (!seq.includes('zero') && !seq.includes('d0') && !seq.includes('c0') && nextVal !== 'zero' && nextVal !== 'd0' && nextVal !== 'c0') {
              const seqKey = `${d}_${seq.join('-')}`;
              if (!sequenceStats[seqKey]) sequenceStats[seqKey] = {};
              sequenceStats[seqKey][nextVal] = (sequenceStats[seqKey][nextVal] || 0) + 1;
            }
          }
        }
      }
    }
    else if (strategy.id === 'system-baccarat-historical-base') {
      const getBOutcome = (res: any) => {
        const s = String(res).toUpperCase().trim();
        if (s === 'B' || s === 'BANKER' || s === 'BANCA' || s === 'BANQUEIRO') return 'B';
        if (s === 'T' || s === 'TIE' || s === 'EMPATE' || s === 'E') return 'T';
        return 'P';
      };

      const pastOutcomes = relevantHistory.slice(Math.max(0, i - 15), i).map(h => getBOutcome(h.result));
      const actualOutcome = getBOutcome(actualResult);

      let targetOutcome: string | null = null;
      for (let k = 4; k >= 2; k--) {
        if (pastOutcomes.length < k) continue;
        const seq = pastOutcomes.slice(pastOutcomes.length - k).join('-');
        const outcomes = sequenceStats[`bacc_${seq}`];
        if (outcomes) {
          let total = 0;
          let bestOut = '';
          let maxC = 0;
          for (const out of Object.keys(outcomes)) {
            total += outcomes[out];
            if (outcomes[out] > maxC) {
              maxC = outcomes[out];
              bestOut = out;
            }
          }
          if (total >= 2 && (maxC / total) >= 0.70) {
            targetOutcome = bestOut;
            break;
          }
        }
      }

      if (targetOutcome !== null) {
        shouldBet = true;
        roundPositionCount = 1;
        const actualStr = actualOutcome;
        const entryUpper = targetOutcome;
        const isActualTie = actualStr === 'T';
        const isEntryTie = entryUpper === 'T';
        roundPayoutRatio = isEntryTie ? 8 : entryUpper === 'B' ? 0.95 : 1;

        win = (entryUpper === 'P' && actualStr === 'P') ||
              (entryUpper === 'B' && actualStr === 'B') ||
              (isEntryTie && isActualTie);
              
        if (win) {
          spinProfit = isEntryTie ? betAmount * 8 : entryUpper === 'B' ? betAmount * 0.95 : betAmount;
        } else if (isActualTie && !isEntryTie) {
          win = undefined as any;
          spinProfit = 0;
        } else {
          spinProfit = -betAmount;
        }
      }

      for (let k = 4; k >= 2; k--) {
        if (pastOutcomes.length < k) continue;
        const seq = pastOutcomes.slice(pastOutcomes.length - k).join('-');
        const seqKey = `bacc_${seq}`;
        if (!sequenceStats[seqKey]) sequenceStats[seqKey] = {};
        sequenceStats[seqKey][actualOutcome] = (sequenceStats[seqKey][actualOutcome] || 0) + 1;
      }
    }
    else if (strategy.id === 'system-roulette-delay') {
      const delayThreshold = 6;
      const counts: Record<string, number> = {
        red: 0, black: 0, even: 0, odd: 0, high: 0, low: 0,
        dozen_1: 0, dozen_2: 0, dozen_3: 0,
        column_1: 0, column_2: 0, column_3: 0
      };
      for (const item of subHistory) {
         if (item.metadata) {
            const m = item.metadata;
            if (m.color !== 'red') counts.red++; else break;
         }
      }
      for (const item of subHistory) {
         if (item.metadata) {
            const m = item.metadata;
            if (m.color !== 'black') counts.black++; else break;
         }
      }
      for (const item of subHistory) {
         if (item.metadata) {
            const m = item.metadata;
            if (m.parity !== 'even') counts.even++; else break;
         }
      }
      for (const item of subHistory) {
         if (item.metadata) {
            const m = item.metadata;
            if (m.parity !== 'odd') counts.odd++; else break;
         }
      }
      for (const item of subHistory) {
         if (item.metadata) {
            const m = item.metadata;
            if (m.highLow !== 'high') counts.high++; else break;
         }
      }
      for (const item of subHistory) {
         if (item.metadata) {
            const m = item.metadata;
            if (m.highLow !== 'low') counts.low++; else break;
         }
      }
      for (const item of subHistory) {
         if (item.metadata) {
            const m = item.metadata;
            if (m.dozen !== 1) counts.dozen_1++; else break;
         }
      }
      for (const item of subHistory) {
         if (item.metadata) {
            const m = item.metadata;
            if (m.dozen !== 2) counts.dozen_2++; else break;
         }
      }
      for (const item of subHistory) {
         if (item.metadata) {
            const m = item.metadata;
            if (m.dozen !== 3) counts.dozen_3++; else break;
         }
      }
      for (const item of subHistory) {
         if (item.metadata) {
            const m = item.metadata;
            if (m.column !== 1) counts.column_1++; else break;
         }
      }
      for (const item of subHistory) {
         if (item.metadata) {
            const m = item.metadata;
            if (m.column !== 2) counts.column_2++; else break;
         }
      }
      for (const item of subHistory) {
         if (item.metadata) {
            const m = item.metadata;
            if (m.column !== 3) counts.column_3++; else break;
         }
      }

      let bestTrigger: string | null = null;
      let maxDelay = 0;
      for (const key of Object.keys(counts)) {
         const requiredThreshold = key.startsWith('dozen') || key.startsWith('column') ? 8 : delayThreshold;
         if (counts[key] >= requiredThreshold && counts[key] > maxDelay) {
            maxDelay = counts[key];
            bestTrigger = key;
         }
      }

      if (bestTrigger !== null) {
         shouldBet = true;
         const actualItem = relevantHistory[i];
         if (bestTrigger.startsWith('dozen') || bestTrigger.startsWith('column')) {
           multiplier = 2;
           roundPositionCount = 12;
           roundPayoutRatio = 2;
         } else {
           multiplier = 1;
           roundPositionCount = 18;
           roundPayoutRatio = 1;
         }

         if (actualItem.metadata) {
            const m = actualItem.metadata;
            if (bestTrigger === 'red') win = m.color === 'red';
            else if (bestTrigger === 'black') win = m.color === 'black';
            else if (bestTrigger === 'even') win = m.parity === 'even';
            else if (bestTrigger === 'odd') win = m.parity === 'odd';
            else if (bestTrigger === 'high') win = m.highLow === 'high';
            else if (bestTrigger === 'low') win = m.highLow === 'low';
            else if (bestTrigger === 'dozen_1') win = m.dozen === 1;
            else if (bestTrigger === 'dozen_2') win = m.dozen === 2;
            else if (bestTrigger === 'dozen_3') win = m.dozen === 3;
            else if (bestTrigger === 'column_1') win = m.column === 1;
            else if (bestTrigger === 'column_2') win = m.column === 2;
            else if (bestTrigger === 'column_3') win = m.column === 3;
         }
         spinProfit = win ? betAmount * multiplier : -betAmount;
      }
    }
    else if (strategy.id === 'system-baccarat-delay') {
      const delayThreshold = 6;
      let pDelay = 0;
      let bDelay = 0;
      for (const h of subHistory) {
         const res = String(h.result).toUpperCase();
         if (res !== 'PLAYER' && res !== 'P') pDelay++; else break;
      }
      for (const h of subHistory) {
         const res = String(h.result).toUpperCase();
         if (res !== 'BANKER' && res !== 'B') bDelay++; else break;
      }

      let bestTrigger: string | null = null;
      if (pDelay >= delayThreshold && pDelay >= bDelay) bestTrigger = 'PLAYER';
      else if (bDelay >= delayThreshold && bDelay > pDelay) bestTrigger = 'BANKER';

      if (bestTrigger !== null) {
         shouldBet = true;
         roundPositionCount = 1;
         roundPayoutRatio = bestTrigger === 'BANKER' ? 0.95 : 1;
         const actualStr = String(actualResult).toUpperCase();
         const isActualTie = actualStr === 'TIE' || actualStr === 'T' || actualStr === 'EMPATE' || actualStr === 'E';
         win = (bestTrigger === 'PLAYER' && (actualStr === 'PLAYER' || actualStr === 'P')) ||
               (bestTrigger === 'BANKER' && (actualStr === 'BANKER' || actualStr === 'B'));
         if (win) {
           spinProfit = (bestTrigger === 'BANKER' ? betAmount * 0.95 : betAmount);
         } else if (isActualTie) {
           win = undefined as any;
           spinProfit = 0;
         } else {
           spinProfit = -betAmount;
         }
      }
    }
    else {
      // -------------------------------------------------------------
      // CUSTOM / GENERIC STRATEGIES (WORKS FOR ANY USER DEFINED RULES)
      // -------------------------------------------------------------
      if (strategy.gameType === GameType.BACCARAT) {
        let signal: string | null = null;
        const minedId = enrichedRules?.minedId || (strategy.rules as any)?.minedId;
        if (minedId) {
          const trigger = evaluateMinedPatternTrigger(minedId, subHistory);
          if (trigger) {
            signal = trigger === 'BANKER' ? 'B' : trigger === 'PLAYER' ? 'P' : 'T';
          }
        } else if (enrichedRules?.sequencePattern && Array.isArray(enrichedRules.sequencePattern) && enrichedRules.sequencePattern.length > 0 && enrichedRules?.predictedEntry) {
          signal = evaluateBaccaratSequencePattern(enrichedRules.sequencePattern, enrichedRules.predictedEntry, subHistory);
        } else if (enrichedRules?.predictedEntry) {
          const pEntry = String(enrichedRules.predictedEntry).toUpperCase();
          signal = pEntry === 'BANKER' || pEntry === 'B' ? 'B' : pEntry === 'PLAYER' || pEntry === 'P' ? 'P' : 'T';
        } else if (enrichedRules?.baccaratPattern) {
          signal = checkBaccaratPattern(enrichedRules.baccaratPattern, subHistory);
        }

        if (signal) {
          shouldBet = true;
          roundPositionCount = 1;
          roundPayoutRatio = signal === 'T' ? 8 : signal === 'B' ? 0.95 : 1;
          const actualStr = String(actualResult).toUpperCase();
          const isActualTie = actualStr === 'TIE' || actualStr === 'T' || actualStr === 'EMPATE' || actualStr === 'E' || actualStr === 'TIER';
          win = (signal === 'P' && (actualStr === 'PLAYER' || actualStr === 'P')) ||
                (signal === 'B' && (actualStr === 'BANKER' || actualStr === 'B')) ||
                (signal === 'T' && isActualTie);
                
          if (win) {
            spinProfit = (signal === 'T') ? betAmount * 8 : (signal === 'B') ? betAmount * 0.95 : betAmount;
          } else if (isActualTie && signal !== 'T') {
            win = undefined as any;
            spinProfit = 0;
          } else {
            spinProfit = -betAmount;
          }
        }
      } else {
        // Roulette custom or adaptive strategies
        if (enrichedStrategy.rules?.triggerConfig) {
          const customResult = evaluateCustomTriggers(enrichedStrategy.rules.triggerConfig, subHistory, enrichedStrategy);
          if (customResult.triggered) {
            shouldBet = true;
            const entryNumbers = customResult.entryNumbersOverride || getCoveredNumbersForStrategy(enrichedStrategy);
            roundPositionCount = Math.max(1, entryNumbers.length);
            roundPayoutRatio = roundPositionCount < 36 ? (36 - roundPositionCount) / roundPositionCount : 1;
            const actualNum = Number(actualResult);
            win = !isNaN(actualNum) && entryNumbers.includes(actualNum);
            const { individualBetSize, actualTotalCost } = calculateProportionalCoverage(betAmount, roundPositionCount, minChip);
            spinProfit = win ? (individualBetSize * 36) - actualTotalCost : -actualTotalCost;
          }
        } else if (enrichedRules && enrichedRules.bets && enrichedRules.bets.length > 0) {
          // Dynamic trigger evaluation based on strategy historical assertivity & pattern repetition
          const coverageCount = calculateCoverage(enrichedStrategy);
          const delayThreshold = Math.max(2, Math.floor(37 / (coverageCount || 1)) + 1);
          const strategyAssertivity = calculatePerformance(subHistory, enrichedStrategy);
          const repetition = calculateStrategyRepetition(subHistory, enrichedStrategy);
          
          const repMin = delayThreshold < 5 ? 2 : 3; 
          let trendConfidence = 50;
          if (repetition >= repMin) {
            trendConfidence = 82 + (repetition * 3.5);
          } else {
            trendConfidence = 35;
          }

          const finalConfidence = (strategyAssertivity * 0.4) + (trendConfidence * 0.6);
          const isTriggered = finalConfidence >= 70;

          if (isTriggered) {
            shouldBet = true;
            roundPositionCount = getStrategyPositionCount(enrichedStrategy);
            roundPayoutRatio = roundPositionCount < 36 ? (36 - roundPositionCount) / roundPositionCount : 1;
            spinProfit = strategyEngine.calculateStrategySpinProfit(enrichedStrategy, actualResult, betAmount, managementConfig);
            win = spinProfit > 0;
          }
        }
      }
    }

    // 2. UNIFIED SIMULATION AND METRICS PROCESSING (APPLIES TO ALL STRATEGIES)
    if (shouldBet) {
      totalRoundsCount++;
      const isPush = win === undefined && spinProfit === 0;

      if (!isPush) {
        // Track the uncapped consecutive losses (gales) needed to turn a streak into a win
        if (win) {
          absoluteMaxGaleNeeded = Math.max(absoluteMaxGaleNeeded, currentGaleStreak);
          currentGaleStreak = 0;
        } else {
          currentGaleStreak++;
          absoluteMaxGaleNeeded = Math.max(absoluteMaxGaleNeeded, currentGaleStreak);
        }

        // A. Update Win/Loss stats flatly for every individual bet operation
        if (win) {
          wins++;
          currentConsecutiveLosses = 0;
          if (!withPauseHasStopped) {
            winsWithPause++;
          }
        } else {
          losses++;
          currentConsecutiveLosses++;
          maxConsecutiveLosses = Math.max(maxConsecutiveLosses, currentConsecutiveLosses);
          if (!withPauseHasStopped) {
            lossesWithPause++;
          }
        }
      }

      // B. Update balances & Drawdown
      totalProfit += spinProfit;
      currentBalance += spinProfit;

      if (currentBalance > peak) peak = currentBalance;
      const drop = peak > 0 ? ((peak - currentBalance) / peak) * 100 : 0;
      if (drop > maxDrawdown) maxDrawdown = drop;

      // C. Update auto-pause / stop-win / stop-loss tracking
      if (!withPauseHasStopped) {
        withPauseRoundsCount++;
        profitWithPause += spinProfit;

        if (profitWithPause >= stopWinVal) {
          withPauseHasStopped = true;
          withPauseTriggerType = 'stop_win';
        } else if (profitWithPause <= -stopLossVal) {
          withPauseHasStopped = true;
          withPauseTriggerType = 'stop_loss';
        }
      }

      // E. Update progression state engine authoritatively (respecting 0..100 levels, keepAtMaxGale & original rules)
      if (!isPush && managementConfig && progState) {
        progState = updateProgressionState(
          progState,
          win,
          spinProfit,
          managementConfig,
          roundPositionCount,
          undefined,
          roundPayoutRatio
        );
        maxGaleReached = Math.max(maxGaleReached, progState.currentLevel || 0);
      }
    }
  }

  // Since each individual bet loss is now counted flatly during the loop,
  // we do not need to add an extra loss for outstanding gales at the end of the history.

  return {
    winRate: (wins / (wins + losses || 1)) * 100,
    wins,
    losses,
    totalProfit,
    maxDrawdown,
    maxConsecutiveLosses: isMartingale ? maxGaleReached : maxConsecutiveLosses,
    absoluteMaxGaleNeeded,
    autoPauseSim: {
      totalProfit: profitWithPause,
      wins: winsWithPause,
      losses: lossesWithPause,
      isTriggered: withPauseHasStopped,
      triggerType: withPauseTriggerType,
      preservedCapital: profitWithPause - totalProfit,
      roundsPlayed: withPauseHasStopped ? withPauseRoundsCount : totalRoundsCount
    }
  };
};

export const getStrategyPositionCount = (strategy: Strategy): number => {
  if (!strategy) return 1;
  if (strategy.id === 'system-roulette-tpa84') return 24;
  if (strategy.id === 'system-roulette-racetrack') return 6; // Physical chip average/base (Tiers is 6, Voisins is 9, Orphelins is 5)
  if (strategy.id === 'system-roulette-angel84') return 25;
  
  if (strategy.rules?.triggerConfig?.useRacetrackConfluence) {
    const sector = strategy.rules.triggerConfig.confluenceType;
    if (sector) {
      return getPositionCountForSignal({ entry: sector });
    }
  }
  
  if (strategy.rules?.bets && Array.isArray(strategy.rules.bets)) {
    let count = 0;
    strategy.rules.bets.forEach((bet: any) => {
      if (bet.type === 'number') {
        count += 1;
      } else if (bet.type === 'multi' && Array.isArray(bet.target)) {
        count += bet.target.length;
      } else if (bet.type === 'dozen' || bet.type === 'column' || bet.type === 'color' || bet.type === 'even_chance') {
        count += 1;
      } else {
        count += 1;
      }
    });
    if (count > 0) return count;
  }

  if (strategy.gameType === GameType.ROULETTE) {
    const coveredNumbers = getCoveredNumbersForStrategy(strategy);
    if (coveredNumbers && coveredNumbers.length > 0) {
      return coveredNumbers.length;
    }
  }
  return 1;
};

export const runBacktest = (
  history: GameResult[],
  strategy: Strategy,
  originalManagementConfig?: ManagementConfig,
  stopWin?: number,
  stopLoss?: number,
  maxGalesForBacktest?: number
) => {
  try {
    // Run the main simulation with the original management config directly (no forced mode override)
    const mainSim = runSingleBacktestSimulation(
      history,
      strategy,
      originalManagementConfig,
      stopWin,
      stopLoss,
      undefined
    );

    // 2. Compute bankroll requirements based on the actual maximum consecutive losses (maxGaleReached)
    const getSafeBankrollMetrics = (maxG: number) => {
      const positionCount = getStrategyPositionCount(strategy);
      const baseBet = originalManagementConfig?.initialBet || 10;
      const configuredGales = clampManagementLevels(originalManagementConfig?.levels);

      const getCost = (galesCount: number) => {
        const cappedGales = Math.min(100, Math.max(0, Math.floor(galesCount)));
        if (!originalManagementConfig) {
          return baseBet * positionCount * (cappedGales + 1);
        }

        const config = {
          ...originalManagementConfig,
          levels: cappedGales,
          gameTarget: strategy.gameType
        };
        let state = getInitialProgressionState(config, positionCount);
        let total = 0;

        const predictedEntry = String((strategy.rules as any)?.predictedEntry || '').toUpperCase();
        const strategyPayoutRatio = strategy.gameType === GameType.BACCARAT
          ? ((predictedEntry === 'TIE' || predictedEntry === 'T' || predictedEntry === 'EMPATE' || predictedEntry === 'TIER') ? 8 : (predictedEntry === 'BANKER' || predictedEntry === 'B') ? 0.95 : 1)
          : positionCount < 36
            ? (36 - positionCount) / positionCount
            : 1;

        for (let i = 0; i <= cappedGales; i++) {
          const bet = state.currentBetSize;
          total += bet;
          state = updateProgressionState(state, false, -bet, config, positionCount, undefined, strategyPayoutRatio);
        }
        return total;
      };
      
      const safeGalesForBankroll = Math.max(configuredGales, maxG);
      const realBankrollNeeded = getCost(safeGalesForBankroll);
      const observedBankrollNeeded = getCost(maxG);

      return {
        maxGaleNeeded: maxG,
        realBankrollNeeded,
        observedBankrollNeeded,
        safeBankrollConservative: getCost(safeGalesForBankroll + 2),
        safeBankrollModerate: getCost(safeGalesForBankroll + 1),
        safeBankrollAggressive: realBankrollNeeded
      };
    };

    const bankrollMetrics = getSafeBankrollMetrics(mainSim.absoluteMaxGaleNeeded);
    const rawRoi = (mainSim.totalProfit / Math.max(1, bankrollMetrics.observedBankrollNeeded)) * 100;
    const normalizedRoi = Math.abs(rawRoi) < 0.05 ? 0 : Number(rawRoi.toFixed(1));

    return {
      winRate: mainSim.winRate,
      wins: mainSim.wins,
      losses: mainSim.losses,
      totalProfit: mainSim.totalProfit,
      maxDrawdown: mainSim.maxDrawdown,
      roi: normalizedRoi,
      ...bankrollMetrics,
      autoPauseSim: mainSim.autoPauseSim
    };
  } catch (err: any) {
    console.error(`[Backtest Engine Error] Erro ao processar estratégia "${strategy.name}" (ID: ${strategy.id}):`, err);
    return {
      winRate: 0, wins: 0, losses: 0, totalProfit: 0, maxDrawdown: 0, roi: 0, ...defaultBankrollMetrics,
      error: err instanceof Error ? err.message : String(err),
      autoPauseSim: {
        totalProfit: 0,
        wins: 0,
        losses: 0,
        isTriggered: false,
        triggerType: null,
        preservedCapital: 0,
        roundsPlayed: 0
      }
    };
  }
};

/**
 * Executes a backtest asynchronously, using a Web Worker if available,
 * or falling back to synchronous execution on the main thread.
 */
export const runBacktestAsync = (
  history: GameResult[],
  strategy: Strategy,
  managementConfig?: ManagementConfig,
  stopWin?: number,
  stopLoss?: number,
  maxGalesForBacktest?: number
): Promise<any> => {
  return new Promise((resolve) => {
    // We execute in a setTimeout to avoid blocking the main thread during execution,
    // which prevents the browser UI from freezing and is 100% reliable in iframes where Workers hang.
    setTimeout(() => {
      try {
        const res = runBacktest(history, strategy, managementConfig, stopWin, stopLoss, maxGalesForBacktest);
        resolve(res);
      } catch (err: any) {
        console.error(`[Backtest Async Error] ${strategy.name}:`, err);
        resolve({
          winRate: 0, wins: 0, losses: 0, totalProfit: 0, maxDrawdown: 0, roi: 0, ...defaultBankrollMetrics,
          error: err instanceof Error ? err.message : String(err),
          autoPauseSim: { totalProfit: 0, wins: 0, losses: 0, isTriggered: false, triggerType: null, preservedCapital: 0, roundsPlayed: 0 }
        });
      }
    }, 10);
  });
};

// ============================================================================
// COMPARATIVE SIMULATOR ACROSS ALL 18 MANAGEMENT MODES WITH AI SIGNALS
// ============================================================================

export interface ManagementModeSimResult {
  mode: ManagementMode;
  label: string;
  winRate10: number;
  stopLossRate: number;
  positiveRate: number;
  maxRecoveryLevel: number;
  avgPeakLevel: number;
  maxDrawdownPct: number;
  avgProfit: number;
  score: number;
  fullHistoryScore?: number;
  recentScore?: number;
  recentAvgProfit?: number;
  recentPositiveRate?: number;
  recentWinRate10?: number;
  sessionsSimulated?: number;
}

export interface StrategyBaseSummary {
  id: string;
  name: string;
  isCustom: boolean;
  isAdaptive: boolean;
  isSystem?: boolean;
  isActive?: boolean;
  winRate: number;
  roi: number;
  totalEntries: number;
  wins: number;
  losses: number;
  recentWinRate?: number;
  recentRoi?: number;
  recentEntries?: number;
  recentWins?: number;
  recentLosses?: number;
  targetLabel: string;
  bestManagementMode?: ManagementMode;
  bestManagementLabel?: string;
  bestManagementWinRate10?: number;
  bestManagementAvgProfit?: number;
  topManagementModes?: StrategyIdealModeSummary[];
}

export interface BankrollOperationalProfile {
  tierId: 'micro' | 'low' | 'mid' | 'solid' | 'high';
  tierLabel: string;
  adaptToBankroll: boolean;
  tableMinChip: number;
  entryPct: number;
  effectiveEntryPct: number;
  initialBet: number;
  targetPct: number;
  targetAmount: number;
  stopLossPct: number;
  stopLossAmount: number;
  maxRecoveryLevels: number;
  keepAtMaxGale: boolean;
  isChipConstrained: boolean;
}

export interface ManagementComparisonOptions {
  strategies?: Strategy[];
  sourceMode?: 'COMBINED' | 'CREATED_STRATEGIES' | 'AI_ONLY' | string;
  tableMinChip?: number;
  adaptToBankroll?: boolean;
  entryPctOverride?: number;
  includePausedStrategies?: boolean;
  includeZeroEntrySummaries?: boolean;
  skipGlobalModeSimulation?: boolean;
  fastStrategyRanking?: boolean;
  evolveManagement?: boolean;
  existingEvolvedModes?: EvolvedManagementMode[];
  hybridPositiveModes?: boolean;
}

export interface ManagementComparisonSummary {
  bankrollAmount: number;
  initialBet: number;
  target10Amount: number;
  stopLoss50Amount: number;
  operationalProfile: BankrollOperationalProfile;
  signalsAnalyzed: number;
  recentSignalsAnalyzed?: number;
  aiBaseWinRate: number;
  sessionsSimulated: number;
  historyCount: number;
  sourceMode: string;
  sourceLabel: string;
  bestOverallMode: ManagementModeSimResult | null;
  bestFor10Mode: ManagementModeSimResult | null;
  bestLowRiskMode: ManagementModeSimResult | null;
  strategySummaries: StrategyBaseSummary[];
  modes: ManagementModeSimResult[];
  evolvedManagementModes?: EvolvedManagementMode[];
  managementEvolutionLogs?: ManagementEvolutionLog[];
}

export const MANAGEMENT_MODE_LABELS: Record<ManagementMode, string> = {
  [ManagementMode.MARTINGALE]: 'Martingale',
  [ManagementMode.SOROS]: 'Soros Híbrido (Soros + Cirúrgico)',
  [ManagementMode.FIBONACCI]: 'Fibonacci',
  [ManagementMode.CYCLIC]: 'Cíclico [1-2-4-8-16]',
  [ManagementMode.SISTEMA_2_GANHOS]: 'Sistema de 2 Ganhos',
  [ManagementMode.SISTEMA_2U_REC1]: 'Sistema +2U / Rec -1U',
  [ManagementMode.D_ALEMBERT]: "D'Alembert (+1 / -1)",
  [ManagementMode.OSCARS_GRIND]: "Oscar's Grind Híbrido (Oscar + Cirúrgico)",
  [ManagementMode.LABOUCHERE]: 'Labouchere',
  [ManagementMode.REVERSE_MARTINGALE]: 'Martingale Reverso Híbrido (+ Fibonacci)',
  [ManagementMode.SYSTEM_1326]: 'Sistema 1-3-2-6 Híbrido (+ Cirúrgico 2L)',
  [ManagementMode.KELLY_CRITERION]: 'Critério de Kelly',
  [ManagementMode.NIVEL_FIXO_RECUPERACAO]: 'NFR84 (Nível Fixo Rec.)',
  [ManagementMode.STAR_2_2]: 'Estrela 2-2 (Star 2-2)',
  [ManagementMode.STAR_2_0]: 'Estrela 2-0 (Star 2-0)',
  [ManagementMode.DUTCH]: 'Dutch (Holandesa)',
  [ManagementMode.PADOVAN]: 'Progressão Padovan',
  [ManagementMode.OSCAR_GRID_ULTIMATE]: 'Oscar Grid Ultimate Híbrido (1–100)',
  [ManagementMode.TITAN_HIBRIDO]: 'Titan Híbrido (Kelly + Soros 3x)',
  [ManagementMode.APEX_KELLY_SOROS]: 'Apex Kelly-Soros (Kelly + Soros 2x)',
  [ManagementMode.SOBERANO_HIBRIDO]: 'Soberano Híbrido (Oscar Grid + Soros 3x)',
  [ManagementMode.RELAMPAGO_HIBRIDO]: 'Relâmpago Híbrido (Paroli 3x + Fibonacci)',
  [ManagementMode.FENIX_HIBRIDO]: 'Fênix Híbrido (1-3-2-6 + Cirúrgico 2L)',
  [ManagementMode.AGUIA_DUPLA]: 'Águia Dupla (Soros 2x + 2 Ganhos)'
};

export function getManagementModeDisplayLabel(
  mode: ManagementMode,
  hybridPositive: boolean = true
): string {
  if (!hybridPositive) {
    if (mode === ManagementMode.SOROS) return 'Soros (Acumulação)';
    if (mode === ManagementMode.REVERSE_MARTINGALE) return 'Martingale Reverso';
    if (mode === ManagementMode.SYSTEM_1326) return 'Sistema 1-3-2-6';
    if (mode === ManagementMode.OSCARS_GRIND) return "Oscar's Grind";
    if (mode === ManagementMode.OSCAR_GRID_ULTIMATE) return 'Oscar Grid Ultimate';
  }
  return MANAGEMENT_MODE_LABELS[mode] || mode;
}

interface AISignalOutcome {
  isWin: boolean;
  isPush: boolean;
  payoutRatio: number;
}

function normalizeTargetChar(raw?: string): 'P' | 'B' | 'T' | null {
  const s = String(raw || '').toUpperCase().trim();
  if (!s) return null;
  if (s === 'P' || s === 'PLAYER' || s === 'JOGADOR' || s === 'J') return 'P';
  if (s === 'B' || s === 'BANKER' || s === 'BANCA' || s === 'BANQUEIRO') return 'B';
  if (s === 'T' || s === 'TIE' || s === 'TIER' || s === 'EMPATE' || s === 'E') return 'T';
  return null;
}

interface CompiledBaccaratStrategy {
  id: string;
  name: string;
  isActive: boolean;
  isCustom: boolean;
  isAdaptive: boolean;
  isSystem: boolean;
  invertTarget: boolean;
  delayThreshold: number;
  seq: Array<'P' | 'B' | 'T'> | null;
  fixedTarget: 'P' | 'B' | 'T' | null;
  baccaratPattern: any[] | null;
  minedId: string | null;
  targetLabel: string;
}

function compileBaccaratStrategy(strategy: Strategy): CompiledBaccaratStrategy | null {
  const enriched = getEnrichedRules(strategy.name, strategy.rules, GameType.BACCARAT);
  const minedId = enriched?.minedId || (strategy.rules as any)?.minedId || null;
  const seqRaw: string[] | undefined = Array.isArray(enriched?.sequencePattern) && enriched.sequencePattern.length > 0
    ? enriched.sequencePattern
    : (Array.isArray((strategy.rules as any)?.pattern) && (strategy.rules as any).pattern.length > 0
      ? (strategy.rules as any).pattern
      : undefined);

  let seq: Array<'P' | 'B' | 'T'> | null = null;
  if (seqRaw && seqRaw.length > 0) {
    const normalized = seqRaw.map(v => normalizeTargetChar(v));
    if (normalized.every(Boolean)) {
      seq = normalized as Array<'P' | 'B' | 'T'>;
    }
  }

  const rawTarget =
    enriched?.predictedEntry ||
    (strategy.rules as any)?.target ||
    strategy.rules?.bets?.[0]?.target ||
    strategy.rules?.bets?.[0]?.type;
  const fixedTarget = normalizeTargetChar(rawTarget);
  const baccaratPattern = Array.isArray(enriched?.baccaratPattern) && enriched.baccaratPattern.length > 0
    ? enriched.baccaratPattern
    : null;

  const isSystem = Boolean(strategy.isSystem || strategy.id.startsWith('system-'));
  const isAdaptive = strategy.id.startsWith('adaptive-') || strategy.id.startsWith('mined-');
  const isCustom = !isSystem;
  const invertTarget = Boolean((strategy.rules as any)?.invertTarget || enriched?.invertTarget);
  const delayThreshold = normalizeDelayThreshold((strategy.rules as any)?.delayThreshold ?? enriched?.delayThreshold);

  if (!seq && !fixedTarget && !baccaratPattern && !minedId && !isSystem) {
    return null;
  }

  const targetLabel = fixedTarget === 'T'
    ? 'Tie (8:1)'
    : fixedTarget === 'B'
      ? 'Banker'
      : fixedTarget === 'P'
        ? 'Player'
        : isSystem
          ? (invertTarget ? 'Dinâmico (Invertido)' : 'Dinâmico')
          : 'Dinâmico';

  return {
    id: strategy.id,
    name: strategy.name,
    isActive: Boolean(strategy.isActive),
    isCustom,
    isAdaptive,
    isSystem,
    invertTarget,
    delayThreshold,
    seq,
    fixedTarget,
    baccaratPattern,
    minedId,
    targetLabel
  };
}

function evaluateCompiledBaccaratAt(
  compiled: CompiledBaccaratStrategy,
  outcomes: Array<'P' | 'B' | 'T'>,
  outcomeStr: string,
  i: number,
  getVisualSub48: () => GameResult[],
  ngramCounts: Map<string, { P: number; B: number; T: number }>,
  pDelay: number,
  bDelay: number,
  recentP: number,
  recentB: number,
  evalMined?: (minedId: string, stepIdx: number) => 'P' | 'B' | 'T' | null
): 'P' | 'B' | 'T' | null {
  if (isBaccaratSystemStrategyId(compiled.id)) {
    return evaluateSystemBaccaratSignalAt(
      compiled.id,
      compiled.invertTarget,
      compiled.delayThreshold,
      outcomeStr,
      i,
      ngramCounts,
      pDelay,
      bDelay,
      recentP,
      recentB
    );
  }

  if (compiled.minedId) {
    if (i < 3) return null;
    if (evalMined) {
      return evalMined(compiled.minedId, i);
    }
    const trigger = evaluateMinedPatternTrigger(compiled.minedId, getVisualSub48());
    return trigger ? normalizeTargetChar(trigger) : null;
  }

  if (compiled.seq && compiled.fixedTarget) {
    const seqLen = compiled.seq.length;
    if (i < seqLen) return null;
    for (let k = 0; k < seqLen; k++) {
      if (outcomes[i - seqLen + k] !== compiled.seq[k]) return null;
    }
    return compiled.fixedTarget;
  }

  if (compiled.baccaratPattern) {
    const sig = checkBaccaratPattern(compiled.baccaratPattern, getVisualSub48(), compiled.fixedTarget || undefined);
    return sig ? normalizeTargetChar(sig) : null;
  }

  if (compiled.fixedTarget) {
    return i >= 1 ? compiled.fixedTarget : null;
  }

  return null;
}

function buildComparisonSignalStream(
  history: GameResult[],
  gameType: GameType,
  strategies: Strategy[] = [],
  sourceMode: string = 'COMBINED',
  includePausedStrategies: boolean = false,
  includeZeroEntrySummaries: boolean = false
): {
  stream: AISignalOutcome[];
  strategySummaries: StrategyBaseSummary[];
  strategyStreams: Record<string, AISignalOutcome[]>;
  sourceLabel: string;
} {
  const filtered = history.filter(h => h.gameType === gameType);
  if (filtered.length < 6) {
    return {
      stream: [],
      strategySummaries: [],
      strategyStreams: {},
      sourceLabel: 'Aguardando Mín. 6 Rodadas'
    };
  }

  const firstTs = filtered[0]?.timestamp || 0;
  const lastTs = filtered[filtered.length - 1]?.timestamp || 0;
  const chrono = firstTs > 0 && lastTs > 0 && firstTs !== lastTs
    ? [...filtered].sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0))
    : [...filtered].reverse();

  const stream: AISignalOutcome[] = [];

  if (gameType === GameType.BACCARAT) {
    const outcomes = chrono.map(h => normalizeBaccaratOutcome(h.result));
    const outcomeStr = outcomes.join('');
    const ngramCounts = new Map<string, { P: number; B: number; T: number }>();

    const activeBaccaratStrategies = strategies
      .filter(s => s.gameType === GameType.BACCARAT && (includePausedStrategies || s.isActive))
      .map(s => compileBaccaratStrategy(s))
      .filter((c): c is CompiledBaccaratStrategy => c !== null);

    const hasCustomStrategies = activeBaccaratStrategies.some(c => c.isActive && c.isCustom);
    const customCount = hasCustomStrategies
      ? activeBaccaratStrategies.reduce((acc, c) => acc + (c.isActive && c.isCustom ? 1 : 0), 0)
      : 0;
    const selectedSpecific = sourceMode !== 'COMBINED' && sourceMode !== 'CREATED_STRATEGIES' && sourceMode !== 'AI_ONLY'
      ? activeBaccaratStrategies.find(c => c.id === sourceMode) || null
      : null;

    const stratCounters: Record<string, { wins: number; losses: number }> = {};
    const stratStreams: Record<string, AISignalOutcome[]> = {};
    for (const cs of activeBaccaratStrategies) {
      stratCounters[cs.id] = { wins: 0, losses: 0 };
      stratStreams[cs.id] = [];
    }

    let pDelay = 0;
    let bDelay = 0;
    let recentP = 0;
    let recentB = 0;

    const hasMinedStrategies = activeBaccaratStrategies.some(cs => Boolean(cs.minedId));
    const hasRoadMinedStrategies = activeBaccaratStrategies.some(cs => Boolean(cs.minedId && minedPatternNeedsRoads(cs.minedId)));
    const incrementalRoadTracker = hasRoadMinedStrategies
      ? createIncrementalBaccaratRoadTracker(outcomes.length)
      : null;

    // Cache chronological tail once per step across all mined strategies
    const stepMinedCtx = {
      stepIdx: -1,
      chronoTail: [] as GameResult[]
    };
    const evalMinedAtStep = (minedId: string, stepIdx: number): 'P' | 'B' | 'T' | null => {
      if (stepMinedCtx.stepIdx !== stepIdx) {
        stepMinedCtx.stepIdx = stepIdx;
        stepMinedCtx.chronoTail = chrono.slice(Math.max(0, stepIdx - 60), stepIdx);
      }
      const roadSnap = incrementalRoadTracker && minedPatternNeedsRoads(minedId)
        ? incrementalRoadTracker.snapshot
        : undefined;
      const trig = evaluateMinedPatternWithRoads(minedId, stepMinedCtx.chronoTail, roadSnap);
      return trig ? normalizeTargetChar(trig) : null;
    };

    let cachedVisualStep = -1;
    let cachedVisual48: GameResult[] = [];
    let currentLoopStep = 0;
    const getVisualSub48 = (): GameResult[] => {
      if (cachedVisualStep !== currentLoopStep) {
        cachedVisualStep = currentLoopStep;
        cachedVisual48 = currentLoopStep >= 1
          ? chrono.slice(Math.max(0, currentLoopStep - 48), currentLoopStep).reverse()
          : [];
      }
      return cachedVisual48;
    };

    for (let i = 0; i < outcomes.length; i++) {
      currentLoopStep = i;
      const actual = outcomes[i];
      let firstCustomPred: 'P' | 'B' | 'T' | null = null;
      let firstAnyPred: 'P' | 'B' | 'T' | null = null;
      let selectedSpecificPred: 'P' | 'B' | 'T' | null = null;

      // Update per-strategy base statistics online (zero lookahead) in a single pass
      if (i >= 2 && activeBaccaratStrategies.length > 0) {
        for (const cs of activeBaccaratStrategies) {
          const pred = evaluateCompiledBaccaratAt(
            cs,
            outcomes,
            outcomeStr,
            i,
            getVisualSub48,
            ngramCounts,
            pDelay,
            bDelay,
            recentP,
            recentB,
            evalMinedAtStep
          );
          if (pred) {
            if (cs.isActive) {
              if (firstAnyPred === null) firstAnyPred = pred;
              if (cs.isCustom && firstCustomPred === null) firstCustomPred = pred;
            }
            if (selectedSpecific && cs === selectedSpecific) selectedSpecificPred = pred;

            if (pred === 'T') {
              const isWin = actual === 'T';
              if (isWin) stratCounters[cs.id].wins++;
              else stratCounters[cs.id].losses++;
              stratStreams[cs.id].push({
                isWin,
                isPush: false,
                payoutRatio: 8
              });
            } else if (actual === 'T') {
              stratStreams[cs.id].push({
                isWin: false,
                isPush: true,
                payoutRatio: pred === 'B' ? 0.95 : 1
              });
            } else {
              const isWin = actual === pred;
              if (isWin) stratCounters[cs.id].wins++;
              else stratCounters[cs.id].losses++;
              stratStreams[cs.id].push({
                isWin,
                isPush: false,
                payoutRatio: pred === 'B' ? 0.95 : 1
              });
            }
          }
        }
      }

      if (i >= 6) {
        let chosenTarget: 'P' | 'B' | 'T' | null = null;

        if (selectedSpecific) {
          chosenTarget = selectedSpecificPred;
        } else if (sourceMode === 'CREATED_STRATEGIES') {
          chosenTarget = hasCustomStrategies ? firstCustomPred : firstAnyPred;
        } else {
          // AI_ONLY or COMBINED
          if (sourceMode === 'COMBINED' && hasCustomStrategies) {
            chosenTarget = firstCustomPred;
          }

          if (!chosenTarget) {
            let bestConf = 0;
            for (let len = 6; len >= 2; len--) {
              if (i < len) continue;
              const key = outcomeStr.slice(i - len, i);
              const stats = ngramCounts.get(key);
              if (!stats) continue;

              const decisivePB = stats.P + stats.B;
              if (decisivePB >= (len <= 3 ? 3 : 2)) {
                const pRate = stats.P / decisivePB;
                const bRate = stats.B / decisivePB;
                if (pRate >= 0.60 && pRate > bestConf) {
                  bestConf = pRate;
                  chosenTarget = 'P';
                }
                if (bRate >= 0.60 && bRate > bestConf) {
                  bestConf = bRate;
                  chosenTarget = 'B';
                }
              }
              const totalAll = decisivePB + stats.T;
              if (totalAll >= 2 && stats.T >= 2) {
                const tRate = stats.T / totalAll;
                if (tRate >= 0.28 && (tRate * 2.2) > bestConf) {
                  bestConf = tRate * 2.2;
                  chosenTarget = 'T';
                }
              }
            }

            if (!chosenTarget) {
              const startR = Math.max(0, i - 12);
              const recentLen = i - startR;
              let swaps = 0;
              let pHits = 0;
              let bHits = 0;
              for (let r = startR; r < i; r++) {
                const val = outcomes[r];
                if (val === 'P') pHits++;
                else if (val === 'B') bHits++;
                if (r > startR && val !== outcomes[r - 1]) swaps++;
              }
              const last = outcomes[i - 1];
              if (swaps >= Math.floor(recentLen * 0.65) && (last === 'P' || last === 'B')) {
                chosenTarget = last === 'P' ? 'B' : 'P';
              } else {
                chosenTarget = pHits > bHits ? 'P' : 'B';
              }
            }
          }
        }

        if (chosenTarget === 'T') {
          stream.push({
            isWin: actual === 'T',
            isPush: false,
            payoutRatio: 8
          });
        } else if (chosenTarget !== null) {
          if (actual === 'T') {
            stream.push({
              isWin: false,
              isPush: true,
              payoutRatio: chosenTarget === 'B' ? 0.95 : 1
            });
          } else {
            stream.push({
              isWin: actual === chosenTarget,
              isPush: false,
              payoutRatio: chosenTarget === 'B' ? 0.95 : 1
            });
          }
        }
      }

      // Update O(1) incremental N-grams and sliding window counters
      for (let len = 2; len <= 6; len++) {
        if (i < len) continue;
        const key = outcomeStr.slice(i - len, i);
        let entry = ngramCounts.get(key);
        if (!entry) {
          entry = { P: 0, B: 0, T: 0 };
          ngramCounts.set(key, entry);
        }
        entry[actual]++;
      }

      pDelay = actual === 'P' ? 0 : pDelay + 1;
      bDelay = actual === 'B' ? 0 : bDelay + 1;
      if (actual === 'P') recentP++;
      if (actual === 'B') recentB++;
      if (i >= 20) {
        const dropped = outcomes[i - 20];
        if (dropped === 'P') recentP = Math.max(0, recentP - 1);
        if (dropped === 'B') recentB = Math.max(0, recentB - 1);
      }
      if (incrementalRoadTracker) {
        incrementalRoadTracker.advance(actual);
      }
    }

    const strategySummaries: StrategyBaseSummary[] = activeBaccaratStrategies
      .map(cs => {
        const c = stratCounters[cs.id] || { wins: 0, losses: 0 };
        const sStream = stratStreams[cs.id] || [];
        const total = c.wins + c.losses;
        const wr = total > 0 ? Number(((c.wins / total) * 100).toFixed(1)) : 0;
        let netUnits = 0;
        let decisiveCount = 0;
        const recentWindowCap = 25;
        let recentWins = 0;
        let recentLosses = 0;
        let recentNetUnits = 0;
        let recentDecisive = 0;

        for (let idx = 0; idx < sStream.length; idx++) {
          const sig = sStream[idx];
          if (sig.isPush) continue;
          decisiveCount++;
          netUnits += sig.isWin ? sig.payoutRatio : -1;
        }
        // Compute trailing recent-shoe performance over the last 25 decisive entries of this strategy
        for (let idx = sStream.length - 1; idx >= 0 && recentDecisive < recentWindowCap; idx--) {
          const sig = sStream[idx];
          if (sig.isPush) continue;
          recentDecisive++;
          if (sig.isWin) {
            recentWins++;
            recentNetUnits += sig.payoutRatio;
          } else {
            recentLosses++;
            recentNetUnits -= 1;
          }
        }

        const roi = decisiveCount > 0 ? Number(((netUnits / decisiveCount) * 100).toFixed(1)) : 0;
        const recentWinRate = recentDecisive > 0 ? Number(((recentWins / recentDecisive) * 100).toFixed(1)) : 0;
        const recentRoi = recentDecisive > 0 ? Number(((recentNetUnits / recentDecisive) * 100).toFixed(1)) : 0;

        return {
          id: cs.id,
          name: cs.name,
          isCustom: cs.isCustom,
          isAdaptive: cs.isAdaptive,
          isSystem: cs.isSystem,
          isActive: cs.isActive,
          winRate: wr,
          roi,
          totalEntries: total,
          wins: c.wins,
          losses: c.losses,
          recentWinRate,
          recentRoi,
          recentEntries: recentDecisive,
          recentWins,
          recentLosses,
          targetLabel: cs.targetLabel
        };
      })
      .filter(s => includeZeroEntrySummaries || s.totalEntries > 0)
      .sort((a, b) => {
        if (a.isCustom !== b.isCustom) return a.isCustom ? -1 : 1;
        if (b.winRate !== a.winRate) return b.winRate - a.winRate;
        return b.roi - a.roi;
      });

    const sourceLabel = selectedSpecific
      ? selectedSpecific.name
      : sourceMode === 'CREATED_STRATEGIES'
        ? (customCount > 0 ? `Estratégias Criadas (${customCount})` : 'Estratégias Ativas')
        : sourceMode === 'AI_ONLY'
          ? 'IA Adaptativa (2–6 Rodadas)'
          : (customCount > 0
              ? `Estratégias Criadas (${customCount}) + IA Adaptativa`
              : 'IA Adaptativa (2–6 Rodadas)');

    return { stream, strategySummaries, strategyStreams: stratStreams, sourceLabel };
  }

  // Roulette fallback (if ever called with ROULETTE)
  const sliced = chrono.slice(-1500);
  for (let i = 10; i < sliced.length; i++) {
    const subNewest = sliced.slice(Math.max(0, i - 37), i).reverse();
    const trends = trendAnalysisEngine.getRouletteTrends(subNewest, true);
    const sig = trends?.mostAssertive || findMostProbableEntry(subNewest, 'roulette');
    if (sig && sig.entry) {
      const isWin = checkWin(sliced[i].result, sig.entry);
      const payoutRatio = calculatePayoutRatioForEntry(sig.entry);
      stream.push({ isWin, isPush: false, payoutRatio });
    }
  }

  return {
    stream,
    strategySummaries: [],
    strategyStreams: {},
    sourceLabel: 'IA Adaptativa'
  };
}

const POSITIVE_CYCLE_MODES = new Set<ManagementMode>([
  ManagementMode.SOROS,
  ManagementMode.REVERSE_MARTINGALE,
  ManagementMode.SYSTEM_1326,
  ManagementMode.OSCARS_GRIND,
  ManagementMode.OSCAR_GRID_ULTIMATE
]);

function snapBetToRealChip(rawBet: number, tableMinChip: number, maxBudget: number): number {
  const safeMin = Math.max(1, Math.round(Number(tableMinChip) || 1));
  if (rawBet <= safeMin) return safeMin;
  const step = safeMin >= 5 ? 5 : 1;
  let snapped = Math.round(rawBet / step) * step;
  if (snapped < safeMin) snapped = safeMin;
  if (maxBudget > safeMin && snapped > maxBudget) {
    snapped = Math.max(safeMin, Math.floor(maxBudget / step) * step);
  }
  return Math.round(snapped);
}

export function resolveBankrollOperationalProfile(
  bankrollAmount: number,
  options?: Pick<ManagementComparisonOptions, 'tableMinChip' | 'adaptToBankroll' | 'entryPctOverride'>
): BankrollOperationalProfile {
  const safeBankroll = Math.max(10, Number(bankrollAmount) || 1000);
  const adaptToBankroll = options?.adaptToBankroll === true;
  const hasExplicitMinChip = options?.tableMinChip !== undefined && Number(options.tableMinChip) > 0;
  const tableMinChip = hasExplicitMinChip
    ? Math.max(1, Math.round(Number(options!.tableMinChip)))
    : 1;
  const rawEntryPctOverride = Number(options?.entryPctOverride);
  const customEntryPct = Number.isFinite(rawEntryPctOverride) && rawEntryPctOverride >= 1
    ? Math.max(1, Math.min(10, Math.round(rawEntryPctOverride)))
    : 1;

  if (!adaptToBankroll) {
    const rawInitial = Number((safeBankroll * (customEntryPct / 100)).toFixed(2));
    const initialBet = snapBetToRealChip(rawInitial, tableMinChip, safeBankroll * 0.50);
    const effectiveEntryPct = Number(((initialBet / safeBankroll) * 100).toFixed(2));
    return {
      tierId: safeBankroll <= 150 ? 'micro' : safeBankroll < 500 ? 'low' : safeBankroll < 1000 ? 'mid' : safeBankroll < 5000 ? 'solid' : 'high',
      tierLabel: `Base Fixa ${customEntryPct}%`,
      adaptToBankroll: false,
      tableMinChip,
      entryPct: customEntryPct,
      effectiveEntryPct,
      initialBet,
      targetPct: 10,
      targetAmount: Number((safeBankroll * 1.10).toFixed(2)),
      stopLossPct: 50,
      stopLossAmount: Number((safeBankroll * 0.50).toFixed(2)),
      maxRecoveryLevels: 100,
      keepAtMaxGale: true,
      isChipConstrained: hasExplicitMinChip && initialBet > rawInitial * 1.05
    };
  }

  let tierId: BankrollOperationalProfile['tierId'];
  let tierLabel: string;
  let entryPct: number;
  let targetPct: number;
  let stopLossPct: number;
  let maxRecoveryLevels: number;
  let keepAtMaxGale: boolean;

  if (safeBankroll <= 150) {
    tierId = 'micro';
    tierLabel = 'Micro Banca (Proteção Máxima)';
    entryPct = 1.0;
    targetPct = 15;
    stopLossPct = 35;
    maxRecoveryLevels = 4;
    keepAtMaxGale = false;
  } else if (safeBankroll < 500) {
    tierId = 'low';
    tierLabel = 'Banca Inicial (Controle Curto)';
    entryPct = 1.0;
    targetPct = 12;
    stopLossPct = 40;
    maxRecoveryLevels = 5;
    keepAtMaxGale = false;
  } else if (safeBankroll < 1000) {
    tierId = 'mid';
    tierLabel = 'Banca Intermediária (Equilibrada)';
    entryPct = 1.0;
    targetPct = 10;
    stopLossPct = 45;
    maxRecoveryLevels = 6;
    keepAtMaxGale = false;
  } else if (safeBankroll < 5000) {
    tierId = 'solid';
    tierLabel = 'Banca Sólida (Gestão Profissional)';
    entryPct = 0.8;
    targetPct = 8;
    stopLossPct = 30;
    maxRecoveryLevels = 8;
    keepAtMaxGale = false;
  } else {
    tierId = 'high';
    tierLabel = 'Banca Alta (Preservação & Escala)';
    entryPct = 0.5;
    targetPct = 5;
    stopLossPct = 20;
    maxRecoveryLevels = 10;
    keepAtMaxGale = false;
  }

  const effectiveTableMinChip = hasExplicitMinChip ? tableMinChip : 1.00;
  const idealInitialBet = safeBankroll * (entryPct / 100);
  const initialBet = snapBetToRealChip(idealInitialBet, effectiveTableMinChip, safeBankroll * 0.50);
  const effectiveEntryPct = Number(((initialBet / safeBankroll) * 100).toFixed(2));
  const targetAmount = Number((safeBankroll * (1 + targetPct / 100)).toFixed(2));
  const stopLossAmount = Number((safeBankroll * (1 - stopLossPct / 100)).toFixed(2));

  return {
    tierId,
    tierLabel,
    adaptToBankroll: true,
    tableMinChip: effectiveTableMinChip,
    entryPct,
    effectiveEntryPct,
    initialBet,
    targetPct,
    targetAmount,
    stopLossPct,
    stopLossAmount,
    maxRecoveryLevels,
    keepAtMaxGale,
    isChipConstrained: initialBet > idealInitialBet * 1.10 || effectiveEntryPct >= 2.5
  };
}

function simulateModesForStream(
  stream: AISignalOutcome[],
  gameType: GameType,
  safeBankroll: number,
  profile: BankrollOperationalProfile,
  numSessions: number,
  maxStepsPerSession: number,
  fullSequentialCoverage: boolean = false,
  hybridPositiveModes: boolean = true
): ManagementModeSimResult[] {
  const allModes = Object.values(ManagementMode);
  const initialBet = profile.initialBet;
  const minBetFloor = Math.max(0.01, profile.tableMinChip);
  const targetAmount = profile.targetAmount;
  const stopLossAmount = profile.stopLossAmount;

  const modeResults: ManagementModeSimResult[] = allModes.map(mode => {
    const isPosHybrid = POSITIVE_CYCLE_MODES.has(mode);
    const config: ManagementConfig & { initialBalance?: number } = {
      mode,
      profile: RiskProfile.MODERATE,
      initialBet,
      minChip: initialBet,
      minBet: minBetFloor,
      levels: profile.maxRecoveryLevels,
      gameTarget: gameType,
      keepAtMaxGale: profile.keepAtMaxGale,
      initialBalance: safeBankroll,
      targetProfit: Math.max(initialBet, Number((targetAmount - safeBankroll).toFixed(2))),
      stopLoss: Math.max(initialBet, Number((safeBankroll - stopLossAmount).toFixed(2))),
      hybridPositiveEnabled: isPosHybrid
    };

    let hit10Count = 0;
    let hitStopLossCount = 0;
    let positiveCount = 0;
    let maxRecoveryLevel = 0;
    let totalPeakLevels = 0;
    let worstDrawdownPct = 0;
    let totalSessionProfit = 0;
    let effectiveSessions = 0;

    if (fullSequentialCoverage && stream.length >= 20) {
      let cursor = 0;
      while (cursor < stream.length) {
        let state = getInitialProgressionState(config, 1);
        let balance = safeBankroll;
        let peakBalance = safeBankroll;
        let sessionPeakLevel = 0;
        let reachedTarget = false;
        let hitStopLoss = false;
        let stepsInSession = 0;

        while (cursor < stream.length && stepsInSession < maxStepsPerSession) {
          if (balance < minBetFloor) {
            hitStopLoss = true;
            break;
          }
          const sig = stream[cursor++];
          if (sig.isPush) continue;
          stepsInSession++;

          const desiredBet = Math.max(minBetFloor, state.currentBetSize);
          const stake = desiredBet <= balance ? desiredBet : Math.max(minBetFloor, Math.floor(balance));
          const profit = sig.isWin ? stake * sig.payoutRatio : -stake;
          balance = Math.round((balance + profit) * 100) / 100;

          if (balance > peakBalance) peakBalance = balance;
          const ddPct = peakBalance > 0 ? ((peakBalance - balance) / peakBalance) * 100 : 0;
          if (ddPct > worstDrawdownPct) worstDrawdownPct = ddPct;

          state = updateProgressionState(
            state,
            sig.isWin,
            profit,
            config,
            1,
            initialBet,
            sig.payoutRatio
          );

          const lvl = state.currentLevel || 0;
          if (lvl > sessionPeakLevel) sessionPeakLevel = lvl;
          if (lvl > maxRecoveryLevel) maxRecoveryLevel = lvl;

          if (balance >= targetAmount) {
            reachedTarget = true;
            break;
          }
          if (balance <= stopLossAmount || balance < minBetFloor) {
            hitStopLoss = true;
            break;
          }
        }

        // Ignore tiny unclosed tail (< 5 hands) at the very end when at least 1 full session finished
        if (stepsInSession === 0 || (!reachedTarget && !hitStopLoss && stepsInSession < 5 && effectiveSessions > 0)) {
          continue;
        }

        effectiveSessions++;
        if (reachedTarget) hit10Count++;
        if (hitStopLoss) hitStopLossCount++;
        if (!hitStopLoss && balance > safeBankroll) positiveCount++;
        totalPeakLevels += sessionPeakLevel;
        totalSessionProfit += (balance - safeBankroll);
      }
    }

    // Fallback to multi-start sampling only when sequential pass yielded < 3 sessions (very small histories)
    if (effectiveSessions < 3) {
      hit10Count = 0;
      hitStopLossCount = 0;
      positiveCount = 0;
      maxRecoveryLevel = 0;
      totalPeakLevels = 0;
      worstDrawdownPct = 0;
      totalSessionProfit = 0;
      effectiveSessions = numSessions;

      for (let s = 0; s < numSessions; s++) {
        const startOffset = Math.floor((s * stream.length) / numSessions) % stream.length;
        let state = getInitialProgressionState(config, 1);
        let balance = safeBankroll;
        let peakBalance = safeBankroll;
        let sessionPeakLevel = 0;
        let reachedTarget = false;
        let hitStopLoss = false;

        for (let step = 0; step < maxStepsPerSession; step++) {
          if (balance < minBetFloor) {
            hitStopLoss = true;
            break;
          }
          const sig = stream[(startOffset + step) % stream.length];
          if (sig.isPush) continue;

          const desiredBet = Math.max(minBetFloor, state.currentBetSize);
          const stake = desiredBet <= balance ? desiredBet : Math.max(minBetFloor, Math.floor(balance));
          const profit = sig.isWin ? stake * sig.payoutRatio : -stake;
          balance = Math.round((balance + profit) * 100) / 100;

          if (balance > peakBalance) peakBalance = balance;
          const ddPct = peakBalance > 0 ? ((peakBalance - balance) / peakBalance) * 100 : 0;
          if (ddPct > worstDrawdownPct) worstDrawdownPct = ddPct;

          state = updateProgressionState(
            state,
            sig.isWin,
            profit,
            config,
            1,
            initialBet,
            sig.payoutRatio
          );

          const lvl = state.currentLevel || 0;
          if (lvl > sessionPeakLevel) sessionPeakLevel = lvl;
          if (lvl > maxRecoveryLevel) maxRecoveryLevel = lvl;

          if (balance >= targetAmount) {
            reachedTarget = true;
            break;
          }
          if (balance <= stopLossAmount || balance < minBetFloor) {
            hitStopLoss = true;
            break;
          }
        }

        if (reachedTarget) hit10Count++;
        if (hitStopLoss) hitStopLossCount++;
        if (!hitStopLoss && balance > safeBankroll) positiveCount++;
        totalPeakLevels += sessionPeakLevel;
        totalSessionProfit += (balance - safeBankroll);
      }
    }

    const winRate10 = Number(((hit10Count / effectiveSessions) * 100).toFixed(1));
    const stopLossRate = Number(((hitStopLossCount / effectiveSessions) * 100).toFixed(1));
    const positiveRate = Number(((positiveCount / effectiveSessions) * 100).toFixed(1));
    const avgPeakLevel = Number((totalPeakLevels / effectiveSessions).toFixed(1));
    const avgProfit = Number((totalSessionProfit / effectiveSessions).toFixed(2));
    const clampedDrawdownPct = Number(Math.min(100, worstDrawdownPct).toFixed(1));

    const avgProfitPct = safeBankroll > 0
      ? Math.max(-60, Math.min(60, (avgProfit / safeBankroll) * 100))
      : 0;
    const negativeProfitPenalty = avgProfit < 0
      ? Math.min(25, Math.abs(avgProfitPct) * 0.9 + 4)
      : 0;

    // Fair composite score: values real profitability (ROI%), target completion, positive sessions,
    // and capital preservation without artificially inflating flat/non-recovering modes.
    const score = Number((
      (winRate10 * 0.45) +
      (positiveRate * 0.35) +
      (avgProfitPct * 1.45) -
      (stopLossRate * 0.85) -
      (clampedDrawdownPct * 0.15) -
      (Math.min(12, avgPeakLevel) * 0.25) -
      negativeProfitPenalty
    ).toFixed(2));

    return {
      mode,
      label: getManagementModeDisplayLabel(mode, true),
      winRate10,
      stopLossRate,
      positiveRate,
      maxRecoveryLevel,
      avgPeakLevel,
      maxDrawdownPct: clampedDrawdownPct,
      avgProfit,
      score,
      fullHistoryScore: score,
      sessionsSimulated: effectiveSessions
    };
  });

  modeResults.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.avgProfit !== a.avgProfit) return b.avgProfit - a.avgProfit;
    if (a.stopLossRate !== b.stopLossRate) return a.stopLossRate - b.stopLossRate;
    return b.winRate10 - a.winRate10;
  });

  return modeResults;
}

export function runManagementModesComparison(
  history: GameResult[],
  gameType: GameType,
  bankrollAmount: number,
  options?: ManagementComparisonOptions
): ManagementComparisonSummary {
  const safeBankroll = Math.max(10, Number(bankrollAmount) || 1000);
  const operationalProfile = resolveBankrollOperationalProfile(safeBankroll, options);
  const initialBet = operationalProfile.initialBet;
  const target10Amount = operationalProfile.targetAmount;
  const stopLoss50Amount = operationalProfile.stopLossAmount;

  const sourceMode = options?.sourceMode || 'COMBINED';
  const { stream, strategySummaries, strategyStreams, sourceLabel } = buildComparisonSignalStream(
    history,
    gameType,
    options?.strategies || [],
    sourceMode,
    options?.includePausedStrategies === true,
    options?.includeZeroEntrySummaries === true
  );

  // Rank ALL 21 management modes for EVERY pattern/strategy with >= 3 decisive entries
  const manyStrategies = strategySummaries.length > 20;
  const enrichedStrategySummaries: StrategyBaseSummary[] = strategySummaries.map(summary => {
    const rawStratStream = strategyStreams[summary.id] || [];
    const decisiveStratStream = rawStratStream.filter(s => !s.isPush);
    if (decisiveStratStream.length < 3) {
      return summary;
    }

    const sNumSessions = options?.fastStrategyRanking
      ? Math.min(4, Math.max(3, decisiveStratStream.length))
      : manyStrategies
        ? Math.min(4, Math.max(3, decisiveStratStream.length))
        : Math.min(10, Math.max(4, decisiveStratStream.length));
    const sMaxSteps = options?.fastStrategyRanking
      ? Math.min(60, Math.max(36, decisiveStratStream.length * 2))
      : manyStrategies
        ? Math.min(45, Math.max(30, decisiveStratStream.length * 2))
        : Math.min(120, Math.max(60, decisiveStratStream.length * 2));
    const stratModes = simulateModesForStream(
      decisiveStratStream,
      gameType,
      safeBankroll,
      operationalProfile,
      sNumSessions,
      sMaxSteps,
      false,
      true
    );
    const topMode = stratModes[0];
    if (!topMode) return summary;

    const topManagementModes: StrategyIdealModeSummary[] = stratModes.slice(0, 3).map(m => ({
      mode: m.mode,
      label: m.label,
      score: m.score,
      winRate10: m.winRate10,
      stopLossRate: m.stopLossRate,
      positiveRate: m.positiveRate,
      avgProfit: m.avgProfit,
      maxDrawdownPct: m.maxDrawdownPct
    }));

    return {
      ...summary,
      bestManagementMode: topMode.mode,
      bestManagementLabel: topMode.label,
      bestManagementWinRate10: topMode.winRate10,
      bestManagementAvgProfit: topMode.avgProfit,
      topManagementModes
    };
  });

  const decisiveSignals = stream.filter(s => !s.isPush);
  const aiBaseWinRate = decisiveSignals.length > 0
    ? Number(((decisiveSignals.filter(s => s.isWin).length / decisiveSignals.length) * 100).toFixed(1))
    : 0;

  if (options?.skipGlobalModeSimulation || stream.length < 3 || decisiveSignals.length < 3) {
    return {
      bankrollAmount: safeBankroll,
      initialBet,
      target10Amount,
      stopLoss50Amount,
      operationalProfile,
      signalsAnalyzed: stream.length,
      aiBaseWinRate,
      sessionsSimulated: 0,
      historyCount: history.length,
      sourceMode,
      sourceLabel,
      bestOverallMode: null,
      bestFor10Mode: null,
      bestLowRiskMode: null,
      strategySummaries: enrichedStrategySummaries,
      modes: []
    };
  }

  const numSessions = Math.min(40, Math.max(10, decisiveSignals.length));
  const maxStepsPerSession = Math.min(500, Math.max(180, decisiveSignals.length * 2));

  const hybridPositiveModes = options?.hybridPositiveModes !== false;

  // Full sequential end-to-end replay across 100% of decisive signals (up to all 20,000 rounds)
  const fullModeResults = simulateModesForStream(
    decisiveSignals,
    gameType,
    safeBankroll,
    operationalProfile,
    numSessions,
    maxStepsPerSession,
    true,
    hybridPositiveModes
  );

  // Adaptive recent-window momentum replay (last ~160 decisive signals) so newly inserted live results
  // meaningfully shift the ranking instead of being diluted 1-in-20,000.
  let recentSignalsAnalyzed = decisiveSignals.length;
  let modeResults = fullModeResults;
  if (decisiveSignals.length > 80) {
    const recentWindowSize = Math.min(160, Math.max(48, Math.round(decisiveSignals.length * 0.12)));
    const recentSlice = decisiveSignals.slice(-recentWindowSize);
    recentSignalsAnalyzed = recentSlice.length;
    const recentResults = simulateModesForStream(
      recentSlice,
      gameType,
      safeBankroll,
      operationalProfile,
      Math.min(12, Math.max(4, Math.floor(recentSlice.length / 8))),
      Math.min(160, Math.max(60, recentSlice.length)),
      true,
      hybridPositiveModes
    );
    const recentByMode = new Map(recentResults.map(r => [r.mode, r]));

    modeResults = fullModeResults.map(m => {
      const rec = recentByMode.get(m.mode);
      if (!rec) return m;
      const blendedScore = Number(((m.score * 0.60) + (rec.score * 0.40)).toFixed(2));
      return {
        ...m,
        fullHistoryScore: m.score,
        recentScore: rec.score,
        recentAvgProfit: rec.avgProfit,
        recentPositiveRate: rec.positiveRate,
        recentWinRate10: rec.winRate10,
        score: blendedScore
      };
    });

    modeResults.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      const aRec = a.recentAvgProfit ?? a.avgProfit;
      const bRec = b.recentAvgProfit ?? b.avgProfit;
      if (bRec !== aRec) return bRec - aRec;
      if (b.avgProfit !== a.avgProfit) return b.avgProfit - a.avgProfit;
      return a.stopLossRate - b.stopLossRate;
    });
  } else {
    modeResults = fullModeResults.map(m => ({
      ...m,
      fullHistoryScore: m.score,
      recentScore: m.score,
      recentAvgProfit: m.avgProfit,
      recentPositiveRate: m.positiveRate,
      recentWinRate10: m.winRate10
    }));
  }

  const avgRealSessions = modeResults.length > 0
    ? Math.round(modeResults.reduce((acc, m) => acc + (m.sessionsSimulated || numSessions), 0) / modeResults.length)
    : numSessions;

  const bestFor10Mode = [...modeResults].sort((a, b) => {
    if (b.winRate10 !== a.winRate10) return b.winRate10 - a.winRate10;
    if (a.stopLossRate !== b.stopLossRate) return a.stopLossRate - b.stopLossRate;
    return b.avgProfit - a.avgProfit;
  })[0] || null;

  const bestLowRiskMode = [...modeResults].sort((a, b) => {
    if (a.stopLossRate !== b.stopLossRate) return a.stopLossRate - b.stopLossRate;
    if (a.maxDrawdownPct !== b.maxDrawdownPct) return a.maxDrawdownPct - b.maxDrawdownPct;
    return b.positiveRate - a.positiveRate;
  })[0] || null;

  const evolutionResult = options?.evolveManagement === true && decisiveSignals.length >= 12
    ? evolveManagementModes({
        signalStream: decisiveSignals,
        bankrollAmount: safeBankroll,
        targetProfit: Math.max(initialBet, Number((target10Amount - safeBankroll).toFixed(2))),
        stopLoss: Math.max(initialBet, Number((safeBankroll - stopLoss50Amount).toFixed(2))),
        minChip: operationalProfile.tableMinChip,
        existingModes: options.existingEvolvedModes || [],
        hybridPositiveOnly: true
      })
    : null;

  return {
    bankrollAmount: safeBankroll,
    initialBet,
    target10Amount,
    stopLoss50Amount,
    operationalProfile,
    signalsAnalyzed: stream.length,
    recentSignalsAnalyzed,
    aiBaseWinRate,
    sessionsSimulated: avgRealSessions,
    historyCount: history.length,
    sourceMode,
    sourceLabel,
    bestOverallMode: modeResults[0] || null,
    bestFor10Mode,
    bestLowRiskMode,
    strategySummaries: enrichedStrategySummaries,
    modes: modeResults,
    ...(evolutionResult
      ? {
          evolvedManagementModes: evolutionResult.evolvedModes,
          managementEvolutionLogs: evolutionResult.logs
        }
      : {})
  };
}
