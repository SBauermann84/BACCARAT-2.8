import { GameResult, GameType, Strategy } from '../types';
import {
  ManagementComparisonOptions,
  ManagementComparisonSummary,
  runManagementModesComparison
} from './backtestEngine';
import {
  runUnifiedCalibration,
  UnifiedCalibrationRequest,
  UnifiedCalibrationResult
} from './unifiedCalibration';
import type {
  ManagementComparisonWorkerRequest,
  UnifiedCalibrationWorkerRequest,
  WorkerResponseMessage
} from './managementComparison.worker';

let sharedWorker: Worker | null = null;
let workerFailed = false;
let nextRequestId = 1;

const pendingCallbacks = new Map<
  number,
  {
    resolve: (res: any) => void;
    reject: (err: Error) => void;
  }
>();

export function sanitizeStrategiesForWorker(strategies?: Strategy[]): Strategy[] {
  if (!Array.isArray(strategies) || strategies.length === 0) return [];
  return strategies.map((s) => ({
    id: s.id,
    name: s.name,
    gameType: s.gameType,
    isActive: s.isActive,
    isSystem: s.isSystem,
    rules: s.rules
      ? {
          minMatches: s.rules.minMatches,
          minWinRate: s.rules.minWinRate,
          bets: Array.isArray(s.rules.bets) ? s.rules.bets : undefined,
          baccaratPattern: Array.isArray((s.rules as any).baccaratPattern) ? (s.rules as any).baccaratPattern : undefined,
          sequencePattern: Array.isArray((s.rules as any).sequencePattern) ? (s.rules as any).sequencePattern : undefined,
          pattern: Array.isArray((s.rules as any).pattern) ? (s.rules as any).pattern : undefined,
          target: (s.rules as any).target,
          predictedEntry: (s.rules as any).predictedEntry,
          minedId: (s.rules as any).minedId,
          patternName: (s.rules as any).patternName,
          strategyId: (s.rules as any).strategyId,
          roadSource: (s.rules as any).roadSource,
          patternLength: (s.rules as any).patternLength,
          invertTarget: (s.rules as any).invertTarget,
          delayThreshold: (s.rules as any).delayThreshold,
          adaptiveModeLabel: (s.rules as any).adaptiveModeLabel,
          autoPausedByEvolution: (s.rules as any).autoPausedByEvolution,
          maxGale: (s.rules as any).maxGale,
          progressionMode: (s.rules as any).progressionMode
        }
      : {},
    management: s.management ? { ...s.management } : undefined,
    performance: s.performance
  })) as Strategy[];
}

const sanitizedHistoryCache = new WeakMap<GameResult[], GameResult[]>();

function sanitizeHistoryForWorker(history: GameResult[]): GameResult[] {
  if (!Array.isArray(history) || history.length === 0) return [];
  const cached = sanitizedHistoryCache.get(history);
  if (cached && cached.length === history.length) return cached;

  const len = history.length;
  const out: GameResult[] = new Array(len);
  for (let i = 0; i < len; i++) {
    const h = history[i];
    out[i] = {
      id: h.id,
      gameType: h.gameType,
      result: h.result,
      timestamp: h.timestamp,
      sessionId: h.sessionId || 's',
      metadata: {},
      isWin: h.isWin,
      profit: h.profit
    };
  }
  sanitizedHistoryCache.set(history, out);
  return out;
}

function getOrCreateWorker(): Worker | null {
  if (workerFailed || typeof Worker === 'undefined') return null;
  if (sharedWorker) return sharedWorker;

  try {
    sharedWorker = new Worker(
      new URL('./managementComparison.worker.ts', import.meta.url),
      { type: 'module' }
    );

    sharedWorker.onmessage = (event: MessageEvent<WorkerResponseMessage>) => {
      const { requestId, success, result, error } = event.data;
      const pending = pendingCallbacks.get(requestId);
      if (!pending) return;
      pendingCallbacks.delete(requestId);

      if (success && result) {
        pending.resolve(result);
      } else {
        pending.reject(new Error(error || 'Worker execution error'));
      }
    };

    sharedWorker.onerror = () => {
      workerFailed = true;
      sharedWorker?.terminate();
      sharedWorker = null;
      pendingCallbacks.forEach((cb) => {
        cb.reject(new Error('Worker failed, falling back to async main-thread execution'));
      });
      pendingCallbacks.clear();
    };

    return sharedWorker;
  } catch {
    workerFailed = true;
    return null;
  }
}

