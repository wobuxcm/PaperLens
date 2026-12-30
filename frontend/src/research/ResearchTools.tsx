import type { PaperSummary } from '../types/paper';
import type { AskHistoryItem, GlobalSearchHit, Jump, ModelConfig, Panel, SaveCard, ToolTarget } from './api';
import { PaperChat } from './PaperChat';
import { Vocabulary } from './Vocabulary';
import { Compare } from './Compare';
import { Recognition } from './Recognition';
import { SeminarBrief } from './SeminarBrief';
import { GlobalSearch } from './GlobalSearch';

export function isFloatingToolPanel(panel: Panel): boolean {
  return panel === 'ask' || panel === 'recognition';
}

export interface ToolProps {
  target: ToolTarget;
  paper: PaperSummary | null;
  papers: PaperSummary[];
  page: number;
  auth: ModelConfig | null;
  availableModels?: string[];
  onSettings: () => void;
  onClose: () => void;
  jump: Jump;
  saveCard: SaveCard;
  onMastered: () => void;
  flushWords: () => Promise<void>;
  refreshPaper: () => Promise<void>;
  pinnedFigureLabels?: string[];
  highlightCount?: number;
  hasNotes?: boolean;
  onAppendToNotes?: (markdown: string) => void;
  onJumpToGlobalHit?: (hit: GlobalSearchHit) => void;
  askHistory?: AskHistoryItem[];
  onAskHistoryCreated?: (item: AskHistoryItem) => void;
  onAskHistoryDeleted?: (entryId: string) => void;
  onAskHistoryCleared?: () => void;
}

export type PaperTools = ToolProps & { paper: PaperSummary };

export default function ResearchTools(props: ToolProps) {
  const { panel } = props.target;
  if (panel === 'search') return <GlobalSearch {...props}/>;
  if (panel === 'vocabulary') return <Vocabulary {...props}/>;
  if (panel === 'compare') return <Compare {...props}/>;
  if (!props.paper) return null;
  if (panel === 'ask') return <PaperChat {...props} paper={props.paper}/>;
  if (panel === 'seminar') {
    return (
      <SeminarBrief
        {...props}
        paper={props.paper}
        pinnedFigureLabels={props.pinnedFigureLabels ?? []}
        highlightCount={props.highlightCount ?? 0}
        hasNotes={props.hasNotes ?? false}
        onAppendToNotes={props.onAppendToNotes ?? (() => {})}
      />
    );
  }
  return <Recognition {...props} paper={props.paper}/>;
}
