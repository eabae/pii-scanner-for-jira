import React, { useState, useRef, useEffect, useMemo, useId } from 'react';
import { useTranslation } from 'react-i18next';
import { filterProjects } from './projectFilter.mjs';

// 검색 가능한 프로젝트 선택 (WAI-ARIA combobox + listbox).
// 외부 라이브러리 없이 만들고 스타일은 App.css의 정적 클래스만 쓴다 (decisions.md 5: 런타임 <style> 주입 금지).
// 프로젝트가 아주 많아도 DOM이 커지지 않게 한 번에 MAX_RENDER개까지만 그리고, 나머지는 검색으로 좁히게 안내한다.
const MAX_RENDER = 200;

const labelOf = (p) => (p ? `${p.name} (${p.key})` : '');

export default function ProjectPicker({ projects, value, onChange }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef(null);
  const listRef = useRef(null);
  const baseId = useId();
  const listId = `${baseId}-list`;
  const optId = (i) => `${baseId}-opt-${i}`;

  const selected = useMemo(() => projects.find(p => p.key === value) || null, [projects, value]);
  const matches = useMemo(() => filterProjects(projects, query), [projects, query]);
  const shown = matches.length > MAX_RENDER ? matches.slice(0, MAX_RENDER) : matches;

  // 활성 항목이 보이도록 목록 스크롤
  useEffect(() => {
    if (!open) return;
    const el = listRef.current?.querySelector(`[data-index="${active}"]`);
    el?.scrollIntoView?.({ block: 'nearest' });
  }, [active, open]);

  const openList = () => {
    if (open) return;
    setQuery('');
    // 열 때 현재 선택된 프로젝트에 커서를 둔다
    const idx = selected ? projects.indexOf(selected) : 0;
    setActive(idx >= 0 && idx < MAX_RENDER ? idx : 0);
    setOpen(true);
  };
  const close = () => { setOpen(false); setQuery(''); };
  const choose = (p) => {
    close();
    if (p && p.key !== value) onChange(p.key);
  };

  // 검색어가 바뀌면 첫 항목을 활성화.
  // 닫힌 상태(입력창에 선택된 프로젝트 이름이 보이는 상태)에서 타이핑하면 그 이름 뒤에 붙은 글자만 검색어로 쓴다.
  const onInput = (e) => {
    let v = e.target.value;
    if (!open) {
      const lbl = labelOf(selected);
      if (lbl && v.startsWith(lbl)) v = v.slice(lbl.length);
      else if (lbl && lbl.startsWith(v)) v = '';
      setOpen(true);
    }
    setQuery(v);
    setActive(0);
  };

  const onKeyDown = (e) => {
    // 한글 IME 조합 중의 Enter·방향키는 조합 확정용이므로 무시
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        if (!open) { openList(); return; }
        setActive(i => (shown.length ? (i + 1) % shown.length : 0));
        break;
      case 'ArrowUp':
        e.preventDefault();
        if (!open) { openList(); return; }
        setActive(i => (shown.length ? (i - 1 + shown.length) % shown.length : 0));
        break;
      case 'Home':
        if (open && shown.length) { e.preventDefault(); setActive(0); }
        break;
      case 'End':
        if (open && shown.length) { e.preventDefault(); setActive(shown.length - 1); }
        break;
      case 'Enter':
        if (!open) { e.preventDefault(); openList(); return; }
        e.preventDefault();
        if (shown[active]) choose(shown[active]);
        break;
      case 'Escape':
        if (open) { e.preventDefault(); close(); }
        break;
      case 'Tab':
        if (open) close();
        break;
      default:
    }
  };

  const more = matches.length - shown.length;

  return (
    <div className={`pp ${open ? 'pp-open' : ''}`}>
      <input
        ref={inputRef}
        type="text"
        className="pp-input"
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open && shown[active] ? optId(active) : undefined}
        aria-label={t('main.selectProject')}
        placeholder={open ? (selected ? labelOf(selected) : t('main.searchProject')) : t('main.selectProject')}
        value={open ? query : labelOf(selected)}
        onChange={onInput}
        onFocus={openList}
        onClick={openList}
        onBlur={close}
        onKeyDown={onKeyDown}
        autoComplete="off"
        spellCheck={false}
      />
      <span className="pp-caret" aria-hidden="true" />
      {open && (
        // mousedown 기본 동작을 막아 입력창 포커스(blur로 닫힘)를 유지한다
        <div className="pp-pop" onMouseDown={(e) => e.preventDefault()}>
          <ul id={listId} role="listbox" ref={listRef} className="pp-list" aria-label={t('main.selectProject')}>
            {shown.map((p, i) => (
              <li
                key={p.key}
                id={optId(i)}
                data-index={i}
                role="option"
                aria-selected={p.key === value}
                className={`pp-opt ${i === active ? 'pp-active' : ''} ${p.key === value ? 'pp-selected' : ''}`}
                onMouseMove={() => { if (i !== active) setActive(i); }}
                onClick={() => choose(p)}
              >
                <span className="pp-name">{p.name}</span>
                <span className="pp-key">{p.key}</span>
              </li>
            ))}
          </ul>
          {shown.length === 0 && (
            <div className="pp-empty" role="status">
              {projects.length === 0 ? t('main.noProjects') : t('main.noProjectMatch', { query: query.trim() })}
            </div>
          )}
          {more > 0 && <div className="pp-more">{t('main.moreProjects', { count: more })}</div>}
        </div>
      )}
    </div>
  );
}
