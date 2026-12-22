import React, { useEffect, useMemo, useState } from 'react';
import { invoke, router, view } from '@forge/bridge';
import { useTranslation, Trans } from 'react-i18next';
import './App.css';
import DemoData from './DemoData';
import { policyNotice } from './policyView.mjs';

const PACK_FLAG = { 'kr-pipa': '🇰🇷', 'eu-gdpr': '🇪🇺', 'us-ccpa': '🇺🇸', 'jp-appi': '🇯🇵' };
const EMPTY_RULE = { name: '', type: 'keyword', pattern: '', severity: 'medium' };
// 예시 이름·잡히는 예는 번역 파일 settings.rules.ex.* / exSample.*
const RULE_EXAMPLES = [
  { key: 'emp', type: 'regex', pattern: 'EMP-\\d{6}', sample: 'EMP-123456', severity: 'medium' },
  { key: 'prj', type: 'regex', pattern: 'PRJ-[A-Z]{3}-\\d{2,4}', sample: 'PRJ-ABC-2026', severity: 'low' },
  { key: 'cust', type: 'regex', pattern: '\\bCUST\\d{8}\\b', sample: 'CUST00012345', severity: 'high' },
  { key: 'ip', type: 'regex', pattern: '10\\.12\\.\\d{1,3}\\.\\d{1,3}', sample: '10.12.3.45', severity: 'medium' },
  { key: 'code', type: 'regex', severity: 'high' },     // 패턴·예: settings.rules.exPattern/exSample
  { key: 'conf', type: 'keyword', severity: 'medium' },
];
// 스캔 대상 (기본 모두 켜짐). 끄면 자동·수동 스캔을 하지 않고 집계·JQL에서 뺀다(결정 15).
const SCAN_TARGETS = ['comments', 'summary', 'description', 'attachments'];
const targetOn = (s, k) => s?.scanTargets?.[k] !== false;
// 앱 안 다운로드·삭제 허용 그룹 (결정 43). 서버 상한(MAX_FILE_ACTION_GROUPS)과 같다
const MAX_FILE_ACTION_GROUPS = 20;
const groupsOf = (s) => (Array.isArray(s?.fileActionGroups) ? s.fileActionGroups : []);
const groupIdsKey = (s) => groupsOf(s).map(g => g.groupId).sort();
const sevTone = (sev) => (sev === 'high' ? 'red' : sev === 'medium' ? 'yellow' : 'grey');

