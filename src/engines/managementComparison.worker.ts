import { runManagementModesComparison, ManagementComparisonOptions, ManagementComparisonSummary } from './backtestEngine';
import {
  runUnifiedCalibration,
  UnifiedCalibrationRequest,
  UnifiedCalibrationResult
} from './unifiedCalibration';
import { GameResult, GameType } from '../types';

export interface ManagementComparisonWorkerRequest {
  kind?: 'compare';
  requestId: number;
  history: GameResult[];
  gameType: GameType;
  bankrollAmount: number;
  options?: ManagementComparisonOptions;
}

export interface UnifiedCalibrationWorkerRequest {
  kind: 'calibrate';
  requestId: number;
  payload: UnifiedCalibrationRequest;
}

export type WorkerRequestMessage = ManagementComparisonWorkerRequest | UnifiedCalibrationWorkerRequest;

export interface ManagementComparisonWorkerResponse {
  kind?: 'compare';
  requestId: number;
  success: boolean;
  result?: ManagementComparisonSummary;
  error?: string;
}

export interface UnifiedCalibrationWorkerResponse {
  kind: 'calibrate';
  requestId: number;
  success: boolean;
  result?: UnifiedCalibrationResult;
  error?: string;
}

export type WorkerResponseMessage = ManagementComparisonWorkerResponse | UnifiedCalibrationWorkerResponse;

self.onmessage = (event: MessageEvent<WorkerRequestMessage>) => {
  const msg = event.data;

  if (msg.kind === 'calibrate') {
    try {
      const result = runUnifiedCalibration(msg.payload);
      const response: UnifiedCalibrationWorkerResponse = {
        kind: 'calibrate',
        requestId: msg.requestId,
        success: true,
        result
      };
      self.postMessage(response);
    } catch (err) {
      const response: UnifiedCalibrationWorkerResponse = {
        kind: 'calibrate',
        requestId: msg.requestId,
        success: false,
        error: err instanceof Error ? err.message : String(err)
      };
      self.postMessage(response);
    }
    return;
  }

  const { requestId, history, gameType, bankrollAmount, options } = msg;
  try {
    const result = runManagementModesComparison(history, gameType, bankrollAmount, options);
    const response: ManagementComparisonWorkerResponse = {
      kind: 'compare',
      requestId,
      success: true,
      result
    };
    self.postMessage(response);
  } catch (err) {
    const response: ManagementComparisonWorkerResponse = {
      kind: 'compare',
      requestId,
      success: false,
      error: err instanceof Error ? err.message : String(err)
    };
    self.postMessage(response);
  }
};
