import test from 'node:test';
import assert from 'node:assert/strict';
import {
  OSCAR_GRID_MAX_LEVEL,
  OSCAR_GRID_MIN_LEVEL,
  classifyBaccaratRoundNet,
  computeNextDynamicOscarLevel,
  createInitialOscarGridState,
  getOscarGridLadder,
  getOscarGridRecommendation,
  getOscarGridUnitsForLevel,
  normalizeSignedRoundNetUnits,
  processOscarGridRound,
  replayOscarGridHistory,
  resetOscarGridCycle,
  roundUnits
} from './oscarGridUltimateEngine';
import {
  calculateCumulativeGaleLoss,
  calculateStopLossForLossSequence,
  getDynamicBetAndState,
  getInitialProgressionState,
  getManagementLevelSummary,
  updateProgressionState
} from './progressionEngine';
import { runBacktest, runManagementModesComparison } from './backtestEngine';
import { GameResult, GameType, ManagementConfig, ManagementMode, RiskProfile, Strategy } from '../types';

const makeBaccaratConfig = (
  mode: ManagementMode,
  overrides: Partial<ManagementConfig> = {}
): ManagementConfig => ({
  mode,
  profile: RiskProfile.MODERATE,
  initialBet: 1,
  minBet: 1,
  minChip: 1,
  levels: 10,
  gameTarget: GameType.BACCARAT,
  keepAtMaxGale: false,
  initialBalance: 1000,
  ...overrides
});

test('1. Escada de referência Oscar Grid Ultimate (Níveis 1 a 100) mantém multiplicadores inteiros exatos', () => {
  const expectedFirst15 = [1, 2, 3, 5, 7, 10, 13, 17, 21, 26, 31, 37, 43, 50, 57];
  const ladder = getOscarGridLadder(100);
  assert.equal(ladder.length, 100);
  assert.deepEqual(
    ladder.slice(0, 15).map((s) => s.units),
    expectedFirst15
  );

  for (let level = 3; level <= 100; level++) {
    const prev = getOscarGridUnitsForLevel(level - 1);
    const curr = getOscarGridUnitsForLevel(level);
    const expectedInc = Math.ceil((level - 1) / 2);
    assert.equal(curr - prev, expectedInc, `Increment mismatch at level ${level}`);
    assert.ok(Number.isInteger(curr), `Level ${level} must remain integer`);
  }

  assert.equal(getOscarGridUnitsForLevel(0), getOscarGridUnitsForLevel(OSCAR_GRID_MIN_LEVEL));
  assert.equal(getOscarGridUnitsForLevel(101), getOscarGridUnitsForLevel(OSCAR_GRID_MAX_LEVEL));
  assert.equal(getOscarGridUnitsForLevel(999), getOscarGridUnitsForLevel(OSCAR_GRID_MAX_LEVEL));
});