export function runManagementModesComparisonAsync(
  history: GameResult[],
  gameType: GameType,
  bankrollAmount: number,
  options?: ManagementComparisonOptions,
  signal?: AbortSignal
): Promise<ManagementComparisonSummary> {
  if (signal?.aborted) {
    return Promise.reject(new DOMException('Aborted', 'AbortError'));
  }

  const worker = getOrCreateWorker();
  if (!worker) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (signal?.aborted) {
          reject(new DOMException('Aborted', 'AbortError'));
          return;
        }
        try {
          resolve(runManagementModesComparison(history, gameType, bankrollAmount, options));
        } catch (err) {
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      }, 0);

      if (signal) {
        signal.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            reject(new DOMException('Aborted', 'AbortError'));
          },
          { once: true }
        );
      }
    });
  }

  const requestId = nextRequestId++;
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      if (pendingCallbacks.has(requestId)) {
        pendingCallbacks.delete(requestId);
        reject(new DOMException('Aborted', 'AbortError'));
      }
    };

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    pendingCallbacks.set(requestId, {
      resolve: (res) => {
        signal?.removeEventListener('abort', onAbort);
        resolve(res as ManagementComparisonSummary);
      },
      reject: (err) => {
        signal?.removeEventListener('abort', onAbort);
        if (workerFailed) {
          try {
            resolve(runManagementModesComparison(history, gameType, bankrollAmount, options));
            return;
          } catch (fallbackErr) {
            reject(fallbackErr instanceof Error ? fallbackErr : err);
            return;
          }
        }
        reject(err);
      }
    });

    const payload: ManagementComparisonWorkerRequest = {
      kind: 'compare',
      requestId,
      history: sanitizeHistoryForWorker(history),
      gameType,
      bankrollAmount,
      options: {
        strategies: sanitizeStrategiesForWorker(options?.strategies),
        sourceMode: options?.sourceMode,
        tableMinChip: options?.tableMinChip,
        adaptToBankroll: options?.adaptToBankroll,
        includePausedStrategies: options?.includePausedStrategies,
        includeZeroEntrySummaries: options?.includeZeroEntrySummaries
      }
    };

    try {
      worker.postMessage(payload);
    } catch {
      pendingCallbacks.delete(requestId);
      signal?.removeEventListener('abort', onAbort);
      try {
        resolve(runManagementModesComparison(history, gameType, bankrollAmount, options));
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    }
  });
}

export function runUnifiedCalibrationAsync(
  req: UnifiedCalibrationRequest,
  signal?: AbortSignal
): Promise<UnifiedCalibrationResult> {
  if (signal?.aborted) {
    return Promise.reject(new DOMException('Aborted', 'AbortError'));
  }

  const worker = getOrCreateWorker();
  if (!worker) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (signal?.aborted) {
          reject(new DOMException('Aborted', 'AbortError'));
          return;
        }
        try {
          resolve(runUnifiedCalibration(req));
        } catch (err) {
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      }, 0);

      if (signal) {
        signal.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            reject(new DOMException('Aborted', 'AbortError'));
          },
          { once: true }
        );
      }
    });
  }

  const requestId = nextRequestId++;
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      if (pendingCallbacks.has(requestId)) {
        pendingCallbacks.delete(requestId);
        reject(new DOMException('Aborted', 'AbortError'));
      }
    };

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    pendingCallbacks.set(requestId, {
      resolve: (res) => {
        signal?.removeEventListener('abort', onAbort);
        resolve(res as UnifiedCalibrationResult);
      },
      reject: (err) => {
        signal?.removeEventListener('abort', onAbort);
        if (workerFailed) {
          try {
            resolve(runUnifiedCalibration(req));
            return;
          } catch (fallbackErr) {
            reject(fallbackErr instanceof Error ? fallbackErr : err);
            return;
          }
        }
        reject(err);
      }
    });

    const sanitizedReq: UnifiedCalibrationRequest = {
      ...req,
      history: sanitizeHistoryForWorker(req.history),
      strategies: sanitizeStrategiesForWorker(req.strategies),
      deletedSystemStrategyIds: Array.isArray(req.deletedSystemStrategyIds)
        ? [...req.deletedSystemStrategyIds]
        : []
    };

    const message: UnifiedCalibrationWorkerRequest = {
      kind: 'calibrate',
      requestId,
      payload: sanitizedReq
    };

    try {
      worker.postMessage(message);
    } catch {
      pendingCallbacks.delete(requestId);
      signal?.removeEventListener('abort', onAbort);
      try {
        resolve(runUnifiedCalibration(req));
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    }
  });
}
