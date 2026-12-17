import React from 'react';
import { Eye, EyeOff, ChevronUp, ChevronDown } from 'lucide-react';

export interface SectionToggleButtonProps {
  isVisible: boolean;
  onToggle: () => void;
  sectionLabel: string;
}

export const SectionToggleButton: React.FC<SectionToggleButtonProps> = ({
  isVisible,
  onToggle,
  sectionLabel
}) => (
  <button
    type="button"
    aria-expanded={isVisible}
    aria-label={isVisible ? `Ocultar ${sectionLabel}` : `Exibir ${sectionLabel}`}
    title={isVisible ? `Ocultar ${sectionLabel}` : `Exibir ${sectionLabel}`}
    onClick={onToggle}
    className={`flex items-center gap-1 px-2.5 py-1 rounded-lg border text-[10px] font-bold transition-all cursor-pointer whitespace-nowrap shrink-0 ${
      isVisible
        ? 'bg-white/5 hover:bg-white/10 border-white/10 text-zinc-300 hover:text-white'
        : 'bg-[#c6a34f]/15 hover:bg-[#c6a34f]/25 border-[#c6a34f]/45 text-[#c6a34f]'
    }`}
  >
    {isVisible ? (
      <>
        <EyeOff size={11} className="text-white/50 shrink-0" />
        <span>Ocultar</span>
        <ChevronUp size={11} className="text-white/50 shrink-0" />
      </>
    ) : (
      <>
        <Eye size={11} className="text-[#c6a34f] shrink-0" />
        <span>Exibir</span>
        <ChevronDown size={11} className="text-[#c6a34f] shrink-0" />
      </>
    )}
  </button>
);