test('2. Modo Dinâmico NÃO força reset automático quando SALDO_DO_CICLO atinge 0 ou fica positivo', () => {
  let state = createInitialOscarGridState(5);
  assert.equal(state.STATUS_CICLO, 'CICLO LIMPO');

  // 1(L) -> -1u, L2 (2u) — sobe imediatamente no 1º Loss
  state = processOscarGridRound(state, {
    ID_RODADA: 'd1',
    UNIDADE_BASE: 5,
    RESULTADO_RODADA: 'LOSS',
    RESULTADO_LIQUIDO_UNIDADES: -1,
    BETS_EXECUTADA_UNIDADES: 1,
    TIPO_APOSTA: 'Player'
  });
  assert.equal(state.SALDO_DO_CICLO, -1);
  assert.equal(state.NIVEL_ATUAL, 2);
  assert.equal(state.BETS_RECOMENDADA_UNIDADES, 2);
  assert.equal(state.STATUS_CICLO, 'EM RECUPERAÇÃO');

  // 2(L) -> -3u, L3 (3u)
  state = processOscarGridRound(state, {
    ID_RODADA: 'd2',
    UNIDADE_BASE: 5,
    RESULTADO_RODADA: 'LOSS',
    RESULTADO_LIQUIDO_UNIDADES: -2,
    BETS_EXECUTADA_UNIDADES: 2,
    TIPO_APOSTA: 'Player'
  });
  assert.equal(state.SALDO_DO_CICLO, -3);
  assert.equal(state.NIVEL_ATUAL, 3);
  assert.equal(state.BETS_RECOMENDADA_UNIDADES, 3);

  // 3(L) -> -6u, L4 (5u)
  state = processOscarGridRound(state, {
    ID_RODADA: 'd3',
    UNIDADE_BASE: 5,
    RESULTADO_RODADA: 'LOSS',
    RESULTADO_LIQUIDO_UNIDADES: -3,
    BETS_EXECUTADA_UNIDADES: 3,
    TIPO_APOSTA: 'Player'
  });
  assert.equal(state.SALDO_DO_CICLO, -6);
  assert.equal(state.NIVEL_ATUAL, 4);
  assert.equal(state.BETS_RECOMENDADA_UNIDADES, 5);

  // 5(W) -> -6 + 5 = -1u (83.3% do déficit recuperado -> reduz dinamicamente 3 níveis: L4 -> L1 = 1u)
  state = processOscarGridRound(state, {
    ID_RODADA: 'd4',
    UNIDADE_BASE: 5,
    RESULTADO_RODADA: 'WIN',
    RESULTADO_LIQUIDO_UNIDADES: 5,
    BETS_EXECUTADA_UNIDADES: 5,
    TIPO_APOSTA: 'Player'
  });
  assert.equal(state.SALDO_DO_CICLO, -1);
  assert.equal(state.NIVEL_ATUAL, 1);
  assert.equal(state.BETS_RECOMENDADA_UNIDADES, 1);
  assert.equal(state.STATUS_CICLO, 'EM RECUPERAÇÃO');

  // 1(W) -> -1 + 1 = 0u -> NÃO reseta automaticamente! Muda para ATIVO / POSITIVO e mantém L1
  state = processOscarGridRound(state, {
    ID_RODADA: 'd5',
    UNIDADE_BASE: 5,
    RESULTADO_RODADA: 'WIN',
    RESULTADO_LIQUIDO_UNIDADES: 1,
    BETS_EXECUTADA_UNIDADES: 1,
    TIPO_APOSTA: 'Player'
  });
  assert.equal(state.SALDO_DO_CICLO, 0);
  assert.equal(state.STATUS_CICLO, 'ATIVO / POSITIVO');
  assert.equal(state.CICLOS_ENCERRADOS, 0);

  // Próximo WIN (+1u) acumula +1u no saldo do ciclo e aciona perna positiva Oscar (L1 -> L2 = 2u)
  state = processOscarGridRound(state, {
    ID_RODADA: 'd6',
    UNIDADE_BASE: 5,
    RESULTADO_RODADA: 'WIN',
    RESULTADO_LIQUIDO_UNIDADES: 1,
    BETS_EXECUTADA_UNIDADES: 1,
    TIPO_APOSTA: 'Player'
  });
  assert.equal(state.SALDO_DO_CICLO, 1);
  assert.equal(state.STATUS_CICLO, 'ATIVO / POSITIVO');
  assert.equal(state.SALDO_TOTAL_UNIDADES, 1);
  assert.equal(state.NIVEL_ATUAL, 2);
  assert.equal(state.BETS_RECOMENDADA_UNIDADES, 2);
  assert.equal(state.BETS_RECOMENDADA_VALOR, 10);
});

test('3. Variação dinâmica no LOSS e no WIN: escalada controlada por déficit e redução proporcional', () => {
  // No LOSS: déficit > 2x mão atual acelera +2 níveis controladamente
  const accelLoss = computeNextDynamicOscarLevel({
    levelBefore: 4, // 5u
    saldoBefore: -9,
    prevStatus: 'EM RECUPERAÇÃO',
    signedNetDelta: -5, // saldoAfter = -14 > 2 * 5 = 10
    classificacao: 'LOSS'
  });
  assert.equal(accelLoss.nextSaldo, -14);
  assert.equal(accelLoss.nextLevel, 6); // avançou +2 (L4 -> L6)
  assert.equal(accelLoss.nextStatus, 'EM RECUPERAÇÃO');

  // No WIN parcial >= 80% do déficit: redução proporcional de 3 níveis
  const bigPartialWin = computeNextDynamicOscarLevel({
    levelBefore: 8, // 17u
    saldoBefore: -20,
    prevStatus: 'EM RECUPERAÇÃO',
    signedNetDelta: 17, // 17/20 = 85% >= 80%, saldoAfter = -3
    classificacao: 'WIN'
  });
  assert.equal(bigPartialWin.nextSaldo, -3);
  assert.equal(bigPartialWin.nextLevel, 5); // reduziu 3 níveis (L8 -> L5)
  assert.equal(bigPartialWin.nextStatus, 'EM RECUPERAÇÃO');

  // No WIN em nível alto que positiva o ciclo: ajuste controlado sem salto forçado para Nível 1
  const positiveCross = computeNextDynamicOscarLevel({
    levelBefore: 8, // 17u
    saldoBefore: -6,
    prevStatus: 'EM RECUPERAÇÃO',
    signedNetDelta: 17, // saldoAfter = +11
    classificacao: 'WIN'
  });
  assert.equal(positiveCross.nextSaldo, 11);
  assert.equal(positiveCross.nextStatus, 'ATIVO / POSITIVO');
  assert.equal(positiveCross.nextLevel, 6); // desceu suavemente L8 -> L6, sem reset forçado ao L1
});

