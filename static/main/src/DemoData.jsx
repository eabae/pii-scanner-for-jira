import React, { useEffect, useState } from 'react';
import { invoke } from '@forge/bridge';
import { useTranslation } from 'react-i18next';
import ProjectPicker from './ProjectPicker';

// 데모 데이터 (결정 27): 고른 프로젝트에 가짜 샘플 이슈를 만들고 지운다.
// 권한(프로젝트 관리자·Jira 관리자, 이슈·첨부·댓글 생성, 이슈 삭제)은 서버가 확인한다. 화면은 결과만 따른다.
// 스타일은 App.css의 정적 클래스만 쓴다 (결정 5).

export default function DemoData() {
  const { t } = useTranslation();
  const [projects, setProjects] = useState([]);
  const [projectKey, setProjectKey] = useState('');
  const [status, setStatus] = useState(null);   // { count } | { error }
  const [dialog, setDialog] = useState(null);   // { action: 'create'|'remove', phase: 'confirm'|'running'|'done', result }

  const errText = (res) => t(`errors.${String(res?.code || 'demo_failed').split(':')[0]}`, { ...(res?.params || {}), defaultValue: res?.code || 'error' });

  useEffect(() => {
    invoke('getProjects')
      .then((r) => { if (r?.success) setProjects(r.projects || []); })
      .catch(() => {});
  }, []);

  const loadStatus = (key) => {
    setStatus(null);
    if (!key) return;
    invoke('getDemoStatus', { projectKey: key })
      .then((r) => setStatus(r?.ok ? { count: r.count } : { error: errText(r) }))
      .catch((e) => setStatus({ error: e?.message || String(e) }));
  };

  useEffect(() => { loadStatus(projectKey); }, [projectKey]);

  const run = async () => {
    const { action } = dialog;
    setDialog({ ...dialog, phase: 'running' });
    try {
      const res = await invoke(action === 'create' ? 'createDemoData' : 'removeDemoData', { projectKey });
      setDialog({ action, phase: 'done', result: res });
    } catch (e) {
      setDialog({ action, phase: 'done', result: { ok: false, code: 'demo_failed', error: e?.message } });
    }
    loadStatus(projectKey);
  };

  const close = () => { if (dialog?.phase !== 'running') setDialog(null); };
  const has = (status?.count || 0) > 0;

  const doneText = (d) => {
    const r = d.result || {};
    if (!r.ok) return errText(r);
    if (d.action === 'create') {
      return r.partial || r.failedFiles
        ? t('settings.demo.createdPartial', { count: r.issues.length, files: r.files, failed: r.failedFiles || 0 })
        : t('settings.demo.created', { count: r.issues.length, files: r.files });
    }
    return t('settings.demo.removed', { count: r.removed, failed: r.failed });
  };

  return (
    <section>
      <h2>{t('settings.demo.title')}</h2>
      <p className="sf-desc">{t('settings.demo.desc')}</p>
      <div className="warn-msg" role="note">{t('settings.demo.fakeOnly')}</div>
      <div className="sf-field">
        <label className="sf-label">{t('settings.demo.project')}</label>
        <ProjectPicker projects={projects} value={projectKey} onChange={setProjectKey} />
        {projectKey && !status && <p className="sf-help">{t('common.loading')}</p>}
        {status?.error && <p className="sf-help">{status.error}</p>}
        {status && !status.error && (
          <p className="sf-help">{has ? t('settings.demo.existing', { count: status.count }) : t('settings.demo.none')}</p>
        )}
      </div>
      <div className="sf-actions">
        <button type="button" className="sf-btn sf-btn-primary" disabled={!projectKey || !status || Boolean(status.error) || has}
          onClick={() => setDialog({ action: 'create', phase: 'confirm' })}>{t('settings.demo.create')}</button>
        <button type="button" className="sf-btn" disabled={!projectKey || !has}
          onClick={() => setDialog({ action: 'remove', phase: 'confirm' })}>{t('settings.demo.remove')}</button>
      </div>
      <p className="sf-help">{t('settings.demo.after')}</p>
      <p className="sf-help">{t('settings.demo.help')}</p>

      {dialog && (
        <div className="detail-modal" onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
          <div className="detail-content confirm-content" role="alertdialog" aria-modal="true" aria-labelledby="demo-title">
            <h2 id="demo-title">{t(dialog.action === 'create' ? 'settings.demo.confirmCreateTitle' : 'settings.demo.confirmRemoveTitle', { key: projectKey })}</h2>
            {dialog.phase !== 'done' && (
              <div className="confirm-warning" role="alert">
                {dialog.action === 'remove' && <strong>{t('settings.demo.irreversible')}</strong>}
                <span>{t(dialog.action === 'create' ? 'settings.demo.confirmCreate' : 'settings.demo.confirmRemove', { key: projectKey, count: status?.count || 0 })}</span>
              </div>
            )}
            {dialog.phase === 'done' && (
              <p className={dialog.result?.ok ? 'ok-msg' : 'error-msg'}>{doneText(dialog)}</p>
            )}
            <div className="confirm-actions">
              {dialog.phase === 'done' ? (
                <button type="button" className="sf-btn" onClick={close}>{t('common.close')}</button>
              ) : (
                <>
                  <button type="button" className="sf-btn" onClick={close} disabled={dialog.phase === 'running'}>{t('common.cancel')}</button>
                  <button type="button" className={`sf-btn ${dialog.action === 'remove' ? 'sf-btn-danger' : 'sf-btn-primary'}`} onClick={run} disabled={dialog.phase === 'running'}>
                    {dialog.phase === 'running'
                      ? <><span className="spinner" aria-hidden="true" /> {t('settings.demo.running')}</>
                      : t(dialog.action === 'create' ? 'settings.demo.create' : 'settings.demo.remove')}
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
