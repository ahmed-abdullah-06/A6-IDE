import {
  useEffect,
  useRef,
  type KeyboardEvent,
  type ReactNode,
} from 'react';

export interface ExplorerOverflowItem {
  label: string;
  onSelect: () => void;
  danger?: boolean;
}

interface ExplorerOverflowMenuProps {
  /** Viewport coordinates of the trigger's lower-right corner. */
  x: number;
  y: number;
  items: readonly ExplorerOverflowItem[];
  onClose: () => void;
}

const MENU_WIDTH = 200;
const ITEM_HEIGHT = 26;

/**
 * Explorer header overflow menu. It mirrors the right-click menu: a fixed
 * layer that closes on Escape or an outside click and stays inside the
 * viewport.
 */
export function ExplorerOverflowMenu({
  x,
  y,
  items,
  onClose,
}: ExplorerOverflowMenuProps): ReactNode {
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const handlePointerDown = (event: MouseEvent): void => {
      if (menuRef.current?.contains(event.target as Node) !== true) {
        onClose();
      }
    };
    const handleKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('mousedown', handlePointerDown, true);
    document.addEventListener('keydown', handleKeyDown, true);
    menuRef.current?.querySelector('button')?.focus();
    return () => {
      document.removeEventListener('mousedown', handlePointerDown, true);
      document.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [onClose]);

  const left = Math.max(
    4,
    Math.min(x - MENU_WIDTH, window.innerWidth - MENU_WIDTH - 4),
  );
  const top = Math.max(
    4,
    Math.min(y, window.innerHeight - items.length * ITEM_HEIGHT - 12),
  );

  const handleItemKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') {
      return;
    }
    const buttons = [
      ...(menuRef.current?.querySelectorAll<HTMLButtonElement>('button') ?? []),
    ];
    const index = buttons.indexOf(
      document.activeElement as HTMLButtonElement,
    );
    if (buttons.length === 0) {
      return;
    }
    event.preventDefault();
    const next =
      event.key === 'ArrowDown'
        ? (index + 1 + buttons.length) % buttons.length
        : (index - 1 + buttons.length) % buttons.length;
    buttons[next]?.focus();
  };

  return (
    <div
      ref={menuRef}
      className="explorer__menu"
      role="menu"
      aria-label="Explorer actions"
      style={{ left, top, width: MENU_WIDTH }}
      onKeyDown={handleItemKeyDown}
      onContextMenu={(event) => event.preventDefault()}
    >
      {items.map((item) => (
        <button
          key={item.label}
          type="button"
          role="menuitem"
          className={`explorer__menu-item${
            item.danger === true ? ' explorer__menu-item--danger' : ''
          }`}
          onClick={() => {
            onClose();
            item.onSelect();
          }}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}