test('4. Comando explícito RESET_CICLO reinicia apenas o ciclo atual preservando todo histórico e ciclos anteriores', () => {
  let state = createInitialOscarGridState(10);
  state = processOscarGridRound(state, { ID_RODADA: 'c1', UNIDADE_BASE: 10, RESULTADO_LIQUIDO_UNIDADES: -1, BETS_EXECUTADA_UNIDADES: 1, TIPO_APOSTA: 'Player', TIMESTAMP: 100 });
  state = processOscarGridRound(state, { ID_RODADA: 'c2', UNIDADE_BASE: 10, RESULTADO_LIQUIDO_UNIDADES: 2, BETS_EXECUTADA_UNIDADES: 2, TIPO_APOSTA: 'Player', TIMESTAMP: 200 });
  assert.equal(state.SALDO_DO_CICLO, 1);
  assert.equal(state.STATUS_CICLO, 'ATIVO / POSITIVO');

  // Comando explícito RESET_CICLO via processOscarGridRound
  state = processOscarGridRound(state, {
    ID_RODADA: 'cmd-reset',
    UNIDADE_BASE: 10,
    RESULTADO_LIQUIDO_UNIDADES: 0,
    COMANDO_CONTROLE: 'RESET_CICLO',
    TIMESTAMP: 300
  });

  assert.equal(state.NIVEL_ATUAL, 1);
  assert.equal(state.BETS_RECOMENDADA_UNIDADES, 1);
  assert.equal(state.SALDO_DO_CICLO, 0);
  assert.equal(state.STATUS_CICLO, 'CICLO LIMPO');
  assert.equal(state.CICLOS_ENCERRADOS, 1);
  assert.equal(state.HISTORICO_RECUPERACAO.length, 1);
  assert.equal(state.HISTORICO_RECUPERACAO[0].finalCycleBalanceUnits, 1);
  assert.equal(state.HISTORICO_RECUPERACAO[0].status, 'ENCERRADO (POSITIVO)');
  // Histórico cronológico e saldo geral preservados integralmente!
  assert.equal(state.HISTORICO_RESULTADOS.length, 2);
  assert.equal(state.SALDO_TOTAL_UNIDADES, 1);
  assert.equal(state.CONTADOR_WIN, 1);
  assert.equal(state.CONTADOR_LOSS, 1);

  // resetOscarGridCycle direto também funciona
  const afterSecond = processOscarGridRound(state, { ID_RODADA: 'c3', UNIDADE_BASE: 10, RESULTADO_LIQUIDO_UNIDADES: -1, BETS_EXECUTADA_UNIDADES: 1, TIMESTAMP: 400 });
  const manualReset = resetOscarGridCycle(afterSecond, 500, 'NOVA_SESSAO');
  assert.equal(manualReset.CICLOS_ENCERRADOS, 2);
  assert.equal(manualReset.HISTORICO_RECUPERACAO[1].command, 'NOVA_SESSAO');
  assert.equal(manualReset.HISTORICO_RESULTADOS.length, 3);
});

