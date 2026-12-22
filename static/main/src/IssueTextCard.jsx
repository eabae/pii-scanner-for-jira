import React, { useCallback, useEffect, useState } from 'react';
import { invoke } from '@forge/bridge';
import { useTranslation } from 'react-i18next';
import { textScanResult, textSourceLine } from './issueTextRows.mjs';
import { targetsView } from './scanTargetsView.mjs';

// 이슈 패널 상단: 이 이슈의 본문(요약·설명·댓글) 스캔 결과 (건수만)
// 마스킹 값은 '상세'를 누를 때 다시 스캔한 응답으로만 보여주고 저장하지 않는다.
// 스캔 대상(결정 15): 본문 대상이 모두 꺼져 있으면 카드를 그리지 않고, 일부만 꺼져 있으면 그 소스 건수를 '(꺼짐)'으로 표시한다.
export default function IssueTextCard({ issueId, offSources = null }) {
  const { t, i18n } = useTranslation();
  const [state, setState] = useState({ loading: true, text: null, error: null, scanTargets: null });
  const [scanning, setScanning] = useState(false);
  const [findings, setFindings] = useState(null); // 마스킹 값 (화면 메모리에만)

  const describe = (code) => {
    const key = String(code || '').split(' ')[0];
    return i18n.exists(`errors.${key}`) ? t(`errors.${key}`) : String(code || '');
  };

  const load = useCallback(async () => {
    try {
      const res = await invoke('getIssueText', { issueId });
      setState(res?.ok
        ? { loading: false, text: res.text, error: null, scanTargets: res.scanTargets || null }
        : { loading: false, text: null, error: res?.code || 'issue_not_found', scanTargets: null });
    } catch (err) {
      setState({ loading: false, text: null, error: err?.message || String(err) });
    }
  }, [issueId]);
  useEffect(() => { load(); }, [load]);

  const scan = async (trigger) => {
    setScanning(true);
    try {
      const res = await invoke('scanIssueText', { issueId, trigger });
      if (res?.ok) {
        setState(s => ({ ...s, loading: false, text: res.text, error: null }));
        setFindings(trigger === 'detail' ? (res.findings || []) : null);
      } else {
        setState(s => ({ ...s, error: res?.code || 'scan_failed' }));
      }
    } catch (err) {
      setState(s => ({ ...s, error: err?.message || String(err) }));
    } finally {
      setScanning(false);
    }
  };

  const tv = targetsView(state.scanTargets);
  if (state.scanTargets && tv.textAllOff) return null;
  const off = state.scanTargets ? tv.off : (offSources || []);
  const r = textScanResult(state.text);
  const tone = { findings: 'red', clean: 'green', error: 'yellow', unscanned: 'grey' }[r.status] || 'grey';
  const line = textSourceLine(r, (k) => t(`main.text.source.${k}`), { off, offLabel: (text) => t('main.targets.offPart', { text }) });
  const pats = Object.entries(r.byPattern || {}).map(([id, p]) => ({ id, name: t(`patterns.${id}`, { defaultValue: p.name }), count: p.count }))
    .sort((x, y) => y.count - x.count);

  return (
    <section className="text-card" aria-label={t('main.text.panelTitle')}>
      <div className="text-card-head">
        <strong>{t('main.text.panelTitle')}</strong>
        {state.loading ? <span className="cell-sub">{t('common.loading')}</span> : (
          <span className={`lozenge lz-${tone}`} title={r.status === 'error' ? describe(r.error) : ''}>
            {r.status === 'findings' ? t('status.findingsCount', { count: r.totalFindings }) : t(`status.${r.status}`)}
          </span>
        )}
        {/* 예외(오탐·허용, 결정 17): 집계·JQL에서 빠진다. 지정·해제는 목록의 '이슈 본문' 행에서 */}
        {!state.loading && r.exception && (
          <span className="lozenge lz-off" title={t('exception.cellTitle', { type: t(`exception.type.${r.exception.type}`), reason: r.exception.reason })}>
            {t('status.exceptedType', { type: t(`exception.type.${r.exception.type}`) })}
          </span>
        )}
        {line && <span className="text-sources" title={off.some(k => k !== 'attachments') ? t('main.targets.textOffTitle') : ''}>{line}</span>}
        <span className="text-card-actions">
          <button type="button" className="btn btn-subtle btn-sm" disabled={scanning} onClick={() => scan('manual')}>
            {scanning ? t('status.scanning') : r.status === 'unscanned' ? t('main.action.scan') : t('main.text.rescan')}
          </button>
          {r.status === 'findings' && (
            <button type="button" className="btn btn-subtle btn-sm" disabled={scanning} onClick={() => scan('detail')}>{t('main.action.detail')}</button>
          )}
        </span>
      </div>
      {state.error && <div className="error-msg">{describe(state.error)}</div>}
      {pats.length > 0 && (
        <div className="text-card-pats">
          {pats.map(p => <span key={p.id} className="chip chip-pattern">{t('main.patternCount', { name: p.name, count: p.count })}</span>)}
        </div>
      )}
      {r.scannedAt && <div className="cell-sub">{t('main.text.scannedAt', { at: new Date(r.scannedAt).toLocaleString() })}</div>}
      {findings && findings.length > 0 && (
        <table className="detail-table">
          <thead><tr><th>{t('main.text.thSource')}</th><th>{t('main.detail.thType')}</th><th>{t('main.detail.thSeverity')}</th><th>{t('main.detail.thMasked')}</th></tr></thead>
          <tbody>
            {findings.map((f, i) => (
              <tr key={i}>
                <td>{t(`main.text.source.${f.source === 'comment' ? 'comments' : f.source}`, { defaultValue: f.source })}</td>
                <td>{t(`patterns.${f.patternId}`, { defaultValue: f.patternName })}</td>
                <td className={`severity-${f.severity}`}>{t(`severity.${f.severity}`, { defaultValue: f.severity })}</td>
                <td><code>{f.masked}</code></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="text-history-note">{t('main.text.historyNote')}</p>
    </section>
  );
}
