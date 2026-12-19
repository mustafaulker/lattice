import { forwardRef, useEffect, useImperativeHandle, useRef, type ForwardedRef } from 'react';
import { Compartment, EditorState } from '@codemirror/state';
import {
  EditorView,
  drawSelection,
  dropCursor,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  placeholder as placeholderExt,
  rectangularSelection,
  crosshairCursor,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search';
import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
} from '@codemirror/autocomplete';
import {
  HighlightStyle,
  bracketMatching,
  foldGutter,
  indentOnInput,
  syntaxHighlighting,
} from '@codemirror/language';
import { PostgreSQL, sql as sqlLang, SQLite, type SQLNamespace } from '@codemirror/lang-sql';
import { tags } from '@lezer/highlight';
import type { SqlDialect } from '@lattice/protocol';

export interface CodeEditorHandle {
  focus(): void;
  getValue(): string;
  getSelection(): string;
  /** Cursor offset in the document. */
  getCursor(): number;
  replaceAll(text: string): void;
  insertText(text: string): void;
  /** Selects a range, so the user sees exactly what a run will touch. */
  selectRange(from: number, to: number): void;
  /** True while the editor owns the keyboard. */
  hasFocus(): boolean;
}

export interface CodeEditorProps {
  value: string;
  onChange?: (value: string) => void;
  language?: 'sql' | 'text';
  dialect?: SqlDialect;
  readOnly?: boolean;
  schema?: SQLNamespace;
  defaultSchema?: string;
  placeholder?: string;
  className?: string;
  onRun?: (selection: string | null) => void;
  onExplain?: () => void;
  ariaLabel?: string;
}

