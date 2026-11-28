import React from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Crop,
  FileText,
  History,
  Image as ImageIcon,
  RotateCcw,
  Trash2,
  Upload,
  X
} from 'lucide-react';
import {
  BeadOutcome,
  BeadPlateParseResult,
  flattenBeadGridOutcomes,
  MAX_BATCH_BEAD_IMAGES,
  NormalizedCropRect,
  parseBeadPlateFromImageData
} from '../utils/beadPlateImageParser';

interface BulkHistoryImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  onImport: (outcomes: BeadOutcome[], clearBeforeImport: boolean) => void;
}

type ImportTab = 'image' | 'text';

interface QueuedBeadImage {
  id: string;
  file: File;
  fileName: string;
  cropRect: NormalizedCropRect | null;
  parseResult: BeadPlateParseResult;
  editableGrid: (BeadOutcome | null)[][];
}

const CYCLE_ORDER: Array<BeadOutcome | null> = ['P', 'B', 'T', null];

async function decodeAndParseBeadFile(
  file: File,
  crop: NormalizedCropRect | null = null
): Promise<BeadPlateParseResult> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Falha ao decodificar imagem'));
      el.src = objectUrl;
    });

    const width = img.naturalWidth || img.width;
    const height = img.naturalHeight || img.height;
    const offscreen = document.createElement('canvas');
    offscreen.width = width;
    offscreen.height = height;
    const ctx = offscreen.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      throw new Error('Contexto 2D indisponível');
    }
    ctx.drawImage(img, 0, 0, width, height);
    const imgData = ctx.getImageData(0, 0, width, height);
    return parseBeadPlateFromImageData(
      { width: imgData.width, height: imgData.height, data: imgData.data },
      { crop }
    );
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export const BulkHistoryImportModal: React.FC<BulkHistoryImportModalProps> = ({
  isOpen,
  onClose,
  onImport
}) => {
  const [activeTab, setActiveTab] = React.useState<ImportTab>('image');
  const [clearBeforeImport, setClearBeforeImport] = React.useState(false);

  // Text import state
  const [importText, setImportText] = React.useState('');
  const [importOrderAsc, setImportOrderAsc] = React.useState(true);

  // Offline multi-image batch queue state (up to MAX_BATCH_BEAD_IMAGES)
  const [imageQueue, setImageQueue] = React.useState<QueuedBeadImage[]>([]);
  const [selectedImageId, setSelectedImageId] = React.useState<string | null>(null);
  const [previewElement, setPreviewElement] = React.useState<HTMLImageElement | null>(null);
  const [dragCrop, setDragCrop] = React.useState<{
    startX: number;
    startY: number;
    currX: number;
    currY: number;
  } | null>(null);
  const [processingProgress, setProcessingProgress] = React.useState<{
    current: number;
    total: number;
  } | null>(null);
  const [isDraggingFile, setIsDraggingFile] = React.useState(false);

  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);
  const [successMsg, setSuccessMsg] = React.useState<string | null>(null);

  const canvasRef = React.useRef<HTMLCanvasElement | null>(null);
  const imageInputRef = React.useRef<HTMLInputElement | null>(null);
  const textFileInputRef = React.useRef<HTMLInputElement | null>(null);
  const closeTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  const activeItem = React.useMemo(
    () => imageQueue.find(item => item.id === selectedImageId) || imageQueue[0] || null,
    [imageQueue, selectedImageId]
  );

  const resetImageBatchState = React.useCallback(() => {
    setImageQueue([]);
    setSelectedImageId(null);
    setPreviewElement(null);
    setDragCrop(null);
    setProcessingProgress(null);
    setIsDraggingFile(false);
  }, []);

  React.useEffect(() => {
    return () => {
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    };
  }, []);

  // Load only the currently active item's HTMLImageElement for preview & interactive drag-crop
  React.useEffect(() => {
    if (!isOpen || !activeItem) {
      setPreviewElement(null);
      return;
    }

    let cancelled = false;
    const objectUrl = URL.createObjectURL(activeItem.file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      if (!cancelled) {
        setPreviewElement(img);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      if (!cancelled) {
        setPreviewElement(null);
      }
    };
    img.src = objectUrl;

    return () => {
      cancelled = true;
    };
  }, [isOpen, activeItem?.id, activeItem?.file]);

  // Draw preview canvas for activeItem with detected grid overlay or live drag-crop box
  React.useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !previewElement || !activeItem) return;
    const w = previewElement.naturalWidth || previewElement.width;
    const h = previewElement.naturalHeight || previewElement.height;
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(previewElement, 0, 0, w, h);

    if (dragCrop) {
      const x = Math.min(dragCrop.startX, dragCrop.currX) * w;
      const y = Math.min(dragCrop.startY, dragCrop.currY) * h;
      const rw = Math.abs(dragCrop.currX - dragCrop.startX) * w;
      const rh = Math.abs(dragCrop.currY - dragCrop.startY) * h;
      ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
      ctx.fillRect(0, 0, w, h);
      ctx.clearRect(x, y, rw, rh);
      ctx.drawImage(previewElement, x, y, rw, rh, x, y, rw, rh);
      ctx.strokeStyle = '#c6a34f';
      ctx.lineWidth = 2;
      ctx.strokeRect(x, y, rw, rh);
      return;
    }

    if (activeItem.cropRect) {
      ctx.strokeStyle = 'rgba(198, 163, 79, 0.85)';
      ctx.lineWidth = 2;
      ctx.setLineDash([5, 4]);
      ctx.strokeRect(
        activeItem.cropRect.x * w,
        activeItem.cropRect.y * h,
        activeItem.cropRect.width * w,
        activeItem.cropRect.height * h
      );
      ctx.setLineDash([]);
    }

    if (activeItem.parseResult.cells.length > 0) {
      const gb = activeItem.parseResult.gridBounds;
      ctx.strokeStyle = 'rgba(16, 185, 129, 0.75)';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(gb.left, gb.top, gb.width, gb.height);

      for (const cell of activeItem.parseResult.cells) {
        if (!cell.outcome) continue;
        ctx.beginPath();
        ctx.arc(cell.centerX, cell.centerY, 3, 0, Math.PI * 2);
        ctx.fillStyle =
          cell.outcome === 'P'
            ? '#60a5fa'
            : cell.outcome === 'B'
              ? '#f87171'
              : '#34d399';
        ctx.fill();
      }
    }
  }, [previewElement, activeItem, dragCrop]);

  // Sequential queue ingestion: processes 1 image at a time and caps safely at MAX_BATCH_BEAD_IMAGES
  const enqueueImageFiles = React.useCallback(
    async (rawFiles: File[]) => {
      const imageFiles = rawFiles.filter(f => f.type.startsWith('image/'));
      if (imageFiles.length === 0) return;

      setErrorMsg(null);
      setSuccessMsg(null);
      setActiveTab('image');

      const remainingSlots = MAX_BATCH_BEAD_IMAGES - imageQueue.length;
      if (remainingSlots <= 0) {
        setErrorMsg(
          `Limite máximo de ${MAX_BATCH_BEAD_IMAGES} gráficos na fila atingido. Importe este lote ou limpe a fila antes de adicionar mais.`
        );
        return;
      }

      const filesToProcess = imageFiles.slice(0, remainingSlots);
      const truncatedCount = imageFiles.length - filesToProcess.length;

      setProcessingProgress({ current: 0, total: filesToProcess.length });
      const parsedBatch: QueuedBeadImage[] = [];
      let failedCount = 0;

      for (let i = 0; i < filesToProcess.length; i++) {
        const file = filesToProcess[i];
        setProcessingProgress({ current: i + 1, total: filesToProcess.length });
        try {
          const parsed = await decodeAndParseBeadFile(file, null);
          parsedBatch.push({
            id: `img-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 7)}`,
            file,
            fileName: file.name || `print-${imageQueue.length + parsedBatch.length + 1}.png`,
            cropRect: null,
            parseResult: parsed,
            editableGrid: parsed.grid.map(row => [...row])
          });
        } catch {
          failedCount++;
        }
      }

      setProcessingProgress(null);

      if (parsedBatch.length > 0) {
        setImageQueue(prev => [...prev, ...parsedBatch].slice(0, MAX_BATCH_BEAD_IMAGES));
        setSelectedImageId(prev => prev || parsedBatch[0].id);
      }

      if (truncatedCount > 0 || failedCount > 0) {
        const parts: string[] = [];
        if (truncatedCount > 0) {
          parts.push(
            `Adicionados ${filesToProcess.length} gráficos (limite seguro de ${MAX_BATCH_BEAD_IMAGES} por lote; ${truncatedCount} ficaram fora).`
          );
        }
        if (failedCount > 0) {
          parts.push(`${failedCount} arquivo(s) não puderam ser lidos como PNG/JPG/WebP.`);
        }
        setErrorMsg(parts.join(' '));
      }
    },
    [imageQueue.length]
  );

  // Global clipboard paste handler while modal is open (Ctrl+V adds print(s) to queue)
  React.useEffect(() => {
    if (!isOpen) return;
    const handlePaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      const pastedImages: File[] = [];
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) pastedImages.push(file);
        }
      }
      if (pastedImages.length > 0) {
        e.preventDefault();
        void enqueueImageFiles(pastedImages);
      }
    };
    window.addEventListener('paste', handlePaste);
    return () => window.removeEventListener('paste', handlePaste);
  }, [isOpen, enqueueImageFiles]);

  // Aggregate outcomes across the entire ordered queue (#1 -> #2 -> ... -> #N)
  const batchSummary = React.useMemo(() => {
    const outcomes: BeadOutcome[] = [];
    const counts = { P: 0, B: 0, T: 0 };
    const perItemStats: Record<
      string,
      { outcomes: BeadOutcome[]; counts: { P: number; B: number; T: number } }
    > = {};

    for (const item of imageQueue) {
      const flat = flattenBeadGridOutcomes(item.editableGrid);
      perItemStats[item.id] = flat;
      outcomes.push(...flat.outcomes);
      counts.P += flat.counts.P;
      counts.B += flat.counts.B;
      counts.T += flat.counts.T;
    }

    return { outcomes, counts, perItemStats };
  }, [imageQueue]);

  const activeItemFlat = activeItem
    ? batchSummary.perItemStats[activeItem.id] || { outcomes: [], counts: { P: 0, B: 0, T: 0 } }
    : { outcomes: [], counts: { P: 0, B: 0, T: 0 } };

  const parsedTextOutcomes = React.useMemo(() => {
    if (!importText.trim()) return [] as BeadOutcome[];
    const rawTokens = importText.split(/[,\s;\t\r\n]+/).map(t => t.trim()).filter(Boolean);
    const list: BeadOutcome[] = [];
    for (const token of rawTokens) {
      const upper = token.toUpperCase();
      if (upper === 'P' || upper === 'PLAYER' || upper === 'JOGADOR' || upper === 'J' || upper === 'AZUL') {
        list.push('P');
      } else if (upper === 'B' || upper === 'BANKER' || upper === 'BANCA' || upper === 'BANCO' || upper === 'VERMELHO') {
        list.push('B');
      } else if (upper === 'T' || upper === 'TIE' || upper === 'TIER' || upper === 'EMPATE' || upper === 'E' || upper === 'VERDE') {
        list.push('T');
      }
    }
    return importOrderAsc ? list : [...list].reverse();
  }, [importText, importOrderAsc]);

  if (!isOpen) return null;

  const updateActiveCrop = async (nextCrop: NormalizedCropRect | null) => {
    if (!activeItem) return;
    const targetId = activeItem.id;
    try {
      const parsed = await decodeAndParseBeadFile(activeItem.file, nextCrop);
      setImageQueue(prev =>
        prev.map(item =>
          item.id === targetId
            ? {
                ...item,
                cropRect: nextCrop,
                parseResult: parsed,
                editableGrid: parsed.grid.map(row => [...row])
              }
            : item
        )
      );
    } catch {
      setErrorMsg('Não foi possível reprocessar o recorte desta imagem.');
    }
  };

  const handleToggleCell = (rowIdx: number, colIdx: number) => {
    if (!activeItem) return;
    const targetId = activeItem.id;
    setImageQueue(prev =>
      prev.map(item => {
        if (item.id !== targetId) return item;
        const nextGrid = item.editableGrid.map(row => [...row]);
        const current = nextGrid[rowIdx]?.[colIdx] ?? null;
        const idx = CYCLE_ORDER.indexOf(current);
        nextGrid[rowIdx][colIdx] = CYCLE_ORDER[(idx + 1) % CYCLE_ORDER.length];
        return { ...item, editableGrid: nextGrid };
      })
    );
  };

  const handleMoveItem = (index: number, delta: -1 | 1) => {
    const targetIdx = index + delta;
    if (targetIdx < 0 || targetIdx >= imageQueue.length) return;
    setImageQueue(prev => {
      const copy = [...prev];
      const [moved] = copy.splice(index, 1);
      copy.splice(targetIdx, 0, moved);
      return copy;
    });
  };

  const handleRemoveItem = (id: string) => {
    setImageQueue(prev => {
      const next = prev.filter(item => item.id !== id);
      if (selectedImageId === id) {
        setSelectedImageId(next[0]?.id || null);
      }
      return next;
    });
  };

  const getNormalizedPointer = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height)));
    return { x, y };
  };

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!activeItem) return;
    const pt = getNormalizedPointer(e);
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragCrop({ startX: pt.x, startY: pt.y, currX: pt.x, currY: pt.y });
  };

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dragCrop) return;
    const pt = getNormalizedPointer(e);
    setDragCrop(prev => (prev ? { ...prev, currX: pt.x, currY: pt.y } : null));
  };

  const handleCanvasPointerUp = () => {
    if (!dragCrop) return;
    const x = Math.min(dragCrop.startX, dragCrop.currX);
    const y = Math.min(dragCrop.startY, dragCrop.currY);
    const width = Math.abs(dragCrop.currX - dragCrop.startX);
    const height = Math.abs(dragCrop.currY - dragCrop.startY);
    setDragCrop(null);
    if (width >= 0.08 && height >= 0.08) {
      void updateActiveCrop({ x, y, width, height });
    }
  };

  const handleTextFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      setImportText(String(reader.result || ''));
      setErrorMsg(null);
    };
    reader.onerror = () => {
      setErrorMsg('Erro ao ler o arquivo de texto.');
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const activeOutcomes = activeTab === 'image' ? batchSummary.outcomes : parsedTextOutcomes;

  const handleConfirm = () => {
    setErrorMsg(null);
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }

    if (activeTab === 'image') {
      if (imageQueue.length === 0) {
        setErrorMsg('Envie ou cole (Ctrl+V) pelo menos uma imagem do Bead Plate primeiro.');
        return;
      }
      if (batchSummary.outcomes.length === 0) {
        setErrorMsg('Nenhuma rodada detectada nos gráficos da fila. Ajuste o recorte no gráfico selecionado.');
        return;
      }

      const importedRoundsCount = batchSummary.outcomes.length;
      const importedGraphsCount = imageQueue.length;
      onImport(batchSummary.outcomes, clearBeforeImport);

      // Immediately clear queue so reopening the modal starts clean for new screenshots
      resetImageBatchState();
      setSuccessMsg(
        `${importedRoundsCount.toLocaleString('pt-BR')} rodadas de ${importedGraphsCount} gráfico(s) importadas!`
      );
      closeTimerRef.current = setTimeout(() => {
        setSuccessMsg(null);
        onClose();
      }, 750);
      return;
    }

    if (!importText.trim() || parsedTextOutcomes.length === 0) {
      setErrorMsg('Nenhum resultado válido encontrado. Use P, B ou T.');
      return;
    }
    onImport(parsedTextOutcomes, clearBeforeImport);
    setSuccessMsg(`${parsedTextOutcomes.length.toLocaleString('pt-BR')} rodadas importadas e calculadas!`);
    setImportText('');
    closeTimerRef.current = setTimeout(() => {
      setSuccessMsg(null);
      onClose();
    }, 750);
  };

  const handleCloseModal = () => {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    setErrorMsg(null);
    setSuccessMsg(null);
    onClose();
  };

  return (
    <div className="fixed inset-0 bg-black/85 flex items-center justify-center z-50 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Importar histórico de resultados"
        className="bg-[#111111] border border-white/15 rounded-2xl p-5 w-full max-w-2xl max-h-[calc(100vh-2rem)] flex flex-col gap-3.5 shadow-2xl relative"
      >
        <button
          type="button"
          aria-label="Fechar modal de importação"
          onClick={handleCloseModal}
          className="absolute top-4 right-4 p-1.5 rounded-lg hover:bg-white/10 text-white/60 hover:text-white transition-colors cursor-pointer"
        >
          <X size={16} />
        </button>

        {/* Header */}
        <div className="flex items-center gap-2 border-b border-white/10 pb-3 pr-8 shrink-0">
          <History size={18} className="text-[#c6a34f] shrink-0" />
          <h3 className="text-sm font-bold text-white">
            Importar Histórico de Resultados (acumula até 20.000)
          </h3>
        </div>

        {/* Segmented Tab Switcher */}
        <div
          role="tablist"
          aria-label="Modo de importação"
          className="grid grid-cols-2 gap-1.5 p-1 bg-black/60 border border-white/10 rounded-xl shrink-0"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'image'}
            onClick={() => {
              setActiveTab('image');
              setErrorMsg(null);
            }}
            className={`px-3 py-2 rounded-lg text-xs font-semibold flex items-center justify-center gap-2 whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
              activeTab === 'image'
                ? 'bg-[#c6a34f] text-black'
                : 'text-white/70 hover:text-white'
            }`}
          >
            <ImageIcon size={14} className="shrink-0" />
            <span>Prints em Lote (até {MAX_BATCH_BEAD_IMAGES})</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'text'}
            onClick={() => {
              setActiveTab('text');
              setErrorMsg(null);
            }}
            className={`px-3 py-2 rounded-lg text-xs font-semibold flex items-center justify-center gap-2 whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
              activeTab === 'text'
                ? 'bg-[#c6a34f] text-black'
                : 'text-white/70 hover:text-white'
            }`}
          >
            <FileText size={14} className="shrink-0" />
            <span>Texto / Arquivo</span>
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="overflow-y-auto flex-1 min-h-0 pr-1 space-y-3">
          {activeTab === 'image' ? (
            <div className="space-y-3">
              <p className="text-xs text-white/65 leading-relaxed">
                Leitura 100% off-line: selecione ou arraste até <strong className="text-white">{MAX_BATCH_BEAD_IMAGES} prints de Bead Plate de uma vez</strong> (ou cole com <strong className="font-mono text-white">Ctrl+V</strong>). Os gráficos serão somados em fila na base de 20.000 e limpos após importar.
              </p>

              {/* Multi-file dropzone / upload trigger */}
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDraggingFile(true);
                }}
                onDragLeave={() => setIsDraggingFile(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setIsDraggingFile(false);
                  const files = Array.from(e.dataTransfer.files || []);
                  if (files.length > 0) {
                    void enqueueImageFiles(files);
                  }
                }}
                className={`border border-dashed rounded-xl p-3 transition-colors flex flex-col sm:flex-row items-center justify-between gap-3 ${
                  isDraggingFile
                    ? 'border-[#c6a34f] bg-[#c6a34f]/10'
                    : 'border-white/20 bg-black/40'
                }`}
              >
                <div className="text-xs text-white/70 space-y-0.5 text-center sm:text-left min-w-0">
                  <div className="font-semibold text-white truncate">
                    {processingProgress
                      ? `Lendo gráfico ${processingProgress.current} de ${processingProgress.total}...`
                      : imageQueue.length > 0
                        ? `${imageQueue.length} de ${MAX_BATCH_BEAD_IMAGES} gráficos na fila`
                        : `Selecione de 1 a ${MAX_BATCH_BEAD_IMAGES} prints ou arraste aqui`}
                  </div>
                  <div className="text-[11px] text-white/50">
                    PNG, JPG ou WebP · Leitura sequencial leve sem internet
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <input
                    ref={imageInputRef}
                    type="file"
                    multiple
                    accept="image/*"
                    aria-label="Selecionar imagens dos gráficos Bead Plate"
                    onChange={(e) => {
                      const files = Array.from(e.target.files || []);
                      if (files.length > 0) {
                        void enqueueImageFiles(files);
                      }
                      e.target.value = '';
                    }}
                    className="sr-only"
                  />
                  <button
                    type="button"
                    disabled={imageQueue.length >= MAX_BATCH_BEAD_IMAGES || Boolean(processingProgress)}
                    onClick={() => imageInputRef.current?.click()}
                    className={`px-3.5 py-2 border text-xs font-semibold rounded-lg whitespace-nowrap shrink-0 flex items-center gap-1.5 transition-colors ${
                      imageQueue.length >= MAX_BATCH_BEAD_IMAGES || processingProgress
                        ? 'bg-white/5 border-white/10 text-white/35 cursor-not-allowed'
                        : 'bg-white/10 hover:bg-white/15 border-white/15 text-white cursor-pointer'
                    }`}
                  >
                    <Upload size={13} className="shrink-0" />
                    <span>{imageQueue.length > 0 ? 'Adicionar Prints' : 'Escolher Prints'}</span>
                  </button>
                </div>
              </div>

              {/* Ordered Batch Queue */}
              {imageQueue.length > 0 && (
                <div className="bg-black/45 border border-white/10 rounded-xl p-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-white font-mono tabular-nums">
                      Fila do Lote ({imageQueue.length}/{MAX_BATCH_BEAD_IMAGES})
                      <span aria-hidden="true" className="mx-1.5 text-white/30">·</span>
                      <span className="text-[#c6a34f]">{batchSummary.outcomes.length} rodadas</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        resetImageBatchState();
                        setErrorMsg(null);
                      }}
                      className="px-2.5 py-1 rounded-lg bg-white/5 hover:bg-red-500/15 border border-white/15 hover:border-red-500/30 text-[11px] font-semibold text-white/75 hover:text-red-300 whitespace-nowrap shrink-0 cursor-pointer flex items-center gap-1"
                    >
                      <Trash2 size={12} />
                      <span>Limpar Fila</span>
                    </button>
                  </div>

                  <div
                    data-testid="image-batch-queue"
                    className="max-h-32 overflow-y-auto space-y-1 pr-1"
                  >
                    {imageQueue.map((item, idx) => {
                      const stats = batchSummary.perItemStats[item.id] || {
                        outcomes: [],
                        counts: { P: 0, B: 0, T: 0 }
                      };
                      const isSelected = activeItem?.id === item.id;
                      const hasAlert = item.parseResult.warnings.length > 0 || stats.outcomes.length === 0;
                      return (
                        <div
                          key={item.id}
                          className={`flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border text-xs transition-colors ${
                            isSelected
                              ? 'bg-[#c6a34f]/15 border-[#c6a34f]/55'
                              : 'bg-black/40 border-white/10 hover:border-white/25'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => setSelectedImageId(item.id)}
                            className="flex-1 min-w-0 text-left flex items-center justify-between gap-2 cursor-pointer"
                          >
                            <span className="flex items-center gap-1.5 min-w-0">
                              <span className="font-mono font-bold text-[#c6a34f] shrink-0">
                                #{idx + 1}
                              </span>
                              <span className="text-white truncate">{item.fileName}</span>
                              {hasAlert && (
                                <AlertTriangle
                                  size={12}
                                  className="text-amber-400 shrink-0"
                                  aria-label="Aviso de leitura neste gráfico"
                                />
                              )}
                            </span>
                            <span className="font-mono text-[11px] text-white/70 tabular-nums shrink-0">
                              {stats.outcomes.length}R
                              <span aria-hidden="true" className="mx-1 text-white/30">·</span>
                              <span className="text-blue-300">P{stats.counts.P}</span>{' '}
                              <span className="text-red-300">B{stats.counts.B}</span>{' '}
                              <span className="text-emerald-300">T{stats.counts.T}</span>
                            </span>
                          </button>

                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              disabled={idx === 0}
                              aria-label={`Mover gráfico ${idx + 1} para cima`}
                              onClick={() => handleMoveItem(idx, -1)}
                              className={`p-1 rounded border border-white/10 ${
                                idx === 0
                                  ? 'text-white/20 cursor-not-allowed'
                                  : 'text-white/65 hover:text-white hover:bg-white/10 cursor-pointer'
                              }`}
                            >
                              <ArrowUp size={11} />
                            </button>
                            <button
                              type="button"
                              disabled={idx === imageQueue.length - 1}
                              aria-label={`Mover gráfico ${idx + 1} para baixo`}
                              onClick={() => handleMoveItem(idx, 1)}
                              className={`p-1 rounded border border-white/10 ${
                                idx === imageQueue.length - 1
                                  ? 'text-white/20 cursor-not-allowed'
                                  : 'text-white/65 hover:text-white hover:bg-white/10 cursor-pointer'
                              }`}
                            >
                              <ArrowDown size={11} />
                            </button>
                            <button
                              type="button"
                              aria-label={`Remover gráfico ${idx + 1}`}
                              onClick={() => handleRemoveItem(item.id)}
                              className="p-1 rounded border border-white/10 text-white/60 hover:text-red-300 hover:border-red-500/30 cursor-pointer"
                            >
                              <X size={11} />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Active Item Canvas Preview & Editable Detected Bead Plate */}
              {activeItem && (
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="text-white/60 flex items-center gap-1.5 min-w-0">
                      <Crop size={13} className="text-[#c6a34f] shrink-0" />
                      <span className="truncate">
                        Visualizando <strong className="text-white">{activeItem.fileName}</strong> · arraste na imagem se quiser recortar a grade
                      </span>
                    </span>
                    {activeItem.cropRect && (
                      <button
                        type="button"
                        onClick={() => void updateActiveCrop(null)}
                        className="px-2.5 py-1 rounded-lg bg-white/5 hover:bg-white/10 border border-white/15 text-xs text-white/80 whitespace-nowrap shrink-0 cursor-pointer flex items-center gap-1"
                      >
                        <RotateCcw size={12} />
                        <span>Auto-Detectar Grade</span>
                      </button>
                    )}
                  </div>

                  <div className="bg-black/70 border border-white/10 rounded-xl p-2 flex justify-center overflow-hidden">
                    <canvas
                      ref={canvasRef}
                      data-testid="bead-plate-preview-canvas"
                      onPointerDown={handleCanvasPointerDown}
                      onPointerMove={handleCanvasPointerMove}
                      onPointerUp={handleCanvasPointerUp}
                      className="max-w-full max-h-32 object-contain cursor-crosshair rounded touch-none"
                    />
                  </div>

                  {activeItem.editableGrid.length > 0 && (
                    <div className="space-y-2 bg-black/40 border border-white/10 rounded-xl p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="font-semibold text-white">
                          Prévia Editável deste Gráfico (clique na célula para ajustar)
                        </span>
                        <span
                          data-testid="detected-image-summary"
                          className="font-mono text-[11px] text-white/75 tabular-nums"
                        >
                          <strong className="text-[#c6a34f]">{activeItemFlat.outcomes.length}</strong> rodadas
                          <span aria-hidden="true" className="mx-1.5 text-white/30">·</span>
                          <span className="text-blue-300">P {activeItemFlat.counts.P}</span>
                          <span aria-hidden="true" className="mx-1.5 text-white/30">·</span>
                          <span className="text-red-300">B {activeItemFlat.counts.B}</span>
                          <span aria-hidden="true" className="mx-1.5 text-white/30">·</span>
                          <span className="text-emerald-300">T {activeItemFlat.counts.T}</span>
                        </span>
                      </div>

                      <div className="overflow-x-auto pb-1">
                        <div
                          className="inline-grid gap-1"
                          style={{
                            gridTemplateRows: `repeat(${activeItem.editableGrid.length}, minmax(0, 1fr))`,
                            gridAutoFlow: 'column'
                          }}
                        >
                          {Array.from({ length: activeItem.editableGrid[0]?.length || 0 }).map((_, colIdx) =>
                            activeItem.editableGrid.map((rowArr, rowIdx) => {
                              const val = rowArr[colIdx] ?? null;
                              return (
                                <button
                                  key={`${rowIdx}-${colIdx}`}
                                  type="button"
                                  onClick={() => handleToggleCell(rowIdx, colIdx)}
                                  aria-label={`Coluna ${colIdx + 1}, linha ${rowIdx + 1}: ${val || 'vazio'}`}
                                  className={`w-5 h-5 rounded-full text-[10px] font-mono font-bold flex items-center justify-center transition-colors cursor-pointer border ${
                                    val === 'B'
                                      ? 'bg-red-600/80 border-red-400/70 text-white'
                                      : val === 'P'
                                        ? 'bg-blue-600/80 border-blue-400/70 text-white'
                                        : val === 'T'
                                          ? 'bg-emerald-600/80 border-emerald-400/70 text-white'
                                          : 'bg-black/40 border-white/10 text-white/25 hover:border-white/30'
                                  }`}
                                >
                                  {val === 'P' ? 'J' : val === 'T' ? 'E' : val || '·'}
                                </button>
                              );
                            })
                          )}
                        </div>
                      </div>
                    </div>
                  )}

                  {activeItem.parseResult.warnings.length > 0 && (
                    <div className="p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/25 text-amber-200 text-[11px] space-y-0.5">
                      {activeItem.parseResult.warnings.slice(0, 3).map((w, i) => (
                        <div key={i}>{w}</div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-white/65 leading-relaxed">
                  Cole os resultados separados por espaço, vírgula ou quebra de linha (<strong className="font-mono text-white">P, B, T</strong> ou <strong className="font-mono text-white">J, B, E</strong>).
                </p>

                <div className="shrink-0">
                  <input
                    ref={textFileInputRef}
                    type="file"
                    accept=".txt,.csv,text/plain"
                    aria-label="Carregar arquivo TXT ou CSV"
                    onChange={handleTextFileUpload}
                    className="sr-only"
                  />
                  <button
                    type="button"
                    onClick={() => textFileInputRef.current?.click()}
                    className="px-3 py-1.5 bg-white/5 hover:bg-white/10 border border-white/15 text-white text-xs font-semibold rounded-lg whitespace-nowrap shrink-0 cursor-pointer flex items-center gap-1.5"
                  >
                    <Upload size={12} className="shrink-0" />
                    <span>Carregar .TXT / .CSV</span>
                  </button>
                </div>
              </div>

              <textarea
                aria-label="Resultados para importação em massa"
                value={importText}
                onChange={(e) => setImportText(e.target.value)}
                placeholder="Cole os resultados aqui (ex: P, B, T, P, B...)"
                rows={6}
                className="w-full bg-black border border-white/15 focus:border-[#c6a34f] outline-none text-xs rounded-xl p-3 text-white font-mono leading-relaxed"
              />

              <label className="flex items-center gap-2 cursor-pointer text-xs text-white/70">
                <input
                  type="checkbox"
                  checked={importOrderAsc}
                  onChange={(e) => setImportOrderAsc(e.target.checked)}
                  className="rounded border-white/20 text-[#c6a34f] bg-black focus:ring-[#c6a34f] w-3.5 h-3.5"
                />
                <span>Esquerda para direita = Antigo para Novo</span>
              </label>
            </div>
          )}
        </div>

        {/* Pinned Footer: Replace option, Status & CTAs */}
        <div className="shrink-0 space-y-2.5 pt-2 border-t border-white/10">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="flex items-center gap-2 cursor-pointer text-xs text-white/75">
              <input
                type="checkbox"
                checked={clearBeforeImport}
                onChange={(e) => setClearBeforeImport(e.target.checked)}
                className="rounded border-white/20 text-[#c6a34f] bg-black focus:ring-[#c6a34f] w-3.5 h-3.5"
              />
              <span>Substituir histórico atual</span>
            </label>

            {activeOutcomes.length > 0 && (
              <span
                data-testid="batch-ready-summary"
                className="text-xs font-mono text-white/60 tabular-nums"
              >
                {activeTab === 'image' && imageQueue.length > 1
                  ? `${imageQueue.length} gráficos · `
                  : ''}
                Pronto: <strong className="text-[#c6a34f]">{activeOutcomes.length.toLocaleString('pt-BR')}</strong> rodadas
              </span>
            )}
          </div>

          {errorMsg && (
            <div className="p-2.5 bg-red-500/10 border border-red-500/30 text-red-300 rounded-xl text-xs font-medium flex items-center gap-2">
              <AlertCircle size={14} className="shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {successMsg && (
            <div className="p-2.5 bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 rounded-xl text-xs font-medium text-center">
              {successMsg}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={handleCloseModal}
              className="px-4 py-2 bg-white/5 hover:bg-white/10 border border-white/15 text-white rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="button"
              onClick={handleConfirm}
              disabled={Boolean(processingProgress)}
              className="px-4 py-2 bg-[#c6a34f] hover:bg-amber-400 text-black rounded-lg text-xs font-bold whitespace-nowrap shrink-0 transition-colors cursor-pointer"
            >
              {activeOutcomes.length > 0
                ? activeTab === 'image' && imageQueue.length > 1
                  ? `Importar Lote (${activeOutcomes.length.toLocaleString('pt-BR')} Rodadas)`
                  : `Importar ${activeOutcomes.length.toLocaleString('pt-BR')} Rodadas`
                : 'Importar e Calcular'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
