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

let nextRequestId = 1;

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

interface QueuedLaneJob<TResult> {
  requestId: number;
  buildMessage: () => ManagementComparisonWorkerRequest | UnifiedCalibrationWorkerRequest;
  runFallback: () => TResult;
  resolve: (res: TResult) => void;
  reject: (err: Error) => void;
  signal?: AbortSignal;
  onAbort?: () => void;
}

/**
 * Dedicated single-flight + latest-only coalescing Web Worker lane.
 * Prevents 20,000-round jobs from piling up behind stale intermediate clicks:
 * - Compare (`18 Modos IA`) and Calibrate (`Estratégias`) run in independent workers
 *   so neither ever blocks the other.
 * - At most ONE job is in flight per worker and at most ONE latest job waits in queue;
 *   any superseded queued job is immediately dropped with AbortError before ever entering the worker.
 */
class LatestOnlyWorkerLane<TResult> {
  private worker: Worker | null = null;
  private failed = false;
  private inFlight: QueuedLaneJob<TResult> | null = null;
  private queued: QueuedLaneJob<TResult> | null = null;

  private getOrCreateWorker(): Worker | null {
    if (this.failed || typeof Worker === 'undefined') return null;
    if (this.worker) return this.worker;

    try {
      const w = new Worker(
        new URL('./managementComparison.worker.ts', import.meta.url),
        { type: 'module' }
      );

      w.onmessage = (event: MessageEvent<WorkerResponseMessage>) => {
        const { requestId, success, result, error } = event.data;
        const active = this.inFlight;
        if (!active || active.requestId !== requestId) {
          this.flushNext();
          return;
        }
        this.inFlight = null;
        if (active.signal && active.onAbort) {
          active.signal.removeEventListener('abort', active.onAbort);
        }

        if (!active.signal?.aborted) {
          if (success && result) {
            active.resolve(result as TResult);
          } else {
            active.reject(new Error(error || 'Worker execution error'));
          }
        }
        this.flushNext();
      };

      w.onerror = () => {
        this.failed = true;
        this.worker?.terminate();
        this.worker = null;

        const failedInFlight = this.inFlight;
        const failedQueued = this.queued;
        this.inFlight = null;
        this.queued = null;

        if (failedInFlight) {
          this.resolveWithFallback(failedInFlight);
        }
        if (failedQueued) {
          this.resolveWithFallback(failedQueued);
        }
      };

      this.worker = w;
      return w;
    } catch {
      this.failed = true;
      return null;
    }
  }

  private resolveWithFallback(job: QueuedLaneJob<TResult>) {
    if (job.signal && job.onAbort) {
      job.signal.removeEventListener('abort', job.onAbort);
    }
    if (job.signal?.aborted) {
      job.reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    try {
      job.resolve(job.runFallback());
    } catch (err) {
      job.reject(err instanceof Error ? err : new Error(String(err)));
    }
  }

  private flushNext() {
    if (this.inFlight || !this.queued) return;
    const next = this.queued;
    this.queued = null;

    if (next.signal?.aborted) {
      if (next.onAbort) next.signal.removeEventListener('abort', next.onAbort);
      next.reject(new DOMException('Aborted', 'AbortError'));
      return;
    }

    const worker = this.getOrCreateWorker();
    if (!worker) {
      setTimeout(() => this.resolveWithFallback(next), 0);
      return;
    }

    this.inFlight = next;
    try {
      worker.postMessage(next.buildMessage());
    } catch {
      this.inFlight = null;
      this.resolveWithFallback(next);
      this.flushNext();
    }
  }

  enqueue(
    buildMessage: (requestId: number) => ManagementComparisonWorkerRequest | UnifiedCalibrationWorkerRequest,
    runFallback: () => TResult,
    signal?: AbortSignal
  ): Promise<TResult> {
    if (signal?.aborted) {
      return Promise.reject(new DOMException('Aborted', 'AbortError'));
    }

    const worker = this.getOrCreateWorker();
    if (!worker) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          if (signal?.aborted) {
            reject(new DOMException('Aborted', 'AbortError'));
            return;
          }
          try {
            resolve(runFallback());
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
    return new Promise<TResult>((resolve, reject) => {
      const job: QueuedLaneJob<TResult> = {
        requestId,
        buildMessage: () => buildMessage(requestId),
        runFallback,
        resolve,
        reject,
        signal
      };

      const onAbort = () => {
        if (this.queued?.requestId === requestId) {
          this.queued = null;
          reject(new DOMException('Aborted', 'AbortError'));
        } else if (this.inFlight?.requestId === requestId) {
          // Reject caller immediately; worker completion handler will ignore stale result and flush latest queued job
          reject(new DOMException('Aborted', 'AbortError'));
        }
      };
      job.onAbort = onAbort;

      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }

      // Drop any superseded queued job immediately so backlog NEVER builds up
      if (this.queued) {
        const stale = this.queued;
        this.queued = null;
        if (stale.signal && stale.onAbort) {
          stale.signal.removeEventListener('abort', stale.onAbort);
        }
        stale.reject(new DOMException('Aborted', 'AbortError'));
      }

      this.queued = job;
      this.flushNext();
    });
  }
}

const compareLane = new LatestOnlyWorkerLane<ManagementComparisonSummary>();
const calibrateLane = new LatestOnlyWorkerLane<UnifiedCalibrationResult>();

export function runManagementModesComparisonAsync(
  history: GameResult[],
  gameType: GameType,
  bankrollAmount: number,
  options?: ManagementComparisonOptions,
  signal?: AbortSignal
): Promise<ManagementComparisonSummary> {
  return compareLane.enqueue(
    (requestId) => ({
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
        entryPctOverride: options?.entryPctOverride,
        includePausedStrategies: options?.includePausedStrategies,
        includeZeroEntrySummaries: options?.includeZeroEntrySummaries,
        evolveManagement: options?.evolveManagement,
        existingEvolvedModes: options?.existingEvolvedModes,
        hybridPositiveModes: options?.hybridPositiveModes
      }
    }),
    () => runManagementModesComparison(history, gameType, bankrollAmount, options),
    signal
  );
}

export function runUnifiedCalibrationAsync(
  req: UnifiedCalibrationRequest,
  signal?: AbortSignal
): Promise<UnifiedCalibrationResult> {
  return calibrateLane.enqueue(
    (requestId) => ({
      kind: 'calibrate',
      requestId,
      payload: {
        ...req,
        history: sanitizeHistoryForWorker(req.history),
        strategies: sanitizeStrategiesForWorker(req.strategies),
        deletedSystemStrategyIds: Array.isArray(req.deletedSystemStrategyIds)
          ? [...req.deletedSystemStrategyIds]
          : []
      }
    }),
    () => runUnifiedCalibration(req),
    signal
  );
}