export const CodeEditor = forwardRef(function CodeEditor(
  {
    value,
    onChange,
    language = 'sql',
    dialect = 'postgres',
    readOnly = false,
    schema,
    defaultSchema,
    placeholder,
    className,
    onRun,
    onExplain,
    ariaLabel = 'Editor',
  }: CodeEditorProps,
  ref: ForwardedRef<CodeEditorHandle>,
) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const languageCompartment = useRef(new Compartment());
  const readOnlyCompartment = useRef(new Compartment());
  const onChangeRef = useRef(onChange);
  const onRunRef = useRef(onRun);
  const onExplainRef = useRef(onExplain);
  onChangeRef.current = onChange;
  onRunRef.current = onRun;
  onExplainRef.current = onExplain;

  const languageExtensions = () =>
    language === 'sql'
      ? sqlLang({ dialect: dialect === 'sqlite' ? SQLite : PostgreSQL, schema, defaultSchema })
      : [];
  const readOnlyExtensions = () => [EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)];

  useEffect(() => {
    if (!hostRef.current) return;

    const highlight = HighlightStyle.define([
      { tag: tags.keyword, color: 'var(--lat-sql-keyword)' },
      { tag: [tags.string, tags.special(tags.string)], color: 'var(--lat-sql-string)' },
      { tag: [tags.number, tags.bool, tags.null], color: 'var(--lat-sql-number)' },
      { tag: tags.comment, color: 'var(--lat-sql-comment)', fontStyle: 'italic' },
      {
        tag: [tags.function(tags.variableName), tags.function(tags.propertyName)],
        color: 'var(--lat-sql-function)',
      },
      { tag: [tags.typeName, tags.className, tags.namespace], color: 'var(--lat-sql-type)' },
      { tag: [tags.propertyName, tags.variableName, tags.name], color: 'var(--lat-sql-property)' },
      { tag: [tags.operator, tags.punctuation], color: 'var(--lat-sql-operator)' },
    ]);

    const theme = EditorView.theme({
      '&': {
        height: '100%',
        width: '100%',
        flex: '1 1 auto',
        backgroundColor: 'var(--lat-bg)',
        color: 'var(--lat-fg)',
        fontSize: 'var(--lat-code-size)',
      },
      '.cm-scroller': {
        flex: '1 1 auto',
        width: '100%',
        fontFamily: 'var(--lat-mono)',
        lineHeight: '1.55',
        overflow: 'auto',
      },
      '.cm-content': { padding: '6px 0 12px' },
      '.cm-gutters': {
        backgroundColor: 'var(--lat-bg)',
        color: 'var(--lat-fg-faint)',
        border: 'none',
        paddingLeft: '4px',
      },
      '.cm-lineNumbers .cm-gutterElement': { padding: '0 10px 0 4px', minWidth: '32px' },
      '.cm-activeLine': { backgroundColor: 'color-mix(in srgb, var(--lat-fg) 4%, transparent)' },
      '.cm-activeLineGutter': { backgroundColor: 'transparent', color: 'var(--lat-fg-dim)' },
      '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground': {
        backgroundColor: 'color-mix(in srgb, var(--lat-accent) 32%, transparent)',
      },
      '&:not(.cm-focused) > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': {
        backgroundColor: 'color-mix(in srgb, var(--lat-accent) 18%, transparent)',
      },
      '.cm-content ::selection': { backgroundColor: 'transparent' },
      '.cm-selectionMatch': {
        backgroundColor: 'color-mix(in srgb, var(--lat-accent) 20%, transparent)',
      },
      '.cm-tooltip': {
        border: '1px solid var(--lat-hairline-strong)',
        borderRadius: 'var(--lat-radius-sm)',
        background: 'var(--lat-surface-2)',
        boxShadow: 'var(--lat-shadow-2, 0 8px 24px rgba(0, 0, 0, 0.35))',
        color: 'var(--lat-fg)',
        overflow: 'hidden',
      },
      '.cm-tooltip-autocomplete': {
        fontFamily: 'var(--lat-mono)',
        fontSize: 'var(--lat-mono-size)',
      },
      '.cm-tooltip-autocomplete > ul': {
        maxHeight: 'min(240px, 40vh)',
        padding: '4px',
      },
      '.cm-tooltip-autocomplete > ul > li': {
        padding: '3px 8px',
        borderRadius: 'var(--lat-radius-xs)',
        color: 'var(--lat-fg-dim)',
      },
      '.cm-tooltip-autocomplete > ul > li[aria-selected]': {
        background: 'var(--lat-accent-bg)',
        color: 'var(--lat-accent-fg)',
      },
      '.cm-completionLabel': { fontFamily: 'var(--lat-mono)' },
      '.cm-completionDetail': {
        marginLeft: '10px',
        color: 'var(--lat-fg-faint)',
        fontStyle: 'normal',
        fontSize: 'var(--lat-mono-meta)',
      },
      '.cm-completionIcon': {
        color: 'var(--lat-fg-faint)',
        paddingRight: '6px',
      },
      '.cm-completionIcon-keyword': { color: 'var(--lat-sql-keyword)' },
      '.cm-completionIcon-property': { color: 'var(--lat-sql-property)' },
      '.cm-completionIcon-type': { color: 'var(--lat-sql-type)' },
      '.cm-tooltip.cm-completionInfo': {
        padding: '6px 8px',
        fontFamily: 'var(--lat-mono)',
        fontSize: 'var(--lat-mono-meta)',
      },
      '.cm-cursor': { borderLeftColor: 'var(--lat-fg)' },
      '.cm-matchingBracket': {
        backgroundColor: 'var(--vscode-editorBracketMatch-background, rgba(0, 100, 0, 0.25))',
        outline: '1px solid var(--vscode-editorBracketMatch-border, transparent)',
      },
      '.cm-foldPlaceholder': {
        backgroundColor: 'var(--lat-bg-raised)',
        border: '1px solid var(--lat-border)',
        color: 'var(--lat-fg-dim)',
      },
      '.cm-panels': {
        backgroundColor: 'var(--lat-bg-side)',
        color: 'var(--lat-fg)',
      },
      '.cm-searchMatch': {
        backgroundColor: 'var(--vscode-editor-findMatchHighlightBackground, rgba(234, 92, 0, 0.33))',
      },
    });

    const state = EditorState.create({
      doc: value,
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightSpecialChars(),
        history(),
        foldGutter(),
        drawSelection(),
        dropCursor(),
        EditorState.allowMultipleSelections.of(true),
        indentOnInput(),
        bracketMatching(),
        closeBrackets(),
        autocompletion({ activateOnTyping: true, maxRenderedOptions: 40 }),
        rectangularSelection(),
        crosshairCursor(),
        highlightActiveLine(),
        highlightSelectionMatches(),
        EditorView.lineWrapping,
        syntaxHighlighting(highlight),
        theme,
        EditorState.tabSize.of(2),
        placeholderExt(placeholder ?? ''),
        languageCompartment.current.of(languageExtensions()),
        readOnlyCompartment.current.of(readOnlyExtensions()),
        keymap.of([
          {
            key: 'Mod-Enter',
            run: () => {
              const view = viewRef.current;
              const selection = view ? selectedText(view) : '';
              onRunRef.current?.(selection || null);
              return true;
            },
          },
          {
            key: 'Shift-Mod-Enter',
            run: () => {
              onExplainRef.current?.();
              return true;
            },
          },
          ...closeBracketsKeymap,
          ...defaultKeymap,
          ...searchKeymap,
          ...historyKeymap,
          ...completionKeymap,
          indentWithTab,
        ]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) onChangeRef.current?.(update.state.doc.toString());
        }),
        EditorView.contentAttributes.of({ 'aria-label': ariaLabel, spellcheck: 'false' }),
      ],
    });

    const view = new EditorView({ state, parent: hostRef.current });
    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // oxlint-disable-next-line react/exhaustive-deps -- created once; the effects below keep it in sync
  }, []);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({ effects: languageCompartment.current.reconfigure(languageExtensions()) });
    // oxlint-disable-next-line react/exhaustive-deps -- languageExtensions reads only these values
  }, [language, dialect, schema, defaultSchema]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: readOnlyCompartment.current.reconfigure(readOnlyExtensions()),
    });
    // oxlint-disable-next-line react/exhaustive-deps -- readOnlyExtensions reads only this value
  }, [readOnly]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current !== value) {
      view.dispatch({ changes: { from: 0, to: current.length, insert: value } });
    }
  }, [value]);

  useImperativeHandle(ref, () => ({
    focus: () => viewRef.current?.focus(),
    getValue: () => viewRef.current?.state.doc.toString() ?? '',
    getSelection: () => (viewRef.current ? selectedText(viewRef.current) : ''),
    getCursor: () => viewRef.current?.state.selection.main.head ?? 0,
    hasFocus: () => viewRef.current?.hasFocus ?? false,
    selectRange: (from: number, to: number) => {
      const view = viewRef.current;
      if (!view) return;
      // Deliberately no focus(): the selection is painted without it, and taking
      // focus from the Run button would make the next Enter type over it.
      view.dispatch({ selection: { anchor: from, head: to }, scrollIntoView: true });
    },
    replaceAll: (text: string) => {
      const view = viewRef.current;
      if (!view) return;
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
    },
    insertText: (text: string) => {
      const view = viewRef.current;
      if (!view) return;
      view.dispatch(view.state.replaceSelection(text));
      view.focus();
    },
  }));

  return <div ref={hostRef} className={`lat-code-host ${className ?? ''}`} />;
});

function selectedText(view: EditorView): string {
  const range = view.state.selection.main;
  if (range.empty) return '';
  return view.state.sliceDoc(range.from, range.to);
}
