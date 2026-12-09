/**
 * Single title row for the application window.
 *
 * The native title bar and native menu are removed in the main process, so
 * this row owns the app mark, the command menu, a centred command centre and
 * the layout/panel controls. `titleBarOverlay` draws the Windows window
 * buttons on the far right; `title-bar__overlay` reserves space for them and
 * the layout toggles sit immediately to its left.
 */
import { useEffect, type MouseEvent, type ReactNode } from 'react';
import a6Mark from '../../../../icons/a6-32.png';
import { COMMAND_IDS } from '../../commands/catalog';
import type { MenuSection } from '../../commands/menuModel';
import { Icon } from '../ui/icons';
import { IconButton } from '../ui/IconButton';
import { MenuBar } from './MenuBar';

export interface TitleBarProps {
  sections: readonly MenuSection[];
  chordHint: string | null;
  /** Platform-aware shortcut label from the command registry. */
  paletteShortcut: string;
  onExecute: (id: string) => void;
  onCaptureFocus: () => void;
  onOpenChange: (open: boolean) => void;
  /** Workspace or active document name shown in the command centre. */
  title: string;
  aiPanelVisible: boolean;
  sidebarVisible: boolean;
  bottomPanelVisible: boolean;
  onToggleAiPanel: () => void;
  onToggleSidebar: () => void;
  onToggleBottomPanel: () => void;
  onToggleMaximize: () => void;
}

const DEFAULT_OVERLAY_WIDTH = 138;

function overlayWidth(): number {
  if (typeof navigator === 'undefined') {
    return DEFAULT_OVERLAY_WIDTH;
  }
  const overlay = (
    navigator as Navigator & {
      windowControlsOverlay?: {
        visible?: boolean;
        getTitlebarAreaRect?: () => DOMRectReadOnly;
      };
    }
  ).windowControlsOverlay;
  if (overlay?.visible && overlay.getTitlebarAreaRect) {
    const rect = overlay.getTitlebarAreaRect();
    // The title-bar area starts at the window edge and ends where the native
    // caption buttons begin, so the reserve is the space to the right of it.
    // A viewport override in the verify harness can report a caption area
    // that is far wider than real Windows caption buttons; keep the known
    // default in that case instead of reserving most of the title row.
    const width = Math.max(
      0,
      Math.round(window.innerWidth - (rect.x + rect.width)),
    );
    if (width > 0 && width <= 200) {
      return width;
    }
  }
  return DEFAULT_OVERLAY_WIDTH;
}

export function TitleBar({
  sections,
  chordHint,
  paletteShortcut,
  onExecute,
  onCaptureFocus,
  onOpenChange,
  title,
  aiPanelVisible,
  sidebarVisible,
  bottomPanelVisible,
  onToggleAiPanel,
  onToggleSidebar,
  onToggleBottomPanel,
  onToggleMaximize,
}: TitleBarProps): ReactNode {
  useEffect(() => {
    const apply = (): void => {
      document.documentElement.style.setProperty(
        '--titlebar-overlay-width',
        `${overlayWidth()}px`,
      );
    };
    apply();
    window.addEventListener('resize', apply);
    const overlay = (
      navigator as Navigator & {
        windowControlsOverlay?: {
          addEventListener?: (type: 'geometrychange', listener: () => void) => void;
          removeEventListener?: (type: 'geometrychange', listener: () => void) => void;
        };
      }
    ).windowControlsOverlay;
    overlay?.addEventListener?.('geometrychange', apply);
    return () => {
      window.removeEventListener('resize', apply);
      overlay?.removeEventListener?.('geometrychange', apply);
    };
  }, []);

  const handleDoubleClick = (event: MouseEvent<HTMLElement>): void => {
    if (
      event.target instanceof Element &&
      event.target.closest('button, .menu-bar')
    ) {
      return;
    }
    onToggleMaximize();
  };

  return (
    <header className="title-bar" onDoubleClick={handleDoubleClick}>
      <div className="title-bar__start">
        <span className="title-bar__brand" aria-hidden="true">
          <img src={a6Mark} alt="" width={18} height={18} draggable={false} />
        </span>
        <MenuBar
          sections={sections}
          onExecute={onExecute}
          onCaptureFocus={onCaptureFocus}
          onOpenChange={onOpenChange}
        />
      </div>
      <div className="title-bar__center">
        <button
          type="button"
          className="command-center"
          title={`${title} — Open Command Palette${
            paletteShortcut === '' ? '' : ` (${paletteShortcut})`
          }`}
          aria-label="Open Command Palette"
          onClick={() => onExecute(COMMAND_IDS.commandPalette)}
        >
          <Icon name="commandCenter" size={13} className="command-center__icon" />
          <span className="command-center__title">{title}</span>
        </button>
      </div>
      <div className="title-bar__end">
        {chordHint === null ? null : (
          <span className="menu-bar__hint" role="status">
            {chordHint} · Esc to cancel
          </span>
        )}
        <div className="title-bar__actions">
          <IconButton
            label="Toggle Sidebar"
            shortcut="Ctrl+Shift+E"
            icon={<Icon name="layoutSidebar" size={16} />}
            active={sidebarVisible}
            onClick={onToggleSidebar}
          />
          <IconButton
            label="Toggle Panel"
            shortcut="Ctrl+`"
            icon={<Icon name="layoutPanel" size={16} />}
            active={bottomPanelVisible}
            onClick={onToggleBottomPanel}
          />
          <IconButton
            label="Toggle AI Panel"
            shortcut="Ctrl+L"
            icon={<Icon name="panelRight" size={16} />}
            active={aiPanelVisible}
            onClick={onToggleAiPanel}
          />
        </div>
        <span className="title-bar__overlay" aria-hidden="true" />
      </div>
    </header>
  );
}
