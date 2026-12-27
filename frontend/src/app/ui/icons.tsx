import {
  Box,
  ChartColumn,
  ChartGantt,
  ChartLine,
  ChartNoAxesColumn,
  ChartScatter,
  ChevronDown,
  CircleHelp,
  CircleX,
  Clock,
  Download,
  EllipsisVertical,
  Eye,
  EyeOff,
  Funnel,
  Grid3x3,
  GripVertical,
  Maximize2,
  Minimize2,
  Pause,
  Pin,
  PinOff,
  Play,
  Plus,
  Route,
  Search,
  Sigma,
  StickyNote,
  Table,
  TriangleAlert,
  Upload,
  X,
  type LucideIcon,
} from "lucide-react";

export type IconName =
  | "add"
  | "close"
  | "menu"
  | "help"
  | "pin"
  | "unpin"
  | "play"
  | "pause"
  | "search"
  | "notes"
  | "warning"
  | "error"
  | "time"
  | "line"
  | "table"
  | "events"
  | "scatter"
  | "heatmap"
  | "path"
  | "bar"
  | "histogram"
  | "summary"
  | "cube"
  | "export"
  | "import"
  | "chevron-down"
  | "drag"
  | "filter"
  | "eye"
  | "eye-off"
  | "maximize"
  | "restore";

const ICONS: Record<IconName, LucideIcon> = {
  add: Plus,
  close: X,
  menu: EllipsisVertical,
  help: CircleHelp,
  pin: Pin,
  unpin: PinOff,
  maximize: Maximize2,
  restore: Minimize2,
  play: Play,
  pause: Pause,
  search: Search,
  notes: StickyNote,
  warning: TriangleAlert,
  error: CircleX,
  time: Clock,
  line: ChartLine,
  table: Table,
  events: ChartGantt,
  scatter: ChartScatter,
  heatmap: Grid3x3,
  path: Route,
  bar: ChartColumn,
  histogram: ChartNoAxesColumn,
  summary: Sigma,
  cube: Box,
  export: Download,
  import: Upload,
  "chevron-down": ChevronDown,
  drag: GripVertical,
  filter: Funnel,
  eye: Eye,
  "eye-off": EyeOff,
};

/**
 * An icon (lucide-react). `label` is translated text for screen readers; without it the icon is
 * decorative and hidden from them.
 */
export function Icon(p: { name: IconName; size?: number; label?: string }) {
  const Component = ICONS[p.name];
  const size = p.size ?? 16;
  return p.label ? (
    <Component size={size} role="img" aria-label={p.label} className="rde-icon" />
  ) : (
    <Component size={size} aria-hidden="true" className="rde-icon" />
  );
}