test('5. Separação entre UNIDADE_BASE, BETS_ATUAL, BETS_RECOMENDADA e última operação válida (NB, PUSH, bloqueio)', () => {
  let state = createInitialOscarGridState(2);
  state = processOscarGridRound(state, {
    ID_RODADA: 'op1',
    UNIDADE_BASE: 2,
    RESULTADO_LIQUIDO_UNIDADES: -1,
    BETS_EXECUTADA_UNIDADES: 1,
    TIPO_APOSTA: 'Player'
  });
  state = processOscarGridRound(state, {
    ID_RODADA: 'op2',
    UNIDADE_BASE: 2,
    RESULTADO_LIQUIDO_UNIDADES: -2,
    BETS_EXECUTADA_UNIDADES: 2,
    TIPO_APOSTA: 'Banker'
  });
  assert.equal(state.NIVEL_ATUAL, 3);
  assert.equal(state.BETS_RECOMENDADA_UNIDADES, 3);
  assert.equal(state.BETS_RECOMENDADA, 3);
  assert.equal(state.BETS_RECOMENDADA_VALOR, 6);
  assert.equal(state.BETS_ATUAL, 2);
  assert.equal(state.ULTIMA_OPERACAO_VALIDA?.id, 'op2');

  // NB não altera nível, saldo do ciclo, BETS_RECOMENDADA nem ULTIMA_OPERACAO_VALIDA
  state = processOscarGridRound(state, {
    ID_RODADA: 'nb1',
    UNIDADE_BASE: 2,
    RESULTADO_RODADA: 'NB',
    RESULTADO_LIQUIDO_UNIDADES: 0,
    BETS_EXECUTADA_UNIDADES: 0
  });
  assert.equal(state.NIVEL_ATUAL, 3);
  assert.equal(state.BETS_RECOMENDADA_UNIDADES, 3);
  assert.equal(state.SALDO_DO_CICLO, -3);
  assert.equal(state.CONTADOR_NB, 1);
  assert.equal(state.ULTIMA_OPERACAO_VALIDA?.id, 'op2');

  // PUSH não altera nível, saldo do ciclo nem BETS_RECOMENDADA, mas registra PUSH e atualiza ultima operação válida
  state = processOscarGridRound(state, {
    ID_RODADA: 'push1',
    UNIDADE_BASE: 2,
    RESULTADO_LIQUIDO_UNIDADES: 0,
    BETS_EXECUTADA_UNIDADES: 3,
    TIPO_APOSTA: 'Player',
    RESULTADO_MESA: 'T'
  });
  assert.equal(state.NIVEL_ATUAL, 3);
  assert.equal(state.BETS_RECOMENDADA_UNIDADES, 3);
  assert.equal(state.SALDO_DO_CICLO, -3);
  assert.equal(state.CONTADOR_PUSH, 1);
  assert.equal(state.ULTIMA_OPERACAO_VALIDA?.id, 'push1');

  // Entrada bloqueada (EXECUTADA: false) preserva estado intacto
  const snapshotBeforeBlocked = state;
  state = processOscarGridRound(state, {
    ID_RODADA: 'blocked1',
    UNIDADE_BASE: 2,
    RESULTADO_RODADA: 'LOSS',
    RESULTADO_LIQUIDO_UNIDADES: -2,
    BETS_EXECUTADA_UNIDADES: 2,
    EXECUTADA: false
  });
  assert.deepEqual(state, snapshotBeforeBlocked);
});

test('6. Sem sinal duplo de menos: normalização líquida preserva sinal exato em LOSS e WIN', () => {
  assert.equal(normalizeSignedRoundNetUnits('LOSS', -2.5, 2), -2.5);
  assert.equal(normalizeSignedRoundNetUnits('LOSS', 2.5, 2), -2.5);
  assert.equal(normalizeSignedRoundNetUnits('LOSS', 0, 3), -3);
  assert.equal(normalizeSignedRoundNetUnits('WIN', 0.95, 1), 0.95);
  assert.equal(normalizeSignedRoundNetUnits('PUSH', 0, 2), 0);
  assert.equal(normalizeSignedRoundNetUnits('NB', 0, 2), 0);
});

