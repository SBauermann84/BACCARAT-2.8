import { runManagementModesComparison, ManagementComparisonOptions, ManagementComparisonSummary } from './backtestEngine';
import { GameResult, GameType } from '../types';

export interface ManagementComparisonWorkerRequest {
  requestId: number;
  history: GameResult[];
  gameType: GameType;
  bankrollAmount: number;
  options?: ManagementComparisonOptions;
}

export interface ManagementComparisonWorkerResponse {
  requestId: number;
  success: boolean;
  result?: ManagementComparisonSummary;
  error?: string;
}

self.onmessage = (event: MessageEvent<ManagementComparisonWorkerRequest>) => {
  const { requestId, history, gameType, bankrollAmount, options } = event.data;
  try {
    const result = runManagementModesComparison(history, gameType, bankrollAmount, options);
    const response: ManagementComparisonWorkerResponse = {
      requestId,
      success: true,
      result
    };
    self.postMessage(response);
  } catch (err) {
    const response: ManagementComparisonWorkerResponse = {
      requestId,
      success: false,
      error: err instanceof Error ? err.message : String(err)
    };
    self.postMessage(response);
  }
};
