import { useEffect, useRef, useState, type ReactNode } from 'react';
import type * as Monaco from 'monaco-editor';
import type { EditorTab } from '../../stores/tabsReducer';
import { disposeAllModels, getModel, getOrCreateModel } from './modelRegistry';
import { loadMonaco } from './monacoSetup';
import { A6_MONACO_THEME_IDS } from './monacoTheme';
import { onEditorLayout, onReveal, setActiveEditor } from './editorCommands';

/** Mirrors --font-mono / --font-size-code / --line-height-code in tokens.css. */
const EDITOR_FONT = "Consolas, 'Cascadia Code', 'Courier New', monospace";
const EDITOR_FONT_SIZE = 14;
const EDITOR_LINE_HEIGHT = 20;

interface MonacoEditorProps {
  tab: EditorTab | null;
  theme: 'dark' | 'light';
  onChange: (content: string) => void;
  onCursorChange: (position: { line: number; column: number }) => void;
  /** Reports the selected lines (the context of the chat). */
  onSelectionChange?: (
    selection: { startLine: number; endLine: number } | null,
  ) => void;
}

/**
 * Monaco editor host (spec §8).
 * One editor instance is created for the lifetime of the app; tabs swap the
 * editor's text model so each buffer keeps its own content and history.
 */
export function MonacoEditor({
  tab,
  theme,
  onChange,
  onCursorChange,
  onSelectionChange,
}: MonacoEditorProps): ReactNode {
  const containerRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null);
  const [ready, setReady] = useState(false);

  // Always call the latest callbacks without re-subscribing editor events.
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onCursorChangeRef = useRef(onCursorChange);
  const onSelectionChangeRef = useRef(onSelectionChange);
  onCursorChangeRef.current = onCursorChange;
  const activeTabIdRef = useRef<string | null>(null);
  activeTabIdRef.current = tab?.id ?? null;
  const tabRef = useRef(tab);
  tabRef.current = tab;

  // Create the editor once Monaco has loaded.
  useEffect(() => {
    let cancelled = false;
    let editor: Monaco.editor.IStandaloneCodeEditor | null = null;
    const disposeLayout = onEditorLayout(() => {
      requestAnimationFrame(() => editor?.layout());
    });

    void loadMonaco().then((monaco) => {
      if (cancelled || !containerRef.current) {
        return;
      }
      editor = monaco.editor.create(containerRef.current, {
        automaticLayout: true,
        fontFamily: EDITOR_FONT,
        fontSize: EDITOR_FONT_SIZE,
        lineHeight: EDITOR_LINE_HEIGHT,
        minimap: { enabled: true },
        tabSize: 2,
        wordWrap: 'off',
        fixedOverflowWidgets: true,
        renderLineHighlight: 'all',
        // LF3: contemporary editor guides. All options are built into
        // Monaco — no new dependency, theme or IPC channel.
        bracketPairColorization: { enabled: true },
        guides: { bracketPairs: true, indentation: true },
        stickyScroll: { enabled: true },
        cursorSmoothCaretAnimation: 'on',
        renderWhitespace: 'selection',
        scrollBeyondLastLine: false,
        scrollbar: {
          verticalScrollbarSize: 8,
          horizontalScrollbarSize: 8,
          useShadows: false,
        },
      });
      editorRef.current = editor;
      setActiveEditor(editor);

      editor.onDidChangeModelContent(() => {
        const id = activeTabIdRef.current;
        if (id && editor) {
          onChangeRef.current(editor.getValue());
        }
      });

      editor.onDidChangeCursorPosition((event) => {
        onCursorChangeRef.current({
          line: event.position.lineNumber,
          column: event.position.column,
        });
      });

      // The selected lines are the context of the chat.
      editor.onDidChangeCursorSelection((event) => {
        const selection = event.selection;
        const startLine = selection.startLineNumber;
        const endLine = selection.endLineNumber;
        const empty =
          startLine === endLine &&
          selection.startColumn === selection.endColumn;
        onSelectionChangeRef.current?.(
          empty ? null : { startLine, endLine },
        );
      });

      setReady(true);
    });

    return () => {
      cancelled = true;
      disposeLayout();
      editor?.dispose();
      editorRef.current = null;
      setActiveEditor(null);
      disposeAllModels();
      setReady(false);
    };
  }, []);

  // Attach the model belonging to the active tab (and keep its language in
  // sync). Runs only when the active tab or its language changes — not on
  // every keystroke.
  const activeTabId = tab?.id ?? null;
  const activeLanguage = tab?.language ?? null;
  useEffect(() => {
    if (!ready) {
      return;
    }
    const current = tabRef.current;
    if (!current) {
      editorRef.current?.setModel(null);
      return;
    }
    void loadMonaco().then((monaco) => {
      const editor = editorRef.current;
      if (!editor || activeTabIdRef.current !== current.id) {
        return;
      }
      const model = getOrCreateModel(monaco, current);
      if (editor.getModel() !== model) {
        editor.setModel(model);
      }
      if (model.getLanguageId() !== current.language) {
        monaco.editor.setModelLanguage(model, current.language);
      }
    });
  }, [ready, activeTabId, activeLanguage]);

  // Push externally reloaded content into the Monaco model (spec §7.1).
  // The model is addressed by TAB ID (not by what the editor currently
  // shows), so background buffers reload too. No-ops during normal typing:
  // `update-content` keeps state and model equal, and a dirty buffer is
  // never reloaded by the reducer in the first place.
  useEffect(() => {
    if (!ready || tab === null) {
      return;
    }
    const model = getModel(tab.id);
    if (model === undefined || model.isDisposed()) {
      return;
    }
    if (model.getValue() !== tab.content) {
      model.setValue(tab.content);
    }
  }, [ready, tab]);

  // Follow the application theme (spec §6.2).
  useEffect(() => {
    if (!ready) {
      return;
    }
    void loadMonaco().then((monaco) => {
      monaco.editor.setTheme(A6_MONACO_THEME_IDS[theme]);
    });
  }, [ready, theme]);

  // Reveal a position requested by another panel (search results, problems).
  useEffect(() => {
    return onReveal((position) => {
      const editor = editorRef.current;
      if (editor === null) {
        return;
      }
      // The file must be the one the editor currently shows.
      const currentTabId = activeTabIdRef.current;
      if (currentTabId === null || currentTabId !== position.path) {
        return;
      }
      const line = Math.max(1, position.line);
      const column = Math.max(1, position.column);
      editor.setPosition({ lineNumber: line, column });
      editor.revealLineInCenter(line);
      editor.focus();
    });
  }, [ready]);

  return (
    <div className="editor-content">
      <div className="editor-content__mount" ref={containerRef} />
      {!ready && <div className="editor-loading">Loading editor…</div>}
    </div>
  );
}