test('7. Teto estrutural no Nível 100: mantém Nível 100 em novos LOSS sem criar Nível 101 e sem zerar ciclo', () => {
  let state = createInitialOscarGridState(1);
  for (let i = 1; i <= 110; i++) {
    const u = state.BETS_RECOMENDADA_UNIDADES;
    state = processOscarGridRound(state, {
      ID_RODADA: `deep-${i}`,
      UNIDADE_BASE: 1,
      RESULTADO_LIQUIDO_UNIDADES: -u,
      BETS_EXECUTADA_UNIDADES: u
    });
  }

  assert.equal(state.NIVEL_ATUAL, 100);
  assert.equal(state.PROXIMO_NIVEL, 100);
  assert.equal(state.MAIOR_NIVEL_ATINGIDO, 100);
  assert.equal(state.STATUS_CICLO, 'EM RECUPERAÇÃO');
  assert.ok(state.SALDO_DO_CICLO < 0);
  assert.equal(state.BETS_RECOMENDADA_UNIDADES, getOscarGridUnitsForLevel(100));

  const bet100 = state.BETS_RECOMENDADA_UNIDADES;
  state = processOscarGridRound(state, {
    ID_RODADA: 'win-at-100',
    UNIDADE_BASE: 1,
    RESULTADO_LIQUIDO_UNIDADES: bet100,
    BETS_EXECUTADA_UNIDADES: bet100
  });
  assert.ok(state.NIVEL_ATUAL < 100 && state.NIVEL_ATUAL >= 1);
  assert.equal(state.STATUS_CICLO, 'EM RECUPERAÇÃO');
});

test('8. Liquidação variável real do Bacará: Banker 0.95u, Player 1u, Tie 8u e precisão decimal sem reset automático', () => {
  let state = createInitialOscarGridState(10);

  // Perde 1u no Player -> -1u, L2 (1u)
  state = processOscarGridRound(state, {
    ID_RODADA: 'b1',
    UNIDADE_BASE: 10,
    RESULTADO_LIQUIDO_UNIDADES: -1,
    BETS_EXECUTADA_UNIDADES: 1,
    TIPO_APOSTA: 'Player'
  });
  assert.equal(state.NIVEL_ATUAL, 2);
  assert.equal(state.SALDO_DO_CICLO, -1);

  // Ganha no Banker (+0.95u por comissão 5%) -> saldo ciclo = -0.05u (< 0!) -> reduz para L1 (1u), segue EM RECUPERAÇÃO
  state = processOscarGridRound(state, {
    ID_RODADA: 'b2',
    UNIDADE_BASE: 10,
    RESULTADO_LIQUIDO_UNIDADES: 0.95,
    BETS_EXECUTADA_UNIDADES: 1,
    TIPO_APOSTA: 'Banker'
  });
  assert.equal(state.SALDO_DO_CICLO, -0.05);
  assert.equal(state.NIVEL_ATUAL, 1);
  assert.equal(state.STATUS_CICLO, 'EM RECUPERAÇÃO');

  // Ganha no Tie (+8u) -> -0.05 + 8 = +7.95u -> passa para ATIVO / POSITIVO e mantém +7.95u (sem zerar!)
  state = processOscarGridRound(state, {
    ID_RODADA: 'b3',
    UNIDADE_BASE: 10,
    RESULTADO_LIQUIDO_UNIDADES: 8,
    BETS_EXECUTADA_UNIDADES: 1,
    TIPO_APOSTA: 'Tie'
  });
  assert.equal(state.STATUS_CICLO, 'ATIVO / POSITIVO');
  assert.equal(roundUnits(state.SALDO_DO_CICLO), 7.95);
  assert.equal(roundUnits(state.SALDO_TOTAL_UNIDADES), 7.95);
  assert.equal(state.CICLOS_ENCERRADOS, 0);

  assert.equal(classifyBaccaratRoundNet({ RESULTADO_LIQUIDO_UNIDADES: 0.95, BETS_EXECUTADA_UNIDADES: 1 }), 'WIN');
  assert.equal(classifyBaccaratRoundNet({ RESULTADO_LIQUIDO_UNIDADES: -1, BETS_EXECUTADA_UNIDADES: 1 }), 'LOSS');
  assert.equal(classifyBaccaratRoundNet({ RESULTADO_LIQUIDO_UNIDADES: 0, BETS_EXECUTADA_UNIDADES: 1 }), 'PUSH');
  assert.equal(classifyBaccaratRoundNet({ RESULTADO_LIQUIDO_UNIDADES: 0, BETS_EXECUTADA_UNIDADES: 0 }), 'NB');

  const rec = getOscarGridRecommendation(state, 25);
  assert.equal(rec.BETS_RECOMENDADA_UNIDADES, 1);
  assert.equal(rec.BETS_RECOMENDADA_VALOR, 25);
  assert.equal(rec.STATUS_CICLO, 'ATIVO / POSITIVO');
});