// devMode: Forge development 환경일 때만 true (devMode.mjs). 데모 데이터 메뉴는 이때만 보인다 (결정 44).
export default function Settings({ devMode = false }) {
  const { t } = useTranslation();
  // 서버 오류는 code가 있으면 번역, 없으면 서버 문구
  const errText = (res, fallbackKey) => (res?.code ? t(`errors.${res.code}`, { ...(res.params || {}), defaultValue: res.error }) : (res?.error || t(fallbackKey)));
  const patternLabel = (p) => t(`patterns.${p.id}`, { defaultValue: p.name });
  const packLabel = (pack) => t(`packs.${pack.id}`, { defaultValue: pack.name });
  const [page, setPage] = useState(null);       // 서버에서 받은 전체 데이터
  const [draft, setDraft] = useState(null);     // 저장 전 편집 중인 설정
  const [loadError, setLoadError] = useState(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState(null); // { type: 'ok'|'error', text }
  // 검사 기준이 바뀐 저장 뒤 안내 (결정 36). 닫을 때까지 남긴다
  const [policyNote, setPolicyNote] = useState(null);
  const [newRule, setNewRule] = useState(EMPTY_RULE);
  const [ruleBusy, setRuleBusy] = useState(false);
  const [scannerPath, setScannerPath] = useState(null);
  const [section, setSection] = useState('targets');
  // 그룹 검색 (허용 그룹 추가): { query, busy, results: [{groupId,name}] | null, error }
  const [groupSearch, setGroupSearch] = useState({ query: '', busy: false, results: null, error: null });

  const load = async () => {
    try {
      const data = await invoke('getSettingsPage');
      setPage(data);
      setDraft(data.settings);
    } catch (err) {
      setLoadError(err?.message || String(err));
    }
  };

  useEffect(() => {
    load();
    view.getContext().then(ctx => {
      const m = /extension\/([0-9a-f-]+)\/([0-9a-f-]+)\//i.exec(ctx?.localId || '');
      if (m) setScannerPath(`/jira/apps/${m[1]}/${m[2]}`);
    }).catch(() => {});
  }, []);

  const dirty = useMemo(() => {
    if (!page || !draft) return false;
    const a = page.settings, b = draft;
    const src = (x) => SCAN_TARGETS.map(k => targetOn(x, k));
    return JSON.stringify([[...a.activePacks].sort(), [...a.disabledPatterns].sort(), a.commentOnFindings, a.commentLanguage || 'en', src(a), groupIdsKey(a)])
      !== JSON.stringify([[...b.activePacks].sort(), [...b.disabledPatterns].sort(), b.commentOnFindings, b.commentLanguage || 'en', src(b), groupIdsKey(b)]);
  }, [page, draft]);

  if (loadError) return <div className="settings"><div className="error-msg">{t('settings.loadFailed', { message: loadError })}</div></div>;
  if (!page || !draft) return <div className="settings"><div className="loading">{t('settings.loading')}</div></div>;

  const readOnly = !page.isAdmin;
  const flash = (type, text) => { setMessage({ type, text }); if (type === 'ok') setTimeout(() => setMessage(null), 2500); };

  const togglePack = (id) => {
    const on = draft.activePacks.includes(id);
    setDraft({ ...draft, activePacks: on ? draft.activePacks.filter(p => p !== id) : [...draft.activePacks, id] });
  };
  const togglePattern = (id) => {
    const off = draft.disabledPatterns.includes(id);
    setDraft({ ...draft, disabledPatterns: off ? draft.disabledPatterns.filter(p => p !== id) : [...draft.disabledPatterns, id] });
  };

  const save = async () => {
    setSaving(true);
    try {
      const res = await invoke('saveSettings', { ...draft, scanTargets: Object.fromEntries(SCAN_TARGETS.map(k => [k, targetOn(draft, k)])), fileActionGroups: groupsOf(draft) });
      if (!res?.ok) { flash('error', errText(res, 'settings.saveFailed')); return; }
      setPage({ ...page, settings: res.settings });
      setDraft(res.settings);
      setPolicyNote(policyNotice(res));
      flash('ok', res.reaggregateQueued ? `${t('settings.saved')} ${t('settings.targets.recount')}` : t('settings.saved'));
    } catch (err) {
      flash('error', err?.message || String(err));
    } finally {
      setSaving(false);
    }
  };

  const reloadRules = async () => {
    const data = await invoke('getCustomRules');
    setPage(p => ({ ...p, customRules: data.rules }));
  };
  const ruleAction = async (fn, payload, okText) => {
    setRuleBusy(true);
    try {
      const res = await invoke(fn, payload);
      if (!res?.ok) { flash('error', errText(res, 'settings.actionFailed')); return false; }
      setPolicyNote(policyNotice(res));
      await reloadRules();
      if (okText) flash('ok', okText);
      return true;
    } catch (err) {
      flash('error', err?.message || String(err));
      return false;
    } finally {
      setRuleBusy(false);
    }
  };
  const addRule = async (e) => {
    e.preventDefault();
    if (await ruleAction('addCustomRule', newRule, t('settings.rules.added'))) setNewRule(EMPTY_RULE);
  };

  const patternsByGroup = [
    { id: 'common', title: t('packs.common') },
    ...page.packs.filter(p => p.available).map(p => ({ id: p.id, title: packLabel(p) })),
  ].map(g => ({ ...g, patterns: page.patterns.filter(p => p.packId === g.id) }));

  const rules = page.customRules || [];
  const atLimit = rules.length >= page.maxCustomRules;

  const allTargetsOff = SCAN_TARGETS.every(k => !targetOn(draft, k));
  const toggleTarget = (k) => setDraft({ ...draft, scanTargets: { ...Object.fromEntries(SCAN_TARGETS.map(x => [x, targetOn(draft, x)])), [k]: !targetOn(draft, k) } });

  const draftGroups = groupsOf(draft);
  const groupLimit = draftGroups.length >= MAX_FILE_ACTION_GROUPS;
  const addGroup = (g) => {
    if (groupLimit || draftGroups.some(x => x.groupId === g.groupId)) return;
    setDraft({ ...draft, fileActionGroups: [...draftGroups, { groupId: g.groupId, name: g.name }] });
  };
  const removeGroup = (id) => setDraft({ ...draft, fileActionGroups: draftGroups.filter(x => x.groupId !== id) });
  const runGroupSearch = async (e) => {
    e.preventDefault();
    const query = groupSearch.query.trim();
    setGroupSearch(g => ({ ...g, busy: true, error: null }));
    try {
      const res = await invoke('searchGroups', { query });
      if (!res?.ok) { setGroupSearch(g => ({ ...g, busy: false, results: null, error: errText(res, 'errors.group_search_failed') })); return; }
      setGroupSearch(g => ({ ...g, busy: false, results: res.groups || [] }));
    } catch (err) {
      setGroupSearch(g => ({ ...g, busy: false, results: null, error: t('errors.group_search_failed') }));
    }
  };

  const SECTIONS = [
    { id: 'targets', label: t('settings.nav.targets') },
    { id: 'packs', label: t('settings.nav.packs') },
    { id: 'patterns', label: t('settings.nav.patterns') },
    { id: 'notify', label: t('settings.nav.notify') },
    { id: 'rules', label: t('settings.nav.rules') },
    { id: 'access', label: t('settings.nav.access') },
    ...(devMode ? [{ id: 'demo', label: t('settings.nav.demo') }] : []),
  ];

  const saveBar = (
    <div className="sf-actions">
      {dirty && !saving && <span className="sf-dirty">{t('settings.dirty')}</span>}
      {dirty && !saving && <button className="sf-btn" onClick={() => setDraft(page.settings)}>{t('common.revert')}</button>}
      <button className="sf-btn sf-btn-primary" onClick={save} disabled={readOnly || saving || !dirty}>
        {saving ? t('common.saving') : t('common.save')}
      </button>
    </div>
  );

  return (
    <div className="sf">
      {/* 페이지 제목은 Jira가 manifest title(PII Scanner Settings)로 그려 주므로 앱에서는 그리지 않는다 */}
      <header className="sf-top">
        {scannerPath && (
          <button className="sf-btn sf-back" onClick={() => router.navigate(scannerPath)}>
            <svg width="16" height="16" viewBox="0 0 16 16"><path d="M13 8H3M7 4L3 8l4 4" stroke="currentColor" strokeWidth="1.6" fill="none" strokeLinecap="round" strokeLinejoin="round" /></svg>
            {t('settings.back')}
          </button>
        )}
      </header>

      <div className="sf-body">
        <nav className="sf-nav">
          {SECTIONS.map(sec => (
            <button key={sec.id} className={`sf-nav-item ${section === sec.id ? 'active' : ''}`} onClick={() => setSection(sec.id)}>
              {sec.label}
              {sec.id === 'rules' && <span className="sf-nav-count">{rules.length}/{page.maxCustomRules}</span>}
            </button>
          ))}
        </nav>

        <main className="sf-main">
          {readOnly && <div className="notice">{t('settings.readOnly')}</div>}
          {message && <div className={message.type === 'ok' ? 'ok-msg' : 'error-msg'}>{message.text}</div>}
          {policyNote && (
            <div className="warn-msg policy-note" role="status">
              <strong>{t(policyNote.key, { count: policyNote.count })}</strong>
              <span>{t('settings.policy.how')}</span>
              <button type="button" className="btn btn-subtle btn-sm" onClick={() => setPolicyNote(null)}>{t('settings.policy.dismiss')}</button>
            </div>
          )}

          {section === 'packs' && (
            <section>
              <h2>{t('settings.packs.title')}</h2>
              <p className="sf-desc">{t('settings.packs.desc')}</p>
              <div className="sf-field">
                <label className="sf-label">{t('settings.packs.label')}<span className="sf-req">*</span></label>
                <div className="sf-options">
                  {page.packs.map(pack => {
                    const active = draft.activePacks.includes(pack.id);
                    return (
                      <label key={pack.id} className={`sf-option ${active ? 'on' : ''} ${pack.available ? '' : 'off'}`}>
                        <input type="checkbox" checked={active} disabled={readOnly || !pack.available} onChange={() => togglePack(pack.id)} />
                        <span className="sf-option-main">
                          <span className="sf-option-title">{PACK_FLAG[pack.id] || ''} {packLabel(pack)}</span>
                          <span className="sf-option-sub">{pack.available ? t('settings.packs.patternCount', { count: pack.patternCount }) : t('settings.packs.comingSoon')}</span>
                        </span>
                      </label>
                    );
                  })}
                </div>
                <p className="sf-help">{t('settings.packs.help')}</p>
              </div>
              {saveBar}
            </section>
          )}

          {section === 'patterns' && (
            <section>
              <h2>{t('settings.patterns.title')}</h2>
              <p className="sf-desc">{t('settings.patterns.desc')}</p>
              {patternsByGroup.map(g => {
                const packOff = g.id !== 'common' && !draft.activePacks.includes(g.id);
                return (
                  <div key={g.id} className="sf-field">
                    <label className="sf-label">
                      {g.title}
                      {packOff && <span className="sf-label-note">{t('settings.patterns.packOff')}</span>}
                    </label>
                    <div className="sf-checklist">
                      {g.patterns.map(p => (
                        <label key={p.id} className={`sf-check ${packOff ? 'off' : ''}`}>
                          <input type="checkbox" checked={!draft.disabledPatterns.includes(p.id)} disabled={readOnly || packOff} onChange={() => togglePattern(p.id)} />
                          <span>{patternLabel(p)}{p.defaultOff && <span className="sf-label-note">{t('settings.patterns.defaultOff')}</span>}</span>
                          <span className={`lozenge lz-${sevTone(p.severity)}`}>{t(`severity.${p.severity}`, { defaultValue: p.severity })}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                );
              })}
              {saveBar}
            </section>
          )}

          {section === 'targets' && (
            <section>
              <h2>{t('settings.targets.title')}</h2>
              <p className="sf-desc">{t('settings.targets.desc')}</p>
              {allTargetsOff && <div className="warn-msg" role="alert">{t('settings.targets.allOffWarn')}</div>}
              <div className="sf-field">
                <label className="sf-label">{t('settings.targets.label')}</label>
                <div className="sf-options">
                  {SCAN_TARGETS.map(k => {
                    const on = targetOn(draft, k);
                    return (
                      <label key={k} className={`sf-option ${on ? 'on' : ''}`}>
                        <input type="checkbox" checked={on} disabled={readOnly} onChange={() => toggleTarget(k)} />
                        <span className="sf-option-main">
                          <span className="sf-option-title">{t(`settings.targets.target.${k}`)}</span>
                          <span className="sf-option-sub">{t(`settings.targets.targetHelp.${k}`)}</span>
                        </span>
                      </label>
                    );
                  })}
                </div>
                <p className="sf-help">{t('settings.targets.offHelp')}</p>
                <p className="sf-help">{t('settings.targets.recount')}</p>
                <p className="sf-help">{t('settings.targets.help')}</p>
                <p className="sf-help">{t('settings.targets.history')}</p>
              </div>
              {saveBar}
            </section>
          )}

          {section === 'notify' && (
            <section>
              <h2>{t('settings.notify.title')}</h2>
              <p className="sf-desc">{t('settings.notify.desc')}</p>
              <div className="sf-field">
                <label className="sf-label">{t('settings.notify.label')}</label>
                <label className="sf-check sf-check-lg">
                  <input type="checkbox" checked={draft.commentOnFindings} disabled={readOnly}
                    onChange={() => setDraft({ ...draft, commentOnFindings: !draft.commentOnFindings })} />
                  <span>{t('settings.notify.comment')}</span>
                </label>
                <p className="sf-help">{t('settings.notify.help')}</p>
              </div>
              <div className="sf-field">
                <label className="sf-label" htmlFor="comment-language">{t('settings.notify.languageLabel')}</label>
                <select id="comment-language" className="sf-input" value={draft.commentLanguage === 'ko' ? 'ko' : 'en'} disabled={readOnly}
                  onChange={e => setDraft({ ...draft, commentLanguage: e.target.value })}>
                  <option value="en">{t('settings.notify.languageEn')}</option>
                  <option value="ko">{t('settings.notify.languageKo')}</option>
                </select>
                <p className="sf-help">{t('settings.notify.languageHelp')}</p>
              </div>
              {saveBar}
            </section>
          )}

          {section === 'access' && (
            <section>
              <h2>{t('settings.access.title')}</h2>
              <p className="sf-desc">{t('settings.access.desc')}</p>
              <ul className="sf-help sf-rules-list">
                <li>{t('settings.access.ruleDefault')}</li>
                <li>{t('settings.access.ruleGroups')}</li>
                <li>{t('settings.access.ruleJira')}</li>
                <li>{t('settings.access.ruleLimit')}</li>
              </ul>
              <div className="sf-field">
                <label className="sf-label">{t('settings.access.groupsLabel')}<span className="sf-label-note">{t('settings.access.limit', { max: MAX_FILE_ACTION_GROUPS })}</span></label>
                {draftGroups.length === 0 ? (
                  <p className="sf-help">{t('settings.access.none')}</p>
                ) : (
                  <table className="sf-table">
                    <tbody>
                      {draftGroups.map(g => (
                        <tr key={g.groupId}>
                          <td>{g.name}</td>
                          <td>{!readOnly && <button className="sf-btn sf-btn-sm" onClick={() => removeGroup(g.groupId)}>{t('settings.access.remove')}</button>}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
              {!readOnly && (
                <form className="sf-field" onSubmit={runGroupSearch}>
                  <label className="sf-label" htmlFor="group-search">{t('settings.access.searchLabel')}</label>
                  <div className="sf-row">
                    <input id="group-search" className="sf-input" type="text" maxLength={100} placeholder={t('settings.access.searchPh')}
                      value={groupSearch.query} onChange={e => setGroupSearch(g => ({ ...g, query: e.target.value }))} />
                    <button className="sf-btn" type="submit" disabled={groupSearch.busy}>{groupSearch.busy ? t('settings.access.searching') : t('settings.access.search')}</button>
                  </div>
                  {groupSearch.error && <div className="error-msg">{groupSearch.error}</div>}
                  {groupSearch.results && (groupSearch.results.length === 0 ? (
                    <p className="sf-help">{t('settings.access.noResults')}</p>
                  ) : (
                    <table className="sf-table">
                      <tbody>
                        {groupSearch.results.map(g => {
                          const added = draftGroups.some(x => x.groupId === g.groupId);
                          return (
                            <tr key={g.groupId}>
                              <td>{g.name}</td>
                              <td><button type="button" className="sf-btn sf-btn-sm" disabled={added || groupLimit} onClick={() => addGroup(g)}>{added ? t('settings.access.added') : t('settings.access.add')}</button></td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  ))}
                </form>
              )}
              <p className="sf-help">{t('settings.access.help')}</p>
              {saveBar}
            </section>
          )}

          {devMode && section === 'demo' && <DemoData />}

          {section === 'rules' && (
            <section>
              <h2>{t('settings.rules.title')}</h2>
              <p className="sf-desc">
                {t('settings.rules.desc1')}{' '}
                <Trans i18nKey="settings.rules.desc2" components={{ b: <b /> }} />{' '}
                {t('settings.rules.desc3')}
              </p>

              {rules.length > 0 && (
                <div className="sf-field">
                  <label className="sf-label">{t('settings.rules.registered', { count: rules.length, max: page.maxCustomRules })}</label>
                  <table className="sf-table">
                    <thead><tr><th>{t('settings.rules.th.enabled')}</th><th>{t('settings.rules.th.name')}</th><th>{t('settings.rules.th.type')}</th><th>{t('settings.rules.th.pattern')}</th><th>{t('settings.rules.th.severity')}</th><th></th></tr></thead>
                    <tbody>
                      {rules.map(r => (
                        <tr key={r.id}>
                          <td><input type="checkbox" checked={r.enabled} disabled={readOnly || ruleBusy} onChange={() => ruleAction('toggleCustomRule', { ruleId: r.id })} /></td>
                          <td>{r.name}</td>
                          <td>{r.type === 'regex' ? t('settings.rules.regex') : t('settings.rules.keyword')}</td>
                          <td><code>{r.pattern}</code></td>
                          <td><span className={`lozenge lz-${sevTone(r.severity)}`}>{t(`severity.${r.severity}`, { defaultValue: r.severity })}</span></td>
                          <td>{!readOnly && <button className="sf-btn sf-btn-sm" disabled={ruleBusy} onClick={() => ruleAction('deleteCustomRule', { ruleId: r.id }, t('settings.rules.deleted'))}>{t('common.delete')}</button>}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              <div className="sf-field">
                <label className="sf-label">{t('settings.rules.examples')}{!readOnly && !atLimit && <span className="sf-label-note">{t('settings.rules.examplesNote')}</span>}</label>
                <table className="sf-table">
                  <thead><tr><th>{t('settings.rules.th.purpose')}</th><th>{t('settings.rules.th.type')}</th><th>{t('settings.rules.th.pattern')}</th><th>{t('settings.rules.th.sample')}</th><th></th></tr></thead>
                  <tbody>
                    {RULE_EXAMPLES.map(ex => (
                      <tr key={ex.key}>
                        <td>{t(`settings.rules.ex.${ex.key}`)}</td>
                        <td>{ex.type === 'regex' ? t('settings.rules.regex') : t('settings.rules.keyword')}</td>
                        <td><code>{ex.pattern || t(`settings.rules.exPattern.${ex.key}`)}</code></td>
                        <td className="sf-muted">{ex.sample || t(`settings.rules.exSample.${ex.key}`)}</td>
                        <td>{!readOnly && !atLimit && (
                          <button className="sf-btn sf-btn-sm" onClick={() => setNewRule({ name: t(`settings.rules.ex.${ex.key}`), type: ex.type, pattern: ex.pattern || t(`settings.rules.exPattern.${ex.key}`), severity: ex.severity })}>{t('common.use')}</button>
                        )}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="sf-help">
                  <Trans i18nKey="settings.rules.help" components={{ c: <code /> }} />
                </p>
              </div>

              {!readOnly && (atLimit ? (
                <p className="sf-help">{t('settings.rules.limit', { max: page.maxCustomRules })}</p>
              ) : (
                <form onSubmit={addRule}>
                  <div className="sf-field">
                    <label className="sf-label" htmlFor="rule-name">{t('settings.rules.name')}<span className="sf-req">*</span></label>
                    <input id="rule-name" className="sf-input" type="text" placeholder={t('settings.rules.namePh')} value={newRule.name} maxLength={50}
                      onChange={e => setNewRule({ ...newRule, name: e.target.value })} />
                  </div>
                  <div className="sf-row">
                    <div className="sf-field">
                      <label className="sf-label" htmlFor="rule-type">{t('settings.rules.type')}<span className="sf-req">*</span></label>
                      <select id="rule-type" className="sf-input" value={newRule.type} onChange={e => setNewRule({ ...newRule, type: e.target.value })}>
                        <option value="keyword">{t('settings.rules.keyword')}</option>
                        <option value="regex">{t('settings.rules.regex')}</option>
                      </select>
                    </div>
                    <div className="sf-field">
                      <label className="sf-label" htmlFor="rule-sev">{t('settings.rules.severity')}<span className="sf-req">*</span></label>
                      <select id="rule-sev" className="sf-input" value={newRule.severity} onChange={e => setNewRule({ ...newRule, severity: e.target.value })}>
                        <option value="high">{t('severity.high')}</option>
                        <option value="medium">{t('severity.medium')}</option>
                        <option value="low">{t('severity.low')}</option>
                      </select>
                    </div>
                  </div>
                  <div className="sf-field">
                    <label className="sf-label" htmlFor="rule-pattern">{t('settings.rules.pattern')}<span className="sf-req">*</span></label>
                    <input id="rule-pattern" className="sf-input" type="text" value={newRule.pattern} maxLength={200}
                      placeholder={newRule.type === 'regex' ? t('settings.rules.patternPhRegex') : t('settings.rules.patternPhKeyword')}
                      onChange={e => setNewRule({ ...newRule, pattern: e.target.value })} />
                    <p className="sf-help">{newRule.type === 'regex' ? t('settings.rules.helpRegex') : t('settings.rules.helpKeyword')}</p>
                  </div>
                  <div className="sf-actions">
                    <button className="sf-btn sf-btn-primary" type="submit" disabled={ruleBusy || !newRule.name.trim() || !newRule.pattern.trim()}>{t('settings.rules.add')}</button>
                  </div>
                </form>
              ))}
            </section>
          )}
        </main>
      </div>
    </div>
  );
}