test('9. Idempotência: ID_RODADA duplicado é ignorado sem alterar nível, saldo ou contadores', () => {
  let state = createInitialOscarGridState(1);
  state = processOscarGridRound(state, {
    ID_RODADA: 'round-dup-1',
    UNIDADE_BASE: 1,
    RESULTADO_LIQUIDO_UNIDADES: -1,
    BETS_EXECUTADA_UNIDADES: 1
  });
  const snapshotAfterFirst = state;

  state = processOscarGridRound(state, {
    ID_RODADA: 'round-dup-1',
    UNIDADE_BASE: 1,
    RESULTADO_LIQUIDO_UNIDADES: -1,
    BETS_EXECUTADA_UNIDADES: 1
  });
  assert.deepEqual(state, snapshotAfterFirst);
  assert.equal(state.CONTADOR_LOSS, 1);
  assert.equal(state.HISTORICO_RESULTADOS.length, 1);
});

test('10. Replay de histórico (GameResult newest-first) com reset timestamps explícitos preserva histórico e comissões', () => {
  const historyNewestFirst: GameResult[] = [
    {
      id: 'h4',
      sessionId: 'test-sess',
      gameType: GameType.BACCARAT,
      result: 'P',
      timestamp: 4000,
      isWin: true,
      betSize: 1,
      profit: 1,
      metadata: { betTarget: 'PLAYER' }
    },
    {
      id: 'h3',
      sessionId: 'test-sess',
      gameType: GameType.BACCARAT,
      result: 'B',
      timestamp: 3000,
      isWin: true,
      betSize: 2,
      profit: 1.9,
      metadata: { betTarget: 'BANKER' }
    },
    {
      id: 'h2',
      sessionId: 'test-sess',
      gameType: GameType.BACCARAT,
      result: 'B',
      timestamp: 2000,
      isWin: false,
      betSize: 1,
      profit: -1,
      metadata: { betTarget: 'PLAYER' }
    },
    {
      id: 'h1',
      sessionId: 'test-sess',
      gameType: GameType.BACCARAT,
      result: 'B',
      timestamp: 1000,
      isWin: false,
      betSize: 1,
      profit: -1,
      metadata: { betTarget: 'PLAYER' }
    }
  ];

  // Sem reset explícito: -1 - 1 + 1.90 = -0.10 (em recuperação) + 1.0 = +0.90 (ATIVO / POSITIVO)
  const replayedNoReset = replayOscarGridHistory(historyNewestFirst, 1);
  assert.equal(replayedNoReset.SALDO_DO_CICLO, 0.9);
  assert.equal(replayedNoReset.STATUS_CICLO, 'ATIVO / POSITIVO');
  assert.equal(replayedNoReset.CONTADOR_LOSS, 2);
  assert.equal(replayedNoReset.CONTADOR_WIN, 2);

  // Com reset explícito em ts=3500 (antes de h4): ciclo 1 fecha em -0.10u, ciclo 2 ganha +1u -> saldo ciclo +1u, saldo geral +0.90u
  const replayedWithReset = replayOscarGridHistory(historyNewestFirst, 1, [3500]);
  assert.equal(replayedWithReset.CICLOS_ENCERRADOS, 1);
  assert.equal(replayedWithReset.HISTORICO_RECUPERACAO[0].finalCycleBalanceUnits, -0.1);
  assert.equal(replayedWithReset.SALDO_DO_CICLO, 1);
  assert.equal(replayedWithReset.SALDO_TOTAL_UNIDADES, 0.9);
  assert.equal(replayedWithReset.HISTORICO_RESULTADOS.length, 4);
});

test('11. Integração completa com progressionEngine.ts e backtestEngine.ts (18 modos em Modo Dinâmico)', () => {
  const cfg = makeBaccaratConfig(ManagementMode.OSCAR_GRID_ULTIMATE, { minChip: 1, initialBet: 1 });
  let state = getInitialProgressionState(cfg, 1);

  // Sequência: -1 (L2=2u) -> -2 (L3=3u) -> -3 (L4=5u) -> +5 (saldo=-1, L2=2u) -> +2 (saldo=+1, G0=1u) -> +1 (perna positiva 2u)
  state = updateProgressionState(state, false, -1, cfg, 1);
  assert.equal(state.cycleUnitsBalance, -1);
  assert.equal(state.currentBetSize, 2);

  state = updateProgressionState(state, false, -2, cfg, 1);
  assert.equal(state.cycleUnitsBalance, -3);
  assert.equal(state.currentBetSize, 3);

  state = updateProgressionState(state, false, -3, cfg, 1);
  assert.equal(state.cycleUnitsBalance, -6);
  assert.equal(state.currentBetSize, 5);

  state = updateProgressionState(state, true, 5, cfg, 1);
  assert.equal(state.cycleUnitsBalance, -1);
  assert.ok(state.currentBetSize >= 2);

  state = updateProgressionState(state, true, 2, cfg, 1);
  assert.equal(state.cycleUnitsBalance, 1);
  assert.equal(state.currentLevel, 0);
  assert.equal(state.currentBetSize, 1);

  state = updateProgressionState(state, true, 1, cfg, 1);
  assert.equal(state.cycleUnitsBalance, 2);
  assert.equal(state.currentBetSize, 2);

  // Integração via getDynamicBetAndState incluindo oscarCycleResetTimestamps
  const hist: GameResult[] = [
    { id: '3', sessionId: 'test-sess', gameType: GameType.BACCARAT, result: 'B', timestamp: 3000, isWin: false, betSize: 3, profit: -3, metadata: { betTarget: 'PLAYER' } },
    { id: '2', sessionId: 'test-sess', gameType: GameType.BACCARAT, result: 'B', timestamp: 2000, isWin: false, betSize: 2, profit: -2, metadata: { betTarget: 'PLAYER' } },
    { id: '1', sessionId: 'test-sess', gameType: GameType.BACCARAT, result: 'B', timestamp: 1000, isWin: false, betSize: 1, profit: -1, metadata: { betTarget: 'PLAYER' } }
  ];
  const dynamic = getDynamicBetAndState(hist, cfg, 1);
  assert.equal(dynamic.currentLevel, 3); // Nível 4 (5u)
  assert.equal(dynamic.currentBetSize, 5);
  assert.equal(dynamic.cycleUnitsBalance, -6);

  // Reset explícito após ts=3000 via config.oscarCycleResetTimestamps volta para Nível 1 (1u) / saldo 0
  const dynamicAfterReset = getDynamicBetAndState(hist, { ...cfg, oscarCycleResetTimestamps: [3500] }, 1);
  assert.equal(dynamicAfterReset.currentLevel, 0);
  assert.equal(dynamicAfterReset.currentBetSize, 1);
  assert.equal(dynamicAfterReset.cycleUnitsBalance, 0);

  // Stop-loss e resumo de nível
  assert.equal(calculateCumulativeGaleLoss(cfg, 1000, 1), 1 + 2 + 3 + 5 + 7 + 10 + 13 + 17 + 21 + 26 + 31);
  const seqLoss = calculateStopLossForLossSequence(cfg, 1, 1, 4);
  assert.equal(seqLoss.totalStopLossRequired, 1 + 2 + 3 + 5);
  const summary = getManagementLevelSummary(cfg, 1000, 1);
  assert.equal(summary.levelLabel, 'G10');
  assert.equal(summary.levelBet, 31);

  // Backtest e comparativo multi-modos incluem OSCAR_GRID_ULTIMATE
  const sampleResults: GameResult[] = Array.from({ length: 40 }, (_, i) => ({
    id: `bt-${i}`,
    gameType: GameType.BACCARAT,
    result: i % 3 === 0 ? 'B' : 'P',
    timestamp: i + 1,
    sessionId: 'bt-sess',
    metadata: {}
  })).reverse();
  const singleStrategy: Strategy = {
    id: 'st-1',
    name: 'B->P',
    gameType: GameType.BACCARAT,
    isActive: true,
    rules: {
      sequencePattern: ['B'],
      predictedEntry: 'PLAYER'
    },
    performance: { winRate: 0, totalEntries: 0, wins: 0, losses: 0, roi: 0, maxDrawdown: 0 }
  };

  const singleBacktest = runBacktest(sampleResults, singleStrategy, cfg);
  assert.ok(Number.isFinite(singleBacktest.totalProfit));
  assert.ok(singleBacktest.wins + singleBacktest.losses > 0);

  const comparison = runManagementModesComparison(sampleResults, GameType.BACCARAT, 1000, {
    strategies: [singleStrategy],
    sourceMode: 'CREATED_STRATEGIES'
  });
  const oscarEntry = comparison.modes.find((m) => m.mode === ManagementMode.OSCAR_GRID_ULTIMATE);
  assert.ok(oscarEntry, 'Oscar Grid Ultimate must appear in management mode comparison');
  assert.equal(comparison.modes.length, Object.values(ManagementMode).length);
});
